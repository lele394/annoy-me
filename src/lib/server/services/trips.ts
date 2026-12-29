import { db, tx } from '../db';
import { newId } from '../ids';
import { ApiError } from '../http';
import { tripStorageKey } from '../media-paths.ts';
import {
	deleteMediaIfUnreferenced,
	getMediaRow,
	mediaApiFromRow,
	relocateMediaFiles,
	revertMediaRelocation
} from './media';
import type { AuthContext } from './auth';
import type { LikeFilter } from '#lib/shared/likes.ts';
import type {
	Likes,
	PhotoLocation,
	Role,
	TripDetail,
	TripHistoryItem,
	TripImage,
	TripKind,
	TripSummary
} from '#lib/shared/types.ts';

export const TRIP_TITLE_MAX = 80;
const NOTES_PREVIEW_MAX = 160;

interface TripRow {
	id: string;
	title: string;
	kind: TripKind;
	created_by: string;
	created_by_role: Role;
	notes: string;
	created_at: number;
	updated_at: number;
}

interface TripListRow extends TripRow {
	image_count: number;
	video_count: number;
	located_count: number;
	first_taken_at: number | null;
	last_taken_at: number | null;
	cover_media_id: string | null;
}

interface TripImageRow {
	id: string;
	trip_id: string;
	media_id: string;
	added_by: string;
	added_by_role: Role;
	lat: number | null;
	lon: number | null;
	accuracy_m: number | null;
	location_source: 'exif' | 'device' | null;
	taken_at: number | null;
	created_at: number;
	favorited_at: number | null;
	owner_favorited_at: number | null;
	partner_favorited_at: number | null;
}

/** Like timestamp column for a role. */
export function tripImageLikeColumn(role: Role): 'owner_favorited_at' | 'partner_favorited_at' {
	return role === 'owner' ? 'owner_favorited_at' : 'partner_favorited_at';
}

function tripImageLikes(row: TripImageRow): Likes {
	return {
		owner: row.owner_favorited_at !== null,
		partner: row.partner_favorited_at !== null
	};
}

const SELECT_TRIP = `SELECT t.id, t.title, t.kind, t.created_by, u.role AS created_by_role, t.notes, t.created_at, t.updated_at
	FROM trips t JOIN users u ON u.id = t.created_by`;

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

/** Personal trip → only its creator owns it; duo trip → both people own it. */
function canEditTrip(trip: { kind: TripKind; created_by: string }, auth: AuthContext): boolean {
	return trip.kind === 'duo' || trip.created_by === auth.user.id;
}

function getTripRow(id: string): TripRow | undefined {
	return db().prepare(`${SELECT_TRIP} WHERE t.id = ?`).get(id) as TripRow | undefined;
}

function requireTrip(id: string): TripRow {
	const trip = getTripRow(id);
	if (!trip) throw new ApiError(404, 'not_found', 'That trip could not be found.');
	return trip;
}

function requireOwner(trip: TripRow, auth: AuthContext): void {
	if (!canEditTrip(trip, auth)) {
		throw new ApiError(
			403,
			'forbidden',
			'Only the creator of a personal trip can add photos or edit it.'
		);
	}
}

/**
 * Check that the signed-in caller may upload media into this trip's folder (the trip exists and
 * the caller can add photos to it). Used by POST /api/v1/media when a `tripId` is supplied so
 * trip uploads land directly in DATA_DIR/trips/<tripId>/.
 */
export function assertCanUploadToTrip(auth: AuthContext, tripId: string): void {
	const trip = requireTrip(tripId);
	requireOwner(trip, auth);
}

function previewOf(notes: string): string {
	const flat = notes.replace(/\s+/g, ' ').trim();
	return flat.length > NOTES_PREVIEW_MAX ? `${flat.slice(0, NOTES_PREVIEW_MAX - 1).trimEnd()}…` : flat;
}

