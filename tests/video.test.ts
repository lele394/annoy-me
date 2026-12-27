import { describe, expect, it } from 'vitest';
import {
	isVideoMime,
	mediaCountLabel,
	mediaNoun,
	parseByteRange,
	videoExtension
} from '../src/lib/shared/media.ts';
import { MP4_EPOCH_OFFSET_SEC, parseMp4CreationTime } from '../src/lib/shared/video-meta.ts';
import { sniffVideo } from '../src/lib/server/services/media.ts';

function box(type: string, payload: Uint8Array): Uint8Array {
	const out = new Uint8Array(8 + payload.length);
	const dv = new DataView(out.buffer);
	dv.setUint32(0, out.length);
	for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
	out.set(payload, 8);
	return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function mvhd(version: 0 | 1, creationSeconds: number): Uint8Array {
	const payload = new Uint8Array(version === 1 ? 32 : 24);
	const dv = new DataView(payload.buffer);
	payload[0] = version;
	if (version === 1) dv.setBigUint64(4, BigInt(creationSeconds));
	else dv.setUint32(4, creationSeconds);
	return box('mvhd', payload);
}

function mp4Header(brand: string): Uint8Array {
	const out = new Uint8Array(24);
	const dv = new DataView(out.buffer);
	dv.setUint32(0, 24);
	out.set(Buffer.from('ftyp'), 4);
	out.set(Buffer.from(brand.padEnd(4, ' ').slice(0, 4), 'latin1'), 8);
	out.set(Buffer.from('isommp41'), 16);
	return out;
}

function webmHeader(docType = 'webm'): Uint8Array {
	return concat(
		Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f]),
		Buffer.from([0x42, 0x86, 0x81, 0x01]),
		Buffer.from([0x42, 0xf7, 0x81, 0x01]),
		Buffer.from([0x42, 0xf2, 0x81, 0x04]),
		Buffer.from([0x42, 0xf3, 0x81, 0x08]),
		Buffer.from([0x42, 0x82, docType.length + 0x80]),
		Buffer.from(docType, 'latin1')
	);
}

describe('video containers by magic bytes', () => {
	it('detects MP4, QuickTime MOV and WebM', () => {
		expect(sniffVideo(mp4Header('isom'))).toEqual({ format: 'mp4', mime: 'video/mp4' });
		expect(sniffVideo(mp4Header('mp42'))).toEqual({ format: 'mp4', mime: 'video/mp4' });
		expect(sniffVideo(mp4Header('qt'))).toEqual({ format: 'mov', mime: 'video/quicktime' });
		expect(sniffVideo(webmHeader())).toEqual({ format: 'webm', mime: 'video/webm' });
	});

	it('rejects audio-only MP4, Matroska, images and garbage', () => {
		expect(sniffVideo(mp4Header('M4A'))).toBeNull();
		expect(sniffVideo(webmHeader('matroska'))).toBeNull();
		expect(sniffVideo(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
		expect(sniffVideo(Buffer.from('<html>video</html>'))).toBeNull();
		expect(sniffVideo(Buffer.from('short'))).toBeNull();
	});
});

describe('MP4 / QuickTime creation time', () => {
	const takenMs = Date.UTC(2026, 6, 11, 9, 30, 0);
	const takenSeconds = takenMs / 1000 + MP4_EPOCH_OFFSET_SEC;

	it('reads mvhd version 0 inside a moov box (and inside a full file buffer)', () => {
		const moov = box('moov', mvhd(0, takenSeconds));
		expect(parseMp4CreationTime(moov)).toBe(takenMs);
		const file = concat(mp4Header('isom'), box('free', new Uint8Array(8)), moov, box('mdat', new Uint8Array(16)));
		expect(parseMp4CreationTime(file)).toBe(takenMs);
		// A buffer holding only the moov payload (what the browser reads via File.slice) works too.
		expect(parseMp4CreationTime(moov.subarray(8))).toBe(takenMs);
	});

	it('reads a 64-bit mvhd version 1 creation time', () => {
		const moov = box('moov', concat(mvhd(1, takenSeconds), box('trak', new Uint8Array(4))));
		expect(parseMp4CreationTime(moov)).toBe(takenMs);
	});

	it('returns null for missing, zero, implausible or truncated mvhd data', () => {
		expect(parseMp4CreationTime(box('moov', box('trak', new Uint8Array(8))))).toBeNull();
		expect(parseMp4CreationTime(box('moov', mvhd(0, 0)))).toBeNull();
		expect(parseMp4CreationTime(box('moov', mvhd(0, 1000)))).toBeNull(); // before 2000
		expect(parseMp4CreationTime(box('moov', mvhd(1, 2 ** 40)))).toBeNull(); // after 2100
		expect(parseMp4CreationTime(mvhd(0, takenSeconds).subarray(0, 12))).toBeNull(); // truncated
		expect(parseMp4CreationTime(new Uint8Array(0))).toBeNull();
	});
});

describe('byte ranges for streaming video', () => {
	it('parses normal, open-ended and suffix ranges', () => {
		expect(parseByteRange(null, 1000)).toBeNull();
		expect(parseByteRange('bytes=0-9', 1000)).toEqual({ start: 0, end: 9 });
		expect(parseByteRange('bytes=10-', 1000)).toEqual({ start: 10, end: 999 });
		expect(parseByteRange('bytes=-10', 1000)).toEqual({ start: 990, end: 999 });
	});

	it('clamps the end to the file size and rejects unsatisfiable or malformed ranges', () => {
		expect(parseByteRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 });
		expect(parseByteRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 });
		expect(parseByteRange('bytes=1000-', 1000)).toBe('invalid');
		expect(parseByteRange('bytes=5-2', 1000)).toBe('invalid');
		expect(parseByteRange('bytes=0-1,5-6', 1000)).toBe('invalid');
		expect(parseByteRange('bytes=-0', 1000)).toBe('invalid');
		expect(parseByteRange('items=0-5', 1000)).toBe('invalid');
		expect(parseByteRange('bytes=abc', 1000)).toBe('invalid');
	});
});

describe('media labels', () => {
	it('recognises video mime types and picks nouns/extensions', () => {
		expect(isVideoMime('video/mp4')).toBe(true);
		expect(isVideoMime('VIDEO/QUICKTIME')).toBe(true);
		expect(isVideoMime('image/webp')).toBe(false);
		expect(isVideoMime(null)).toBe(false);
		expect(mediaNoun('video/webm')).toBe('video');
		expect(mediaNoun('image/webp')).toBe('photo');
		expect(videoExtension('video/mp4')).toBe('mp4');
		expect(videoExtension('video/quicktime')).toBe('mov');
		expect(videoExtension('video/webm')).toBe('webm');
	});

	it('builds natural photo/video count labels', () => {
		expect(mediaCountLabel(0, 0)).toBe('0 photos');
		expect(mediaCountLabel(1, 0)).toBe('1 photo');
		expect(mediaCountLabel(4, 0)).toBe('4 photos');
		expect(mediaCountLabel(1, 1)).toBe('1 video');
		expect(mediaCountLabel(3, 3)).toBe('3 videos');
		expect(mediaCountLabel(4, 1)).toBe('3 photos · 1 video');
		expect(mediaCountLabel(5, 2)).toBe('3 photos · 2 videos');
		expect(mediaCountLabel(2, 99)).toBe('2 videos');
	});
});
