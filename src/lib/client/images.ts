// Client-side photo helpers shared by the composer (pictures) and Trips (trip photos):
// EXIF GPS + capture-date reading, canvas downscale, EXIF re-attachment (the original metadata is
// carried into the JPEG we upload so the server can keep it), and the device-location fallback.
// Trips use only the image's own metadata (GPS tags + date), never the device.

import type { PhotoLocation } from '#lib/shared/types.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import {
	buildApp1ExifSegment,
	findJpegExifSegment,
	insertJpegExifSegment,
	patchExifOrientationAndSize
} from '#lib/shared/exif.ts';
import { fitCompactPhoto } from '#lib/shared/photo-compress.ts';
import { parseMp4CreationTime } from '#lib/shared/video-meta.ts';

export interface ExifGps {
	lat: number;
	lon: number;
}

/** Metadata read from the image file itself, on the phone (before any canvas/upload stripping). */
export interface ExifMeta {
	gps: ExifGps | null;
	/** Capture time in ms (EXIF DateTimeOriginal → CreateDate → DateTimeDigitized → ModifyDate), or null. */
	takenAt: number | null;
	/** True when the file had any readable EXIF block (even if it carried no GPS or date). */
	hasExif: boolean;
}

/** What a trip photo keeps from its file: GPS tags + capture date (never the device's). */
export interface TripImageMeta {
	gps: ExifGps | null;
	takenAt: number | null;
	/** Where `takenAt` came from: the EXIF date, the file's own date, or nowhere. */
	takenAtSource: 'exif' | 'file' | null;
	/** True when the file had any readable EXIF block. */
	hasExif: boolean;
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

type ExifrInput = File | Uint8Array;
type ExifrParse = (input: ExifrInput) => Promise<Record<string, unknown> | undefined>;
type ExifrGps = (input: ExifrInput) => Promise<{ latitude?: number; longitude?: number } | undefined>;

interface ParsedExifMeta extends ExifMeta {
	make: string | null;
	model: string | null;
}

const EMPTY_EXIF: ParsedExifMeta = { gps: null, takenAt: null, hasExif: false, make: null, model: null };

function normalizeGps(lat: unknown, lon: unknown): ExifGps | null {
	if (
		typeof lat === 'number' &&
		typeof lon === 'number' &&
		Number.isFinite(lat) &&
		Number.isFinite(lon) &&
		Math.abs(lat) <= 90 &&
		Math.abs(lon) <= 180
	) {
		return { lat, lon };
	}
	return null;
}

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
 * Read the only metadata the app needs from the original file **on the phone**, before any canvas
 * re-encode or upload: GPS coordinates + capture date-time (+ whether there was any EXIF at all).
 *
 * exifr reads JPEG, HEIC/HEIF (how iPhones store photos) and PNG/WebP. iOS may hand the picker a
 * file whose GPS tags were already removed by the system — then `gps` is null and the UI says so.
 * Some Safari/Blob reads fail on the first pass, so a full-buffer retry and the dedicated `gps()`
 * parser are used as fallbacks.
 */
async function readParsedExif(file: File): Promise<ParsedExifMeta> {
	try {
		const mod = (await import('exifr')) as unknown as {
			parse?: ExifrParse;
			gps?: ExifrGps;
			default?: { parse?: ExifrParse; gps?: ExifrGps };
		};
		const parse = mod.parse ?? mod.default?.parse;
		const gpsFn = mod.gps ?? mod.default?.gps;
		if (!parse && !gpsFn) return EMPTY_EXIF;

		let bytes: Uint8Array | null = null;
		const readBytes = async (): Promise<Uint8Array | null> => {
			if (bytes) return bytes;
			try {
				bytes = new Uint8Array(await file.arrayBuffer());
				return bytes;
			} catch {
				return null;
			}
		};

		let data: Record<string, unknown> | undefined;
		if (parse) {
			try {
				data = await parse(file);
			} catch {
				data = undefined;
			}
			if (!data || Object.keys(data).length === 0) {
				const raw = await readBytes();
				if (raw) {
					try {
						data = await parse(raw);
					} catch {
						data = undefined;
					}
				}
			}
		}

		let gpsValue = normalizeGps(data?.latitude, data?.longitude);
		let hasExif = Boolean(data && Object.keys(data).length > 0);

		// Dedicated GPS fallback: works even when a full parse returned nothing or threw.
		if (!gpsValue && gpsFn) {
			const inputs: Array<() => Promise<ExifrInput | null>> = [async () => file, readBytes];
			for (const getInput of inputs) {
				const input = await getInput();
				if (!input) continue;
				try {
					const result = await gpsFn(input);
					const found = normalizeGps(result?.latitude, result?.longitude);
					if (found) {
						gpsValue = found;
						hasExif = true;
						break;
					}
				} catch {
					// Try the next input (raw bytes).
				}
			}
		}

		if (!data && !gpsValue) return EMPTY_EXIF;

		const takenAt =
			plausibleDate(data?.DateTimeOriginal) ??
			plausibleDate(data?.CreateDate) ??
			plausibleDate(data?.DateTimeDigitized) ??
			plausibleDate(data?.ModifyDate);
		const text = (value: unknown): string | null =>
			typeof value === 'string' && value.trim() ? value.trim() : null;
		return {
			gps: gpsValue,
			takenAt,
			hasExif,
			make: text(data?.Make),
			model: text(data?.Model)
		};
	} catch {
		return EMPTY_EXIF;
	}
}

/**
 * Read only what the app reports and uses from a chosen photo: geotag (GPS) + capture date-time,
 * extracted on the phone from the original file. Processed separately from the image bytes, so the
 * values can be sent to the server as JSON even if a platform strips metadata from uploads.
 */
export async function readPhotoMeta(file: File): Promise<ExifMeta> {
	const parsed = await readParsedExif(file);
	return { gps: parsed.gps, takenAt: parsed.takenAt, hasExif: parsed.hasExif };
}

/**
 * Read GPS tags from the original file (before the canvas downscale strips them).
 * Returns null when the photo has no usable GPS tags or isn't a supported image.
 */
export async function readExifGps(file: File): Promise<ExifGps | null> {
	return (await readParsedExif(file)).gps;
}

/**
 * Read the image's own metadata: GPS coordinates + capture date (EXIF blocks). Returns nulls for
 * whatever the file does not carry (or when it isn't a supported image).
 */
export async function readExifMeta(file: File): Promise<ExifMeta> {
	return readPhotoMeta(file);
}

/** Earliest file date we trust as a capture date (2000-01-01 UTC); anything older = unknown. */
const EARLIEST_FILE_DATE = Date.UTC(2000, 0, 1);

function tripTakenAt(takenAt: number | null, file: File): number | null {
	if (takenAt !== null) return takenAt;
	if (typeof file.lastModified === 'number' && file.lastModified >= EARLIEST_FILE_DATE) {
		return file.lastModified;
	}
	return null;
}

/**
 * Metadata for a trip photo, taken from the image itself: GPS tags + capture date. If the file
 * has no EXIF date, its own `lastModified` date is used; when that is missing too the date stays
 * unknown. The user's current time and current location are never used for trip photos.
 */
export async function readTripImageMeta(file: File): Promise<TripImageMeta> {
	const parsed = await readParsedExif(file);
	const takenAt = tripTakenAt(parsed.takenAt, file);
	return {
		gps: parsed.gps,
		takenAt,
		takenAtSource: takenAt === null ? null : parsed.takenAt !== null ? 'exif' : 'file',
		hasExif: parsed.hasExif
	};
}

// ---------------------------------------------------------------------------------------------
// Videos (Trips and Picture messages — compressed on the device by client/video-compress.ts, which
// reuses createVideoPoster here; poster frames are captured from the compressed result)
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
	return {
		gps: null,
		takenAt,
		takenAtSource: takenAt === null ? null : 'file',
		hasExif: false
	};
}

