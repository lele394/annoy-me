// Spicy picture preparation, done entirely on the device before encryption:
// decode the chosen image once, re-encode it to plain canvas JPEGs (this also strips all EXIF/GPS
// and any other metadata), producing a full-size picture (≤ 2000 px) and a small thumbnail
// (≤ 480 px). Both blobs are then encrypted with the content key; the server only receives
// ciphertext. No location, filename or original bytes ever leave the device in the clear.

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
		return { full: full.blob, thumb: thumb.blob, width: full.width, height: full.height };
	} finally {
		decoded.release();
	}
}
