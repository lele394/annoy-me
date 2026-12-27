import { createRequire } from 'node:module';
import * as exifr from 'exifr';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
	buildApp1ExifSegment,
	findJpegExifSegment,
	insertJpegExifSegment,
	isJpegBytes,
	patchExifOrientationAndSize,
	stripJpegExifSegments
} from '../src/lib/shared/exif.ts';

const piexif = createRequire(import.meta.url)('piexifjs') as {
	ImageIFD: Record<string, number>;
	ExifIFD: Record<string, number>;
	GPSIFD: Record<string, number>;
	dump(exif: Record<string, unknown>): string;
	insert(exif: string, jpeg: string): string;
};

async function plainJpeg(width = 400, height = 300): Promise<Buffer> {
	return sharp({ create: { width, height, channels: 3, background: { r: 90, g: 140, b: 210 } } })
		.jpeg({ quality: 90 })
		.toBuffer();
}

function exifDict(orientation = 6) {
	return {
		'0th': {
			[piexif.ImageIFD.Make]: 'TestCam',
			[piexif.ImageIFD.Model]: 'TestModel',
			[piexif.ImageIFD.Orientation]: orientation
		},
		Exif: {
			[piexif.ExifIFD.DateTimeOriginal]: '2026:07:10 09:30:00',
			[piexif.ExifIFD.DateTimeDigitized]: '2026:07:10 09:30:00',
			[piexif.ExifIFD.PixelXDimension]: 400,
			[piexif.ExifIFD.PixelYDimension]: 300
		},
		GPS: {
			[piexif.GPSIFD.GPSLatitudeRef]: 'N',
			[piexif.GPSIFD.GPSLatitude]: [
				[48, 1],
				[51, 1],
				[2412, 100]
			],
			[piexif.GPSIFD.GPSLongitudeRef]: 'E',
			[piexif.GPSIFD.GPSLongitude]: [
				[2, 1],
				[21, 1],
				[600, 100]
			]
		}
	};
}

function gpsJpeg(base: Buffer, orientation = 6): Buffer {
	return Buffer.from(piexif.insert(piexif.dump(exifDict(orientation)), base.toString('binary')), 'binary');
}

