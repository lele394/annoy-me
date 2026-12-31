// Shared API types (kept framework-free; safe to import from client and server).

export type Role = 'owner' | 'partner';
export type Platform = 'ios' | 'android' | 'other';
export type MessageKind = 'silent' | 'notify' | 'picture' | 'drawing' | 'voice';
export type AppState = 'foreground' | 'background';
/** `person` = invite to join as this person (allowed once ever); `device` = add a device to an existing account. */
export type InviteKind = 'person' | 'device';

export interface User {
	id: string;
	role: Role;
	displayName: string;
	/** This person's chosen accent colour ("#rrggbb"); defaults to sky (owner) / coral (partner). */
	accentColor: string;
}

export interface DeviceInfo {
	id: string;
	name: string;
	platform: Platform;
}

export interface MeConfig {
	vapidPublicKey: string | null;
	pushEnabled: boolean;
	drawingEnabled: boolean;
	locationIntervalMinutes: number;
	/** How many of the newest located pictures the History map shows (1–100, default 30). */
	historyMapLimit: number;
	/** Per-user order of the trip photo wall: oldest first (default) or newest first. */
	tripPhotoOrder: TripPhotoOrder;
	/** Per-user setting: also list trip photos & videos in the History timeline (default ON). */
	includeTripMediaInTimeline: boolean;
	/** Per-user windowing: max tiles rendered at once in the timeline / trip walls (10–200, default 50). */
	timelineWindow: number;
	/** Per-user windowing: tiles loaded at the bottom and unloaded at the top per scroll (5–100, default 25). */
	timelineStep: number;
	/**
	 * Per-user Spicy auto-lock grace period in minutes (0–60, default 3): how long the unlocked
	 * Spicy key stays in memory after leaving the section or switching away from the app before
	 * the 6-digit code is required again. 0 = lock immediately. Closing/reloading the app or
	 * tapping Lock always locks right away.
	 */
	spicyLockMinutes: number;
	/** Per-user setting: notify me when the other person adds a Spicy photo or note (default ON). */
	spicyNotifications: boolean;
	maxTextLength: number;
	maxCaptionLength: number;
	maxUploadBytes: number;
	/**
	 * Server's per-request body limit in bytes (`BODY_SIZE_LIMIT`, adapter-node; 512 KB default in
	 * production when unset) so media uploads can warn/compress before sending. Null when unknown
	 * (development / tests without the env var).
	 */
	bodySizeLimitBytes?: number | null;
	serverTime: string;
}

export interface Me {
	user: User;
	device: DeviceInfo;
	/**
	 * The other person. `claimed` = has joined at least once (their account is locked; device links only).
	 * `invite` = the current live (unused, unexpired) person invite for them — id + expiry only, never
	 * the code — or null. Present only while they haven't joined; lets Home notice when the link
	 * expires or is replaced by a newer one.
	 */
	partner: {
		displayName: string;
		/** The other person's accent colour ("#rrggbb"; their role default until they pick one). */
		accentColor: string;
		claimed: boolean;
		invite: { id: string; expiresAt: string } | null;
	} | null;
	config: MeConfig;
}

export interface MessageMedia {
	id: string;
	width: number;
	height: number;
	mime: string;
	sizeBytes: number;
	/** Small WebP tile (480 px long edge) — always WebP, also for videos (poster frame). */
	thumbUrl: string;
	/**
	 * Display URL: photos → WebP derivative (long edge ≤ 1200 px, built on the fly from the stored
	 * JPEG); videos and voice recordings → the original stream with Range support.
	 */
	fullUrl: string;
	/**
	 * Stored original: the good-quality JPEG kept on the server for pictures (legacy rows: WebP),
	 * the original video file, or the original voice recording. Used by "Save image" / "Save video"
	 * / "Save voice message".
	 */
	originalUrl: string;
	/** Voice recordings only: length of the recording in milliseconds (null for pictures/videos). */
	durationMs: number | null;
	/**
	 * Whole stored footprint of this upload on the server: the original/full file (`sizeBytes`) plus
	 * its stored WebP thumbnail/poster (and nothing else — voice recordings have no thumbnail).
	 * Temporary derivative caches are not counted here.
	 */
	storageBytes: number;
}

export type PhotoLocationSource = 'exif' | 'device';

/** Where a picture was taken. `exif` = read from the photo's GPS tags; `device` = current location at send time. */
export interface PhotoLocation {
	lat: number;
	lon: number;
	accuracyM: number | null;
	source: PhotoLocationSource;
}

/** Per-person likes (hearts on the timeline, flames in Spicy) on a picture, video, drawing, voice message, trip photo/video or Spicy item. */
export interface Likes {
	owner: boolean;
	partner: boolean;
}