interface DownscaledJpeg {
	blob: Blob;
	width: number;
	height: number;
	sourceWidth: number;
	sourceHeight: number;
}

interface DecodedImageSource {
	source: CanvasImageSource;
	width: number;
	height: number;
	release: () => void;
}

/** Decode a chosen image file into a drawable source (EXIF orientation applied), with cleanup. */
async function decodeImageSource(file: File): Promise<DecodedImageSource> {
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
		// Fall through to the <img> decoder (e.g. older Safari without createImageBitmap options).
	}
	const objectUrl = URL.createObjectURL(file);
	try {
		const img = await loadImageElement(objectUrl);
		if (!img.naturalWidth || !img.naturalHeight) throw new Error('empty image');
		return {
			source: img,
			width: img.naturalWidth,
			height: img.naturalHeight,
			release: () => URL.revokeObjectURL(objectUrl)
		};
	} catch (err) {
		URL.revokeObjectURL(objectUrl);
		throw err;
	}
}

/** Downscale a chosen photo to an upright JPEG (long edge <= maxEdge); canvas strips metadata. */
async function downscaleToJpeg(
	file: File,
	opts: { maxEdge?: number; maxBytes?: number } = {}
): Promise<DownscaledJpeg> {
	const maxEdge = opts.maxEdge ?? DEFAULT_MAX_EDGE;
	const decoded = await decodeImageSource(file);
	try {
		const { source, width, height } = decoded;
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
		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
		if (!blob) throw new Error('encode failed');
		if (opts.maxBytes && blob.size > opts.maxBytes) throw new Error('too large');
		return { blob, width: w, height: h, sourceWidth: width, sourceHeight: height };
	} finally {
		decoded.release();
	}
}