describe('JPEG EXIF segment helpers', () => {
	it('finds the APP1 Exif segment and strips it cleanly', async () => {
		const base = await plainJpeg();
		expect(isJpegBytes(base)).toBe(true);
		expect(findJpegExifSegment(base)).toBeNull();
		// Stripping a JPEG without EXIF returns the same bytes.
		expect(Buffer.from(stripJpegExifSegments(base)).equals(base)).toBe(true);

		const withExif = gpsJpeg(base);
		const found = findJpegExifSegment(withExif);
		expect(found).not.toBeNull();
		expect(found!.start).toBe(2); // right after SOI
		expect(Buffer.from(found!.segment.subarray(0, 2)).toString('hex')).toBe('ffe1');
		expect(Buffer.from(found!.segment.subarray(4, 10)).toString('latin1')).toBe('Exif\0\0');
		expect((await exifr.parse(withExif))?.latitude).toBeCloseTo(48.8567, 3);

		const stripped = stripJpegExifSegments(withExif);
		expect(stripped.length).toBeLessThan(withExif.length);
		expect(findJpegExifSegment(stripped)).toBeNull();
		// Still a valid JPEG with the same pixels/dimensions, and no metadata.
		const meta = await sharp(Buffer.from(stripped)).metadata();
		expect(meta.format).toBe('jpeg');
		expect(meta.width).toBe(400);
		expect(meta.height).toBe(300);
		expect(meta.exif).toBeUndefined();
		expect(await exifr.parse(Buffer.from(stripped))).toBeUndefined();
		// Non-JPEG data is returned untouched.
		const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } })
			.png()
			.toBuffer();
		expect(isJpegBytes(png)).toBe(false);
		expect(stripJpegExifSegments(png)).toBe(png);
		expect(findJpegExifSegment(png)).toBeNull();
	});

	it('patches Orientation to 1 and the pixel dimensions, keeping GPS/date/camera tags', async () => {
		const base = await plainJpeg(400, 300);
		const withExif = gpsJpeg(base, 6);
		const found = findJpegExifSegment(withExif)!;
		const patched = patchExifOrientationAndSize(found.segment, 300, 400);
		// The original segment is not mutated.
		expect(Buffer.from(found.segment).equals(Buffer.from(patched))).toBe(false);

		// Insert into a canvas-like JPEG of the rotated dimensions (upright 300×400).
		const canvas = await plainJpeg(300, 400);
		const out = insertJpegExifSegment(canvas, patched);
		const outMeta = await sharp(Buffer.from(out)).metadata();
		expect(outMeta.width).toBe(300);
		expect(outMeta.height).toBe(400);
		expect(outMeta.exif).toBeDefined();
		const parsed = (await exifr.parse(Buffer.from(out))) as Record<string, unknown> | undefined;
		expect(parsed?.Orientation).toBe('Horizontal (normal)');
		expect(parsed?.ExifImageWidth).toBe(300);
		expect(parsed?.ExifImageHeight).toBe(400);
		expect(parsed?.latitude).toBeCloseTo(48.8567, 3);
		expect(parsed?.longitude).toBeCloseTo(2.3517, 3);
		expect(parsed?.Make).toBe('TestCam');
		expect(parsed?.Model).toBe('TestModel');
		expect(parsed?.DateTimeOriginal).toBeInstanceOf(Date);
	});

	it('replaces any existing Exif segment when inserting (never duplicates APP1)', async () => {
		const canvas = await plainJpeg(300, 400);
		const withExif = gpsJpeg(await plainJpeg(400, 300), 1);
		const segment = findJpegExifSegment(withExif)!.segment;
		const once = insertJpegExifSegment(canvas, segment);
		const twice = insertJpegExifSegment(once, patchExifOrientationAndSize(segment, 300, 400));
		const exifMarkers = Buffer.from(twice)
			.toString('latin1')
			.split('Exif\u0000\u0000').length - 1;
		expect(exifMarkers).toBe(1);
		expect((await exifr.parse(Buffer.from(twice)))?.ExifImageWidth).toBe(300);
	});

	it('wraps a piexif body into an APP1 segment and rejects oversized or empty bodies', async () => {
		const body = Buffer.from(piexif.dump(exifDict(1)), 'binary');
		// piexif.dump already starts with "Exif\0\0"; both forms are accepted.
		const seg = buildApp1ExifSegment(new Uint8Array(body));
		expect(seg).not.toBeNull();
		expect(seg![0]).toBe(0xff);
		expect(seg![1]).toBe(0xe1);
		expect(Buffer.from(seg!.subarray(4, 10)).toString('latin1')).toBe('Exif\0\0');
		const rawBody = body.subarray(6); // TIFF data without the Exif header
		const segRaw = buildApp1ExifSegment(new Uint8Array(rawBody));
		expect(segRaw).not.toBeNull();
		expect(Buffer.from(segRaw!.subarray(4, 10)).toString('latin1')).toBe('Exif\0\0');
		const canvas = await plainJpeg(400, 300);
		const parsed = await exifr.parse(Buffer.from(insertJpegExifSegment(canvas, segRaw!)));
		expect(parsed?.latitude).toBeCloseTo(48.8567, 3);
		expect(buildApp1ExifSegment(new Uint8Array(0))).toBeNull();
		expect(buildApp1ExifSegment(new Uint8Array(70000))).toBeNull();
	});

	it('leaves malformed EXIF segments alone', () => {
		const short = Uint8Array.from([0xff, 0xe1, 0x00]);
		expect(Array.from(patchExifOrientationAndSize(short, 10, 10))).toEqual(Array.from(short));
		const bogus = Uint8Array.from([0xff, 0xe1, 0x00, 0x0e, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
		expect(Array.from(patchExifOrientationAndSize(bogus, 10, 10))).toEqual(Array.from(bogus));
	});
});