function rowToImage(row: TripImageRow, viewerRole: Role = 'owner'): TripImage {
	const mediaRow = getMediaRow(row.media_id);
	if (!mediaRow) throw new ApiError(404, 'not_found', 'That photo could not be found.');
	// Trip photos only ever carry the location from the image's own GPS tags (EXIF).
	let location: PhotoLocation | null = null;
	if (row.lat !== null && row.lon !== null && row.location_source === 'exif') {
		location = { lat: row.lat, lon: row.lon, accuracyM: row.accuracy_m, source: 'exif' };
	}
	const likes = tripImageLikes(row);
	return {
		id: row.id,
		tripId: row.trip_id,
		media: mediaApiFromRow(mediaRow),
		addedBy: row.added_by_role,
		location,
		takenAt: row.taken_at !== null ? iso(row.taken_at) : null,
		createdAt: iso(row.created_at),
		favorite: viewerRole === 'owner' ? likes.owner : likes.partner,
		likes
	};
}

const SELECT_TRIP_IMAGE = `SELECT ti.id, ti.trip_id, ti.media_id, ti.added_by, u.role AS added_by_role,
	        ti.lat, ti.lon, ti.accuracy_m, ti.location_source, ti.taken_at, ti.created_at, ti.favorited_at,
	        ti.owner_favorited_at, ti.partner_favorited_at
	 FROM trip_images ti JOIN users u ON u.id = ti.added_by`;

/** Photos in taken order, oldest first; photos with an unknown taken date come last. */
function listTripImages(tripId: string, viewerRole: Role): TripImage[] {
	const rows = db()
		.prepare(
			`${SELECT_TRIP_IMAGE}
			 WHERE ti.trip_id = ?
			 ORDER BY (ti.taken_at IS NULL) ASC, ti.taken_at ASC, ti.created_at ASC, ti.rowid ASC`
		)
		.all(tripId) as unknown as TripImageRow[];
	return rows.map((row) => rowToImage(row, viewerRole));
}

function summaryBase(row: TripRow, auth: AuthContext) {
	return {
		id: row.id,
		title: row.title,
		kind: row.kind,
		createdBy: row.created_by_role,
		notesPreview: previewOf(row.notes),
		createdAt: iso(row.created_at),
		updatedAt: iso(row.updated_at),
		canEdit: canEditTrip(row, auth)
	};
}

/**
 * Every trip ordered chronologically, newest on top: by the date the trip's latest item was
 * taken (`last_taken_at`). Trips with no dated items fall back to when they were created, and
 * ties break by creation time. Each row carries counts, cover photo, time window and `canEdit`.
 */
export function listTrips(auth: AuthContext): TripSummary[] {
	const rows = db()
		.prepare(
			`SELECT t.id, t.title, t.kind, t.created_by, u.role AS created_by_role, t.notes, t.created_at, t.updated_at,
			        (SELECT COUNT(*) FROM trip_images ti WHERE ti.trip_id = t.id) AS image_count,
			        (SELECT COUNT(*) FROM trip_images ti JOIN media m ON m.id = ti.media_id
			          WHERE ti.trip_id = t.id AND m.mime LIKE 'video/%') AS video_count,
			        (SELECT COUNT(*) FROM trip_images ti WHERE ti.trip_id = t.id AND ti.lat IS NOT NULL) AS located_count,
			        (SELECT MIN(ti.taken_at) FROM trip_images ti
			          WHERE ti.trip_id = t.id AND ti.taken_at IS NOT NULL) AS first_taken_at,
			        (SELECT MAX(ti.taken_at) FROM trip_images ti
			          WHERE ti.trip_id = t.id AND ti.taken_at IS NOT NULL) AS last_taken_at,
			        (SELECT ti.media_id FROM trip_images ti WHERE ti.trip_id = t.id
			          ORDER BY (ti.taken_at IS NULL) ASC, ti.taken_at DESC, ti.created_at DESC, ti.rowid DESC
			          LIMIT 1) AS cover_media_id
			 FROM trips t JOIN users u ON u.id = t.created_by
			 ORDER BY COALESCE(
			            (SELECT MAX(ti.taken_at) FROM trip_images ti
			              WHERE ti.trip_id = t.id AND ti.taken_at IS NOT NULL),
			            t.created_at
			          ) DESC, t.created_at DESC, t.rowid DESC`
		)
		.all() as unknown as TripListRow[];
	return rows.map((row) => {
		const cover = row.cover_media_id ? getMediaRow(row.cover_media_id) : undefined;
		const coverApi = cover ? mediaApiFromRow(cover) : null;
		return {
			...summaryBase(row, auth),
			imageCount: row.image_count,
			videoCount: row.video_count,
			locatedCount: row.located_count,
			firstTakenAt: row.first_taken_at !== null ? iso(row.first_taken_at) : null,
			lastTakenAt: row.last_taken_at !== null ? iso(row.last_taken_at) : null,
			coverThumbUrl: coverApi?.thumbUrl ?? null,
			coverFullUrl: coverApi?.fullUrl ?? null
		};
	});
}

