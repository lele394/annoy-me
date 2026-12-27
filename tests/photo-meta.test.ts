import { createRequire } from 'node:module';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { readExifGps, readPhotoMeta, readTripImageMeta } from '../src/lib/client/images.ts';

const piexif = createRequire(import.meta.url)('piexifjs') as {
	ImageIFD: Record<string, number>;
	ExifIFD: Record<string, number>;
	GPSIFD: Record<string, number>;
	dump(exif: Record<string, unknown>): string;
	insert(exif: string, jpeg: string): string;
};

async function baseJpeg(): Promise<Buffer> {
	return sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 120, g: 160, b: 90 } } })
		.jpeg({ quality: 85 })
		.toBuffer();
}

function withExif(base: Buffer): Buffer {
	const dict = {
		'0th': { [piexif.ImageIFD.Make]: 'Apple', [piexif.ImageIFD.Model]: 'iPhone' },
		Exif: {
			[piexif.ExifIFD.DateTimeOriginal]: '2026:07:10 09:30:00',
			[piexif.ExifIFD.DateTimeDigitized]: '2026:07:10 09:30:00'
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
	return Buffer.from(piexif.insert(piexif.dump(dict), base.toString('binary')), 'binary');
}

describe('phone-side photo metadata extraction', () => {
	it('reads geotag + date-time from a JPEG file before any upload processing', async () => {
		const bytes = withExif(await baseJpeg());
		const file = new File([bytes], 'IMG_0001.HEIC', { type: 'image/jpeg' });
		const meta = await readPhotoMeta(file);
		expect(meta.hasExif).toBe(true);
		expect(meta.gps).not.toBeNull();
		expect(meta.gps!.lat).toBeCloseTo(48.8567, 4);
		expect(meta.gps!.lon).toBeCloseTo(2.3517, 4);
		expect(meta.takenAt).not.toBeNull();
		// EXIF dates are local wall-clock time, like a camera clock.
		const d = new Date(meta.takenAt!);
		expect([d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]).toEqual([
			2026, 7, 10, 9, 30
		]);
		expect(await readExifGps(file)).toEqual(meta.gps);
	});

	it('reports no geotag / no date-time for a file without EXIF', async () => {
		const file = new File([await baseJpeg()], 'plain.jpg', { type: 'image/jpeg' });
		const meta = await readPhotoMeta(file);
		expect(meta.gps).toBeNull();
		expect(meta.takenAt).toBeNull();
		expect(meta.hasExif).toBe(false);
		expect(await readExifGps(file)).toBeNull();
	});

	it('trip metadata prefers the EXIF date, falls back to the file date, else unknown', async () => {
		const exifFile = new File([withExif(await baseJpeg())], 'exif.jpg', {
			type: 'image/jpeg',
			lastModified: Date.UTC(2020, 0, 2)
		});
		const fromExif = await readTripImageMeta(exifFile);
		expect(fromExif.gps?.lat).toBeCloseTo(48.8567, 4);
		expect(fromExif.takenAtSource).toBe('exif');
		expect(new Date(fromExif.takenAt!).getFullYear()).toBe(2026);

		const noExifBytes = await baseJpeg();
		const fileDate = Date.UTC(2026, 5, 15, 12, 0);
		const fromFile = await readTripImageMeta(
			new File([noExifBytes], 'no-exif.jpg', { type: 'image/jpeg', lastModified: fileDate })
		);
		expect(fromFile.gps).toBeNull();
		expect(fromFile.takenAt).toBe(fileDate);
		expect(fromFile.takenAtSource).toBe('file');

		const unknown = await readTripImageMeta(
			new File([noExifBytes], 'old.jpg', { type: 'image/jpeg', lastModified: 0 })
		);
		expect(unknown.takenAt).toBeNull();
		expect(unknown.takenAtSource).toBeNull();
	});
});
