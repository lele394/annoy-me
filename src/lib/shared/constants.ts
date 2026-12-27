export const ROLES = ['owner', 'partner'] as const;
export const PLATFORMS = ['ios', 'android', 'other'] as const;
export const MESSAGE_KINDS = ['silent', 'notify', 'picture', 'drawing'] as const;

export const LIMITS = {
	maxTextLength: 2000,
	maxCaptionLength: 500,
	maxUploadBytes: 12 * 1024 * 1024,
	/**
	 * Videos (Trips only) keep the original bytes — no server transcode. 90 MiB leaves headroom for
	 * the poster + multipart overhead under Cloudflare's 100 MB per-request limit.
	 */
	maxVideoUploadBytes: 90 * 1024 * 1024,
	/** Client-generated poster frame (JPEG) sent with a video; re-encoded to WebP ≤ this long edge. */
	videoPosterLongEdge: 1280,
	videoPosterMaxBytes: 4 * 1024 * 1024,
	maxSourcePixels: 25_000_000,
	mediaLongEdge: 2560,
	thumbLongEdge: 480,
	messagePageDefault: 50,
	messagePageMax: 100,
	telemetryBatchMax: 500,
	deviceNameMax: 60,
	displayNameMax: 40,
	historyMapLimitDefault: 30,
	historyMapLimitMin: 1,
	historyMapLimitMax: 100,
	/** Sessions never expire server-side; the cookie is re-issued (sliding) when older than this. */
	sessionTouchMs: 24 * 60 * 60 * 1000,
	/** Browser cookie lifetime (400 days is the maximum Chrome accepts); re-issued on use. */
	cookieMaxAgeSec: 400 * 24 * 60 * 60,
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
