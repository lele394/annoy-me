// Client-side photo helpers shared by the composer (pictures) and Trips (trip photos):
// EXIF GPS + capture-date reading, canvas downscale (strips metadata), and the device-location
// fallback. Trips use only the image's own metadata (GPS tags + date), never the device.

import type { PhotoLocation } from '#lib/shared/types.ts';
import { parseMp4CreationTime } from '#lib/shared/video-meta.ts';

export interface ExifGps {
	lat: number;
	lon: number;
}

/** Metadata read from the image file itself (before the canvas downscale strips it). */
export interface ExifMeta {
	gps: ExifGps | null;
	/** Capture time in ms (EXIF DateTimeOriginal → CreateDate → DateTimeDigitized → ModifyDate), or null. */
	takenAt: number | null;
}

/** What a trip photo keeps from its file: GPS tags + capture date (never the device's). */
export interface TripImageMeta {
	gps: ExifGps | null;
	takenAt: number | null;
}

const DEFAULT_MAX_EDGE = 2560;

function loadImageElement(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error('decode failed'));
		img.src = url;
	});
}

/**
 * Read GPS tags from the original file (before the canvas downscale strips them).
 * Returns null when the photo has no usable GPS tags or isn't a supported image.
 */
export async function readExifGps(file: File): Promise<ExifGps | null> {
	try {
		const mod = (await import('exifr')) as unknown as {
			gps?: (input: File) => Promise<{ latitude?: number; longitude?: number } | undefined>;
			default?: { gps?: (input: File) => Promise<{ latitude?: number; longitude?: number } | undefined> };
		};
		const gps = mod.gps ?? mod.default?.gps;
		if (!gps) return null;
		const result = await gps(file);
		if (
			result &&
			typeof result.latitude === 'number' &&
			typeof result.longitude === 'number' &&
			Number.isFinite(result.latitude) &&
			Number.isFinite(result.longitude)
		) {
			return { lat: result.latitude, lon: result.longitude };
		}
	} catch {
		// No EXIF / no GPS tags / unsupported file — the device location fallback covers it.
	}
	return null;
}

type ExifrParse = (input: File) => Promise<Record<string, unknown> | undefined>;

function plausibleDate(value: unknown): number | null {
	if (value instanceof Date) {
		const ms = value.getTime();
		return Number.isFinite(ms) ? ms : null;
	}
	if (typeof value === 'string' || typeof value === 'number') {
		const ms = new Date(value).getTime();
		return Number.isFinite(ms) ? ms : null;
	}
	return null;
}

/**
 * Read the image's own metadata: GPS coordinates + capture date (EXIF blocks). Returns nulls for
 * whatever the file does not carry (or when it isn't a supported image).
 */
export async function readExifMeta(file: File): Promise<ExifMeta> {
	try {
		const mod = (await import('exifr')) as unknown as {
			parse?: ExifrParse;
			default?: { parse?: ExifrParse };
		};
		const parse = mod.parse ?? mod.default?.parse;
		if (!parse) return { gps: null, takenAt: null };
		const data = await parse(file);
		if (!data) return { gps: null, takenAt: null };
		const lat = data.latitude;
		const lon = data.longitude;
		const gps =
			typeof lat === 'number' &&
			typeof lon === 'number' &&
			Number.isFinite(lat) &&
			Number.isFinite(lon) &&
			Math.abs(lat) <= 90 &&
			Math.abs(lon) <= 180
				? { lat, lon }
				: null;
		const takenAt =
			plausibleDate(data.DateTimeOriginal) ??
			plausibleDate(data.CreateDate) ??
			plausibleDate(data.DateTimeDigitized) ??
			plausibleDate(data.ModifyDate);
		return { gps, takenAt };
	} catch {
		return { gps: null, takenAt: null };
	}
}

/** Earliest file date we trust as a capture date (2000-01-01 UTC); anything older = unknown. */
const EARLIEST_FILE_DATE = Date.UTC(2000, 0, 1);

