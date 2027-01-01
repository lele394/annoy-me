// Shared Home helpers: the widget order, the "last 20" interaction window and the "last media"
// picker. Kept framework-free so tests and docs can rely on them.
import type { Message } from './types.ts';

/** Home's Messages widget shows at most this many of the newest interactions. */
export const HOME_MESSAGE_LIMIT = 20;

export type HomeWidgetId = 'last-media' | 'mini-game' | 'flights' | 'status-map' | 'countdown' | 'messages';

export interface HomeWidgetDefinition {
	id: HomeWidgetId;
	/** Human-readable name (used by docs/tests; the widgets render their own live titles). */
	title: string;
}

/**
 * Home widgets in display order. To add a new widget later:
 *   1. create its component under `src/lib/components/home/` (usually inside `HomeWidget`),
 *   2. add its id to `HomeWidgetId` and an entry below in the position it should appear,
 *   3. add a branch for it in `src/routes/(app)/+page.svelte`.
 */
export const HOME_WIDGETS: readonly HomeWidgetDefinition[] = [
	{ id: 'last-media', title: 'Last media' },
	{ id: 'mini-game', title: 'Mini-game' },
	{ id: 'flights', title: 'Flights' },
	{ id: 'status-map', title: 'Status & map' },
	{ id: 'countdown', title: 'Countdown' },
	{ id: 'messages', title: 'Messages' }
];

/**
 * The newest `limit` interactions (messages), newest first. Does not mutate the input and
 * tolerates any input order (prod data is already newest first).
 */
export function recentInteractions(
	messages: readonly Message[],
	limit: number = HOME_MESSAGE_LIMIT
): Message[] {
	const window = Math.max(0, Math.floor(limit));
	if (window === 0) return [];
	return messages
		.slice()
		.sort((a, b) => b.seq - a.seq)
		.slice(0, window);
}

/**
 * True for the visual media sent through Send — picture messages (photos and videos) and
 * drawings. Voice messages and text interactions (quiet notes / notifications) are excluded.
 */
export function isImageOrVideoMessage(message: Message): boolean {
	if (message.kind !== 'picture' && message.kind !== 'drawing') return false;
	const mime = message.media?.mime?.toLowerCase() ?? '';
	return mime.startsWith('image/') || mime.startsWith('video/');
}

/** The newest image or video message (highest seq), or null when there is none. */
export function latestMediaMessage(messages: readonly Message[]): Message | null {
	let latest: Message | null = null;
	for (const message of messages) {
		if (!isImageOrVideoMessage(message)) continue;
		if (!latest || message.seq > latest.seq) latest = message;
	}
	return latest;
}
