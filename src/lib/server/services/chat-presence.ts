import { LIMITS } from '#lib/shared/constants.ts';

// Ephemeral in-memory presence for the Chat tab (single Node process). While at least one device
// of a user has Chat open and visible, that client pings every few seconds; the server
// skips/cancels Chat push notifications for them so an active conversation does not buzz. A
// device's entry expires after 20 s without a ping (or when it hides/unmounts).

const active = new Map<string, Map<string, number>>();
export const CHAT_PRESENCE_TTL_MS = LIMITS.chatPresenceTtlMs;

export function setChatPresence(
	userId: string,
	deviceId: string,
	isActive: boolean,
	now = Date.now()
): void {
	let devices = active.get(userId);
	if (!isActive) {
		if (!devices) return;
		devices.delete(deviceId);
		if (devices.size === 0) active.delete(userId);
		return;
	}
	if (!devices) {
		devices = new Map();
		active.set(userId, devices);
	}
	devices.set(deviceId, now);
}

export function isChatPresenceActive(userId: string, now = Date.now()): boolean {
	const devices = active.get(userId);
	if (!devices) return false;
	for (const [deviceId, lastSeen] of devices) {
		if (now - lastSeen > CHAT_PRESENCE_TTL_MS) devices.delete(deviceId);
	}
	if (devices.size === 0) {
		active.delete(userId);
		return false;
	}
	return true;
}

/** Testing helper. */
export function clearChatPresence(): void {
	active.clear();
}
