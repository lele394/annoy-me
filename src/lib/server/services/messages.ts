import { config } from '../config';
import { db, tx, type Db } from '../db';
import { ApiError } from '../http';
import { LIMITS } from '#lib/shared/constants.ts';
import type { LikeFilter } from '#lib/shared/likes.ts';
import type {
	Likes,
	Message,
	MessageKind,
	MessagesResponse,
	PhotoLocation,
	PhotoLocationSource,
	Role
} from '#lib/shared/types.ts';
import type { AuthContext } from './auth.ts';
import { deleteMediaIfUnreferenced, getMediaRow, mediaApiFromSource } from './media.ts';
import { publishLiveEvent } from './live-events.ts';
import { enqueuePushJobs, notifyPushQueued } from './push.ts';

const DRAWING_ENABLED = true;

/**
 * Interaction-log retention: keep only the newest `limit` text interactions (silent notes + notify
 * messages). Pictures, videos, drawings and voice messages are saved forever and are never pruned
 * or counted. `limit <= 0` disables pruning. Returns how many rows were deleted.
 */
export function pruneOldInteractions(
	database: Db = db(),
	limit: number = config.messageRetentionCount
): number {
	if (limit <= 0) return 0;
	const result = database
		.prepare(
			`DELETE FROM messages
			 WHERE kind IN ('silent', 'notify')
			   AND seq NOT IN (
			     SELECT seq FROM messages WHERE kind IN ('silent', 'notify') ORDER BY seq DESC LIMIT ?
			   )`
		)
		.run(limit);
	return Number(result.changes);
}

interface MessageRow {
	seq: number;
	client_id: string;
	sender_id: string;
	sender_role: Role;
	kind: MessageKind;
	body: string | null;
	media_id: string | null;
	preview: number;
	created_at: number;
	read_at: number | null;
	favorited_at: number | null;
	owner_favorited_at: number | null;
	partner_favorited_at: number | null;
	photo_lat: number | null;
	photo_lon: number | null;
	photo_accuracy_m: number | null;
	photo_location_source: PhotoLocationSource | null;
	// Media columns joined from `media` (NULL when the message has no media row).
	md_id: string | null;
	md_mime: string | null;
	md_width: number | null;
	md_height: number | null;
	md_size_bytes: number | null;
	md_sha256: string | null;
	md_storage_key: string | null;
	md_duration_ms: number | null;
	md_thumb_size_bytes: number | null;
}

// One query per page: media columns are joined so serialising a message never triggers a
// per-message `SELECT * FROM media` (the old N+1).
const SELECT_MESSAGE = `
	SELECT m.seq, m.client_id, m.sender_id, u.role AS sender_role, m.kind, m.body,
	       m.media_id, m.preview, m.created_at, m.read_at, m.favorited_at,
	       m.owner_favorited_at, m.partner_favorited_at,
	       m.photo_lat, m.photo_lon, m.photo_accuracy_m, m.photo_location_source,
	       md.id AS md_id, md.mime AS md_mime, md.width AS md_width, md.height AS md_height,
	       md.size_bytes AS md_size_bytes, md.sha256 AS md_sha256,
	       md.storage_key AS md_storage_key, md.duration_ms AS md_duration_ms,
	       md.thumb_size_bytes AS md_thumb_size_bytes
	FROM messages m
	JOIN users u ON u.id = m.sender_id
	LEFT JOIN media md ON md.id = m.media_id`;

/** Like timestamp column for a role. */
export function messageLikeColumn(role: Role): 'owner_favorited_at' | 'partner_favorited_at' {
	return role === 'owner' ? 'owner_favorited_at' : 'partner_favorited_at';
}

function messageLikes(row: MessageRow): Likes {
	return {
		owner: row.owner_favorited_at !== null,
		partner: row.partner_favorited_at !== null
	};
}

function rowToLocation(row: MessageRow): PhotoLocation | null {
	if (row.photo_lat === null || row.photo_lon === null) return null;
	return {
		lat: row.photo_lat,
		lon: row.photo_lon,
		accuracyM: row.photo_accuracy_m,
		source: row.photo_location_source === 'exif' ? 'exif' : 'device'
	};
}