/** One trip with its photos (oldest taken first, unknown dates last). Any signed-in member may view it. */
export function getTrip(auth: AuthContext, id: string): TripDetail {
	const row = requireTrip(id);
	const images = listTripImages(id, auth.user.role);
	// Cover = the photo taken latest (images without a taken date never outrank dated ones;
	// if none has a date, fall back to the one added last).
	let newest: TripImage | null = null;
	for (let i = images.length - 1; i >= 0; i -= 1) {
		if (images[i].takenAt !== null) {
			newest = images[i];
			break;
		}
	}
	if (!newest && images.length > 0) newest = images[images.length - 1];
	let locatedCount = 0;
	let videoCount = 0;
	// Time window: first and last dated item (photos or videos); undated items are ignored.
	let firstTaken: number | null = null;
	let lastTaken: number | null = null;
	for (const image of images) {
		if (image.location) locatedCount += 1;
		if (image.media.mime.startsWith('video/')) videoCount += 1;
		if (image.takenAt !== null) {
			const ms = Date.parse(image.takenAt);
			if (Number.isFinite(ms)) {
				if (firstTaken === null || ms < firstTaken) firstTaken = ms;
				if (lastTaken === null || ms > lastTaken) lastTaken = ms;
			}
		}
	}
	return {
		...summaryBase(row, auth),
		notes: row.notes,
		images,
		imageCount: images.length,
		videoCount,
		firstTakenAt: firstTaken !== null ? iso(firstTaken) : null,
		lastTakenAt: lastTaken !== null ? iso(lastTaken) : null,
		locatedCount,
		coverThumbUrl: newest?.media.thumbUrl ?? null,
		coverFullUrl: newest?.media.fullUrl ?? null
	};
}

export interface CreateTripInput {
	title: string;
	kind: TripKind;
	notes?: string;
}

export function createTrip(auth: AuthContext, input: CreateTripInput): TripDetail {
	const title = input.title.trim();
	if (title.length < 1 || title.length > TRIP_TITLE_MAX) {
		throw new ApiError(400, 'validation_error', `Trip name must be between 1 and ${TRIP_TITLE_MAX} characters.`);
	}
	if (input.kind !== 'personal' && input.kind !== 'duo') {
		throw new ApiError(400, 'validation_error', 'Trip kind must be "personal" or "duo".');
	}
	const notes = input.notes ?? '';
	const id = newId('trip', 12);
	const now = Date.now();
	db()
		.prepare(
			'INSERT INTO trips (id, title, kind, created_by, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
		)
		.run(id, title, input.kind, auth.user.id, notes, now, now);
	return getTrip(auth, id);
}

export interface UpdateTripInput {
	title?: string;
	/** Free-form; no length limit. */
	notes?: string;
}

export function updateTrip(auth: AuthContext, id: string, patch: UpdateTripInput): TripDetail {
	const trip = requireTrip(id);
	requireOwner(trip, auth);
	const title = patch.title !== undefined ? patch.title.trim() : trip.title;
	if (title.length < 1 || title.length > TRIP_TITLE_MAX) {
		throw new ApiError(400, 'validation_error', `Trip name must be between 1 and ${TRIP_TITLE_MAX} characters.`);
	}
	const notes = patch.notes !== undefined ? patch.notes : trip.notes;
	db()
		.prepare('UPDATE trips SET title = ?, notes = ?, updated_at = ? WHERE id = ?')
		.run(title, notes, Date.now(), id);
	return getTrip(auth, id);
}

