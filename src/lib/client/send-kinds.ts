// Ways to send something from the Send tab. Shared by the Send hub cards, the per-kind page
// header tabs and the section checks so labels, icons, order and URLs always agree.
//
// Each kind has its own real page under /send/... (no composer popup): /send/notify, /send/picture,
// /send/draw (the full-height drawing studio), /send/voice and /send/quiet.

export type SendKind = 'notify' | 'picture' | 'drawing' | 'voice' | 'silent';

export interface SendKindInfo {
	id: SendKind;
	/** Card / page title. */
	label: string;
	/** Short label used in the kind-switcher tabs. */
	tabLabel: string;
	description: string;
	icon: string;
	bg: string;
	href: string;
}

export const SEND_KINDS: readonly SendKindInfo[] = [
	{
		id: 'notify',
		label: 'Notify',
		tabLabel: 'Notify',
		description: 'A buzzy message for their phone.',
		icon: 'bell',
		bg: 'var(--coral)',
		href: '/send/notify'
	},
	{
		id: 'picture',
		label: 'Picture',
		tabLabel: 'Picture',
		description: 'Photo, camera snap or video.',
		icon: 'image',
		bg: 'var(--sky)',
		href: '/send/picture'
	},
	{
		id: 'drawing',
		label: 'Draw',
		tabLabel: 'Draw',
		description: 'Sketch a doodle on a blank canvas.',
		icon: 'pencil',
		bg: 'var(--mint)',
		href: '/send/draw'
	},
	{
		id: 'voice',
		label: 'Voice',
		tabLabel: 'Voice',
		description: 'Record a voice note and send it over.',
		icon: 'mic',
		bg: 'var(--butter)',
		href: '/send/voice'
	},
	// Quiet notes stay hidden behind SILENT_NOTES_ENABLED (same flag as the server/UI).
	{
		id: 'silent',
		label: 'Quiet note',
		tabLabel: 'Quiet',
		description: 'A note in the thread with no buzz.',
		icon: 'send',
		bg: 'var(--butter)',
		href: '/send/quiet'
	}
];

export interface SendKindFlags {
	drawingEnabled: boolean;
	silentEnabled: boolean;
}

/** Whether a kind is available for this install (notify/picture/voice always are). */
export function sendKindAvailable(kind: SendKind, flags: SendKindFlags): boolean {
	if (kind === 'silent') return flags.silentEnabled;
	if (kind === 'drawing') return flags.drawingEnabled;
	return true;
}

/** Available kinds in card/tab order. */
export function availableSendKinds(flags: SendKindFlags): SendKindInfo[] {
	return SEND_KINDS.filter((kind) => sendKindAvailable(kind.id, flags));
}

/** The kind that lives at a pathname (e.g. "/send/draw" → drawing), or undefined. */
export function sendKindAtPath(pathname: string): SendKindInfo | undefined {
	const path = pathname.replace(/\/+$/, '') || '/';
	return SEND_KINDS.find((kind) => kind.href === path);
}
