// Spicy media preparation, done entirely on the device before encryption:
//  - Photos: decode the chosen image once, re-encode it to plain canvas JPEGs (this also strips all
//    EXIF/GPS and any other metadata), producing a full-size picture (≤ 2000 px) and a small
//    thumbnail (≤ 480 px). Both blobs are then encrypted with the content key.
//  - Videos: compressed on the device first through the shared 1080p/FHD canvas pipeline
//    (`prepareVideoForUpload`: rescaled into the 1920×1080 box, re-encoded at a resolution-scaled
//    bitrate, kept ≤ 60 MB), then encrypted in 4 MiB AES-GCM chunks with `encryptLargeBlob` plus a
//    clean JPEG poster frame captured from the compressed video pixels on a canvas (no container
//    metadata) to serve as the encrypted thumbnail. The video's own container metadata (e.g.
//    creation time / device tags) never leaves the device in the clear: the server only ever
//    receives ciphertext. Nothing is sniffed or logged server-side.
// No location, filename or original bytes ever leave the device in the clear.

import { prepareVideoForUpload } from '#lib/client/video-compress.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import { videoMimeForFile } from '#lib/shared/media.ts';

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

export interface PrepareSpicyImageOptions {
	/**
	 * Tighter plaintext byte budget (used by "Increase compression" when the encrypted photo would
	 * exceed the server's request limit). When set, the encoder steps down resolution/quality until
	 * the JPEG fits; still capped at `LIMITS.spicyMaxFullBytes`.
	 */
	maxBytes?: number;
}

/** Tighter encode steps tried only when an explicit `maxBytes` budget requires it. */
const SPICY_FULL_FALLBACK_STEPS: ReadonlyArray<{ edge: number; quality: number }> = [
	{ edge: 1600, quality: 0.78 },
	{ edge: 1280, quality: 0.7 },
	{ edge: 1080, quality: 0.62 },
	{ edge: 900, quality: 0.55 },
	{ edge: 720, quality: 0.48 },
	{ edge: 560, quality: 0.42 }
];

/** Decode a chosen image file and produce the plaintext full + thumbnail JPEGs to encrypt. */
export async function prepareSpicyImage(
	file: File,
	options: PrepareSpicyImageOptions = {}
): Promise<PreparedSpicyImage> {
	let decoded: DecodedImage;
	try {
		decoded = await decodeImage(file);
	} catch {
		throw new Error("Couldn't read that image — try another one.");
	}
	try {
		const budget =
			typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes)
				? Math.max(16 * 1024, Math.min(LIMITS.spicyMaxFullBytes, Math.floor(options.maxBytes)))
				: LIMITS.spicyMaxFullBytes;
		let full = await encodeScaled(
			decoded.source,
			decoded.width,
			decoded.height,
			SPICY_FULL_MAX_EDGE,
			FULL_QUALITY
		);
		if (options.maxBytes !== undefined && full.blob.size + 28 > budget) {
			for (const step of SPICY_FULL_FALLBACK_STEPS) {
				if (step.edge >= SPICY_FULL_MAX_EDGE) continue;
				const attempt = await encodeScaled(
					decoded.source,
					decoded.width,
					decoded.height,
					step.edge,
					step.quality
				);
				if (attempt.blob.size < full.blob.size) full = attempt;
				if (attempt.blob.size + 28 <= budget) {
					full = attempt;
					break;
				}
			}
		}
		const thumb = await encodeScaled(
			decoded.source,
			decoded.width,
			decoded.height,
			SPICY_THUMB_MAX_EDGE,
			THUMB_QUALITY
		);
		if (full.blob.size + 28 > budget) {
			throw new Error('That photo is too large — try a smaller one.');
		}
		return { full: full.blob, thumb: thumb.blob, width: full.width, height: full.height };
	} finally {
		decoded.release();
	}
}

export interface PreparedSpicyVideo {
	/** Compressed video bytes (to be encrypted in chunks with `encryptLargeBlob`). */
	full: Blob;
	/** Clean JPEG poster frame captured from the compressed video pixels (encrypted thumbnail). */
	thumb: Blob;
	/** Compressed output dimensions (inside the 1080p/FHD box). */
	width: number;
	height: number;
	durationSec: number | null;
	/** Playable MIME the decrypted blob is recreated with. */
	mime: string;
	/** True when the browser re-encoded the clip; false when the original bytes were kept. */
	compressed: boolean;
	originalBytes: number;
}

/** Playable MIME for a chosen video file: trust the declared video type, else the extension. */
export function spicyVideoMime(file: Pick<File, 'name' | 'type'>): string {
	return videoMimeForFile(file);
}

/**
 * Prepare a chosen video for Chat / Spicy: compress it on the device to the 1080p/FHD box and
 * ≤ 60 MB (source files up to 90 MB may be picked) and capture a clean poster frame from the
 * compressed result. Throws a user-facing error when the browser cannot decode the clip.
 */
export async function prepareSpicyVideo(
	file: File,
	options: { onProgress?: (fraction: number) => void; maxBytes?: number } = {}
): Promise<PreparedSpicyVideo> {
	const maxMb = Math.round(LIMITS.maxVideoUploadBytes / (1024 * 1024));
	if (file.size <= 0) throw new Error("That video file is empty — try another one.");
	if (file.size > LIMITS.maxVideoUploadBytes) {
		throw new Error(`That video is too large — videos can be up to ${maxMb} MB.`);
	}
	const budget =
		typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes)
			? Math.max(64 * 1024, Math.min(LIMITS.spicyMaxVideoBytes, Math.floor(options.maxBytes)))
			: LIMITS.spicyMaxVideoBytes;
	const prepared = await prepareVideoForUpload(file, {
		maxBytes: budget,
		onProgress: options.onProgress
	});
	if (!prepared.compressed && prepared.blob.size > budget) {
		throw new Error(
			"Couldn't compress that video on this device — try a shorter or smaller clip."
		);
	}
	return {
		full: prepared.blob,
		thumb: prepared.poster,
		width: prepared.width,
		height: prepared.height,
		durationSec: prepared.durationSec,
		mime: prepared.mime,
		compressed: prepared.compressed,
		originalBytes: prepared.originalBytes
	};
}
