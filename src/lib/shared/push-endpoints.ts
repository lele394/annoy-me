// Web Push endpoints are supplied by the browser's push service. The server makes outbound HTTPS
// requests to whatever endpoint is stored for a subscription, so only known push services are
// accepted (defends against SSRF to localhost, LAN hosts, link-local metadata IPs or arbitrary
// internal HTTPS services via a forged subscription endpoint).

const EXACT_HOSTS = new Set([
	'fcm.googleapis.com', // Chrome, Chromium, Edge, Opera, Brave (Android + desktop)
	'updates.push.services.mozilla.com', // Firefox
	'web.push.apple.com' // Safari / iOS Home Screen app
]);

const SUFFIX_HOSTS = [
	'.push.apple.com', // Apple push shards
	'.push.services.mozilla.com',
	'.notify.windows.com' // legacy Edge / WNS
];

/** True only for an https URL on an allowed Web Push provider host (default port, no userinfo). */
export function isAllowedPushEndpoint(value: string): boolean {
	if (typeof value !== 'string' || value.length < 10 || value.length > 2048) return false;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	if (url.protocol !== 'https:') return false;
	if (url.username || url.password) return false;
	// URL normalises an explicit :443 to '', so any remaining port is a custom port.
	if (url.port) return false;
	const host = url.hostname.toLowerCase();
	if (EXACT_HOSTS.has(host)) return true;
	return SUFFIX_HOSTS.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}