/** Downscale a chosen photo to a JPEG (long edge <= maxEdge). The canvas itself strips metadata. */
export async function downscaleImage(
	file: File,
	opts: { maxEdge?: number; maxBytes?: number } = {}
): Promise<Blob> {
	return (await downscaleToJpeg(file, opts)).blob;
}

// ---------------------------------------------------------------------------------------------
// EXIF preservation: the uploaded JPEG must carry the original file's metadata again
// ---------------------------------------------------------------------------------------------

interface PiexifModule {
	ImageIFD: { Make: number; Model: number; Orientation: number; Software: number };
	ExifIFD: {
		DateTimeOriginal: number;
		DateTimeDigitized: number;
		DateTime: number;
		PixelXDimension: number;
		PixelYDimension: number;
	};
	GPSIFD: { GPSLatitudeRef: number; GPSLatitude: number; GPSLongitudeRef: number; GPSLongitude: number };
	dump(exif: Record<string, unknown>): string;
	load(jpegBinary: string): {
		'0th': Record<number, unknown>;
		Exif: Record<number, unknown>;
		GPS: Record<number, unknown>;
		[key: string]: unknown;
	};
}

async function loadPiexif(): Promise<PiexifModule> {
	const mod = (await import('piexifjs')) as unknown as PiexifModule & { default?: PiexifModule };
	return mod.default ?? mod;
}

/** Bytes → binary string (chunked, safe for multi-MB JPEGs) as piexifjs expects. */
function bytesToBinaryString(bytes: Uint8Array): string {
	let out = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
	}
	return out;
}

function pad2(value: number): string {
	return String(value).padStart(2, '0');
}

