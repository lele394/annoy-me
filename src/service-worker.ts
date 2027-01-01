/// <reference lib="webworker" />
import { assets, immutable } from '$app/manifest';
import { CHAT_NOTIFY_KV_KEY, CHAT_NOTIFY_TAG, mergeChatNotificationBody } from './lib/shared/chat.ts';
import { APP_SHELL_URL, MEDIA_CACHE_NAME } from './lib/shared/offline.ts';

declare const self: ServiceWorkerGlobalScope;
declare const __BUILD_ID__: string;
declare const __VAPID_PUBLIC_KEY__: string;

const VERSION = __BUILD_ID__;
const CACHE = `annoy-shell-${VERSION}`;
const OFFLINE_URL = '/offline.html';
const PRECACHE = [...immutable.map((entry) => entry.path), ...assets.map((entry) => entry.path)];

interface PushHint {
	v?: number;
	type?: 'message' | 'test' | 'location_request' | 'spicy' | 'chat' | 'game';
	seq?: number;
	kind?: string;
	title?: string;
	body?: string;
	/** Chat only: encrypted preview lines, decrypted locally with the notification subkey. */
	previews?: string[];
	tag?: string;
	url?: string;
}

// ---------------------------------------------------------------------------
// Chat notifications: decrypt preview lines locally and append them to the existing "chat"
// notification (same tag replaces it). If the previous notification was dismissed/deleted it is
// no longer returned by getNotifications, so the body starts fresh with the new line(s). Pushes
// are serialized through a queue so rapid messages don't race and drop lines.
// ---------------------------------------------------------------------------

const NOTIFY_DB = 'annoy-me-notify';
let chatNotifyQueue: Promise<void> = Promise.resolve();

function base64ToBytesLocal(value: string): Uint8Array | null {
	try {
		const binary = atob(value);
		const out = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
		return out;
	} catch {
		return null;
	}
}

function readChatNotifyKeyRaw(): Promise<string | undefined> {
	return new Promise((resolve) => {
		let request: IDBOpenDBRequest;
		try {
			request = indexedDB.open(NOTIFY_DB, 1);
		} catch {
			resolve(undefined);
			return;
		}
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains('keys')) db.createObjectStore('keys');
		};
		request.onerror = () => resolve(undefined);
		request.onsuccess = () => {
			const db = request.result;
			try {
				const get = db.transaction('keys', 'readonly').objectStore('keys').get(CHAT_NOTIFY_KV_KEY);
				get.onsuccess = () => {
					const value = get.result;
					db.close();
					resolve(typeof value === 'string' ? value : undefined);
				};
				get.onerror = () => {
					db.close();
					resolve(undefined);
				};
			} catch {
				db.close();
				resolve(undefined);
			}
		};
	});
}

/** Absolute same-origin URL for notification `navigate` / deep links (Safari 18.4+ opens it directly). */
function absoluteSameOriginUrl(path: string | undefined, fallback: string): string {
	try {
		const base = self.location.origin;
		const target = new URL(path || fallback, `${base}/`);
		return target.origin === base ? target.href : new URL(fallback, base).href;
	} catch {
		return new URL(fallback, self.location.origin).href;
	}
}

async function decryptChatPreview(key: CryptoKey, base64: string): Promise<string | null> {
	try {
		const data = base64ToBytesLocal(base64);
		if (!data || data.length < 28) return null;
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: data.subarray(0, 12) },
			key,
			data.subarray(12)
		);
		return new TextDecoder().decode(plain);
	} catch {
		return null;
	}
}

async function showChatNotification(hint: PushHint): Promise<void> {
	const previews = Array.isArray(hint.previews) ? hint.previews : [];
	let key: CryptoKey | null = null;
	const rawKey = await readChatNotifyKeyRaw();
	if (rawKey) {
		const bytes = base64ToBytesLocal(rawKey);
		if (bytes) {
			try {
				key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
			} catch {
				key = null;
			}
		}
	}
	const lines: string[] = [];
	if (key) {
		for (const preview of previews) {
			const line = await decryptChatPreview(key, preview);
			if (line?.trim()) lines.push(line.trim().slice(0, 160));
		}
	}
	if (lines.length === 0) lines.push('New message');

	const tag = hint.tag || CHAT_NOTIFY_TAG;
	const target = absoluteSameOriginUrl(hint.url, '/chat');
	let existingBody = '';
	try {
		const existing = await self.registration.getNotifications({ tag });
		if (existing.length > 0) existingBody = existing[existing.length - 1].body ?? '';
	} catch {
		existingBody = '';
	}
	const body = mergeChatNotificationBody(existingBody, lines) || 'New message';
	await self.registration.showNotification(hint.title || 'Chat', {
		body,
		tag,
		renotify: true,
		icon: '/icons/icon-192.png',
		badge: '/icons/badge-72.png',
		data: { url: target, kind: 'chat' },
		// Safari 18.4+: open the Chat deep link directly on tap (works even when the WebKit
		// notificationclick event is not delivered); other browsers ignore the unknown option.
		navigate: target,
		timestamp: Date.now()
	} as NotificationOptions);
	const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
	for (const client of clients) client.postMessage({ type: 'chat-received' });
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
	const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
	const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
	const raw = atob(base64);
	const output = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
	return output;
}

