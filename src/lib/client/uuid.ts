/**
 * UUID v4 generator that also works outside a secure context.
 * `crypto.randomUUID()` only exists on https / localhost; when testing over plain LAN http we
 * fall back to `crypto.getRandomValues()` (available everywhere) or Math.random as a last resort.
 */
export function newUuid(): string {
	const c = globalThis.crypto as Crypto | undefined;
	if (c && typeof c.randomUUID === 'function') return c.randomUUID();
	const bytes = new Uint8Array(16);
	if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
	else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
	bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
	bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
	return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
}
