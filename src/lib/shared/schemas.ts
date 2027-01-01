import { z } from 'zod';
import { LIMITS } from './constants.ts';
import { SPICY_KDF, SPICY_MIN_CIPHER_BYTES, isValidBase64Within } from './spicy-crypto.ts';
import { isAllowedPushEndpoint } from './push-endpoints.ts';
import { GAME_IDS } from './games/types.ts';

const trimmed = (min: number, max: number) =>
	z
		.string()
		.transform((s) => s.trim())
		.pipe(z.string().min(min).max(max));

export const PlatformSchema = z.enum(['ios', 'android', 'other']);
export const RoleSchema = z.enum(['owner', 'partner']);
export const MessageKindSchema = z.enum(['silent', 'notify', 'picture', 'drawing', 'voice']);

export const RedeemSchema = z.object({
	code: z.string().min(10).max(200),
	deviceName: trimmed(1, 60),
	platform: PlatformSchema.optional(),
	displayName: trimmed(1, 40).optional()
});

/** Fresh-install onboarding: the first person picks their own name and names this device. */
export const FirstAccountSchema = z.object({
	displayName: trimmed(1, 40),
	deviceName: trimmed(1, 60),
	platform: PlatformSchema.optional()
});

/** In-app "Reset install": requires typing RESET so it can never fire by accident. */
export const InstallResetSchema = z.object({
	confirm: z
		.string()
		.trim()
		.refine((value) => value === 'RESET', { message: 'Type RESET to confirm the reset.' })
});

export const TripPhotoOrderSchema = z.enum(['oldest', 'newest']);

