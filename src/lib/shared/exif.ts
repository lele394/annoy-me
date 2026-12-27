// Pure JPEG EXIF segment helpers (no Node/browser APIs — shared by the browser upload prep and
// the server media pipeline).
//
// EXIF lives in a JPEG APP1 segment (`FF E1 <len> "Exif\0\0" <TIFF header + IFDs>`). The stored
// picture keeps its EXIF (camera, dates, GPS tags). For duplicate detection the server hashes the
// JPEG with these segments stripped, so the same pixels uploaded with different metadata still
// deduplicate.

export interface JpegExifSegment {
	/** Byte offset of the `FF E1` marker in the JPEG. */
	start: number;
	/** One past the end of the segment. */
	end: number;
	/** The complete APP1 segment (`FF E1`, 2-byte length, `Exif\0\0`, TIFF data). */
	segment: Uint8Array;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
	let total = 0;
	for (const part of parts) total += part.length;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
	if (offset < 0 || offset + text.length > bytes.length) return false;
	for (let i = 0; i < text.length; i += 1) {
		if (bytes[offset + i] !== text.charCodeAt(i)) return false;
	}
	return true;
}

function isExifApp1(bytes: Uint8Array, markerPos: number, segLen: number): boolean {
	// markerPos points at FF, markerPos+1 is E1, length at +2/+3, payload at +4.
	return segLen >= 8 && asciiAt(bytes, markerPos + 4, 'Exif\0\0');
}

/** True when the bytes start with a JPEG SOI marker. */
export function isJpegBytes(bytes: Uint8Array): boolean {
	return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

/** Find the first APP1 Exif segment of a JPEG (null when there is none). */
export function findJpegExifSegment(bytes: Uint8Array): JpegExifSegment | null {
	if (!isJpegBytes(bytes)) return null;
	const len = bytes.length;
	let i = 2;
	while (i + 1 < len) {
		if (bytes[i] !== 0xff) return null;
		let j = i + 1;
		while (j < len && bytes[j] === 0xff) j += 1;
		if (j >= len) return null;
		const marker = bytes[j];
		if (marker === 0xda || marker === 0xd9) return null;
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			i = j + 1;
			continue;
		}
		if (j + 2 >= len) return null;
		const segLen = (bytes[j + 1] << 8) | bytes[j + 2];
		const end = j + 1 + segLen;
		if (segLen < 2 || end > len) return null;
		if (marker === 0xe1 && isExifApp1(bytes, i, segLen)) {
			// Copy (not subarray/Buffer.slice) so callers can patch it without touching the source.
			return { start: i, end, segment: Uint8Array.from(bytes.subarray(i, end)) };
		}
		i = end;
	}
	return null;
}

/**
 * Return a copy of a JPEG with every APP1 Exif segment removed (other segments and the scan data
 * are untouched). Used to hash the canonical, metadata-free JPEG for duplicate detection.
 */
export function stripJpegExifSegments(bytes: Uint8Array): Uint8Array {
	if (!isJpegBytes(bytes)) return bytes;
	const len = bytes.length;
	const parts: Uint8Array[] = [bytes.subarray(0, 2)];
	let removed = false;
	let i = 2;
	while (i + 1 < len) {
		if (bytes[i] !== 0xff) {
			parts.push(bytes.subarray(i));
			i = len;
			break;
		}
		let j = i + 1;
		while (j < len && bytes[j] === 0xff) j += 1;
		if (j >= len) {
			parts.push(bytes.subarray(i));
			i = len;
			break;
		}
		const marker = bytes[j];
		if (marker === 0xda || marker === 0xd9) {
			// Start of scan (or EOI): the rest is entropy-coded data.
			parts.push(bytes.subarray(i));
			i = len;
			break;
		}
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			parts.push(bytes.subarray(i, j + 1));
			i = j + 1;
			continue;
		}
		if (j + 2 >= len) {
			parts.push(bytes.subarray(i));
			i = len;
			break;
		}
		const segLen = (bytes[j + 1] << 8) | bytes[j + 2];
		const end = j + 1 + segLen;
		if (segLen < 2 || end > len) {
			parts.push(bytes.subarray(i));
			i = len;
			break;
		}
		if (marker === 0xe1 && isExifApp1(bytes, i, segLen)) {
			removed = true;
		} else {
			parts.push(bytes.subarray(i, end));
		}
		i = end;
	}
	if (!removed) return bytes;
	return concatBytes(parts);
}