export interface Message {
	seq: number;
	clientId: string;
	sender: Role;
	kind: MessageKind;
	body: string | null;
	media: MessageMedia | null;
	preview: boolean;
	createdAt: string;
	readAt: string | null;
	/** Only set on photo messages sent with location enabled (null for videos, drawings, notes and voice). */
	location: PhotoLocation | null;
	/** True when the signed-in caller likes this picture/video/drawing/voice message (their own like). */
	favorite: boolean;
	/** Who likes this media message — both people's likes (pictures, drawings and voice messages only). */
	likes: Likes;
}

export interface PhotoHistoryResponse {
	photos: Message[];
	hasMore: boolean;
}

export type TripKind = 'personal' | 'duo';
/** Order of days and photos on the trip photo wall (per-user setting). */
export type TripPhotoOrder = 'oldest' | 'newest';

/**
 * One item inside a trip — a photo (`media.mime` image/jpeg, or image/webp for older uploads) or a
 * video (`media.mime` video/mp4 | video/quicktime | video/webm), linked to the trip. Videos show
 * their poster frame as the thumb and stream the original file from `fullUrl`.
 */
export interface TripImage {
	id: string;
	tripId: string;
	media: MessageMedia;
	/** Who added it to the trip. */
	addedBy: Role;
	/**
	 * Location from the photo's own EXIF GPS tags only (never the uploader's current location),
	 * or null when the image has no geo-tag / location saving was off.
	 */
	location: PhotoLocation | null;
	/**
	 * When the photo was taken, from its own EXIF date (DateTimeOriginal → CreateDate →
	 * ModifyDate), falling back to the image file's date — never the upload time. Null = unknown.
	 */
	takenAt: string | null;
	/** When the photo was added to the trip. */
	createdAt: string;
	/** True when the signed-in caller likes this item (their own like). */
	favorite: boolean;
	/** Who likes this item — both people's likes. */
	likes: Likes;
}

/** One trip photo/video as listed in the History timeline (when the setting is on). */
export interface TripHistoryItem extends TripImage {
	tripTitle: string;
	tripKind: TripKind;
}

export interface TripHistoryResponse {
	items: TripHistoryItem[];
	/** True when more (older) trip media exists beyond this page. */
	hasMore: boolean;
	/** Pass as `before` to fetch the next older page (null when `hasMore` is false). */
	nextCursor: string | null;
}

export interface TripSummary {
	id: string;
	title: string;
	kind: TripKind;
	/** Who created the trip. */
	createdBy: Role;
	/** Total photos + videos in the trip. */
	imageCount: number;
	/** How many of `imageCount` are videos (0 when the trip is photos only). */
	videoCount: number;
	/**
	 * When the earliest / latest dated item was taken (the trip's time window, shown as
	 * "MM/YY" or "MM/YY - MM/YY"). Items without a date are ignored; null when none is dated.
	 */
	firstTakenAt: string | null;
	lastTakenAt: string | null;
	/** How many of the trip's items have a saved location (show up on the trip map). */
	locatedCount: number;
	/** Newest photo, used as the card cover (null when the trip has no photos yet). */
	coverThumbUrl: string | null;
	coverFullUrl: string | null;
	/** First ~160 characters of the notes, whitespace collapsed, for the list card. */
	notesPreview: string;
	createdAt: string;
	updatedAt: string;
	/**
	 * Whether the caller owns this trip: can edit the title + notes, add/remove photos and delete
	 * the trip. Personal trip → creator only; duo trip → both people.
	 */
	canEdit: boolean;
}

export interface TripDetail extends TripSummary {
	/** Free-form notes — no length limit. */
	notes: string;
	/** Oldest taken first (unknown dates last); the client orders days per `config.tripPhotoOrder`. */
	images: TripImage[];
}

export interface TripsResponse {
	trips: TripSummary[];
}

export interface MessagesResponse {
	messages: Message[];
	hasMore: boolean;
	latestSeq: number;
	unreadCount: number;
	serverTime: string;
}

export interface SharingSettings {
	locationEnabled: boolean;
	shareBattery: boolean;
	shareHeartRate: boolean;
	telemetryEpoch: number;
	updatedAt: string;
}

export interface HeartRateInfo {
	bpm: number;
	recordedAt: string;
	source: 'manual' | 'coros';
}

export interface LocationInfo {
	lat: number;
	lon: number;
	accuracyM: number | null;
	recordedAt: string;
}