/** Six-digit hex colour ("#rrggbb"), stored lowercase. */
export const AccentColorSchema = z
	.string()
	.trim()
	.regex(/^#[0-9a-fA-F]{6}$/, 'accentColor must be a hex colour like #6b9bff')
	.transform((value) => value.toLowerCase());

export const ProfilePatchSchema = z
	.object({
		displayName: trimmed(1, 40).optional(),
		historyMapLimit: z
			.number()
			.int()
			.min(LIMITS.historyMapLimitMin)
			.max(LIMITS.historyMapLimitMax)
			.optional(),
		tripPhotoOrder: TripPhotoOrderSchema.optional(),
		includeTripMediaInTimeline: z.boolean().optional(),
		timelineWindow: z
			.number()
			.int()
			.min(LIMITS.timelineWindowMin)
			.max(LIMITS.timelineWindowMax)
			.optional(),
		timelineStep: z
			.number()
			.int()
			.min(LIMITS.timelineStepMin)
			.max(LIMITS.timelineStepMax)
			.optional(),
		spicyLockMinutes: z
			.number()
			.int()
			.min(LIMITS.spicyLockMinutesMin)
			.max(LIMITS.spicyLockMinutesMax)
			.optional(),
		spicyNotifications: z.boolean().optional(),
		accentColor: AccentColorSchema.optional()
	})
	.refine(
		(value) =>
			value.displayName !== undefined ||
			value.historyMapLimit !== undefined ||
			value.tripPhotoOrder !== undefined ||
			value.includeTripMediaInTimeline !== undefined ||
			value.timelineWindow !== undefined ||
			value.timelineStep !== undefined ||
			value.spicyLockMinutes !== undefined ||
			value.spicyNotifications !== undefined ||
			value.accentColor !== undefined,
		{
			message:
				'Provide a displayName, historyMapLimit, tripPhotoOrder, includeTripMediaInTimeline, timelineWindow, timelineStep, spicyLockMinutes, spicyNotifications or accentColor to update'
		}
	);

/** Heart / unheart a picture, drawing or trip photo/video. */
export const FavoritePatchSchema = z.object({
	favorite: z.boolean()
});

const CHAT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CHAT_BLOB_ID_RE = /^chb_[A-Za-z0-9_-]{8,64}$/;

/** One encrypted Chat envelope (base64 ciphertext + optional own encrypted relay blob ids). */
export const ChatEnvelopeCreateSchema = z.object({
	id: z.string().regex(CHAT_ID_RE, 'id must be 8–64 URL-safe characters'),
	ciphertext: z
		.string()
		.refine(
			(value) => value.length >= 40 && isValidBase64Within(value, LIMITS.chatMaxEnvelopeBytes),
			`ciphertext must be base64 between ${SPICY_MIN_CIPHER_BYTES} and ${LIMITS.chatMaxEnvelopeBytes} bytes.`
		),
	blobIds: z
		.array(z.string().regex(CHAT_BLOB_ID_RE, 'blobIds must be ids returned by /api/v1/chat/blobs'))
		.max(LIMITS.chatMaxBlobsPerEnvelope)
		.default([])
		.refine((ids) => new Set(ids).size === ids.length, 'blobIds must be unique'),
	/**
	 * Optional encrypted push-notification preview line (base64 AES-GCM ciphertext under the
	 * per-vault chat notification subkey). The server cannot read it; it only relays it in the
	 * push payload so the recipient's service worker can decrypt + append it locally.
	 */
	preview: z
		.string()
		.refine(
			(value) =>
				value.length >= 40 && isValidBase64Within(value, LIMITS.chatNotifyPreviewMaxBytes),
			`preview must be base64 of at most ${LIMITS.chatNotifyPreviewMaxBytes} bytes.`
		)
		.optional()
});

/** Chat-tab presence heartbeat (`active: false` on hide/unmount). */
export const ChatPresenceSchema = z.object({
	active: z.boolean()
});

/**
 * Ephemeral encrypted Chat typing signal (AES-GCM ciphertext under the Chat key, base64). Never
 * stored in envelopes or queued for push; the server relays it live and forgets it within seconds.
 */
export const ChatTypingSendSchema = z.object({
	ciphertext: z.string().refine(
		(value) => value.length >= 40 && isValidBase64Within(value, LIMITS.chatTypingMaxCipherBytes),
		`ciphertext must be base64 of at most ${LIMITS.chatTypingMaxCipherBytes} bytes.`
	)
});

/** Acknowledge that this device has stored (and decrypted) the listed envelopes. */
export const ChatAckSchema = z.object({
	ids: z.array(z.string().regex(CHAT_ID_RE)).min(1).max(200)
});

/** Set the shared "until we see each other again" countdown (label optional, target must be future). */
export const CountdownSetSchema = z.object({
	targetAt: z.iso.datetime({ offset: true }),
	label: z.string().trim().max(LIMITS.countdownLabelMax).optional()
});

// ---------------------------------------------------------------------------------------------
// Spicy (E2E encrypted). The server only validates that these are base64 blobs of plausible size;
// it cannot read any of them.
// ---------------------------------------------------------------------------------------------

function validBase64Size(value: string, minBytes: number, maxBytes: number): boolean {
	if (!isValidBase64Within(value, maxBytes)) return false;
	const bytes = (value.length / 4) * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
	return bytes >= minBytes;
}

const base64Field = (minBytes: number, maxBytes: number, label: string) =>
	z
		.string()
		.refine(
			(value) => validBase64Size(value, minBytes, maxBytes),
			`${label} must be base64 between ${minBytes} and ${maxBytes} bytes.`
		);

/** Public key material: PBKDF2 parameters + the wrapped content key (all non-secret ciphertext). */
export const SpicyKeyPutSchema = z.object({
	kdf: z.literal(SPICY_KDF).optional(),
	iterations: z
		.number()
		.int()
		.min(LIMITS.spicyIterationsMin)
		.max(LIMITS.spicyIterationsMax),
	salt: base64Field(16, 64, 'salt'),
	wrappedCek: base64Field(44, 256, 'wrappedCek')
});

/** Encrypted note body (base64 of IV || ciphertext). */
export const SpicyNoteBodySchema = z.object({
	body: base64Field(28, LIMITS.spicyMaxNoteBytes, 'body')
});

/** Spiciness grade on a Spicy picture: a whole number 0–5 (given by the person who didn't add it). */
export const SpicyRatingPatchSchema = z.object({
	rating: z.number().int().min(LIMITS.spicyRatingMin).max(LIMITS.spicyRatingMax)
});

export const InviteKindSchema = z.enum(['person', 'device']);

export const InviteCreateSchema = z.object({
	/** Omitted = the caller's own role (device link). The other role = a person invite (once ever). */
	role: RoleSchema.optional(),
	/** Omitted = derived from role vs caller: same role → device, other role → person. */
	kind: InviteKindSchema.optional(),
	expiresInHours: z.number().int().min(1).max(168).default(24)
});

export const PushSubscribeSchema = z.object({
	endpoint: z
		.string()
		.min(10)
		.max(2048)
		.refine(
			(value) => isAllowedPushEndpoint(value),
			'endpoint must be an https URL from a supported Web Push provider'
		),
	keys: z.object({
		p256dh: z.string().min(10).max(300),
		auth: z.string().min(4).max(100)
	}),
	platform: PlatformSchema.optional()
});

export const PushUnsubscribeSchema = z.object({
	endpoint: z.string().min(10).max(2048)
});

export const PhotoLocationSchema = z.object({
	lat: z.number().min(-90).max(90),
	lon: z.number().min(-180).max(180),
	accuracyM: z.number().min(0).max(1_000_000).nullish(),
	source: z.enum(['exif', 'device'])
});

export const TripKindSchema = z.enum(['personal', 'duo']);

export const TripCreateSchema = z.object({
	title: trimmed(1, 80),
	kind: TripKindSchema,
	/** Free-form trip notes (generous length cap so one request can't dump megabytes into the DB). */
	notes: z.string().max(LIMITS.tripNotesMaxLength).optional()
});

export const TripPatchSchema = z
	.object({
		title: trimmed(1, 80).optional(),
		notes: z.string().max(LIMITS.tripNotesMaxLength).optional()
	})
	.refine((value) => value.title !== undefined || value.notes !== undefined, {
		message: 'Provide a title or notes to update'
	});

/**
 * Trip photos only keep the location that lives in the image itself (EXIF GPS) — the uploader's
 * current device location is never accepted (`source` must be 'exif').
 */
export const TripPhotoLocationSchema = z.object({
	lat: z.number().min(-90).max(90),
	lon: z.number().min(-180).max(180),
	accuracyM: z.number().min(0).max(1_000_000).nullish(),
	source: z.literal('exif')
});

export const TripImageCreateSchema = z.object({
	mediaId: z
		.string()
		.regex(/^med_[A-Za-z0-9_-]{10,64}$/),
	location: TripPhotoLocationSchema.nullish(),
	/** When the photo was taken (ISO date-time, from the image's own EXIF/file date); null = unknown. */
	takenAt: z.iso.datetime({ offset: true }).nullish()
});

export const MessageCreateSchema = z.object({
	clientId: z.uuid(),
	kind: MessageKindSchema,
	body: z.string().max(4000).nullish(),
	mediaId: z
		.string()
		.regex(/^med_[A-Za-z0-9_-]{10,64}$/)
		.nullish(),
	preview: z.boolean().optional(),
	location: PhotoLocationSchema.nullish()
});

export const MessagesQuerySchema = z.object({
	after: z.coerce.number().int().min(0).optional(),
	before: z.coerce.number().int().min(0).optional(),
	limit: z.coerce.number().int().min(1).max(100).default(50)
});

export const ReadSchema = z.object({
	upTo: z.number().int().min(0)
});

/** Sticker actions: `use` bumps latest-use order; `pin` / `unpin` toggle the favorite pin. */
export const StickerPatchSchema = z.object({
	action: z.enum(['use', 'pin', 'unpin'])
});

export const SharingPatchSchema = z
	.object({
		locationEnabled: z.boolean().optional(),
		shareBattery: z.boolean().optional(),
		shareHeartRate: z.boolean().optional()
	})
	.refine((value) => Object.values(value).some((v) => v !== undefined), {
		message: 'Provide at least one setting to update'
	});

export const HeartbeatSchema = z.object({
	appState: z.enum(['foreground', 'background']),
	batteryPct: z.number().int().min(0).max(100).nullish(),
	charging: z.boolean().nullish()
});

export const LocationSampleSchema = z.object({
	clientId: z.string().min(1).max(64),
	recordedAt: z.iso.datetime(),
	lat: z.number().min(-90).max(90),
	lon: z.number().min(-180).max(180),
	accuracyM: z.number().min(0).max(1_000_000).nullish(),
	altitudeM: z.number().min(-1000).max(100_000).nullish(),
	speedMps: z.number().min(0).max(1000).nullish(),
	headingDeg: z.number().min(0).max(360).nullish()
});

export const LocationBatchSchema = z.object({
	epoch: z.number().int().min(0),
	samples: z.array(LocationSampleSchema).min(1).max(500)
});

export const HeartRateCreateSchema = z.object({
	bpm: z.number().int().min(20).max(250),
	recordedAt: z.iso.datetime().optional(),
	source: z.literal('manual').default('manual')
});



/** Mini-games: start a game from the library (`gameId` must be a registered game). */
export const GameCreateSchema = z.object({ gameId: z.enum(GAME_IDS) });

/** Mini-games: one move; each game module validates the move's shape and rules. */
export const GameMoveSchema = z.object({ move: z.unknown() });

/** Mini-games: offer to stop the active game and start `gameId` (the other person must accept). */
export const GameVoteCreateSchema = z.object({ gameId: z.enum(GAME_IDS) });

/**
 * Flight tracker: add a flight. The flight number is optional — a manual override with
 * origin + destination airports can be added without querying any external route API.
 */
export const FlightCreateSchema = z.object({
	flightNumber: z
		.string()
		.trim()
		.max(12)
		.regex(/^[A-Za-z0-9 -]*$/, 'flightNumber must be letters and digits')
		.optional(),
	departureAt: z.iso.datetime({ offset: true }).optional(),
	alreadyLanded: z.boolean().optional(),
	origin: z.string().trim().min(2).max(80).optional(),
	destination: z.string().trim().min(2).max(80).optional()
});

/** Flight tracker: edit departure date/time, origin/destination override or status. */
export const FlightUpdateSchema = z
	.object({
		departureAt: z.iso.datetime({ offset: true }).optional(),
		status: z.enum(['scheduled', 'active', 'landed']).optional(),
		origin: z.string().trim().min(2).max(80).optional(),
		destination: z.string().trim().min(2).max(80).optional()
	})
	.refine(
		(value) =>
			value.departureAt !== undefined ||
			value.status !== undefined ||
			value.origin !== undefined ||
			value.destination !== undefined,
		{ message: 'Provide a departure date/time, origin/destination or status to update' }
	);
