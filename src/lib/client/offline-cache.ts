// Glue between API responses, the feature cache manager and the media cache. Keeps the offline
// snapshot of the newest History stream + the last N sent images warm on launch, on resume and
// whenever History loads/syncs.

import { api } from './api.ts';
import { cache } from './cache-manager.ts';
import { cacheResources } from './cache-resources.ts';
import { mediaCache } from './media-cache.ts';
import { online } from './online.svelte.ts';
import { session } from './session.svelte.ts';
import { imageCacheUrls, timelineWindowLimit } from '#lib/shared/offline.ts';
import type { Message, PhotoHistoryResponse } from '#lib/shared/types.ts';

async function extraMediaUrls(): Promise<string[]> {
	const latest = await cache.get(cacheResources.homeLatestMedia);
	const url = latest?.value?.media?.thumbUrl;
	return url ? [url] : [];
}

/**
 * Persist the newest History message stream and retain media for its newest `limit` images.
 * Only a bounded prefix is snapshotted: older pages and trips stay network-only.
 */
export async function cacheHistoryPhotos(
	photos: readonly Message[],
	hasMore: boolean,
	limit: number,
	extraUrls: readonly (string | null | undefined)[] = []
): Promise<void> {
	const cap = timelineWindowLimit(limit);
	const bounded = photos.slice(0, cap);
	try {
		await cache.set(cacheResources.historyPhotos, {
			photos: [...bounded],
			hasMore,
			limit: cap,
			savedAt: Date.now()
		});
	} catch {
		// snapshot cache is best effort
	}
	const extras = [...(await extraMediaUrls()), ...extraUrls];
	await mediaCache.retain(imageCacheUrls(bounded, cap, extras));
}

/**
 * Launch/resume warmer: fetch the newest configured history window and keep the last N sent images
 * cached even if the person never opens History on this device.
 */
export async function warmOfflineMediaCache(): Promise<void> {
	if (online.offline || session.readOnly || !session.me) return;
	const limit = timelineWindowLimit(session.me.config.timelineWindow);
	try {
		const res = await api.get<PhotoHistoryResponse>(`/api/v1/history/photos?limit=${limit}`);
		await cacheHistoryPhotos(res.photos, res.hasMore, limit);
	} catch {
		// offline / server restarting: the existing cache stays as it is
	}
}