/**
 * Patch an APP1 Exif segment in place (on a copy) so it matches an upright, resized image:
 * Orientation (0x0112) becomes 1 so viewers never rotate the already-rotated pixels again, and
 * ImageWidth/ImageLength + ExifImageWidth/ExifImageHeight become the new dimensions. All other
 * EXIF tags (GPS, capture dates, camera make/model, lens, MakerNotes…) are left untouched.
 */
export function patchExifOrientationAndSize(
	segment: Uint8Array,
	width: number,
	height: number
): Uint8Array {
	const out = Uint8Array.from(segment);
	if (out.length < 18) return out;
	if (!(out[0] === 0xff && out[1] === 0xe1) || !asciiAt(out, 4, 'Exif\0\0')) return out;
	const tiff = 10; // after FF E1, length (2), "Exif\0\0" (6)
	const little = out[tiff] === 0x49 && out[tiff + 1] === 0x49;
	const big = out[tiff] === 0x4d && out[tiff + 1] === 0x4d;
	if (!little && !big) return out;
	const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
	try {
		if (dv.getUint16(tiff + 2, little) !== 42) return out;
		const seen = new Set<number>();
		const walk = (ifdOffset: number, depth: number): void => {
			if (depth > 3 || ifdOffset < 8) return;
			let off = tiff + ifdOffset;
			if (off + 2 > out.length) return;
			const count = dv.getUint16(off, little);
			if (count > 1000) return;
			off += 2;
			for (let k = 0; k < count; k += 1) {
				const entry = off + k * 12;
				if (entry + 12 > out.length) return;
				const tag = dv.getUint16(entry, little);
				const type = dv.getUint16(entry + 2, little);
				const n = dv.getUint32(entry + 4, little);
				if (n !== 1) continue;
				if (tag === 0x0112) {
					// Orientation (SHORT)
					if (type === 3) dv.setUint16(entry + 8, 1, little);
				} else if (tag === 0x8769 && type === 4) {
					// Exif IFD pointer (LONG, offset from the TIFF header)
					const ptr = dv.getUint32(entry + 8, little);
					if (ptr > 0 && !seen.has(ptr)) {
						seen.add(ptr);
						walk(ptr, depth + 1);
					}
				} else if (
					tag === 0x0100 || // ImageWidth
					tag === 0x0101 || // ImageLength
					tag === 0xa002 || // PixelXDimension
					tag === 0xa003 // PixelYDimension
				) {
					const value = tag === 0x0100 || tag === 0xa002 ? width : height;
					if (type === 3 && value >= 0 && value <= 0xffff) dv.setUint16(entry + 8, value, little);
					else if (type === 4 && value >= 0) dv.setUint32(entry + 8, value, little);
				}
			}
		};
		walk(dv.getUint32(tiff + 4, little), 0);
	} catch {
		// Malformed EXIF — leave the segment as it is.
	}
	return out;
}

/**
 * Wrap an EXIF body (starting with `Exif\0\0`, e.g. the output of `piexif.dump`) in a JPEG APP1
 * segment (`FF E1`, 2-byte big-endian length, body). Returns null when it cannot fit one segment.
 */
export function buildApp1ExifSegment(exifBody: Uint8Array): Uint8Array | null {
	if (exifBody.length === 0) return null;
	const body = asciiAt(exifBody, 0, 'Exif\0\0')
		? exifBody
		: concatBytes([Uint8Array.from([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]), exifBody]);
	const len = 2 + body.length;
	if (len > 0xffff) return null;
	const header = Uint8Array.from([0xff, 0xe1, (len >> 8) & 0xff, len & 0xff]);
	return concatBytes([header, body]);
}

/**
 * Put an APP1 Exif segment into a JPEG right after SOI (replacing any existing Exif segment), so
 * a canvas-encoded image can carry the original file's EXIF again.
 */
export function insertJpegExifSegment(jpeg: Uint8Array, segment: Uint8Array): Uint8Array {
	if (!isJpegBytes(jpeg) || segment.length < 4) return jpeg;
	const base = stripJpegExifSegments(jpeg);
	return concatBytes([base.subarray(0, 2), segment, base.subarray(2)]);
}