/** Delete a trip and its photos (files are removed when nothing else references the media). */
export async function deleteTrip(auth: AuthContext, id: string): Promise<void> {
	const trip = requireTrip(id);
	requireOwner(trip, auth);
	const mediaIds = (
		db().prepare('SELECT media_id FROM trip_images WHERE trip_id = ?').all(id) as Array<{ media_id: string }>
	).map((row) => row.media_id);
	tx((database) => {
		database.prepare('DELETE FROM trips WHERE id = ?').run(id);
	});
	for (const mediaId of mediaIds) {
		await deleteMediaIfUnreferenced(mediaId);
	}
}

export interface AddTripImageInput {
	mediaId: string;
	/** Location from the image's own GPS tags only (never the uploader's current location). */
	location?: {
		lat: number;
		lon: number;
		accuracyM?: number | null;
		source: 'exif';
	} | null;
	/** When the photo was taken (ISO date-time, from the image's own date); null/omitted = unknown. */
	takenAt?: string | null;
}

/**
 * Attach a freshly uploaded media item to a trip. Only the trip's owner(s) may add photos:
 * the creator of a personal trip, or either person on a duo trip. The photo must be the
 * uploader's own upload and not already used by a message or another trip.
 *
 * Metadata comes from the image itself: EXIF GPS for the location (a 'device' source is rejected
 * — the uploader's current location/time are never used) and the image's capture date for takenAt.
 */
