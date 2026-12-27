import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { getSpicyKey, setSpicyKey } from '#lib/server/services/spicy.ts';
import { SpicyKeyPutSchema } from '#lib/shared/schemas.ts';

/**
 * Public Spicy key material: the KDF parameters + the wrapped content key (ciphertext only).
 * Never contains the master password, the derived KEK or the plaintext content key.
 */
export const GET = api(async (event) => {
	requireAuth(event);
	return json({ key: getSpicyKey() });
});

/**
 * Set up or change the Spicy master key. The client sends only `{ kdf?, iterations, salt,
 * wrappedCek }` — computed on the device from the current/new master password. Either person can
 * do this; a change keeps the same `keyId` + `createdAt` and replaces the wrap.
 */
export const PUT = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:key:${auth.user.id}`, 60, 60 * 60 * 1000);
	const input = await parseJson(event.request, SpicyKeyPutSchema);
	return json({ key: setSpicyKey(auth, input) });
});
