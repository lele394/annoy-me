// Offline policy shared by the service worker, the cache manager and UI copy. Keep this module
// free of browser-only APIs so unit tests and the service worker can import it safely.

import { LIMITS } from './constants.ts';
import type { Message } from './types.ts';

/** Cache Storage bucket for the locally kept media (managed by client/media-cache.ts). */
export const MEDIA_CACHE_NAME = 'annoy-media-v1';
/** Key of the cached SPA shell inside the versioned shell cache. */
export const APP_SHELL_URL = '/';

export const OFFLINE_SEND_MESSAGE =
	"You're offline — anything you send is prepared on this device, queued, and sent automatically when you're back online.";
export const OFFLINE_SEND_HINT =
	"Review or cancel queued sends on the Send tab. Chat messages queue the same way — nothing is lost.";
export const OFFLINE_ACTION_MESSAGE = "You're offline — this needs a connection.";

/**
 * HTTP statuses that mean "try again later" for a prepared Send item: transport failures (0),
 * timeouts/early hints (408/425), throttling (429) and server errors (5xx). Other 4xx are
 * permanent validation/permission failures and are shown as failed queue items instead.
 */
export function isQueueableSendStatus(status: number): boolean {
	return status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;
}

/** One-line queue summary: whitespace collapsed and clipped to `max` characters. */
export function shortQueueSummary(
	text: string | null | undefined,
	fallback: string,
	max = 120
): string {
	const flat = (text ?? '').replace(/\s+/g, ' ').trim();
	if (!flat) return fallback;
	const cap = Math.max(1, Math.floor(max));
	return flat.length > cap ? `${flat.slice(0, cap - 1).trimEnd()}…` : flat;
}

/** The configured "Images loaded at once" amount, clamped to the settings range. */
export function timelineWindowLimit(value: unknown): number {
	const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : LIMITS.timelineWindowDefault;
	return Math.min(LIMITS.timelineWindowMax, Math.max(LIMITS.timelineWindowMin, n));
}

/**
 * True for a sent message whose picture can be stored offline: Send photos (`picture` with an
 * image MIME, including drawings stored as `drawing`). Videos, voice notes and text are excluded —
 * videos are streamed originals and are never downloaded into the offline cache; their poster is
 * only kept for the latest video shown on Home.
 */
export function isCacheableImageMessage(message: Pick<Message, 'kind' | 'media'>): boolean {
	const media = message.media;
	if (!media) return false;
	if (message.kind !== 'picture' && message.kind !== 'drawing') return false;
	const mime = (media.mime ?? '').toLowerCase();
	if (!mime.startsWith('image/')) return false;
	return Boolean(media.fullUrl && media.thumbUrl);
}

/**
 * Cache URLs for the newest `limit` cacheable images in `messages` (newest first). Each image
 * contributes its display URL + thumbnail URL. `extraUrls` (e.g. the latest video's poster for the
 * Home widget) are appended without counting toward the image limit. Order is preserved, duplicates
 * removed.
 */
export function imageCacheUrls(
	messages: readonly Message[],
	limit: number,
	extraUrls: readonly (string | null | undefined)[] = []
): string[] {
	const cap = Math.max(0, Math.floor(limit));
	const urls: string[] = [];
	const seen = new Set<string>();
	const add = (url: string | null | undefined) => {
		if (!url || seen.has(url)) return;
		seen.add(url);
		urls.push(url);
	};
	let images = 0;
	for (const message of messages) {
		if (images >= cap) break;
		if (!isCacheableImageMessage(message)) continue;
		images += 1;
		add(message.media?.fullUrl);
		add(message.media?.thumbUrl);
	}
	for (const url of extraUrls) add(url);
	return urls;
}
