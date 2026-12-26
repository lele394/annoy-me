import type { InviteKind } from '#lib/shared/types.ts';

export interface FreshInvite {
	/** Invite row id (not a secret) — lets the client match the held link against the live one. */
	id: string;
	url: string;
	expiresAt: string;
	kind: InviteKind;
}

/**
 * The most recently created invite link. The server only stores a hash, so the URL is shown once;
 * keeping it in memory lets Home (right after first-account setup) and Settings show the same
 * fresh link with Copy / Share without regenerating it.
 */
class InviteStore {
	fresh = $state<FreshInvite | null>(null);
	/** Person links that were deliberately replaced from this app (intentional — no "replaced" popup). */
	private superseded = new Set<string>();

	set(invite: FreshInvite): void {
		const previous = this.fresh;
		if (
			previous &&
			previous.kind === 'person' &&
			invite.kind === 'person' &&
			previous.id !== invite.id
		) {
			this.superseded.add(previous.id);
		}
		this.fresh = invite;
	}

	/** True when this app created a newer person link after `id`, so replacing it was intentional. */
	wasSuperseded(id: string): boolean {
		return this.superseded.has(id);
	}

	clear(): void {
		this.fresh = null;
	}

	/** Drop the held link only if it is still `id` (used when the link turned out to be dead). */
	clearIf(id: string): void {
		if (this.fresh?.id === id) this.fresh = null;
	}
}

export const freshInvites = new InviteStore();

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Dev convenience: when the app is opened over the LAN (e.g. http://192.168.1.10:5173) while
 * ORIGIN is http://localhost:5173, server-minted invite URLs point at localhost. Rewrite them to
 * the address this page was opened from so a phone on the same Wi-Fi can actually use them.
 * Production is untouched — there the invite URL is always the configured ORIGIN.
 */
export function inviteUrlForClient(url: string): string {
	if (!import.meta.env.DEV || typeof window === 'undefined') return url;
	try {
		const parsed = new URL(url);
		const here = window.location;
		if (LOCAL_HOSTS.has(parsed.hostname) && !LOCAL_HOSTS.has(here.hostname)) {
			return `${here.origin}${parsed.pathname}${parsed.search}`;
		}
	} catch {
		// keep the original URL
	}
	return url;
}
