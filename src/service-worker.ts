/// <reference lib="webworker" />
import { assets, immutable } from '$app/manifest';

declare const self: ServiceWorkerGlobalScope;
declare const __BUILD_ID__: string;
declare const __VAPID_PUBLIC_KEY__: string;

const VERSION = __BUILD_ID__;
const CACHE = `annoy-shell-${VERSION}`;
const OFFLINE_URL = '/offline.html';
const PRECACHE = [...immutable.map((entry) => entry.path), ...assets.map((entry) => entry.path)];

interface PushHint {
	v?: number;
	type?: 'message' | 'test' | 'location_request' | 'spicy';
	seq?: number;
	kind?: string;
	title?: string;
	body?: string;
	tag?: string;
	url?: string;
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
// App shell caching (never caches /api/* or cross-origin requests)
// ---------------------------------------------------------------------------

self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			await Promise.all(
				PRECACHE.map(async (url) => {
					try {
						await cache.add(url);
					} catch {
						// One missing asset should not block the whole install.
					}
				})
			);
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
	if (url.pathname.startsWith('/api/')) return; // network-only, never cached

	if (request.mode === 'navigate') {
		// Network-first; fall back to the static offline page (with a cached copy as backup).
		event.respondWith(
			(async () => {
				try {
					return await fetch(request);
				} catch {
					const cache = await caches.open(CACHE);
					const offline =
						(await cache.match(OFFLINE_URL)) ??
						(await fetch(OFFLINE_URL).catch(() => undefined));
					return (
						offline ??
						new Response("You're offline", {
							status: 503,
							headers: { 'content-type': 'text/plain; charset=utf-8' }
						})
					);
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
	let hint: PushHint = { type: 'message', title: 'Annoy Me', body: 'Sent you something', url: '/' };
	try {
		if (event.data) hint = { ...hint, ...(event.data.json() as PushHint) };
	} catch {
		// keep defaults
	}
	const isTest = hint.type === 'test';
	const isLocationRequest = hint.type === 'location_request';
	const isSpicy = hint.type === 'spicy';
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
					: 'Sent you something');
	const seq = typeof hint.seq === 'number' ? hint.seq : undefined;
	const targetUrl = hint.url || (seq ? `/?m=${seq}` : isLocationRequest ? '/' : isSpicy ? '/spicy' : '/');

	event.waitUntil(
		(async () => {
			await self.registration.showNotification(title, {
				body,
				tag:
					hint.tag ||
					(isLocationRequest ? 'location-request' : isSpicy ? 'spicy' : seq ? `msg-${seq}` : 'annoy'),
				icon: '/icons/icon-192.png',
				badge: '/icons/badge-72.png',
				data: {
					url: targetUrl,
					seq,
					kind: isLocationRequest ? 'location_request' : isSpicy ? 'spicy' : 'message'
				},
				timestamp: Date.now()
			} as NotificationOptions);
			const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
			for (const client of clients) {
				client.postMessage(
					isLocationRequest
						? { type: 'location-request' }
						: isSpicy
							? { type: 'spicy-received' }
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
		kind?: 'message' | 'location_request' | 'spicy';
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
				const change = event as unknown as { newSubscription?: PushSubscription | null };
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
				await fetch('/api/v1/push/subscriptions', {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys })
				});
			} catch {
				// The page re-syncs the subscription on every launch.
			}
		})()
	);
});
