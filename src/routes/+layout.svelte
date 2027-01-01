<script lang="ts">
	import '../app.css';
	import type { Snippet } from 'svelte';
	import { onMount } from 'svelte';
	import { install } from '#lib/client/install.svelte.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import { registerChatOutbox } from '#lib/client/chat-outbox.ts';
	import { registerSendOutbox } from '#lib/client/send-outbox.ts';
	import { startOutboxSync } from '#lib/client/outbox.svelte.ts';
	import { update } from '#lib/client/update.svelte.ts';
	import ConfirmHost from '#lib/components/ConfirmHost.svelte';
	import ToastHost from '#lib/components/ToastHost.svelte';
	import UpdatePrompt from '#lib/components/UpdatePrompt.svelte';

	let { children }: { children: Snippet } = $props();

	// Boot the client-only offline plumbing before any page mounts: connectivity tracking, Chat's
	// outbox handler, and the automatic outbox flush triggers (launch / reconnect / visibility / 15 s).
	if (typeof window !== 'undefined') {
		online.init();
		registerChatOutbox();
		registerSendOutbox();
		startOutboxSync();
	}

	onMount(() => {
		// Capture Android/Chrome's install prompt so "Install app" buttons can trigger it later.
		const onBeforeInstall = (event: Event) => install.attach(event);
		const onInstalled = () => install.clear();
		window.addEventListener('beforeinstallprompt', onBeforeInstall);
		window.addEventListener('appinstalled', onInstalled);

		const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null;

		// Update prompt: a new worker calls skipWaiting() + clients.claim(), so an open page gets
		// `controllerchange` while still running the old bundle. Ignore the very first worker
		// taking control (fresh visit); after a replacement, ask the new worker which build it is
		// — if this page already runs that build (a normal reload after a deploy) there is
		// nothing to reload, otherwise offer the prompt.
		let hadController = Boolean(sw?.controller);
		const askWorkerVersion = (): Promise<string | null> =>
			new Promise((resolve) => {
				const controller = sw?.controller;
				if (!controller || typeof MessageChannel === 'undefined') {
					resolve(null);
					return;
				}
				const channel = new MessageChannel();
				const timer = window.setTimeout(() => resolve(null), 1500);
				channel.port1.onmessage = (event) => {
					window.clearTimeout(timer);
					const version = (event.data as { version?: string } | null)?.version;
					resolve(typeof version === 'string' ? version : null);
				};
				try {
					controller.postMessage({ type: 'get-version' }, [channel.port2]);
				} catch {
					window.clearTimeout(timer);
					resolve(null);
				}
			});
		const onControllerChange = () => {
			if (!hadController) {
				hadController = true;
				return;
			}
			void askWorkerVersion().then((version) => {
				// Same build as this page → already running the new bundle; no prompt needed.
				if (version && version === __BUILD_ID__) return;
				update.markReady();
			});
		};
		sw?.addEventListener('controllerchange', onControllerChange);

		// A long-lived open PWA does not navigate, so ask the browser to check the worker script
		// when the app comes back to the foreground (at most every 30 minutes, prod only).
		let lastUpdateCheck = Date.now();
		const checkForUpdate = () => {
			if (!import.meta.env.PROD || !sw) return;
			if (document.visibilityState !== 'visible') return;
			if (Date.now() - lastUpdateCheck < 30 * 60_000) return;
			lastUpdateCheck = Date.now();
			void sw
				.getRegistration()
				.then((registration) => registration?.update())
				.catch(() => {
					// offline or server restarting — the next check retries
				});
		};
		document.addEventListener('visibilitychange', checkForUpdate);

		// Safety net: in production SvelteKit auto-registers /service-worker.js when
		// src/service-worker.ts exists. Dev skips the worker entirely (see vite.config.ts).
		if (import.meta.env.PROD && sw) {
			sw.getRegistration().then((registration) => {
				if (!registration) {
					sw.register('/service-worker.js', { type: 'module' }).catch((err) => {
						console.warn('service worker registration failed', err);
					});
				}
			});
		}
		return () => {
			window.removeEventListener('beforeinstallprompt', onBeforeInstall);
			window.removeEventListener('appinstalled', onInstalled);
			sw?.removeEventListener('controllerchange', onControllerChange);
			document.removeEventListener('visibilitychange', checkForUpdate);
		};
	});
</script>

<ToastHost />
<UpdatePrompt />
<ConfirmHost />
{@render children()}