// ---------------------------------------------------------------------------
// App shell caching
// ---------------------------------------------------------------------------
// The SPA shell HTML for `/` is cached per build so any navigation (Home, Chat, History…) can
// launch offline. Media files are NOT cached here: client/media-cache.ts fills a separate bounded
// bucket (`annoy-media-v1`) with the last N sent images, and this worker only serves those exact
// cached responses when the network is unavailable. Every other /api/* request stays network-only.

async function cachedShell(): Promise<Response | null> {
	try {
		const cache = await caches.open(CACHE);
		return (await cache.match(APP_SHELL_URL)) ?? (await cache.match(OFFLINE_URL)) ?? null;
	} catch {
		return null;
	}
}

self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			await Promise.all([
				...(PRECACHE.includes(APP_SHELL_URL) ? [] : [APP_SHELL_URL]).map(async (url) => {
					try {
						await cache.add(url);
					} catch {
						// One missing asset should not block the whole install.
					}
				}),
				...PRECACHE.map(async (url) => {
					try {
						await cache.add(url);
					} catch {
						// One missing asset should not block the whole install.
					}
				})
			]);
			await self.skipWaiting();
		})()
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) {
				if (key !== CACHE && key.startsWith('annoy-shell-')) await caches.delete(key);
			}
			await self.clients.claim();
		})()
	);
});

self.addEventListener('fetch', (event) => {
	const request = event.request;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;

	// Locally cached media (last N sent images): cache-first, network fallback. Range requests
	// (video/audio streaming) are never served from this bucket.
	if (
		url.pathname.startsWith('/api/v1/media/') &&
		!request.headers.has('range') &&
		request.cache !== 'no-store' &&
		request.cache !== 'reload'
	) {
		event.respondWith(
			(async () => {
				try {
					const cache = await caches.open(MEDIA_CACHE_NAME);
					const cached = await cache.match(request.url);
					if (cached) return cached;
				} catch {
					// cache unavailable → go to the network
				}
				return fetch(request);
			})()
		);
		return;
	}

	if (url.pathname.startsWith('/api/')) return; // network-only, never cached

	if (request.mode === 'navigate') {
		// Network-first; offline (or a 5xx from a down proxy) falls back to the cached SPA shell so
		// the app still launches on its saved data. The static offline page is the last resort.
		event.respondWith(
			(async () => {
				try {
					const response = await fetch(request);
					if (response.status < 500) return response;
					const shell = await cachedShell();
					return shell ?? response;
				} catch {
					const shell = await cachedShell();
					if (shell) return shell;
					return new Response("You're offline", {
						status: 503,
						headers: { 'content-type': 'text/plain; charset=utf-8' }
					});
				}
			})()
		);
		return;
	}

	// Build assets & static files: cache-first.
	event.respondWith(
		(async () => {
			const cache = await caches.open(CACHE);
			const cached = await cache.match(url.pathname);
			if (cached) return cached;
			try {
				return await fetch(request);
			} catch {
				return new Response('', { status: 504 });
			}
		})()
	);
});

// The open page asks the worker that just took control which build it is, to tell a real update
// (old page, new worker → offer "Reload") from a normal reload that already loaded the new bundle.
self.addEventListener('message', (event) => {
	const data = event.data as { type?: string } | null;
	if (data?.type === 'get-version' && event.ports[0]) {
		event.ports[0].postMessage({ version: VERSION });
	}
});

// ---------------------------------------------------------------------------
// Web Push
// ---------------------------------------------------------------------------