function rowToMessage(row: MessageRow, viewerRole: Role): Message {
	let media = null;
	if (row.md_id) {
		media = mediaApiFromSource({
			id: row.md_id,
			mime: row.md_mime ?? 'image/jpeg',
			width: row.md_width ?? 0,
			height: row.md_height ?? 0,
			size_bytes: row.md_size_bytes ?? 0,
			sha256: row.md_sha256 ?? '',
			storage_key: row.md_storage_key ?? '',
			duration_ms: row.md_duration_ms,
			thumb_size_bytes: row.md_thumb_size_bytes
		});
	}
	const likes = messageLikes(row);
	return {
		seq: row.seq,
		clientId: row.client_id,
		sender: row.sender_role,
		kind: row.kind,
		body: row.body,
		media,
		preview: row.preview === 1,
		createdAt: new Date(row.created_at).toISOString(),
		readAt: row.read_at !== null ? new Date(row.read_at).toISOString() : null,
		location: rowToLocation(row),
		favorite: viewerRole === 'owner' ? likes.owner : likes.partner,
		likes
	};
}

function getMessageRow(seq: number): MessageRow | undefined {
	return db().prepare(`${SELECT_MESSAGE} WHERE m.seq = ?`).get(seq) as MessageRow | undefined;
}

/** Unread = messages from the other person that this user has not read yet. */
export function getUnreadCount(userId: string): number {
	const row = db()
		.prepare('SELECT COUNT(*) AS n FROM messages WHERE sender_id != ? AND read_at IS NULL')
		.get(userId) as { n: number };
	return row.n;
}

function latestSeq(): number {
	const row = db().prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM messages').get() as { m: number };
	return row.m;
}

export interface MessageListQuery {
	after?: number;
	before?: number;
	limit: number;
}

/**
 * The thread is shared: both people see every message (reciprocal chat).
 * `after` = live sync cursor, `before` = older page, neither = newest page.
 */
export function listMessages(auth: AuthContext, query: MessageListQuery): MessagesResponse {
	const { after, before, limit } = query;
	if (after !== undefined && before !== undefined) {
		throw new ApiError(400, 'validation_error', 'Do not combine "after" and "before".');
	}

	let rows: MessageRow[];
	let hasMore = false;
	if (after !== undefined) {
		rows = db()
			.prepare(`${SELECT_MESSAGE} WHERE m.seq > ? ORDER BY m.seq ASC LIMIT ?`)
			.all(after, limit + 1) as unknown as MessageRow[];
		hasMore = rows.length > limit;
		rows = rows.slice(0, limit);
	} else if (before !== undefined) {
		rows = db()
			.prepare(`${SELECT_MESSAGE} WHERE m.seq < ? ORDER BY m.seq DESC LIMIT ?`)
			.all(before, limit + 1) as unknown as MessageRow[];
		hasMore = rows.length > limit;
		rows = rows.slice(0, limit).reverse();
	} else {
		rows = db()
			.prepare(`${SELECT_MESSAGE} ORDER BY m.seq DESC LIMIT ?`)
			.all(limit + 1) as unknown as MessageRow[];
		hasMore = rows.length > limit;
		rows = rows.slice(0, limit).reverse();
	}
	return {
		messages: rows.map((row) => rowToMessage(row, auth.user.role)),
		hasMore,
		latestSeq: latestSeq(),
		unreadCount: getUnreadCount(auth.user.id),
		serverTime: new Date().toISOString()
	};
}

export function getMessageFor(auth: AuthContext, seq: number): Message | null {
	const row = getMessageRow(seq);
	return row ? rowToMessage(row, auth.user.role) : null;
}

/**
 * The newest picture or drawing (photo, video or drawing with stored media) from either person,
 * for Home's "Last media" widget. Voice messages and text interactions never match; null when
 * nothing visual has been sent yet.
 */
export function getLatestMediaMessage(viewerRole: Role): Message | null {
	const row = db()
		.prepare(
			`${SELECT_MESSAGE} WHERE m.kind IN ('picture', 'drawing') AND m.media_id IS NOT NULL ORDER BY m.seq DESC LIMIT 1`
		)
		.get() as MessageRow | undefined;
	return row ? rowToMessage(row, viewerRole) : null;
}

