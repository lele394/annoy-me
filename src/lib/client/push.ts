import { api } from './api.ts';
import { kvDel, kvSet } from './idb.ts';

export function isIOS(): boolean {
	if (typeof navigator === 'undefined') return false;
	const ua = navigator.userAgent;
	return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
	if (typeof window === 'undefined') return false;
	const nav = navigator as unknown as { standalone?: boolean };
	return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
}

export function pushSupported(): boolean {
	return (
		typeof window !== 'undefined' &&
		'serviceWorker' in navigator &&
		'PushManager' in window &&
		'Notification' in window
	);
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
	const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
	const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
	const raw = atob(base64);
	const output = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
	return output;
}

function keyToBase64Url(key: ArrayBuffer | null | undefined): string | null {
	if (!key) return null;
	const bytes = new Uint8Array(key);
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function subscriptionMatchesKey(subscription: PushSubscription, vapidKey: string): boolean {
	const existing = keyToBase64Url(subscription.options?.applicationServerKey as ArrayBuffer | null);
	if (!existing) return false;
	return existing === vapidKey.replace(/=+$/g, '');
}

/**
 * Resolve the service worker registration for push, without ever hanging:
 * dev mode and unsupported browsers simply return null.
 */
async function readyRegistration(): Promise<ServiceWorkerRegistration | null> {
	if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
	try {
		const existing = await navigator.serviceWorker.getRegistration();
		if (!existing) return null;
		return await Promise.race([
			navigator.serviceWorker.ready,
			new Promise<ServiceWorkerRegistration>((resolve) => setTimeout(() => resolve(existing), 5000))
		]);
	} catch {
		return null;
	}
}

async function ensureSubscription(
	registration: ServiceWorkerRegistration,
	vapidKey: string
): Promise<PushSubscription> {
	let subscription = await registration.pushManager.getSubscription();
	if (subscription && !subscriptionMatchesKey(subscription, vapidKey)) {
		try {
			await subscription.unsubscribe();
		} catch {
			// ignore
		}
		subscription = null;
	}
	if (!subscription) {
		subscription = await registration.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: urlBase64ToUint8Array(vapidKey) as unknown as BufferSource
		});
	}
	return subscription;
}

async function postSubscription(subscription: PushSubscription): Promise<void> {
	const json = subscription.toJSON();
	const endpoint = json.endpoint;
	const keys = json.keys;
	if (!endpoint || !keys?.p256dh || !keys?.auth) throw new Error('Incomplete push subscription');
	await api.post('/api/v1/push/subscriptions', {
		endpoint,
		keys: { p256dh: keys.p256dh, auth: keys.auth }
	});
	await kvSet('pushEndpoint', endpoint);
}

export async function permissionState(): Promise<NotificationPermission | 'unsupported'> {
	if (!pushSupported()) return 'unsupported';
	return Notification.permission;
}

/**
 * Everything the UI needs to know about push on this device, so it can explain the situation
 * instead of hiding the feature: configured? secure context? iOS install? service worker ready?
 */
export type PushReadiness =
	| 'disabled' // server has no VAPID keys / push switched off
	| 'insecure' // page is not in a secure context (e.g. plain http://192.168.x.x)
	| 'unsupported' // browser lacks Notification / Push / Service Worker support
	| 'ios-install' // iPhone: must be added to the Home Screen first
	| 'needs-sw' // dev server (no service worker) or the worker is not active yet
	| 'default'
	| 'granted'
	| 'denied';

export async function pushReadiness(config: {
	pushEnabled: boolean;
	vapidPublicKey: string | null;
}): Promise<PushReadiness> {
	if (!config.pushEnabled || !config.vapidPublicKey) return 'disabled';
	if (typeof window === 'undefined') return 'unsupported';
	if (!window.isSecureContext) return 'insecure';
	if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
		return 'unsupported';
	}
	if (isIOS() && !isStandalone()) return 'ios-install';
	let registration: ServiceWorkerRegistration | null =
		(await navigator.serviceWorker.getRegistration().catch(() => null)) ?? null;
	if (!registration && import.meta.env.PROD) {
		// On the very first production load the worker may still be installing.
		registration = await Promise.race([
			navigator.serviceWorker.ready.catch(() => null),
			new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000))
		]);
	}
	if (!registration) return 'needs-sw';
	return Notification.permission;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(message)), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(err) => {
				clearTimeout(timer);
				reject(err);
			}
		);
	});
}

/** Must be called from a user gesture. */
export async function enablePush(
	vapidKey: string
): Promise<'granted' | 'denied' | 'default' | 'unsupported' | 'error'> {
	if (!pushSupported()) return 'unsupported';
	try {
		const registration = await readyRegistration();
		if (!registration) {
			console.warn('Push needs the installed production app (no service worker in dev).');
			return 'error';
		}
		// Some embedded browsers never resolve the permission prompt; never hang the button.
		const permission = await withTimeout(
			Notification.requestPermission(),
			20_000,
			'notification permission prompt timed out'
		);
		if (permission !== 'granted') return permission;
		const subscription = await withTimeout(
			ensureSubscription(registration, vapidKey),
			20_000,
			'push subscription timed out'
		);
		await postSubscription(subscription);
		return 'granted';
	} catch (err) {
		console.warn('enablePush failed', err);
		return 'error';
	}
}

/** Silent re-registration on every launch; heals key rotation and missed change events. */
export async function syncPush(vapidKey: string): Promise<boolean> {
	if (!pushSupported() || Notification.permission !== 'granted') return false;
	try {
		const registration = await readyRegistration();
		if (!registration) return false;
		const subscription = await ensureSubscription(registration, vapidKey);
		await postSubscription(subscription);
		return true;
	} catch {
		return false;
	}
}

export async function disablePush(): Promise<void> {
	if (!pushSupported()) return;
	try {
		const registration = await navigator.serviceWorker.getRegistration();
		const subscription = registration ? await registration.pushManager.getSubscription() : null;
		if (subscription) {
			const endpoint = subscription.endpoint;
			try {
				await api.del('/api/v1/push/subscriptions', { endpoint });
			} catch {
				// best effort
			}
			try {
				await subscription.unsubscribe();
			} catch {
				// ignore
			}
		}
	} catch {
		// ignore
	}
	await kvDel('pushEndpoint');
}
