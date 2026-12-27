import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { addTripImage } from '#lib/server/services/trips.ts';
import { TripImageCreateSchema } from '#lib/shared/schemas.ts';

/**
 * Add a photo to a trip: `{ mediaId, location?, takenAt? }` where `mediaId` comes from `POST /media`.
 * `location` must come from the image's own EXIF GPS (`source: "exif"`; device locations are
 * rejected) and `takenAt` is when the photo was taken (EXIF/file date). Personal trip → only its
 * creator; duo trip → both people.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`trips:image:${auth.user.id}`, 300, 60 * 60 * 1000);
	const input = await parseJson(event.request, TripImageCreateSchema);
	const image = addTripImage(auth, event.params.id ?? '', input);
	return json({ image }, 201);
});
