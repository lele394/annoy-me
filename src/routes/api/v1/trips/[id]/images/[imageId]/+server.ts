import { api, noContent } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { deleteTripImage } from '#lib/server/services/trips.ts';

/** Remove one photo from a trip. Owner(s) only: creator of a personal trip, both on a duo trip. */
export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`trips:image-delete:${auth.user.id}`, 300, 60 * 60 * 1000);
	await deleteTripImage(auth, event.params.id ?? '', event.params.imageId ?? '');
	return noContent();
});
