// Helpers for the duplicate-picture popup (upload-time deduplication).
//
// The server normalises every uploaded picture to JPEG and hashes the result. If a picture with
// the same hash was already uploaded (by either person), the new upload is skipped and the API
// answers 409 `duplicate_media` with `details.uploadedBy` listing who uploaded it before.

import type { Role } from '#lib/shared/types.ts';

export interface DuplicateUploader {
	role: Role;
	displayName: string;
}

export interface DuplicateMediaDetails {
	/** Existing media row the duplicate matched (when available). */
	mediaId?: string;
	/** Who uploaded the existing picture(s) — one entry per person (deduplicated). */
	uploadedBy: DuplicateUploader[];
}

/** Validate the `details` payload of a `duplicate_media` API error. */
export function parseDuplicateDetails(details: unknown): DuplicateMediaDetails | null {
	if (!details || typeof details !== 'object') return null;
	const raw = (details as { uploadedBy?: unknown }).uploadedBy;
	if (!Array.isArray(raw)) return null;
	const uploadedBy: DuplicateUploader[] = [];
	const seen = new Set<Role>();
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') continue;
		const role = (entry as { role?: unknown }).role;
		const displayName = (entry as { displayName?: unknown }).displayName;
		if (role !== 'owner' && role !== 'partner') continue;
		if (typeof displayName !== 'string' || !displayName.trim()) continue;
		if (seen.has(role)) continue;
		seen.add(role);
		uploadedBy.push({ role, displayName: displayName.trim() });
	}
	const mediaId = (details as { mediaId?: unknown }).mediaId;
	return {
		uploadedBy,
		...(typeof mediaId === 'string' && mediaId ? { mediaId } : {})
	};
}

/** Popup headline: "1 duplicate image found and skipped" / "3 duplicate images found and skipped". */
export function duplicateHeadline(count: number): string {
	const n = Math.max(0, Math.round(count));
	return n === 1
		? '1 duplicate image found and skipped'
		: `${n} duplicate images found and skipped`;
}

/**
 * "who uploaded it" names relative to the viewer: the viewer's own role reads "you", the other
 * person reads with their display name. Order: other person first, then "you".
 */
export function duplicateUploaderNames(details: DuplicateMediaDetails, viewerRole: Role): string[] {
	const names: string[] = [];
	const other = details.uploadedBy.filter((entry) => entry.role !== viewerRole);
	const own = details.uploadedBy.filter((entry) => entry.role === viewerRole);
	for (const entry of other) names.push(entry.displayName);
	if (own.length > 0) names.push('you');
	return [...new Set(names)];
}

/** "Already uploaded by Léo" / "Already uploaded by Léo and you" / "Already uploaded by both of you". */
export function duplicateUploaderSentence(names: string[]): string {
	if (names.length === 0) return 'Already uploaded before.';
	if (names.length === 1) return `Already uploaded by ${names[0]}.`;
	if (names.length === 2) return `Already uploaded by ${names[0]} and ${names[1]}.`;
	return `Already uploaded by ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}.`;
}
