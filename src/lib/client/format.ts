import type { MessageKind } from '#lib/shared/types.ts';

export function timeAgo(iso: string | null | undefined, nowMs = Date.now()): string {
	if (!iso) return 'never';
	const t = Date.parse(iso);
	if (!Number.isFinite(t)) return 'never';
	const diff = Math.max(0, nowMs - t);
	const sec = Math.floor(diff / 1000);
	if (sec < 45) return 'just now';
	const min = Math.floor(sec / 60);
	if (min < 1) return 'just now';
	if (min === 1) return '1 min ago';
	if (min < 60) return `${min} min ago`;
	const hours = Math.floor(min / 60);
	if (hours === 1) return '1 h ago';
	if (hours < 24) return `${hours} h ago`;
	const days = Math.floor(hours / 24);
	return days === 1 ? 'yesterday' : `${days} days ago`;
}

export function presenceLabel(
	lastSeenAt: string | null | undefined,
	appState: string | null | undefined,
	nowMs = Date.now()
): { text: string; active: boolean } {
	if (!lastSeenAt) return { text: 'not seen yet', active: false };
	const t = Date.parse(lastSeenAt);
	if (appState === 'foreground' && Number.isFinite(t) && nowMs - t <= 90_000) {
		return { text: 'Active now', active: true };
	}
	const ago = timeAgo(lastSeenAt, nowMs);
	return { text: ago === 'just now' ? 'Seen just now' : `Last seen ${ago}`, active: false };
}

export function formatCoords(lat: number, lon: number): string {
	return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
}

export function formatClock(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return '';
	return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** "27 Dec 2026, 00:42" — used for build timestamps (Settings → Version). */
export function formatDateTime(iso: string | null | undefined): string {
	if (!iso) return '';
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return '';
	return date.toLocaleString([], {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});
}

/** "Sat, 3 Jan 2027, 14:00" — a countdown target in the device's local time. */
export function formatTargetDateTime(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return '';
	return date.toLocaleString([], {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});
}

export function dayLabel(iso: string, nowMs = Date.now()): string {
	const date = new Date(iso);
	const now = new Date(nowMs);
	const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
	if (diffDays === 0) return 'Today';
	if (diffDays === 1) return 'Yesterday';
	return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

/** Month heading for the History tile grid: "December 2026". */
export function monthLabel(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return '';
	return date.toLocaleDateString([], { month: 'long', year: 'numeric' });
}

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function kindLabel(kind: MessageKind): string {
	switch (kind) {
		case 'silent':
			return 'Quiet note';
		case 'notify':
			return 'Notification';
		case 'picture':
			return 'Picture';
		case 'drawing':
			return 'Drawing';
		case 'voice':
			return 'Voice message';
	}
}

/** "0:07" / "1:23" — voice message length (minutes:seconds). */
export function formatDurationMs(ms: number): string {
	const totalSec = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000));
	const min = Math.floor(totalSec / 60);
	const sec = totalSec % 60;
	return `${min}:${String(sec).padStart(2, '0')}`;
}

export function isoDaysAgo(days: number, nowMs = Date.now()): string {
	return new Date(nowMs - days * 24 * 60 * 60 * 1000).toISOString();
}

export function isoNow(): string {
	return new Date().toISOString();
}