self.addEventListener('push', (event) => {
	const pushEvent = event as PushEvent & { notification?: Notification | null };
	let hint: PushHint = { type: 'message', title: 'Annoy Me', body: 'Sent you something', url: '/' };
	try {
		if (event.data) {
			// Classic push, or our combined payload on browsers without Declarative Web Push: the
			// legacy fields (v/type/seq/title/body/tag/url/previews) are at the top level.
			hint = { ...hint, ...(event.data.json() as PushHint) };
		} else if (pushEvent.notification) {
			// Mutable Declarative Web Push (Safari 18.4+): event.data is null and the proposed
			// declarative notification is in event.notification. Its `data` carries the legacy hint
			// (for Chat: type:'chat' + encrypted preview lines), which we use to show the real
			// replacement notification; if this handler fails the proposed notification still shows.
			const proposed = pushEvent.notification;
			const data =
				proposed.data && typeof proposed.data === 'object'
					? (proposed.data as Partial<PushHint>)
					: {};
			hint = { ...hint, ...data };
			if (!hint.title) hint.title = proposed.title || hint.title;
			if (!hint.body) hint.body = proposed.body || undefined;
		}
	} catch {
		// keep defaults
	}
	if (hint.type === 'chat') {
		const next = chatNotifyQueue
			.then(() => showChatNotification(hint))
			.catch(() => {
				// never break the queue for the next chat push
			});
		chatNotifyQueue = next;
		event.waitUntil(next);
		return;
	}
	const isTest = hint.type === 'test';
	const isLocationRequest = hint.type === 'location_request';
	const isSpicy = hint.type === 'spicy';
	const isGame = hint.type === 'game';
	const title = isTest
		? 'Annoy Me'
		: hint.title || (isLocationRequest ? 'Location request' : isSpicy ? 'Spicy' : 'Annoy Me');
	const body = isTest
		? 'Test notification — it works! 🔔'
		: hint.body ||
			(isLocationRequest
				? 'has requested a location update'
				: isSpicy
					? 'Something spicy happened 🔥'
					: isGame
						? 'Game update'
						: 'Sent you something');
	const seq = typeof hint.seq === 'number' ? hint.seq : undefined;
	const targetUrl =
		hint.url || (seq ? `/?m=${seq}` : isLocationRequest ? '/' : isSpicy ? '/spicy' : '/');

	event.waitUntil(
		(async () => {
			await self.registration.showNotification(title, {
				body,
				tag:
					hint.tag ||
					(isLocationRequest
						? 'location-request'
						: isSpicy
							? 'spicy'
							: isGame
								? 'game'
								: seq
									? `msg-${seq}`
									: 'annoy'),
				icon: '/icons/icon-192.png',
				badge: '/icons/badge-72.png',
				data: {
					url: targetUrl,
					seq,
					kind: isLocationRequest
						? 'location_request'
						: isSpicy
							? 'spicy'
							: isGame
								? 'game'
								: 'message'
				},
				// Safari 18.4+ opens this deep link directly on tap (even when the WebKit
				// notificationclick event is not delivered); other browsers ignore it.
				navigate: absoluteSameOriginUrl(targetUrl, '/'),
				timestamp: Date.now()
			} as NotificationOptions);
			const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
			for (const client of clients) {
				client.postMessage(
					isLocationRequest
						? { type: 'location-request' }
						: isSpicy
							? { type: 'spicy-received' }
							: isGame
								? { type: 'game-received' }
								: { type: 'push-received', seq }
				);
			}
		})()
	);
});

self.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const data = (event.notification.data ?? {}) as {
		url?: string;
		seq?: number;
		kind?: 'message' | 'location_request' | 'spicy' | 'chat' | 'game';
	};
	const target = new URL(data.url || '/', self.location.origin).href;
	event.waitUntil(
		(async () => {
			const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
			const existing = all.find((client) => new URL(client.url).origin === self.location.origin);
			if (existing) {
				try {
					await existing.focus();
				} catch {
					// focusing can fail if the window is gone
				}
				existing.postMessage(
					data.kind === 'location_request'
						? { type: 'location-request' }
						: data.kind === 'spicy'
							? { type: 'open-spicy' }
							: data.kind === 'chat'
								? { type: 'open-chat' }
								: data.kind === 'game'
									? { type: 'open-game' }
									: { type: 'open-message', seq: data.seq ?? null }
				);
				return;
			}
			await self.clients.openWindow(target);
		})()
	);
});

self.addEventListener('pushsubscriptionchange', (event) => {
	event.waitUntil(
		(async () => {
			try {
				const change = event as unknown as {
					newSubscription?: PushSubscription | null;
					oldSubscription?: PushSubscription | null;
				};
				let subscription = change.newSubscription ?? null;
				if (!subscription && __VAPID_PUBLIC_KEY__) {
					subscription = await self.registration.pushManager.subscribe({
						userVisibleOnly: true,
						applicationServerKey: urlBase64ToUint8Array(__VAPID_PUBLIC_KEY__) as unknown as BufferSource
					});
				}
				if (!subscription) return;
				const json = subscription.toJSON();
				if (!json.endpoint || !json.keys) return;
				const posted = await fetch('/api/v1/push/subscriptions', {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys })
				});
				if (!posted.ok) return;
				// Best effort: drop the rotated-out endpoint so stale rows don't linger. (Not fired
				// on iOS — WebKit doesn't implement pushsubscriptionchange; the page's foreground
				// resync covers that case.)
				const oldEndpoint = change.oldSubscription?.endpoint;
				if (oldEndpoint && oldEndpoint !== json.endpoint) {
					await fetch('/api/v1/push/subscriptions', {
						method: 'DELETE',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ endpoint: oldEndpoint })
					}).catch(() => {});
				}
			} catch {
				// The page re-syncs the subscription on every launch / foregrounding.
			}
		})()
	);
});
