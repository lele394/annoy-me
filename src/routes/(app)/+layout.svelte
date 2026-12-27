<script lang="ts">
	import { onMount } from 'svelte';
	import type { Snippet } from 'svelte';
	import { afterNavigate, goto } from '$app/navigation';
	import { api } from '#lib/client/api.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { telemetry } from '#lib/client/telemetry.svelte.ts';
	import { unread } from '#lib/client/unread.svelte.ts';
	import { update } from '#lib/client/update.svelte.ts';
	import { syncPush } from '#lib/client/push.ts';
	import { APP_BUILD } from '#lib/shared/version.ts';
	import BottomNav from '#lib/components/BottomNav.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Pip from '#lib/components/Pip.svelte';

	let { children }: { children: Snippet } = $props();
	let offline = $state(typeof navigator !== 'undefined' ? !navigator.onLine : false);
	let booting = $state(false);

	function startTelemetry() {
		const me = session.me;
		if (!me || telemetry.running) return;
		telemetry.start({
			intervalMinutes: me.config.locationIntervalMinutes,
			sharing: session.sharing,
			onSharing: (settings) => session.setSharing(settings)
		});
	}

	async function afterBoot() {
		const me = session.me;
		if (!me) return;
		await session.restoreSharing();
		startTelemetry();
		// Both people receive push notifications now (partner → owner's devices, owner → partner's),
		// so both re-register their subscription on every launch.
		if (me.config.pushEnabled && me.config.vapidPublicKey) {
			void syncPush(me.config.vapidPublicKey);
		}
	}

	async function retry() {
		if (booting) return;
		booting = true;
		try {
			await session.boot(true);
			await afterBoot();
		} finally {
			booting = false;
		}
	}

	/**
	 * Notice a new deployment: `/api/v1/health` reports the build the server is running. When it
	 * differs from the build baked into this page (APP_BUILD.buildId), flip the update banner —
	 * this catches updates even when the service worker has not swapped yet.
	 */
	async function checkServerBuild() {
		if (navigator.onLine === false) return;
		try {
			const health = await api.get<{ status: string; buildId?: string }>('/api/v1/health');
			if (health.buildId && health.buildId !== APP_BUILD.buildId) update.markReady(health.buildId);
		} catch {
			// offline / server restarting — the next poll retries
		}
	}

	onMount(() => {
		const handleOnline = () => {
			offline = false;
			void session.boot(true).then(afterBoot);
			void checkServerBuild();
		};
		const handleOffline = () => {
			offline = true;
		};
		const handleServiceWorkerMessage = (event: MessageEvent) => {
			const data = event.data as { type?: string } | null;
			if (data?.type === 'location-request') telemetry.refreshNow();
		};
		// Any 401 while signed in (device removed, install reset, session revoked on the server) ends
		// this session locally and sends the device to /join (which offers first-account setup on a
		// fresh install, or the invite screen otherwise).
		const handleUnauthorized = () => {
			if (session.me) void session.expire();
		};
		// Spicy auto-lock: leaving the app (tab hidden / page hidden / closed) drops the content key
		// from memory; coming back always asks for the 6-digit code again.
		const handleVisibility = () => {
			if (document.visibilityState === 'hidden') spicy.lock();
		};
		const handlePageHide = () => spicy.lock();
		document.addEventListener('visibilitychange', handleVisibility);
		window.addEventListener('pagehide', handlePageHide);
		window.addEventListener('online', handleOnline);
		window.addEventListener('offline', handleOffline);
		window.addEventListener('am:unauthorized', handleUnauthorized);
		navigator.serviceWorker?.addEventListener('message', handleServiceWorkerMessage);
		void session.boot().then(afterBoot);
		// Poll the server build while the app is visible (every 60 s + on foregrounding).
		const buildPoller = createVisiblePoller(() => void checkServerBuild(), 60_000);
		void checkServerBuild();
		buildPoller.start();
		return () => {
			buildPoller.stop();
			document.removeEventListener('visibilitychange', handleVisibility);
			window.removeEventListener('pagehide', handlePageHide);
			window.removeEventListener('online', handleOnline);
			window.removeEventListener('offline', handleOffline);
			window.removeEventListener('am:unauthorized', handleUnauthorized);
			navigator.serviceWorker?.removeEventListener('message', handleServiceWorkerMessage);
		};
	});

	// Spicy locks whenever you leave its section: navigating away from /spicy requires the 6-digit
	// code again. Any route outside /spicy and /settings also drops a pending key (e.g. the
	// in-memory key kept briefly after setting the master password in Settings, until the code for
	// this device has been chosen — Settings → Spicy or the Spicy tab itself can finish that).
	afterNavigate(({ from, to }) => {
		const fromPath = from?.url.pathname ?? '';
		const toPath = to?.url.pathname ?? '';
		if (fromPath.startsWith('/spicy') && !toPath.startsWith('/spicy')) spicy.lock();
		else if (!toPath.startsWith('/spicy') && !toPath.startsWith('/settings')) spicy.lock();
	});

	// Unauthenticated visitors go to the invite screen. Every screen (Home, History, Map,
	// Settings) is shared by both roles now — there are no role-based route redirects.
	$effect(() => {
		if (session.loading) return;
		if (!session.me && !session.offline) void goto('/join', { replace: true });
	});

	// Signing out / session expiry forgets the in-memory Spicy key state.
	$effect(() => {
		if (!session.loading && !session.me) spicy.resetState();
	});
</script>

{#if session.loading}
	<main class="screen flex min-h-dvh flex-col items-center justify-center gap-3">
		<Pip size={112} pose="sleepy" class="animate-pop-in" />
		<p class="font-display text-lg text-[var(--ink-soft)]">waking up…</p>
	</main>
{:else if !session.me}
	<main class="screen flex min-h-dvh flex-col justify-center">
		<div class="card-pop w-full p-6 text-center">
			<div class="flex justify-center"><Pip size={104} pose="sleepy" /></div>
			<h1 class="mt-2 text-[24px] leading-tight">
				{offline || session.offline ? "You're offline" : 'Session ended'}
			</h1>
			<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
				{offline || session.offline
					? "We couldn't reach the server and there's no saved session on this device yet. Reconnect and try again."
					: 'Open your invite link again to sign in.'}
			</p>
			<div class="mt-5 flex flex-col gap-2">
				<button type="button" class="btn btn-primary btn-block" disabled={booting} onclick={retry}>
					<Icon name="refresh" size={18} /> {booting ? 'Trying…' : 'Try again'}
				</button>
				<a class="btn btn-quiet btn-block" href="/join">Open invite link</a>
			</div>
		</div>
	</main>
{:else}
	{#if session.offline || offline}
		<div
			class="screen sticky top-0 z-30 pt-2"
			style="padding-top: calc(8px + env(safe-area-inset-top));"
			role="status"
		>
			<div
				class="flex items-center justify-center gap-2 rounded-full border-2 border-[var(--pop-border)] bg-[var(--butter)] px-4 py-1.5 font-display text-[13px] font-semibold text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			>
				<Icon name="wifi-off" size={15} /> Offline — showing saved data
			</div>
		</div>
	{/if}
	{@render children()}
	<BottomNav unread={unread.count} />
{/if}