/** One person's presence / status card. Identical shape for both people. */
export interface PersonStatus {
	displayName: string;
	lastSeenAt: string | null;
	appState: AppState | null;
	batteryPct: number | null;
	charging: boolean | null;
	heartRate: HeartRateInfo | null;
	location: LocationInfo | null;
	sampleCount24h: number;
	sharing: SharingSettings;
}

export interface StatusResponse {
	/** The caller's own status — always unfiltered. */
	self: PersonStatus;
	/** The other person's status — always filtered by THEIR sharing settings. */
	other: PersonStatus;
	unreadCount: number;
	serverTime: string;
}

/**
 * Shared countdown until the two of you see each other again (one per pair; both people see and
 * can edit or clear it).
 */
export interface Countdown {
	/** Optional short label ("Next visit"); '' when none. */
	label: string;
	/** The moment you'll see each other again (ISO UTC; shown in each device's local time). */
	targetAt: string;
	/** Who set it most recently (null if that account no longer exists). */
	setBy: Role | null;
	/** When a countdown was first set for this target. */
	createdAt: string;
	/** When it was last changed (target or label). */
	updatedAt: string;
}

/** `GET /api/v1/countdown` (and PUT) — the countdown plus the server clock for drift-free ticks. */
export interface CountdownResponse {
	countdown: Countdown | null;
	serverTime: string;
}

// ---------------------------------------------------------------------------------------------
// Spicy (end-to-end encrypted section). The server only ever sees the shapes below: public KDF
// parameters, a wrapped content key (ciphertext) and opaque ciphertext blobs/notes.
// ---------------------------------------------------------------------------------------------

export type SpicyKdf = 'PBKDF2-SHA-256';

/**
 * Public key material for the pair's Spicy vault: how to derive the wrapping key from the master
 * password and the content key wrapped with it. No password, KEK or plaintext CEK is included.
 */
export interface SpicyKeyInfo {
	keyId: string;
	kdf: SpicyKdf;
	iterations: number;
	/** base64 of the random master-password KDF salt. */
	salt: string;
	/** base64(iv || ciphertext): the 32-byte content key wrapped by the master-password key. */
	wrappedCek: string;
	/** Who set (or last changed) the master password. */
	setBy: Role | null;
	createdAt: string;
	updatedAt: string;
}

/** One encrypted Spicy picture. The server stores ciphertext files + these metadata fields only. */
export interface SpicyItem {
	id: string;
	addedBy: Role;
	createdAt: string;
	updatedAt: string;
	/** Ciphertext sizes (the only thing the server knows about the file contents). */
	fullBytes: number;
	thumbBytes: number;
	metaBytes: number;
	/** Whole stored footprint on the server: encrypted full + encrypted thumbnail/poster + encrypted metadata. */
	storageBytes: number;
	/** True when the signed-in caller likes (flamed) this picture — their own like. */
	favorite: boolean;
	/** Who likes this picture — both people's likes (metadata only; never picture content). */
	likes: Likes;
	/**
	 * Spiciness grade 0–5, or null when nobody graded it yet. Only the person who did NOT add the
	 * picture can set it (the uploader can never rate their own picture); metadata only.
	 */
	rating: number | null;
}

export type SpicyItemPart = 'full' | 'thumb' | 'meta';

export interface SpicyItemsResponse {
	items: SpicyItem[];
	hasMore: boolean;
	/** Pass as `before` for the next older page (null when `hasMore` is false). */
	nextCursor: string | null;
}

/** One shared Spicy note; `body` is base64(iv || ciphertext) of the UTF-8 text. */
export interface SpicyNote {
	id: string;
	addedBy: Role;
	body: string;
	createdAt: string;
	updatedAt: string;
}

/**
 * Decrypted per-item metadata (only ever exists inside the encrypted `meta` blob). Older photos
 * have no `kind`/`mime`/`durationSec` — treat a missing `kind` as `'image'`.
 */
export interface SpicyImageMeta {
	v: 1;
	caption: string;
	width: number;
	height: number;
	/** 'video' for encrypted clips; absent or 'image' for photos. */
	kind?: 'image' | 'video';
	/** Playable MIME of an encrypted video (e.g. video/mp4, video/quicktime, video/webm). */
	mime?: string;
	/** Video length in seconds (null when the browser couldn't read it). */
	durationSec?: number | null;
}

export interface SpicyKeyResponse {
	key: SpicyKeyInfo | null;
}

export interface SpicyItemResponse {
	item: SpicyItem;
}

export interface SpicyNotesResponse {
	notes: SpicyNote[];
}

export interface SpicyNoteResponse {
	note: SpicyNote;
}

export interface DeviceListItem {
	id: string;
	userRole: Role;
	name: string;
	platform: Platform;
	createdAt: string;
	lastSeenAt: string | null;
	appState: AppState | null;
	batteryPct: number | null;
	pushSubscriptions: number;
	pushHealthy: boolean;
	pushLastError: string | null;
}

