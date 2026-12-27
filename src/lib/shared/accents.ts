// Per-person accent colours. Each account picks "their" colour in Settings; both people see the
// other's choice everywhere a person's colour is used (status card, map pins, message dots,
// trip uploader dots, device icons). Defaults match the original role colours.

import type { Role } from '#lib/shared/types.ts';

/** Default accent per role: owner = sky, partner = coral (the original palette). */
export const DEFAULT_ACCENTS: Record<Role, string> = {
	owner: '#6b9bff',
	partner: '#ff6b5c'
};

/** Preset swatches shown in Settings → Your color (all bright enough for ink text on top). */
export const ACCENT_PRESETS: ReadonlyArray<{ name: string; value: string }> = [
	{ name: 'Sky', value: '#6b9bff' },
	{ name: 'Coral', value: '#ff6b5c' },
	{ name: 'Mint', value: '#5bd69b' },
	{ name: 'Butter', value: '#ffd447' },
	{ name: 'Lavender', value: '#b18cff' },
	{ name: 'Rose', value: '#ff8fc7' },
	{ name: 'Teal', value: '#35c4c9' },
	{ name: 'Orange', value: '#ffa24c' }
];

/** Six-digit hex colour (`#rrggbb`), case-insensitive. */
export const ACCENT_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Normalise a user-picked colour to lowercase `#rrggbb`, or null when it is not valid. */
export function normalizeAccentColor(value: string | null | undefined): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return ACCENT_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

/** The colour to use for a person: their pick when set (valid), otherwise their role default. */
export function resolveAccentColor(role: Role, value: string | null | undefined): string {
	return normalizeAccentColor(value) ?? DEFAULT_ACCENTS[role];
}
