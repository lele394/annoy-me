import crypto from 'node:crypto';

/** URL-safe random identifier, e.g. `med_<22 chars>` (~132 bits). */
export function newId(prefix: string, bytes = 16): string {
	return `${prefix}_${crypto.randomBytes(bytes).toString('base64url')}`;
}

/** 256-bit URL-safe token (invite codes, session tokens). */
export function newToken(): string {
	return crypto.randomBytes(32).toString('base64url');
}

export function sha256hex(value: string): string {
	return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function sha256hexBytes(value: Uint8Array): string {
	return crypto.createHash('sha256').update(value).digest('hex');
}