export interface CreateMessageInput {
	clientId: string;
	kind: MessageKind;
	body?: string | null;
	mediaId?: string | null;
	preview?: boolean;
	location?: {
		lat: number;
		lon: number;
		accuracyM?: number | null;
		source: PhotoLocationSource;
	} | null;
}

export interface CreateMessageResult {
	message: Message;
	replayed: boolean;
}

function validateMessageInput(auth: AuthContext, input: CreateMessageInput) {
	const isOwner = auth.user.role === 'owner';
	if (input.kind === 'drawing' && !DRAWING_ENABLED) {
		throw new ApiError(400, 'validation_error', 'Drawings are not available yet.');
	}
	const trimmedBody = (input.body ?? '').trim();
	const mediaId = input.mediaId ?? null;
	const kindNoun =
		input.kind === 'drawing' ? 'drawing' : input.kind === 'voice' ? 'voice message' : 'picture';

	let location: PhotoLocation | null = null;
	if (input.location) {
		if (input.kind !== 'picture') {
			throw new ApiError(400, 'validation_error', 'Only pictures can carry a location.');
		}
		location = {
			lat: input.location.lat,
			lon: input.location.lon,
			accuracyM: input.location.accuracyM ?? null,
			source: input.location.source
		};
	}

	if (input.kind === 'silent' || input.kind === 'notify') {
		if (mediaId) {
			throw new ApiError(400, 'validation_error', 'This message kind does not take a picture.');
		}
		if (trimmedBody.length < 1 || trimmedBody.length > LIMITS.maxTextLength) {
			throw new ApiError(
				400,
				'validation_error',
				`Message text must be between 1 and ${LIMITS.maxTextLength} characters.`
			);
		}
		return {
			body: trimmedBody as string | null,
			mediaId: null as string | null,
			preview: input.kind === 'silent' ? false : (input.preview ?? true),
			location: null as PhotoLocation | null
		};
	}

	// picture / drawing / voice
	if (!mediaId) {
		throw new ApiError(400, 'validation_error', `A ${kindNoun} is required for this message.`);
	}
	if (trimmedBody.length > LIMITS.maxCaptionLength) {
		throw new ApiError(
			400,
			'validation_error',
			`Caption must be at most ${LIMITS.maxCaptionLength} characters.`
		);
	}
	const media = getMediaRow(mediaId);
	if (!media || (media.sender_id !== auth.user.id && !isOwner)) {
		throw new ApiError(
			400,
			'validation_error',
			`The ${kindNoun} could not be found. Try uploading it again.`
		);
	}
	if (input.kind === 'voice') {
		if (!media.mime.startsWith('audio/')) {
			throw new ApiError(400, 'validation_error', 'A voice message must be an audio recording.');
		}
	} else if (input.kind === 'drawing') {
		if (media.mime.startsWith('audio/')) {
			throw new ApiError(
				400,
				'validation_error',
				'A drawing must be an image — voice recordings can only be sent as voice messages.'
			);
		}
		if (media.mime.startsWith('video/')) {
			throw new ApiError(400, 'validation_error', 'A drawing must be an image.');
		}
	} else {
		// Picture messages carry a photo (image/*) or a video (video/*), never a voice recording.
		if (media.mime.startsWith('audio/')) {
			throw new ApiError(
				400,
				'validation_error',
				'A picture must be a photo or video — voice recordings can only be sent as voice messages.'
			);
		}
		if (!media.mime.startsWith('image/') && !media.mime.startsWith('video/')) {
			throw new ApiError(400, 'validation_error', 'A picture must be a photo or video.');
		}
		// Photos can save a location (EXIF or the sender's device); videos have no location.
		if (location && media.mime.startsWith('video/')) {
			throw new ApiError(400, 'validation_error', 'Only photos can carry a location — videos are sent without one.');
		}
	}
	const mediaNoun = input.kind === 'picture' && media.mime.startsWith('video/') ? 'video' : kindNoun;
	const attached = db()
		.prepare('SELECT seq FROM messages WHERE media_id = ?')
		.get(mediaId) as { seq: number } | undefined;
	if (attached) {
		throw new ApiError(409, 'conflict', `That ${mediaNoun} has already been sent.`);
	}
	const inTrip = db()
		.prepare('SELECT trip_id FROM trip_images WHERE media_id = ?')
		.get(mediaId) as { trip_id: string } | undefined;
	if (inTrip) {
		throw new ApiError(409, 'conflict', `That ${mediaNoun} is already in a trip.`);
	}
	return {
		body: trimmedBody.length ? trimmedBody : null,
		mediaId,
		preview: input.preview ?? true,
		location
	};
}

