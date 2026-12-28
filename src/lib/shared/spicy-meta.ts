// Normalises decrypted Spicy media metadata. Older photos have only { v, caption, width, height };
// videos add kind: 'video', a playable mime and durationSec. Everything here is plaintext that
// only ever exists inside the encrypted `meta` blob on the device.

import type { SpicyImageMeta } from './types.ts';

/** Treat only the three video containers the app records as playable video MIME types. */
const VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);

export function normalizeSpicyMeta(parsed: unknown): SpicyImageMeta {
	const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<SpicyImageMeta>;
	const video = obj.kind === 'video';
	const caption = typeof obj.caption === 'string' ? obj.caption : '';
	const width = typeof obj.width === 'number' && Number.isFinite(obj.width) ? obj.width : 0;
	const height = typeof obj.height === 'number' && Number.isFinite(obj.height) ? obj.height : 0;
	if (!video) return { v: 1, caption, width, height, kind: 'image' };
	const rawMime = typeof obj.mime === 'string' ? obj.mime.toLowerCase() : '';
	const duration = obj.durationSec;
	return {
		v: 1,
		caption,
		width,
		height,
		kind: 'video',
		mime: VIDEO_MIMES.has(rawMime) ? rawMime : 'video/mp4',
		durationSec: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null
	};
}
