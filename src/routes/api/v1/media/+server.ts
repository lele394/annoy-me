import { api, json, ApiError, assertDeclaredBodyFits, parseMultipartForm } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import {
	createMediaFromUpload,
	createVideoMediaFromUpload,
	createVoiceMediaFromUpload,
	sniffVideo
} from '#lib/server/services/media.ts';
import { assertCanUploadToTrip } from '#lib/server/services/trips.ts';
import { LIMITS } from '#lib/shared/constants.ts';

/**
 * Largest body this endpoint can legitimately receive: the biggest video + its poster + multipart
 * framing/slack. Anything larger is refused from Content-Length before it is buffered in memory.
 */
const MAX_MEDIA_REQUEST_BYTES =
	LIMITS.maxVideoUploadBytes + LIMITS.videoPosterMaxBytes + LIMITS.multipartOverheadBytes;
const VIDEO_MAX_MB = Math.round(LIMITS.maxVideoUploadBytes / (1024 * 1024));
const VOICE_MAX_MB = Math.round(LIMITS.maxVoiceBytes / (1024 * 1024));

/** Just enough leading bytes for the magic-byte sniffers (WebM DocType sits within the first 64). */
async function readHead(file: File): Promise<Uint8Array> {
	return new Uint8Array(await file.slice(0, 64).arrayBuffer());
}

/**
 * Upload media as multipart/form-data:
 *  - voice messages: field `kind=voice`, field `durationMs` (recording length) + field `file`
 *    (WebM/MP4-M4A/Ogg audio, ≤ 10 MB) → original audio bytes, streamed back with Range support;
 *  - images: field `file` (JPEG/PNG/WebP, ≤ 12 MB) → normalised to a good-quality JPEG (long edge
 *    ≤ 2560, EXIF kept) + WebP thumbnail. Send → Picture compressed photos also send field
 *    `preset=compact`: the stored JPEG is then kept inside the 1080p box (shortest side ≤ 1080,
 *    longest ≤ 1920) and within 512 KB (quality stepped down as needed). Deduplicated by the
 *    SHA-256 of the normalised JPEG: a repeat upload (by either person) is skipped with
 *    `409 duplicate_media` and `details.uploadedBy` saying who already uploaded it. The app
 *    receives a smaller WebP derivative (≤ 1200 px, cached on the server) from `GET /media/{id}`;
 *  - videos (Trips and Picture messages): field `file` (MP4/MOV/WebM, ≤ 90 MiB; the browser
 *    compresses the clip to the 1080p/FHD box before uploading) + field `poster` (a JPEG/PNG/WebP
 *    frame generated from the compressed video by the browser) → video bytes + WebP poster.
 *  - trip uploads: optional field `tripId` (the caller must be allowed to add photos to that
 *    trip) stores the files in `DATA_DIR/trips/<tripId>/…` instead of `DATA_DIR/uploads/YYYY/MM/…`.
 *    Photos uploaded without it are still moved into the trip folder when attached.
 * Except for `kind=voice`, the kind is sniffed from the `file` bytes, not trusted from the
 * client's content type.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	// Generous enough for adding a batch of trip photos/videos at once; still bounded per hour.
	checkRateLimit(`media:${auth.user.id}`, 120, 60 * 60 * 1000);
	assertDeclaredBodyFits(
		event.request,
		MAX_MEDIA_REQUEST_BYTES,
		`That upload is too large (max ${VIDEO_MAX_MB} MB for videos).`
	);
	const form = await parseMultipartForm(
		event.request,
		'Send the file as multipart/form-data in a field named "file".'
	);
	const file = form.get('file');
	if (!(file instanceof File)) {
		throw new ApiError(400, 'validation_error', 'No file was uploaded.');
	}
	if (file.size > LIMITS.maxVideoUploadBytes + LIMITS.videoPosterMaxBytes) {
		throw new ApiError(413, 'payload_too_large', `That file is too large (max ${VIDEO_MAX_MB} MB for videos).`);
	}
	const tripRaw = form.get('tripId');
	let tripId: string | undefined;
	if (tripRaw !== null) {
		if (typeof tripRaw !== 'string') {
			throw new ApiError(400, 'validation_error', 'tripId must be a trip id.');
		}
		const trimmed = tripRaw.trim();
		if (trimmed !== '') {
			assertCanUploadToTrip(auth, trimmed);
			tripId = trimmed;
		}
	}
	// Sniff the container from the first bytes, then apply the matching byte cap BEFORE copying the
	// file into memory (a 100 MB non-video must never be buffered as a video-sized upload).
	const head = await readHead(file);
	if (form.get('kind') === 'voice') {
		if (tripId) {
			throw new ApiError(400, 'validation_error', 'Voice messages cannot be added to a trip.');
		}
		if (file.size > LIMITS.maxVoiceBytes) {
			throw new ApiError(413, 'payload_too_large', `That voice message is too large (max ${VOICE_MAX_MB} MB).`);
		}
		const durationRaw = form.get('durationMs');
		const durationMs = typeof durationRaw === 'string' && durationRaw.trim() !== '' ? Number(durationRaw) : Number.NaN;
		if (!Number.isFinite(durationMs)) {
			throw new ApiError(400, 'validation_error', 'A voice message needs its recording duration (durationMs).');
		}
		const buffer = Buffer.from(await file.arrayBuffer());
		const media = await createVoiceMediaFromUpload(buffer, durationMs, auth.user.id);
		return json({ media }, 201);
	}
	if (sniffVideo(head)) {
		if (file.size > LIMITS.maxVideoUploadBytes) {
			throw new ApiError(413, 'payload_too_large', `That video is too large (max ${VIDEO_MAX_MB} MB).`);
		}
		const poster = form.get('poster');
		if (!(poster instanceof File)) {
			throw new ApiError(400, 'validation_error', 'A poster image is required with a video.');
		}
		if (poster.size > LIMITS.videoPosterMaxBytes) {
			throw new ApiError(413, 'payload_too_large', 'That video poster is too large.');
		}
		const buffer = Buffer.from(await file.arrayBuffer());
		const posterBuffer = Buffer.from(await poster.arrayBuffer());
		const media = await createVideoMediaFromUpload(buffer, posterBuffer, auth.user.id, { tripId });
		return json({ media }, 201);
	}
	if (file.size > LIMITS.maxUploadBytes) {
		throw new ApiError(413, 'payload_too_large', 'That image is too large.');
	}
	const presetRaw = form.get('preset');
	if (presetRaw !== null && presetRaw !== '' && presetRaw !== 'compact') {
		throw new ApiError(400, 'validation_error', 'Unknown upload preset.');
	}
	const buffer = Buffer.from(await file.arrayBuffer());
	const media = await createMediaFromUpload(buffer, auth.user.id, {
		compact: presetRaw === 'compact',
		tripId
	});
	return json({ media }, 201);
});
