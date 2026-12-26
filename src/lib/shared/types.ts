// Shared API types (kept framework-free; safe to import from client and server).

export type Role = 'owner' | 'partner';
export type Platform = 'ios' | 'android' | 'other';
export type MessageKind = 'silent' | 'notify' | 'picture' | 'drawing';
export type AppState = 'foreground' | 'background';
/** `person` = invite to join as this person (allowed once ever); `device` = add a device to an existing account. */
export type InviteKind = 'person' | 'device';

export interface User {
	id: string;
	role: Role;
	displayName: string;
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
	maxTextLength: number;
	maxCaptionLength: number;
	maxUploadBytes: number;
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
	thumbUrl: string;
	fullUrl: string;
}

export type PhotoLocationSource = 'exif' | 'device';

/** Where a picture was taken. `exif` = read from the photo's GPS tags; `device` = current location at send time. */
export interface PhotoLocation {
	lat: number;
	lon: number;
	accuracyM: number | null;
	source: PhotoLocationSource;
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
	/** Only set on picture messages sent with location enabled (null otherwise). */
	location: PhotoLocation | null;
}

export interface PhotoHistoryResponse {
	photos: Message[];
	hasMore: boolean;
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

/** Returned by `POST /admin/reset`: where the old data was moved and what it contained. */
export interface InstallResetResponse {
	backupName: string;
	backupPath: string;
	counts: Record<string, number | null>;
	mediaFiles: number;
}

export interface ApiErrorBody {
	error: { code: string; message: string; details?: Array<{ path: string; message: string }> };
}