/**
 * Metadata for a trip photo, taken from the image itself: GPS tags + capture date. If the file
 * has no EXIF date, its own `lastModified` date is used; when that is missing too the date stays
 * unknown. The user's current time and current location are never used for trip photos.
 */
export async function readTripImageMeta(file: File): Promise<TripImageMeta> {
	const meta = await readExifMeta(file);
	let takenAt = meta.takenAt;
	if (takenAt === null && typeof file.lastModified === 'number' && file.lastModified >= EARLIEST_FILE_DATE) {
		takenAt = file.lastModified;
	}
	return { gps: meta.gps, takenAt };
}

// ---------------------------------------------------------------------------------------------
// Videos (Trips only — original bytes are uploaded, a poster frame is captured from the video)
// ---------------------------------------------------------------------------------------------

export interface VideoPoster {
	blob: Blob;
	width: number;
	height: number;
	durationSec: number | null;
}

const VIDEO_FILE_RE = /\.(mp4|m4v|mov|qt|webm)$/i;

/** True when a chosen file looks like a video (by MIME type or file extension). */
export function isVideoFile(file: File): boolean {
	return file.type.startsWith('video/') || VIDEO_FILE_RE.test(file.name);
}

/**
 * Capture a poster frame from a video in the browser (JPEG, long edge ≤ 1280 px). Seeks a little
 * into the clip so the poster isn't a black first frame. Throws when the browser cannot decode
 * the video (unsupported codec, corrupt file).
 */
export async function createVideoPoster(file: File): Promise<VideoPoster> {
	const url = URL.createObjectURL(file);
	const video = document.createElement('video');
	video.preload = 'auto';
	video.muted = true;
	video.playsInline = true;
	try {
		await new Promise<void>((resolve, reject) => {
			const timer = window.setTimeout(() => reject(new Error('video load timed out')), 15_000);
			video.onloadeddata = () => {
				window.clearTimeout(timer);
				resolve();
			};
			video.onerror = () => {
				window.clearTimeout(timer);
				reject(new Error('video decode failed'));
			};
			video.src = url;
			video.load();
		});
		const duration = Number.isFinite(video.duration) ? video.duration : 0;
		if (duration > 0.25) {
			const target = Math.min(1, Math.max(0.1, duration * 0.05), duration - 0.05);
			await new Promise<void>((resolve) => {
				const timer = window.setTimeout(() => resolve(), 2500);
				video.onseeked = () => {
					window.clearTimeout(timer);
					resolve();
				};
				try {
					video.currentTime = target;
				} catch {
					window.clearTimeout(timer);
					resolve();
				}
			});
		}
		const w = video.videoWidth;
		const h = video.videoHeight;
		if (!w || !h) throw new Error('missing video dimensions');
		const maxEdge = 1280;
		const scale = Math.min(1, maxEdge / Math.max(w, h));
		const cw = Math.max(1, Math.round(w * scale));
		const ch = Math.max(1, Math.round(h * scale));
		const canvas = document.createElement('canvas');
		canvas.width = cw;
		canvas.height = ch;
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('canvas unavailable');
		ctx.fillStyle = '#000000';
		ctx.fillRect(0, 0, cw, ch);
		ctx.drawImage(video, 0, 0, cw, ch);
		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
		if (!blob) throw new Error('encode failed');
		return { blob, width: cw, height: ch, durationSec: duration > 0 ? duration : null };
	} finally {
		video.removeAttribute('src');
		try {
			video.load();
		} catch {
			// ignore
		}
		URL.revokeObjectURL(url);
	}
}

/**
 * Read the recording time stored in an MP4 / QuickTime file (`moov/mvhd` creation time) by
 * stepping over its top-level boxes with `File.slice` reads (the `moov` box can sit at the end
 * of the file). Returns ms since the Unix epoch, or null for WebM / missing / implausible values.
 */
