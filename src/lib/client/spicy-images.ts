// Spicy media preparation, done entirely on the device before encryption:
//  - Photos: decode the chosen image once, re-encode it to plain canvas JPEGs (this also strips all
//    EXIF/GPS and any other metadata), producing a full-size picture (≤ 2000 px) and a small
//    thumbnail (≤ 480 px). Both blobs are then encrypted with the content key.
//  - Videos: keep the chosen video bytes as they are (encrypted in 4 MiB AES-GCM chunks with
//    `encryptLargeBlob`), and capture a clean JPEG poster frame from the video pixels on a canvas
//    (no container metadata) to serve as the encrypted thumbnail. The video's own container
//    metadata (e.g. creation time / device tags) never leaves the device in the clear: the server
//    only ever receives ciphertext. Nothing is sniffed, resized or logged server-side.
// No location, filename or original bytes ever leave the device in the clear.

import { createVideoPoster } from '#lib/client/images.ts';
import { LIMITS } from '#lib/shared/constants.ts';

export const SPICY_FULL_MAX_EDGE = 2000;
export const SPICY_THUMB_MAX_EDGE = 480;
const FULL_QUALITY = 0.86;
const THUMB_QUALITY = 0.8;

export interface PreparedSpicyImage {
	full: Blob;
	thumb: Blob;
	width: number;
	height: number;
}

interface DecodedImage {
	source: CanvasImageSource;
	width: number;
	height: number;
	release: () => void;
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error('decode failed'));
		img.src = url;
	});
}

async function decodeImage(file: File): Promise<DecodedImage> {
	try {
		const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
		if (bitmap.width > 0 && bitmap.height > 0) {
			return {
				source: bitmap,
				width: bitmap.width,
				height: bitmap.height,
				release: () => bitmap.close?.()
			};
		}
		bitmap.close?.();
	} catch {
		// fall through to the <img> decoder (e.g. older Safari without createImageBitmap options)
	}
	const url = URL.createObjectURL(file);
	try {
		const img = await loadImageElement(url);
		if (!img.naturalWidth || !img.naturalHeight) throw new Error('empty image');
		return {
			source: img,
			width: img.naturalWidth,
			height: img.naturalHeight,
			release: () => URL.revokeObjectURL(url)
		};
	} catch (err) {
		URL.revokeObjectURL(url);
		throw err;
	}
}

function encodeScaled(
	source: CanvasImageSource,
	sourceWidth: number,
	sourceHeight: number,
	maxEdge: number,
	quality: number
): Promise<{ blob: Blob; width: number; height: number }> {
	const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
	const width = Math.max(1, Math.round(sourceWidth * scale));
	const height = Math.max(1, Math.round(sourceHeight * scale));
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('canvas unavailable');
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(0, 0, width, height);
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(source, 0, 0, width, height);
	return new Promise((resolve, reject) => {
		canvas.toBlob(
			(blob) => {
				if (blob) resolve({ blob, width, height });
				else reject(new Error('encode failed'));
			},
			'image/jpeg',
			quality
		);
	});
}

/** Decode a chosen image file and produce the plaintext full + thumbnail JPEGs to encrypt. */
export async function prepareSpicyImage(file: File): Promise<PreparedSpicyImage> {
	let decoded: DecodedImage;
	try {
		decoded = await decodeImage(file);
	} catch {
		throw new Error("Couldn't read that image — try another one.");
	}
	try {
		const full = await encodeScaled(
			decoded.source,
			decoded.width,
			decoded.height,
			SPICY_FULL_MAX_EDGE,
			FULL_QUALITY
		);
		const thumb = await encodeScaled(
			decoded.source,
			decoded.width,
			decoded.height,
			SPICY_THUMB_MAX_EDGE,
			THUMB_QUALITY
		);
		if (full.blob.size + 28 > LIMITS.spicyMaxFullBytes) {
			throw new Error('That photo is too large — try a smaller one.');
		}
		return { full: full.blob, thumb: thumb.blob, width: full.width, height: full.height };
	} finally {
		decoded.release();
	}
}

export interface PreparedSpicyVideo {
	/** Original video bytes (to be encrypted in chunks with `encryptLargeBlob`). */
	full: Blob;
	/** Clean JPEG poster frame captured from the video pixels (to be encrypted as the thumbnail). */
	thumb: Blob;
	width: number;
	height: number;
	durationSec: number | null;
	/** Playable MIME the decrypted blob is recreated with. */
	mime: string;
}

/** Playable MIME for a chosen video file: trust the declared video type, else the extension. */
export function spicyVideoMime(file: Pick<File, 'name' | 'type'>): string {
	const declared = (file.type || '').toLowerCase();
	if (declared === 'video/mp4' || declared === 'video/quicktime' || declared === 'video/webm') {
		return declared;
	}
	const ext = file.name.toLowerCase().split('.').pop() ?? '';
	if (ext === 'mov' || ext === 'qt') return 'video/quicktime';
	if (ext === 'webm') return 'video/webm';
	return 'video/mp4';
}

/**
 * Prepare a chosen video for Spicy: keep the original bytes and capture a clean poster frame in
 * the browser (same helper as Trips / Picture videos). Enforces the 60 MB source limit before any
 * heavy work; throws a user-facing error when the browser cannot decode the clip.
 */
export async function prepareSpicyVideo(file: File): Promise<PreparedSpicyVideo> {
	const maxMb = Math.round(LIMITS.spicyMaxVideoBytes / (1024 * 1024));
	if (file.size <= 0) throw new Error("That video file is empty — try another one.");
	if (file.size > LIMITS.spicyMaxVideoBytes) {
		throw new Error(`That video is too large — Spicy videos can be up to ${maxMb} MB.`);
	}
	let poster;
	try {
		poster = await createVideoPoster(file);
	} catch {
		throw new Error("Couldn't read that video — try another one (MP4, MOV or WebM).");
	}
	return {
		full: file,
		thumb: poster.blob,
		width: poster.width,
		height: poster.height,
		durationSec: poster.durationSec,
		mime: spicyVideoMime(file)
	};
}
