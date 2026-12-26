// Client-side photo helpers shared by the composer (pictures) and Trips (trip photos):
// EXIF GPS reading, canvas downscale (strips metadata), and the device-location fallback.

import type { PhotoLocation } from '#lib/shared/types.ts';

export interface ExifGps {
	lat: number;
	lon: number;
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