export async function readVideoCreationDate(file: File): Promise<number | null> {
	const fileSize = file.size;
	const maxMoovBytes = 16 * 1024 * 1024;
	const readBytes = async (start: number, end: number): Promise<Uint8Array> =>
		new Uint8Array(await file.slice(start, Math.min(end, fileSize)).arrayBuffer());
	let offset = 0;
	for (let guard = 0; guard < 512 && offset + 8 <= fileSize; guard += 1) {
		const head = await readBytes(offset, offset + 16);
		if (head.length < 8) return null;
		const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
		const size32 = dv.getUint32(0);
		const type = String.fromCharCode(head[4], head[5], head[6], head[7]);
		let header = 8;
		let size: number;
		if (size32 === 1) {
			if (head.length < 16) return null;
			size = Number(dv.getBigUint64(8));
			header = 16;
		} else if (size32 === 0) {
			size = fileSize - offset;
		} else {
			size = size32;
		}
		if (!Number.isFinite(size) || size < header) return null;
		if (type === 'moov') {
			const payloadSize = Math.min(size - header, maxMoovBytes);
			const payload = await readBytes(offset + header, offset + header + payloadSize);
			return parseMp4CreationTime(payload);
		}
		if (type === 'ftyp') {
			// Only ISO BMFF (MP4 / MOV) carries `mvhd`; WebM and others end up with null.
		}
		offset += size;
	}
	return null;
}

/**
 * Metadata for a trip video: recording time from the MP4/QuickTime `mvhd` header (else the file's
 * own `lastModified` date if plausible; otherwise unknown) and no location — browsers cannot read
 * video GPS tags, so videos stay off the map and are counted in "N images with no geo-tag".
 */
export async function readTripVideoMeta(file: File): Promise<TripImageMeta> {
	let takenAt: number | null = null;
	try {
		takenAt = await readVideoCreationDate(file);
	} catch {
		takenAt = null;
	}
	if (takenAt === null && typeof file.lastModified === 'number' && file.lastModified >= EARLIEST_FILE_DATE) {
		takenAt = file.lastModified;
	}
	return { gps: null, takenAt };
}

/** Downscale a chosen photo to a JPEG (long edge <= maxEdge). The canvas strips all metadata. */
export async function downscaleImage(
	file: File,
	opts: { maxEdge?: number; maxBytes?: number } = {}
): Promise<Blob> {
	const maxEdge = opts.maxEdge ?? DEFAULT_MAX_EDGE;
	let width = 0;
	let height = 0;
	let source: CanvasImageSource | null = null;
	let bitmap: ImageBitmap | null = null;
	try {
		bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
		width = bitmap.width;
		height = bitmap.height;
		source = bitmap;
	} catch {
		const objectUrl = URL.createObjectURL(file);
		try {
			const img = await loadImageElement(objectUrl);
			width = img.naturalWidth;
			height = img.naturalHeight;
			source = img;
		} finally {
			URL.revokeObjectURL(objectUrl);
		}
	}
	if (!source || !width || !height) throw new Error('empty image');
	const scale = Math.min(1, maxEdge / Math.max(width, height));
	const w = Math.max(1, Math.round(width * scale));
	const h = Math.max(1, Math.round(height * scale));
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('canvas unavailable');
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(0, 0, w, h);
	ctx.drawImage(source, 0, 0, w, h);
	bitmap?.close?.();
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
	if (!blob) throw new Error('encode failed');
	if (opts.maxBytes && blob.size > opts.maxBytes) throw new Error('too large');
	return blob;
}

/** Ask the browser for the current position (null if unavailable, denied, errored or timed out). */
export async function currentDeviceLocation(): Promise<PhotoLocation | null> {
	if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return null;
	return new Promise((resolve) => {
		navigator.geolocation.getCurrentPosition(
			(position) =>
				resolve({
					lat: position.coords.latitude,
					lon: position.coords.longitude,
					accuracyM: position.coords.accuracy ?? null,
					source: 'device'
				}),
			() => resolve(null),
			{ enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 }
		);
	});
}