export function addTripImage(auth: AuthContext, tripId: string, input: AddTripImageInput): TripImage {
	const trip = requireTrip(tripId);
	requireOwner(trip, auth);
	const media = getMediaRow(input.mediaId);
	if (!media || media.sender_id !== auth.user.id) {
		throw new ApiError(400, 'validation_error', 'That photo could not be found. Try uploading it again.');
	}
	const sent = db().prepare('SELECT seq FROM messages WHERE media_id = ?').get(input.mediaId) as
		| { seq: number }
		| undefined;
	if (sent) throw new ApiError(409, 'conflict', 'That photo was already sent in a message.');
	const inTrip = db().prepare('SELECT trip_id FROM trip_images WHERE media_id = ?').get(input.mediaId) as
		| { trip_id: string }
		| undefined;
	if (inTrip) throw new ApiError(409, 'conflict', 'That photo is already in a trip.');

	const location = input.location ?? null;
	if (location && location.source !== 'exif') {
		throw new ApiError(
			400,
			'validation_error',
			'Trip photos only keep the location from the image’s own GPS tags — the uploader’s current location is never used.'
		);
	}
	let takenAt: number | null = null;
	if (input.takenAt !== undefined && input.takenAt !== null) {
		const parsed = Date.parse(input.takenAt);
		if (!Number.isFinite(parsed)) {
			throw new ApiError(400, 'validation_error', 'takenAt must be an ISO date-time (when the photo was taken).');
		}
		takenAt = Math.round(parsed);
	}

	const id = newId('timg', 12);
	const now = Date.now();
	// Trip uploads are normally uploaded straight into `trips/<tripId>/`, but media uploaded
	// without a tripId (older clients) or moved between trips is relocated here before linking.
	const targetKey = tripStorageKey(tripId, media.id);
	const relocation = relocateMediaFiles(media, targetKey);
	try {
		tx((database) => {
			if (relocation) {
				database.prepare('UPDATE media SET storage_key = ? WHERE id = ?').run(targetKey, media.id);
				database.prepare('DELETE FROM media_cache WHERE media_id = ?').run(media.id);
			}
			database
				.prepare(
					`INSERT INTO trip_images
					   (id, trip_id, media_id, added_by, lat, lon, accuracy_m, location_source, taken_at, created_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
				)
				.run(
					id,
					tripId,
					input.mediaId,
					auth.user.id,
					location?.lat ?? null,
					location?.lon ?? null,
					location?.accuracyM ?? null,
					location ? 'exif' : null,
					takenAt,
					now
				);
			database.prepare('UPDATE trips SET updated_at = ? WHERE id = ?').run(now, tripId);
		});
	} catch (err) {
		if (relocation) revertMediaRelocation(media, relocation);
		throw err;
	}
	const row = db().prepare(`${SELECT_TRIP_IMAGE} WHERE ti.id = ?`).get(id) as unknown as TripImageRow;
	return rowToImage(row, auth.user.role);
}

/**
 * Like / unlike one trip photo or video for the signed-in caller. Each person has their own like
 * timestamp (`owner_favorited_at` / `partner_favorited_at`): any signed-in member can like or
 * unlike any item of any trip they can see (personal trips included — it does not edit the trip's
 * content or ownership, and never changes the other person's like). Re-liking keeps the first like
 * time for that person.
 */
export function setTripImageFavorite(
	auth: AuthContext,
	tripId: string,
	imageId: string,
	favorite: boolean
): TripImage {
	requireTrip(tripId);
	const column = tripImageLikeColumn(auth.user.role);
	const row = db()
		.prepare(`SELECT id, ${column} AS liked_at FROM trip_images WHERE id = ? AND trip_id = ?`)
		.get(imageId, tripId) as { id: string; liked_at: number | null } | undefined;
	if (!row) throw new ApiError(404, 'not_found', 'That photo could not be found.');
	const next = favorite ? (row.liked_at ?? Date.now()) : null;
	db().prepare(`UPDATE trip_images SET ${column} = ? WHERE id = ?`).run(next, imageId);
	const updated = db().prepare(`${SELECT_TRIP_IMAGE} WHERE ti.id = ?`).get(imageId) as unknown as TripImageRow;
	return rowToImage(updated, auth.user.role);
}

interface TripHistoryRow extends TripImageRow {
	trip_title: string;
	trip_kind: TripKind;
}

export interface TripHistoryQuery {
	/** Page size (1–200; default 50). */
	limit?: number;
	/** Cursor from the previous page's `nextCursor` (older items only). */
	before?: string | null;
	/** Caller's role (decides `favorite` and the me/other like filter columns). Defaults to owner. */
	viewerRole?: Role;
	/** Filter to items liked by the caller (`me`), the other person (`other`) or both. */
	likedBy?: LikeFilter | null;
	/** Legacy alias for `likedBy: 'me'` (the old Favorites filter, now "Liked by you"). */
	favoritesOnly?: boolean;
}

export interface TripHistoryPage {
	items: TripHistoryItem[];
	hasMore: boolean;
	/** Pass as `before` for the next older page; null when there are no more items. */
	nextCursor: string | null;
}

/** Keyset cursor for the history list order: (taken_at ?? created_at) DESC, created_at DESC, id DESC. */
export function tripHistoryCursor(item: Pick<TripImage, 'takenAt' | 'createdAt' | 'id'>): string {
	const sortMs = Date.parse(item.takenAt ?? item.createdAt);
	const createdMs = Date.parse(item.createdAt);
	return `${Number.isFinite(sortMs) ? sortMs : 0}:${Number.isFinite(createdMs) ? createdMs : 0}:${item.id}`;
}

export function parseTripHistoryCursor(
	raw: string
): { sortMs: number; createdMs: number; id: string } | null {
	const match = /^(\d{1,16}):(\d{1,16}):(timg_[A-Za-z0-9_-]{4,64})$/.exec(raw.trim());
	if (!match) return null;
	const sortMs = Number(match[1]);
	const createdMs = Number(match[2]);
	if (!Number.isSafeInteger(sortMs) || !Number.isSafeInteger(createdMs)) return null;
	return { sortMs, createdMs, id: match[3] };
}

/**
 * One page of every photo and video added to any trip (all trips are visible to both people),
 * newest first by the date it was taken (undated items fall back to when they were added), with
 * the trip title/kind and its favorite flag. Feeds the History timeline when the user's
 * `includeTripMediaInTimeline` setting is on. Keyset-paged with `before` (50 per page by default)
 * so a huge trip archive never has to be sent in one response.
 */
export function listTripMediaForHistoryPage(query: TripHistoryQuery = {}): TripHistoryPage {
	const limit = Math.min(200, Math.max(1, Math.round(query.limit ?? 50)));
	const viewerRole: Role = query.viewerRole ?? 'owner';
	const otherRole: Role = viewerRole === 'owner' ? 'partner' : 'owner';
	const filter: LikeFilter | null = query.likedBy ?? (query.favoritesOnly ? 'me' : null);
	let favClause = '';
	if (filter === 'me') favClause = ` AND ti.${tripImageLikeColumn(viewerRole)} IS NOT NULL`;
	else if (filter === 'other') favClause = ` AND ti.${tripImageLikeColumn(otherRole)} IS NOT NULL`;
	else if (filter === 'both') {
		favClause = ' AND ti.owner_favorited_at IS NOT NULL AND ti.partner_favorited_at IS NOT NULL';
	}
	let cursorClause = '';
	let cursorParams: Array<number | string> = [];
	if (query.before) {
		const cursor = parseTripHistoryCursor(query.before);
		if (!cursor) {
			throw new ApiError(400, 'validation_error', 'before must be a cursor returned by this endpoint.');
		}
		cursorClause = ` AND (COALESCE(ti.taken_at, ti.created_at) < ?
			OR (COALESCE(ti.taken_at, ti.created_at) = ? AND (ti.created_at < ? OR (ti.created_at = ? AND ti.id < ?))))`;
		cursorParams = [cursor.sortMs, cursor.sortMs, cursor.createdMs, cursor.createdMs, cursor.id];
	}
	const rows = db()
		.prepare(
			`SELECT ti.id, ti.trip_id, ti.media_id, ti.added_by, u.role AS added_by_role,
			        ti.lat, ti.lon, ti.accuracy_m, ti.location_source, ti.taken_at, ti.created_at, ti.favorited_at,
			        ti.owner_favorited_at, ti.partner_favorited_at,
			        t.title AS trip_title, t.kind AS trip_kind
			 FROM trip_images ti
			 JOIN trips t ON t.id = ti.trip_id
			 JOIN users u ON u.id = ti.added_by
			 WHERE 1 = 1${favClause}${cursorClause}
			 ORDER BY COALESCE(ti.taken_at, ti.created_at) DESC, ti.created_at DESC, ti.id DESC
			 LIMIT ?`
		)
		.all(...cursorParams, limit + 1) as unknown as TripHistoryRow[];
	const hasMore = rows.length > limit;
	const items = rows.slice(0, limit).map((row) => ({
		...rowToImage(row, viewerRole),
		tripTitle: row.trip_title,
		tripKind: row.trip_kind
	}));
	return {
		items,
		hasMore,
		nextCursor: hasMore && items.length > 0 ? tripHistoryCursor(items[items.length - 1]) : null
	};
}

/**
 * Every photo and video added to any trip, newest taken first (capped at `limit`, default 500).
 * Convenience wrapper around `listTripMediaForHistoryPage` for callers that want a plain list.
 */
export function listTripMediaForHistory(limit = 500, viewerRole: Role = 'owner'): TripHistoryItem[] {
	return listTripMediaForHistoryPage({
		limit: Math.min(200, Math.max(1, Math.round(limit))),
		viewerRole
	}).items;
}

/** Remove one photo from a trip (owner(s) only) and delete the file when nothing else uses it. */
export async function deleteTripImage(auth: AuthContext, tripId: string, imageId: string): Promise<void> {
	const trip = requireTrip(tripId);
	requireOwner(trip, auth);
	const row = db()
		.prepare('SELECT media_id FROM trip_images WHERE id = ? AND trip_id = ?')
		.get(imageId, tripId) as { media_id: string } | undefined;
	if (!row) throw new ApiError(404, 'not_found', 'That photo could not be found.');
	tx((database) => {
		database.prepare('DELETE FROM trip_images WHERE id = ?').run(imageId);
		database.prepare('UPDATE trips SET updated_at = ? WHERE id = ?').run(Date.now(), tripId);
	});
	await deleteMediaIfUnreferenced(row.media_id);
}