export interface InviteListItem {
	id: string;
	role: Role;
	kind: InviteKind;
	createdAt: string;
	expiresAt: string;
	usedAt: string | null;
	usedByDevice: string | null;
}

export interface InvitePreview {
	kind: InviteKind;
	role: Role;
	expiresAt: string;
}

/** Public install state: `firstAccountAvailable` is true only on a fresh install (nobody joined yet). */
export interface InstallState {
	firstAccountAvailable: boolean;
}

/** Returned by `POST /auth/first-account`: user one's session + the 24-hour invite link for user two. */
export interface FirstAccountResponse {
	user: User;
	device: DeviceInfo;
	invite: { id: string; url: string; expiresAt: string; role: Role; kind: InviteKind };
}

/**
 * Cached size of the server's DATA_DIR (Settings → Data & backups). Every file under the data
 * folder is counted once; `computedAt` is when the cached scan ran.
 */
export interface StorageUsage {
	totalBytes: number;
	/** Regular uploads (`DATA_DIR/uploads`) + trip folders (`DATA_DIR/trips`). */
	uploadsBytes: number;
	spicyBytes: number;
	/** Temporary encrypted Chat relay blobs (`DATA_DIR/chat`). */
	chatBytes: number;
	/** Per-person sticker images (`DATA_DIR/stickers`). */
	stickersBytes: number;
	cacheBytes: number;
	databaseBytes: number;
	otherBytes: number;
	computedAt: string;
}

export interface StorageUsageResponse {
	usage: StorageUsage;
}

// ---------------------------------------------------------------------------------------------
// Stickers: static images stored on the server per person (not shared between users), cached on
// every device of that person. `url` is the authenticated image endpoint (`/api/v1/stickers/<id>`).
// ---------------------------------------------------------------------------------------------

export interface Sticker {
	id: string;
	width: number;
	height: number;
	mime: string;
	sizeBytes: number;
	createdAt: string;
	lastUsedAt: string;
	/** Set while the sticker is pinned (favorite): pinned stickers sort above the recent ones. */
	pinnedAt: string | null;
	url: string;
}

export interface StickerListResponse {
	stickers: Sticker[];
}

export interface StickerResponse {
	sticker: Sticker;
}

export type StickerAction = 'use' | 'pin' | 'unpin';

// ---------------------------------------------------------------------------------------------
// Chat relay (E2E encrypted; history lives on the devices). These shapes are only envelope
// metadata + opaque ciphertext; the decrypted payload format lives in shared/chat.ts.
// ---------------------------------------------------------------------------------------------

export interface ChatEnvelope {
	seq: number;
	id: string;
	createdAt: string;
	sender: Role;
	senderDeviceId: string | null;
	/** base64(AES-GCM ciphertext) of a ChatWirePayload. */
	ciphertext: string;
	/** Own encrypted relay blob ids needed by the payload (media messages). */
	blobIds: string[];
}

export interface ChatEnvelopeListResponse {
	envelopes: ChatEnvelope[];
	hasMore: boolean;
}

export interface ChatBlobInfo {
	id: string;
	sizeBytes: number;
}

/** Returned by `POST /admin/reset`: where the old data was moved and what it contained. */
export interface InstallResetResponse {
	backupName: string;
	backupPath: string;
	counts: Record<string, number | null>;
	mediaFiles: number;
}

/** Version + commit info baked into a build (client bundle or server build). */
export interface BuildInfo {
	/** package.json version — the pre-commit hook bumps its patch part on every commit. */
	version: string;
	/** Short commit hash the build was made from ('' when built without git). */
	commit: string;
	commitSubject: string;
	/** Commit date (ISO). */
	commitDate: string;
	/** When the build ran (ISO). */
	builtAt: string;
	/** Unique id of this build (same in the client bundle, server and service worker). */
	buildId: string;
	/** True when the build was made from a checkout with uncommitted tracked changes. */
	dirty: boolean;
}

/** Latest commit of the git checkout on the server. */
export interface CheckoutInfo {
	commit: string;
	commitSubject: string;
	commitDate: string;
}

/** `GET /api/v1/version` — what the server is running vs what the repo checkout on the server is. */
export interface VersionResponse {
	running: BuildInfo;
	/** null when the server runs without a git checkout (or git is unavailable). */
	checkout: CheckoutInfo | null;
	/** True when the checkout's HEAD differs from the commit the running server build was made from. */
	rebuildNeeded: boolean;
}

export interface ApiErrorBody {
	error: { code: string; message: string; details?: Array<{ path: string; message: string }> };
}