export function createMessage(auth: AuthContext, input: CreateMessageInput): CreateMessageResult {
	const existing = db()
		.prepare(`${SELECT_MESSAGE} WHERE m.client_id = ?`)
		.get(input.clientId) as MessageRow | undefined;
	if (existing) {
		if (existing.sender_id !== auth.user.id) {
			throw new ApiError(409, 'conflict', 'That request id was already used.');
		}
		return { message: rowToMessage(existing, auth.user.role), replayed: true };
	}

	const validated = validateMessageInput(auth, input);
	const now = Date.now();
	try {
		const seq = tx((database) => {
			const result = database
				.prepare(
					`INSERT INTO messages
					   (client_id, sender_id, kind, body, media_id, preview, created_at,
					    photo_lat, photo_lon, photo_accuracy_m, photo_location_source)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
				)
				.run(
					input.clientId,
					auth.user.id,
					input.kind,
					validated.body,
					validated.mediaId,
					validated.preview ? 1 : 0,
					now,
					validated.location?.lat ?? null,
					validated.location?.lon ?? null,
					validated.location?.accuracyM ?? null,
					validated.location?.source ?? null
				);
			const newSeq = Number(result.lastInsertRowid);
			enqueuePushJobs(
				database,
				{
					seq: newSeq,
					kind: input.kind,
					body: validated.body,
					preview: validated.preview,
					senderId: auth.user.id
				},
				now
			);
			// Keep the interaction log bounded right away (no-op for pictures/drawings and when the
			// limit is 0). The hourly maintenance tick runs it too, e.g. after the limit is lowered.
			pruneOldInteractions(database);
			return newSeq;
		});
		// Committed: wake the push worker immediately (no waiting for the timer tick) and tell
		// every other open app (both people, other devices) to refresh its thread now.
		notifyPushQueued();
		publishLiveEvent({ v: 1, type: 'message', seq }, { sourceDeviceId: auth.device.id });
		const row = getMessageRow(seq);
		if (!row) throw new ApiError(500, 'internal_error', 'Message was not stored');
		return { message: rowToMessage(row, auth.user.role), replayed: false };
	} catch (err) {
		// Concurrent replay of the same clientId: return the stored message.
		const message = (err as Error).message ?? '';
		if (/UNIQUE/i.test(message)) {
			const raced = db()
				.prepare(`${SELECT_MESSAGE} WHERE m.client_id = ?`)
				.get(input.clientId) as MessageRow | undefined;
			if (raced && raced.sender_id === auth.user.id) {
				return { message: rowToMessage(raced, auth.user.role), replayed: true };
			}
			throw new ApiError(409, 'conflict', 'That request id was already used.');
		}
		throw err;
	}
}

/**
 * High-water mark: marks every message from the other person with `seq <= upTo` as read.
 * Calling it for your own messages is a no-op (you cannot mark your own message read).
 */
export function markRead(auth: AuthContext, upTo: number): { unreadCount: number } {
	db()
		.prepare(
			'UPDATE messages SET read_at = ? WHERE sender_id != ? AND read_at IS NULL AND seq <= ?'
		)
		.run(Date.now(), auth.user.id, upTo);
	return { unreadCount: getUnreadCount(auth.user.id) };
}

export async function deleteMessage(auth: AuthContext, seq: number): Promise<void> {
	const row = getMessageRow(seq);
	if (!row) throw new ApiError(404, 'not_found', 'Message not found.');
	// Same experience for both people: either of you can delete any message in the shared thread.
	void auth;
	tx((database) => {
		database.prepare('DELETE FROM messages WHERE seq = ?').run(seq);
	});
	if (row.media_id) {
		await deleteMediaIfUnreferenced(row.media_id);
	}
}

/**
 * Like / unlike a picture, drawing or voice message for the signed-in caller. Each person has
 * their own like timestamp (`owner_favorited_at` / `partner_favorited_at`): either signed-in
 * member can like or unlike any picture/video/doodle/voice message for themselves (the other
 * person's like is never changed; quiet notes/notifications cannot be liked). Re-liking keeps the
 * first like time for that person.
 */
export function setMessageFavorite(auth: AuthContext, seq: number, favorite: boolean): Message {
	const row = getMessageRow(seq);
	if (!row) throw new ApiError(404, 'not_found', 'Message not found.');
	if (row.kind !== 'picture' && row.kind !== 'drawing' && row.kind !== 'voice') {
		throw new ApiError(400, 'validation_error', 'Only pictures, videos, doodles and voice messages can be liked.');
	}
	const column = messageLikeColumn(auth.user.role);
	const current = column === 'owner_favorited_at' ? row.owner_favorited_at : row.partner_favorited_at;
	const next = favorite ? (current ?? Date.now()) : null;
	db().prepare(`UPDATE messages SET ${column} = ? WHERE seq = ?`).run(next, seq);
	return rowToMessage(getMessageRow(seq)!, auth.user.role);
}

export interface PhotoHistoryQuery {
	before?: number;
	limit: number;
	/** Caller's role (decides `favorite` and the me/other like filter columns). Defaults to owner. */
	viewerRole?: Role;
	/** Filter to items liked by the caller (`me`), the other person (`other`) or both. */
	likedBy?: LikeFilter | null;
	/** Legacy alias for `likedBy: 'me'` (the old Favorites filter, now "Liked by you"). */
	favoritesOnly?: boolean;
}

/**
 * Every picture, drawing **and voice message** sent by either person (newest first), with media
 * info, both people's likes (`likes`), the caller's own like (`favorite`) and the saved location
 * of pictures. Feeds the History timeline: pictures, videos, doodles and voice messages appear as
 * tiles and the list can be filtered to items liked by you, by the other person, or by both
 * (`likedBy`). Only photos can carry a location, so the map naturally only picks up located
 * photos.
 */
export function listPhotoHistory(query: PhotoHistoryQuery): { photos: Message[]; hasMore: boolean } {
	const { before, limit } = query;
	const viewerRole: Role = query.viewerRole ?? 'owner';
	const otherRole: Role = viewerRole === 'owner' ? 'partner' : 'owner';
	const filter: LikeFilter | null = query.likedBy ?? (query.favoritesOnly ? 'me' : null);
	let likeClause = '';
	if (filter === 'me') likeClause = ` AND m.${messageLikeColumn(viewerRole)} IS NOT NULL`;
	else if (filter === 'other') likeClause = ` AND m.${messageLikeColumn(otherRole)} IS NOT NULL`;
	else if (filter === 'both') {
		likeClause = ' AND m.owner_favorited_at IS NOT NULL AND m.partner_favorited_at IS NOT NULL';
	}
	let rows: MessageRow[];
	if (before !== undefined) {
		rows = db()
			.prepare(
				`${SELECT_MESSAGE} WHERE m.kind IN ('picture', 'drawing', 'voice')${likeClause} AND m.seq < ? ORDER BY m.seq DESC LIMIT ?`
			)
			.all(before, limit + 1) as unknown as MessageRow[];
	} else {
		rows = db()
			.prepare(
				`${SELECT_MESSAGE} WHERE m.kind IN ('picture', 'drawing', 'voice')${likeClause} ORDER BY m.seq DESC LIMIT ?`
			)
			.all(limit + 1) as unknown as MessageRow[];
	}
	const hasMore = rows.length > limit;
	return { photos: rows.slice(0, limit).map((row) => rowToMessage(row, viewerRole)), hasMore };
}
