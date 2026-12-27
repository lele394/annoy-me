// Pure helper: read the creation time out of an MP4 / QuickTime movie header (`moov/mvhd`).
// The value is "when the video was recorded" as stored in the file itself (seconds since
// 1904-01-01, per ISO BMFF / QuickTime) — used for trip videos instead of the upload time.
// Returns milliseconds since the Unix epoch, or null when absent/implausible.

/** Seconds between the ISO BMFF epoch (1904-01-01) and the Unix epoch (1970-01-01). */
export const MP4_EPOCH_OFFSET_SEC = 2_082_844_800;
const EARLIEST_PLAUSIBLE_MS = Date.UTC(2000, 0, 1);
const LATEST_PLAUSIBLE_MS = Date.UTC(2100, 0, 1);

function readU32(bytes: Uint8Array, offset: number): number {
	return (
		((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
	);
}

function readU64(bytes: Uint8Array, offset: number): number {
	const high = readU32(bytes, offset);
	const low = readU32(bytes, offset + 4);
	return high * 2 ** 32 + low;
}

function boxType(bytes: Uint8Array, offset: number): string {
	return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function toDateMs(seconds: number): number | null {
	if (!Number.isFinite(seconds) || seconds <= 0) return null;
	const ms = (seconds - MP4_EPOCH_OFFSET_SEC) * 1000;
	if (ms < EARLIEST_PLAUSIBLE_MS || ms > LATEST_PLAUSIBLE_MS) return null;
	return Math.round(ms);
}

/** Parse an `mvhd` box payload (version/flags + creation_time …). */
function parseMvhd(bytes: Uint8Array, offset: number, size: number): number | null {
	if (size < 20) return null;
	const version = bytes[offset];
	if (version === 1) {
		if (size < 28) return null;
		return toDateMs(readU64(bytes, offset + 4));
	}
	return toDateMs(readU32(bytes, offset + 4));
}

/**
 * Walk ISO BMFF boxes in `bytes` looking for `mvhd`. Works on a full file prefix/buffer or on the
 * payload of a `moov` box (nested `moov` boxes are descended into). Missing/invalid → null.
 */
export function parseMp4CreationTime(bytes: Uint8Array): number | null {
	const total = bytes.length;
	let offset = 0;
	let guard = 0;
	while (offset + 8 <= total && guard < 4096) {
		guard += 1;
		const size32 = readU32(bytes, offset);
		const type = boxType(bytes, offset + 4);
		let header = 8;
		let size: number;
		if (size32 === 1) {
			if (offset + 16 > total) return null;
			size = readU64(bytes, offset + 8);
			header = 16;
		} else if (size32 === 0) {
			size = total - offset;
		} else {
			size = size32;
		}
		if (size < header || offset + size > total) return null;
		if (type === 'moov') {
			const inner = parseMp4CreationTime(bytes.subarray(offset + header, offset + size));
			if (inner !== null) return inner;
		} else if (type === 'mvhd') {
			const parsed = parseMvhd(bytes, offset + header, size - header);
			if (parsed !== null) return parsed;
		}
		offset += size;
	}
	return null;
}
