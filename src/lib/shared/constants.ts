export const MESSAGE_KINDS = ['silent', 'notify', 'picture', 'drawing', 'voice'] as const;

/**
 * Quiet notes ("silent" messages) are stashed for now: the kind, API, database support and UI
 * code stay in place for old messages, but Voice replaces them in the "Send something" choices
 * until this flag is turned back on.
 */
export const SILENT_NOTES_ENABLED = false;

export const LIMITS = {
	maxTextLength: 2000,
	maxCaptionLength: 500,
	maxUploadBytes: 12 * 1024 * 1024,
	/** Voice messages: original audio recording (WebM / MP4 / Ogg) and its maximum length. */
	maxVoiceBytes: 10 * 1024 * 1024,
	maxVoiceDurationMs: 5 * 60 * 1000,
	/**
	 * Videos are always compressed on the device before upload (Send, Trips, Chat, Spicy): rescaled
	 * into the 1080p/FHD box below and re-encoded at a resolution-scaled bitrate target, capped so
	 * the result fits the destination's byte budget. 90 MiB is the largest source video that may be
	 * picked; it leaves headroom for the poster + multipart overhead under Cloudflare's 100 MB
	 * per-request limit.
	 */
	maxVideoUploadBytes: 90 * 1024 * 1024,
	/** 1080p/FHD video box (same geometry as compact Send photos): 1920×1080, 1440×1080, 1080×1920. */
	videoMaxShortEdge: 1080,
	videoMaxLongEdge: 1920,
	/** Target video bitrate at the full 1080p box (scaled down with the pixel count). */
	videoTargetBitrateBps: 3_000_000,
	/** Never drop the re-encoded video bitrate below this (unless the byte budget is even tighter). */
	videoMinBitrateBps: 150_000,
	/** Audio track bitrate kept by the on-device video encoder. */
	videoAudioBitrateBps: 96_000,
	/** Client-generated poster frame (JPEG) sent with a video; re-encoded to WebP ≤ this long edge. */
	videoPosterLongEdge: 1280,
	videoPosterMaxBytes: 4 * 1024 * 1024,
	/** Slack on top of the summed file limits for multipart framing + small text fields. */
	multipartOverheadBytes: 1024 * 1024,
	maxSourcePixels: 25_000_000,
	/** Stored picture long edge (the good-quality JPEG kept on the server) and JPEG quality. */
	mediaLongEdge: 2560,
	mediaJpegQuality: 85,
	/**
	 * Send → Picture compact photos (on by default): the photo is resized on the device into the
	 * 1080p box (shortest side ≤ 1080 px, longest side ≤ 1920 px — 1920×1080 for 16:9, 1440×1080
	 * for 4:3, 1080×1920 portrait) and re-encoded until it is ≤ 512 KB. Uploads marked with the
	 * `compact` preset are kept inside the same box and byte budget by the server. Trip photos and
	 * un-compressed Send photos keep the full 2560 px pipeline.
	 */
	sendPhotoMaxShortEdge: 1080,
	sendPhotoMaxLongEdge: 1920,
	sendPhotoMaxBytes: 512 * 1024,
	/** WebP thumbnail long edge shown in tiles, pins and rails. */
	thumbLongEdge: 480,
	/**
	 * WebP served to the app when it asks for a full picture: generated on the fly from the stored
	 * JPEG, long edge ≤ this (override with MEDIA_DERIVATIVE_MAX_EDGE).
	 */
	mediaDerivativeMaxEdgeDefault: 1200,
	mediaDerivativeMaxEdgeMin: 200,
	mediaDerivativeMaxEdgeMax: 2560,
	/** Server-side derivative cache defaults (override with MEDIA_CACHE_HITS_PER_DAY / _TTL_DAYS). */
	mediaCacheHitsPerDayDefault: 2,
	mediaCacheTtlDaysDefault: 5,
	messagePageDefault: 50,
	messagePageMax: 100,
	/** Trip free-form notes: generous, but finite (the request body cap is not a DB storage budget). */
	tripNotesMaxLength: 20_000,
	telemetryBatchMax: 500,
	deviceNameMax: 60,
	displayNameMax: 40,
	historyMapLimitDefault: 30,
	historyMapLimitMin: 1,
	historyMapLimitMax: 100,
	/** History timeline / trip walls: tiles rendered at once (50 default, 10–200) and per scroll step. */
	timelineWindowDefault: 50,
	timelineWindowMin: 10,
	timelineWindowMax: 200,
	timelineStepDefault: 25,
	timelineStepMin: 5,
	timelineStepMax: 100,
	/** Sessions never expire server-side; the cookie is re-issued (sliding) when older than this. */
	sessionTouchMs: 24 * 60 * 60 * 1000,
	/** Browser cookie lifetime (400 days is the maximum Chrome accepts); re-issued on use. */
	cookieMaxAgeSec: 400 * 24 * 60 * 60,
	/** Shared "until we see each other again" countdown: label length and how far ahead it can be set. */
	countdownLabelMax: 60,
	countdownHorizonDays: 3650,
	/**
	 * Spicy (E2E encrypted): sizes are for the ciphertext blobs the server accepts. Photos are
	 * re-encoded to JPEG ≤ 8 MB before encryption; videos are compressed on the device to the 1080p
	 * box and a ≤ 60 MB output, then encrypted in 4 MiB chunks (`spicyMaxFullPartBytes` leaves room
	 * for the chunk framing and GCM tags in the encrypted full part; source videos up to
	 * `maxVideoUploadBytes` may be picked). The server cannot tell photos from videos, so its hard
	 * cap on the full part is the video-sized one.
	 */
	spicyMaxFullBytes: 8 * 1024 * 1024,
	spicyMaxVideoBytes: 60 * 1024 * 1024,
	spicyMaxFullPartBytes: 61 * 1024 * 1024,
	spicyMaxThumbBytes: 1024 * 1024,
	spicyMaxMetaBytes: 16 * 1024,
	spicyMaxNoteBytes: 128 * 1024,
	/** Max plaintext note length in the UI (UTF-8 worst case fits comfortably in spicyMaxNoteBytes). */
	spicyNotePlainMax: 20_000,
	spicyCaptionMax: 300,
	spicyPageDefault: 50,
	spicyPageMax: 100,
	spicyIterationsMin: 100_000,
	spicyIterationsMax: 2_000_000,
	/** Per-user Spicy auto-lock grace period after leaving the section / switching apps (minutes). */
	spicyLockMinutesDefault: 3,
	spicyLockMinutesMin: 0,
	spicyLockMinutesMax: 60,
	/** Spiciness grade on a Spicy picture (whole number 0–5, given by the person who didn't add it). */
	spicyRatingMin: 0,
	spicyRatingMax: 5,
	/**
	 * Chat (E2E encrypted, stored locally on devices): the server only relays opaque ciphertext
	 * envelopes/blobs temporarily until every active device has acknowledged them (or TTL expiry).
	 * The UI keeps a sliding window of 60 rendered messages and slides by 30 (loading/unloading from
	 * IndexedDB) so long histories never render everything at once.
	 */
	chatMaxTextLength: 4000,
	chatMaxEnvelopeBytes: 64 * 1024,
	chatMaxBlobBytes: 61 * 1024 * 1024,
	chatMaxBlobsPerEnvelope: 4,
	chatEnvelopeTtlDays: 7,
	chatOrphanBlobHours: 24,
	/** Chat push notifications: encrypted preview ciphertext cap, lines kept in one notification. */
	chatNotifyPreviewMaxBytes: 1024,
	/** Max push subscriptions kept per user (prevents unbounded endpoint injection / push fan-out). */
	maxPushSubscriptionsPerUser: 20,
	chatNotifyLinesMax: 12,
	/** Ephemeral "Chat is open" presence: ping interval on the client, expiry on the server. */
	chatPresencePingMs: 8000,
	chatPresenceTtlMs: 20_000,
	/**
	 * Typing indicator (ephemeral, encrypted, never stored in envelopes): the receiver hides it
	 * after 1 s without a new typing signal; the sender stops signalling after 1 s without input
	 * and signals at most every 450 ms while typing. The server keeps only the latest ciphertext
	 * for a short TTL so a reconnecting device can catch an in-progress typing burst.
	 */
	chatTypingHideMs: 1000,
	chatTypingIdleMs: 1000,
	chatTypingThrottleMs: 450,
	chatTypingTtlMs: 1500,
	chatTypingMaxCipherBytes: 1024,
	chatTypingPostsPerHour: 7200,
	chatWindowSize: 60,
	chatWindowStep: 30,
	/** Max photos/videos picked at once for one Chat album batch. */
	chatMaxAttachmentsPerBatch: 10,
	chatPageDefault: 50,
	chatPageMax: 100,
	/**
	 * Stickers (static images, per person): the client crops + compresses the selected zone, the
	 * server normalises it again to WebP with the longest side ≤ 512 px and keeps it under
	 * DATA_DIR/stickers/<role>/ for that person's devices only.
	 */
	stickerMaxEdge: 512,
	stickerWebpQuality: 86,
	stickerClientQuality: 0.9,
	/** Largest cropped image the server accepts (the client output is a tiny ≤ 512 px WebP). */
	stickerMaxUploadBytes: 2 * 1024 * 1024,
	/** Client-side guard for the original gallery image before cropping (never uploaded as-is). */
	stickerMaxSourceBytes: 40 * 1024 * 1024,
	stickerMaxSourcePixels: 100_000_000,
	stickerMaxPerUser: 200,
	stickerUploadsPerHour: 60,
	stickerActionsPerHour: 1200,
	presenceWindowMs: 90_000,
	heartbeatIntervalMs: 60_000,
	locationIntervalMinutes: 5,
	batteryFreshMs: 30 * 60 * 1000,
	sampleMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
	inviteTtlHoursDefault: 24,
	inviteTtlHoursMax: 168,
	visiblePollMs: 30_000,
	locationRetentionDaysDefault: 30
} as const;

export const USER_IDS = {
	owner: 'usr_owner',
	partner: 'usr_partner'
} as const;