/** EXIF date format ("YYYY:MM:DD HH:MM:SS") in local time, matching how camera clocks store it. */
function formatExifDate(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}:${pad2(d.getMonth() + 1)}:${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
		d.getMinutes()
	)}:${pad2(d.getSeconds())}`;
}

/** Decimal degrees → EXIF DMS rationals (degrees, minutes, seconds × 100). */
function dmsRationals(value: number): Array<[number, number]> {
	const abs = Math.abs(value);
	let deg = Math.floor(abs);
	const minFloat = (abs - deg) * 60;
	let min = Math.floor(minFloat);
	let sec = Math.round((minFloat - min) * 60 * 100);
	if (sec >= 6000) {
		sec = 0;
		min += 1;
	}
	if (min >= 60) {
		min = 0;
		deg += 1;
	}
	return [
		[deg, 1],
		[min, 1],
		[sec, 100]
	];
}

function binaryStringToBytes(text: string): Uint8Array {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
	return out;
}

/**
 * Build a fresh EXIF APP1 segment from parsed metadata (for HEIC/PNG/WebP originals that have no
 * JPEG APP1 segment to copy): GPS latitude/longitude, capture dates, camera make/model,
 * Orientation 1 and the canvas dimensions.
 */
async function buildExifSegmentFromMeta(
	parsed: ParsedExifMeta,
	width: number,
	height: number,
	includeGps: boolean
): Promise<Uint8Array | null> {
	if ((!includeGps || !parsed.gps) && parsed.takenAt === null && !parsed.make && !parsed.model) return null;
	try {
		const piexif = await loadPiexif();
		const ifd0: Record<number, unknown> = { [piexif.ImageIFD.Orientation]: 1 };
		if (parsed.make) ifd0[piexif.ImageIFD.Make] = parsed.make.slice(0, 60);
		if (parsed.model) ifd0[piexif.ImageIFD.Model] = parsed.model.slice(0, 60);
		ifd0[piexif.ImageIFD.Software] = 'Annoy Me';
		const exifIfd: Record<number, unknown> = {
			[piexif.ExifIFD.PixelXDimension]: width,
			[piexif.ExifIFD.PixelYDimension]: height
		};
		if (parsed.takenAt !== null) {
			const stamp = formatExifDate(parsed.takenAt);
			exifIfd[piexif.ExifIFD.DateTimeOriginal] = stamp;
			exifIfd[piexif.ExifIFD.DateTimeDigitized] = stamp;
			exifIfd[piexif.ExifIFD.DateTime] = stamp;
		}
		const gps: Record<number, unknown> = {};
		if (includeGps && parsed.gps) {
			gps[piexif.GPSIFD.GPSLatitudeRef] = parsed.gps.lat >= 0 ? 'N' : 'S';
			gps[piexif.GPSIFD.GPSLatitude] = dmsRationals(parsed.gps.lat);
			gps[piexif.GPSIFD.GPSLongitudeRef] = parsed.gps.lon >= 0 ? 'E' : 'W';
			gps[piexif.GPSIFD.GPSLongitude] = dmsRationals(parsed.gps.lon);
		}
		const dumped = piexif.dump({ '0th': ifd0, Exif: exifIfd, GPS: gps, '1st': {}, thumbnail: null });
		if (typeof dumped !== 'string' || dumped.length === 0) return null;
		return buildApp1ExifSegment(binaryStringToBytes(dumped));
	} catch {
		return null;
	}
}

/**
 * Rebuild a JPEG original's EXIF through piexifjs with the GPS IFD removed (used when the user
 * turns the location switch OFF so the photo's other EXIF stays but its coordinates do not).
 */
async function rebuildExifWithoutGps(
	originalBytes: Uint8Array,
	width: number,
	height: number
): Promise<Uint8Array | null> {
	try {
		const piexif = await loadPiexif();
		const obj = piexif.load(bytesToBinaryString(originalBytes));
		obj.GPS = {};
		if (obj['0th']) obj['0th'][piexif.ImageIFD.Orientation] = 1;
		if (obj.Exif) {
			obj.Exif[piexif.ExifIFD.PixelXDimension] = width;
			obj.Exif[piexif.ExifIFD.PixelYDimension] = height;
		}
		const dumped = piexif.dump(obj);
		if (typeof dumped !== 'string' || dumped.length === 0) return null;
		return buildApp1ExifSegment(binaryStringToBytes(dumped));
	} catch {
		return null;
	}
}

function blobFromBytes(bytes: Uint8Array, type = 'image/jpeg'): Blob {
	// Copy into a fresh ArrayBuffer so the Blob owns plain bytes (also satisfies strict DOM typings).
	const copy = new Uint8Array(bytes.length);
	copy.set(bytes);
	return new Blob([copy.buffer], { type });
}

/**
 * Put the original file's EXIF back into the canvas-encoded JPEG:
 *  - JPEG originals with an APP1 Exif segment: copy the whole segment (all tags incl. MakerNotes),
 *    patching Orientation to 1 and the pixel dimensions to the resized canvas size;
 *  - HEIC/PNG/WebP originals (or JPEGs without EXIF): synthesize EXIF (GPS, capture dates,
 *    camera make/model) from the parsed metadata.
 * If anything fails, the plain canvas JPEG is returned.
 */
async function attachExifToJpeg(
	blob: Blob,
	width: number,
	height: number,
	original: File,
	parsed: ParsedExifMeta,
	includeGps: boolean
): Promise<Blob> {
	try {
		const canvasBytes = new Uint8Array(await blob.arrayBuffer());
		const head = new Uint8Array(await original.slice(0, 12).arrayBuffer());
		if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
			const originalBytes = new Uint8Array(await original.arrayBuffer());
			const found = findJpegExifSegment(originalBytes);
			if (found) {
				if (includeGps) {
					const patched = patchExifOrientationAndSize(found.segment, width, height);
					return blobFromBytes(insertJpegExifSegment(canvasBytes, patched));
				}
				// Location switch OFF: keep the other EXIF tags but drop the GPS IFD.
				const noGps = await rebuildExifWithoutGps(originalBytes, width, height);
				return noGps
					? blobFromBytes(insertJpegExifSegment(canvasBytes, noGps))
					: blobFromBytes(canvasBytes);
			}
		}
		const segment = await buildExifSegmentFromMeta(parsed, width, height, includeGps);
		if (segment) return blobFromBytes(insertJpegExifSegment(canvasBytes, segment));
	} catch {
		// Keep the plain canvas JPEG.
	}
	return blob;
}

export interface PreparedImage {
	/** Upright JPEG carrying the original file's EXIF again (≤ maxEdge, or compact 1080p/512 KB). */
	blob: Blob;
	/** Pixel dimensions of `blob` (upright). */
	width: number;
	height: number;
	/** Pixel dimensions of the original file before resizing (upright). */
	sourceWidth: number;
	sourceHeight: number;
	/**
	 * Phone-extracted metadata (GPS + capture date, read from the original file before the canvas
	 * re-encode) — sent to the server separately from the uploaded image bytes.
	 */
	meta: ExifMeta;
}

export interface PrepareImageOptions {
	maxEdge?: number;
	maxBytes?: number;
	/**
	 * Whether the uploaded file's EXIF keeps the GPS tags (default true). When false (the
	 * location switch is OFF), the GPS IFD is removed from the EXIF while the other tags stay.
	 */
	keepLocation?: boolean;
}

/**
 * Prepare a chosen picture for upload: read its EXIF (GPS + capture date) from the original file,
 * downscale/convert to JPEG, and re-attach the EXIF to that JPEG so the server stores and serves
 * it with its metadata. Resolves only when both the blob and its metadata are ready (no race with
 * the Send button).
 */
export async function prepareImage(
	file: File,
	opts: PrepareImageOptions = {}
): Promise<PreparedImage> {
	const parsed = await readParsedExif(file);
	const downscaled = await downscaleToJpeg(file, opts);
	const blob = await attachExifToJpeg(
		downscaled.blob,
		downscaled.width,
		downscaled.height,
		file,
		parsed,
		opts.keepLocation !== false
	);
	return {
		blob,
		width: downscaled.width,
		height: downscaled.height,
		sourceWidth: downscaled.sourceWidth,
		sourceHeight: downscaled.sourceHeight,
		meta: { gps: parsed.gps, takenAt: parsed.takenAt, hasExif: parsed.hasExif }
	};
}

// ---------------------------------------------------------------------------------------------
// Compact Send photos (on-device compression: 1080p class, ≤ 512 KB)
// ---------------------------------------------------------------------------------------------

/** JPEG quality steps tried at each size before shrinking the pixel box a little more. */
const COMPACT_JPEG_QUALITIES = [0.82, 0.74, 0.66, 0.58, 0.5, 0.44] as const;
const COMPACT_SHRINK = 0.82;
/** Never shrink the long edge below this; the lowest-quality step is already tiny by then. */
const COMPACT_MIN_LONG_EDGE = 480;

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob(
			(blob) => (blob ? resolve(blob) : reject(new Error('encode failed'))),
			'image/jpeg',
			quality
		);
	});
}

interface CompactJpeg {
	blob: Blob;
	width: number;
	height: number;
}

/**
 * Encode the decoded photo as a JPEG inside the compact 1080p box, starting at high quality and
 * stepping down until it fits `maxBytes`; if even the lowest quality step is too big (very
 * detailed/noisy photos), shrink the pixel box and try the ladder again.
 */
async function encodeCompactJpeg(decoded: DecodedImageSource, maxBytes: number): Promise<CompactJpeg> {
	const fitted = fitCompactPhoto(decoded.width, decoded.height);
	let width = fitted.width;
	let height = fitted.height;
	let best: CompactJpeg | null = null;
	for (let pass = 0; pass < 5; pass += 1) {
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('canvas unavailable');
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, width, height);
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(decoded.source, 0, 0, width, height);
		for (const quality of COMPACT_JPEG_QUALITIES) {
			const blob = await canvasToJpegBlob(canvas, quality);
			best = { blob, width, height };
			if (blob.size <= maxBytes) return best;
		}
		const nextWidth = Math.round(width * COMPACT_SHRINK);
		const nextHeight = Math.round(height * COMPACT_SHRINK);
		if (Math.max(nextWidth, nextHeight) < COMPACT_MIN_LONG_EDGE) break;
		width = nextWidth;
		height = nextHeight;
	}
	if (!best) throw new Error('encode failed');
	return best;
}

export interface CompactImageOptions {
	/** Whether the uploaded file's EXIF keeps the GPS tags (default true), like `prepareImage`. */
	keepLocation?: boolean;
	/** Override the byte budget (defaults to LIMITS.sendPhotoMaxBytes = 512 KB). */
	maxBytes?: number;
}

/**
 * Prepare a Send → Picture photo in compact mode, entirely on the device: fit the 1080p box
 * (shortest side ≤ 1080 px, longest side ≤ 1920 px) and encode the JPEG at the highest quality
 * step that stays within the byte budget (default 512 KB), then put the original EXIF back (if
 * the EXIF block alone would push it over budget the photo is sent metadata-free — GPS and the
 * capture date were already read from the original and travel separately). Trips never call this:
 * they use `prepareImage`/`prepareTripImage` and keep the full-size 2560 px pipeline.
 */
export async function prepareCompactImage(
	file: File,
	opts: CompactImageOptions = {}
): Promise<PreparedImage> {
	const maxBytes = opts.maxBytes ?? LIMITS.sendPhotoMaxBytes;
	const parsed = await readParsedExif(file);
	const decoded = await decodeImageSource(file);
	try {
		let encoded = await encodeCompactJpeg(decoded, maxBytes);
		let blob = await attachExifToJpeg(
			encoded.blob,
			encoded.width,
			encoded.height,
			file,
			parsed,
			opts.keepLocation !== false
		);
		// A big EXIF block can push the file over budget: re-encode with room reserved for it.
		for (let attempt = 0; attempt < 2 && blob.size > maxBytes; attempt += 1) {
			const exifBytes = Math.max(0, blob.size - encoded.blob.size);
			const nextBudget = maxBytes - exifBytes - 1024;
			if (nextBudget < 48 * 1024) break;
			encoded = await encodeCompactJpeg(decoded, nextBudget);
			blob = await attachExifToJpeg(
				encoded.blob,
				encoded.width,
				encoded.height,
				file,
				parsed,
				opts.keepLocation !== false
			);
		}
		// Last resort for very large EXIF blocks: the metadata-free compact JPEG honours the limit.
		if (blob.size > maxBytes) blob = encoded.blob;
		return {
			blob,
			width: encoded.width,
			height: encoded.height,
			sourceWidth: decoded.width,
			sourceHeight: decoded.height,
			meta: { gps: parsed.gps, takenAt: parsed.takenAt, hasExif: parsed.hasExif }
		};
	} finally {
		decoded.release();
	}
}

/**
 * Trip photos: same as `prepareImage`, plus the file-date fallback for `takenAt`. With
 * `compact: true` the photo goes through the compact 1080p/≤ maxBytes pipeline instead — only
 * used as an emergency "Increase compression" pass when the server's upload limit is too small
 * for the normal trip photo.
 */
export async function prepareTripImage(
	file: File,
	opts: PrepareImageOptions & { compact?: boolean } = {}
): Promise<{ blob: Blob; meta: TripImageMeta; width: number; height: number }> {
	const prepared = opts.compact
		? await prepareCompactImage(file, { keepLocation: opts.keepLocation, maxBytes: opts.maxBytes })
		: await prepareImage(file, opts);
	const takenAt = tripTakenAt(prepared.meta.takenAt, file);
	return {
		blob: prepared.blob,
		width: prepared.width,
		height: prepared.height,
		meta: {
			gps: prepared.meta.gps,
			takenAt,
			takenAtSource: takenAt === null ? null : prepared.meta.takenAt !== null ? 'exif' : 'file',
			hasExif: prepared.meta.hasExif
		}
	};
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
