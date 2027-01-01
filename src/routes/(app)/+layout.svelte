<script lang="ts">
	import { onMount, tick } from 'svelte';
	import type { Snippet } from 'svelte';
	import { afterNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { api } from '#lib/client/api.ts';
	import { warmOfflineMediaCache } from '#lib/client/offline-cache.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import { outbox } from '#lib/client/outbox.svelte.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { stickerStore } from '#lib/client/stickers.svelte.ts';
	import { telemetry } from '#lib/client/telemetry.svelte.ts';
	import { unread } from '#lib/client/unread.svelte.ts';
	import { chatUnread, startChatUnreadWatcher } from '#lib/client/chat-unread.svelte.ts';
	import { gameStore } from '#lib/client/game.svelte.ts';
	import { flightsStore } from '#lib/client/flights.svelte.ts';
	import { dispatchLiveEvent, readLiveEvent, startLiveEvents } from '#lib/client/live-events.ts';
	import { LIVE_EVENT_NAME } from '#lib/shared/live-events.ts';
	import { update } from '#lib/client/update.svelte.ts';
	import { syncPush } from '#lib/client/push.ts';
	import { APP_BUILD } from '#lib/shared/version.ts';
	import BottomNav from '#lib/components/BottomNav.svelte';
	import SectionSwipe from '#lib/components/SectionSwipe.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Pip from '#lib/components/Pip.svelte';

	let { children }: { children: Snippet } = $props();
	// Functional connectivity: browser offline OR the server unreachable (guards, retries).
	let offline = $derived(online.offline);
	// Delayed UI connectivity: avoids flashing offline banners during startup/transient blips.
	let showOffline = $derived(online.uiOffline || session.uiOffline);
	let booting = $state(false);
	/** Live doorbell SSE stream (`GET /api/v1/events`); open while signed in, closed on sign-out. */
	let liveStop: (() => void) | null = null;

	function ensureLiveEvents(): void {
		if (liveStop || typeof EventSource === 'undefined') return;
		liveStop = startLiveEvents();
	}

	function stopLiveEvents(): void {
		liveStop?.();
		liveStop = null;
	}

	/**
	 * Re-register this device's Web Push subscription when the app comes back to the foreground
	 * (throttled). iOS silently removes subscriptions without firing pushsubscriptionchange; this
	 * heals a missing/rotated/disabled subscription without needing a full relaunch.
	 */
	function syncPushIfEnabled(): void {
		const config = session.me?.config;
		if (!config || online.offline || !config.pushEnabled || !config.vapidPublicKey) return;
		void syncPush(config.vapidPublicKey, { minIntervalMs: 30_000 });
	}

	// ---- Spicy auto-lock: a grace period instead of locking the instant the app is hidden (the
	// camera picker leaves the app briefly!) or you hop to another tab. Chat is NOT auto-locked:
	// it uses its own stored key and stays unlocked until manually locked or the vault key rotates.
	//  - closing/reloading the app (pagehide) or tapping Lock → lock immediately;
	//  - leaving /spicy or hiding the app while unlocked → start a timer (default 3 min, per-user
	//    setting `spicyLockMinutes`, 0 = lock at once); returning to /spicy before it ends keeps
	//    the vault unlocked, otherwise the key is dropped and the 6-digit code is asked again.
	function isSpicyPath(pathname: string): boolean {
		return pathname.startsWith('/spicy');
	}

	let awayTimer: ReturnType<typeof setTimeout> | null = null;
	let awaySince: number | null = null;

	function spicyLockMinutes(): number {
		const value = session.me?.config.spicyLockMinutes;
		return typeof value === 'number' && Number.isFinite(value)
			? Math.max(0, Math.min(60, value))
			: 3;
	}

	function clearAwayTimer(): void {
		if (awayTimer !== null) {
			clearTimeout(awayTimer);
			awayTimer = null;
		}
		awaySince = null;
	}

	/** Start counting only once (leaving the section then backgrounding keeps the first timestamp). */
	function startAwayTimer(): void {
		if (!spicy.unlocked) {
			clearAwayTimer();
			return;
		}
		if (awayTimer !== null) return;
		const minutes = spicyLockMinutes();
		if (minutes <= 0) {
			clearAwayTimer();
			spicy.lock();
			return;
		}
		awaySince = Date.now();
		awayTimer = setTimeout(() => {
			awayTimer = null;
			awaySince = null;
			spicy.lock();
		}, minutes * 60_000);
	}

	/** True when the away grace period has already elapsed (timers can be throttled while hidden). */
	function awayExpired(): boolean {
		if (awaySince === null) return false;
		const minutes = spicyLockMinutes();
		return minutes <= 0 || Date.now() - awaySince >= minutes * 60_000;
	}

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
		// Cache this person's sticker library on every device at launch (a new/replaced device
		// downloads it from the server; existing devices reconcile changes + order in the background).
		void stickerStore.init(me.user.role);
		await session.restoreSharing();
		startTelemetry();
		// Keep the newest N sent images + History snapshot warm for offline use (no-op offline).
		void warmOfflineMediaCache();
		// Load the stored Chat key app-wide (not only on /chat) so the dock unread dot can tell real
		// incoming Chat messages apart from receipts/reactions, then refresh the dot state.
		void spicy
			.loadMeta()
			.catch(() => {})
			.finally(() => void chatUnread.refresh());
		// Content-free SSE doorbell: refreshes Home/Chat/History/Spicy the moment something changes.
		ensureLiveEvents();
		// Mini-game state is app-wide so the Home tab dot can show "your turn" from any tab.
		void gameStore.refresh();
		// Flight tracker snapshot is app-wide for the Home widget + /flights page.
		void flightsStore.refresh();
		// Both people receive push notifications now (partner → owner's devices, owner → partner's),
		// so both re-register their subscription on every launch.
		if (!offline && me.config.pushEnabled && me.config.vapidPublicKey) {
			void syncPush(me.config.vapidPublicKey);
		}
	}

	/**
	 * Re-boot the session after connectivity returns (or from the Try again button), then tell pages
	 * to reload their data via `am:resumed`. `booting` de-duplicates overlapping reconnect triggers.
	 */
	async function retry() {
		if (booting) return;
		booting = true;
		try {
			await session.boot(true);
			await afterBoot();
		} finally {
			booting = false;
			if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('am:resumed'));
		}
	}

	function handleReconnected() {
		void retry();
	}

	/**
	 * Notice a new deployment: `/api/v1/health` reports the build the server is running. When it
	 * differs from the build baked into this page (APP_BUILD.buildId), flip the update banner —
	 * this catches updates even when the service worker has not swapped yet.
	 */
	async function checkServerBuild() {
		if (online.offline) return;
		try {
			const health = await api.get<{ status: string; buildId?: string }>('/api/v1/health');
			if (health.buildId && health.buildId !== APP_BUILD.buildId) update.markReady(health.buildId);
		} catch {
			// offline / server restarting — the next poll retries
		}
	}

	/** Tapping a game notification: bring Home forward, then let the mini-game section open/show the vote. */
	async function openGameFromNotification(): Promise<void> {
		if (page.url.pathname !== '/') {
			await goto('/');
			await tick();
		}
		window.dispatchEvent(new CustomEvent('am:game-open'));
	}

	onMount(() => {
		const handleServiceWorkerMessage = (event: MessageEvent) => {
			const data = event.data as { type?: string; seq?: number | null } | null;
			if (!data) return;
			if (data.type === 'location-request') telemetry.refreshNow();
			if (data.type === 'open-spicy') void goto('/spicy');
			if (data.type === 'open-chat') void goto('/chat');
			if (data.type === 'open-game') void openGameFromNotification();
			if (data.type === 'game-received') dispatchLiveEvent({ v: 1, type: 'game' });
			// A Web Push arrived: translate it into the same content-free live hint the SSE stream
			// sends, so open pages that do not listen to the service worker refresh immediately too.
			if (data.type === 'push-received') {
				dispatchLiveEvent({
					v: 1,
					type: 'message',
					...(typeof data.seq === 'number' ? { seq: data.seq } : {})
				});
			}
			if (data.type === 'spicy-received') dispatchLiveEvent({ v: 1, type: 'spicy' });
		};
		// Any 401 while signed in (device removed, install reset, session revoked on the server) ends
		// this session locally and sends the device to /join (which offers first-account setup on a
		// fresh install, or the invite screen otherwise).
		const handleUnauthorized = () => {
			if (session.me) void session.expire();
		};
		// Spicy auto-lock: hiding the app (camera, app switcher, lock screen) starts the away grace
		// timer instead of locking immediately; coming back to Spicy in time keeps it unlocked.
		const handleVisibility = () => {
			if (document.visibilityState === 'hidden') {
				startAwayTimer();
				return;
			}
			// Returning to the app is the main chance to heal a push subscription iOS removed while
			// the app was closed/backgrounded (no pushsubscriptionchange on iOS).
			syncPushIfEnabled();
			if (isSpicyPath(page.url.pathname)) {
				if (awayExpired()) spicy.lock();
				clearAwayTimer();
			} else {
				startAwayTimer();
			}
		};
		const handlePushResume = () => {
			if (document.visibilityState === 'visible') syncPushIfEnabled();
		};
		// Closing or reloading the app always locks right away (memory is going away anyway).
		const handlePageHide = () => {
			clearAwayTimer();
			spicy.lock();
		};
		document.addEventListener('visibilitychange', handleVisibility);
		window.addEventListener('pagehide', handlePageHide);
		window.addEventListener('pageshow', handlePushResume);
		window.addEventListener('online', handlePushResume);
		window.addEventListener('am:reconnected', handleReconnected);
		window.addEventListener('am:unauthorized', handleUnauthorized);
		const handleLiveGame = (event: Event) => {
			const type = readLiveEvent(event)?.type;
			if (type === 'game') void gameStore.refresh();
			if (type === 'flight') void flightsStore.refresh();
		};
		window.addEventListener(LIVE_EVENT_NAME, handleLiveGame);
		navigator.serviceWorker?.addEventListener('message', handleServiceWorkerMessage);
		void session.boot().then(afterBoot);
		// Chat dock dot: watch for unread incoming Chat messages app-wide (visible poller + push).
		const stopChatUnread = startChatUnreadWatcher();
		// Poll the server build while the app is visible (every 60 s + on foregrounding).
		const buildPoller = createVisiblePoller(() => void checkServerBuild(), 60_000);
		void checkServerBuild();
		buildPoller.start();
		// App-wide mini-game refresh (Home tab turn dot + quick access on every tab). The SSE
		// `game` hint refreshes immediately; this poller is only the fallback when SSE is down.
		const gamePoller = createVisiblePoller(() => {
			if (session.me) void gameStore.refresh();
		}, 300_000);
		gamePoller.start();
		// App-wide flight tracker refresh (server polls the upstream feed; this just re-reads DB).
		// The SSE `flight` hint refreshes immediately; this poller is only the fallback.
		const flightPoller = createVisiblePoller(() => {
			if (session.me) void flightsStore.refresh();
		}, 300_000);
		flightPoller.start();
		// Safety-net push resync while the app stays open on screen (foreground resume handles most).
		const pushPoller = createVisiblePoller(() => syncPushIfEnabled(), 15 * 60_000);
		pushPoller.start();
		return () => {
			stopChatUnread();
			stopLiveEvents();
			buildPoller.stop();
			pushPoller.stop();
			gamePoller.stop();
			flightPoller.stop();
			clearAwayTimer();
			document.removeEventListener('visibilitychange', handleVisibility);
			window.removeEventListener('pagehide', handlePageHide);
			window.removeEventListener('pageshow', handlePushResume);
			window.removeEventListener('online', handlePushResume);
			window.removeEventListener('am:reconnected', handleReconnected);
			window.removeEventListener('am:unauthorized', handleUnauthorized);
			window.removeEventListener(LIVE_EVENT_NAME, handleLiveGame);
			navigator.serviceWorker?.removeEventListener('message', handleServiceWorkerMessage);
		};
	});

	// Returning to /spicy keeps the Spicy vault unlocked when the away grace period hasn't run out;
	// navigating to another section while unlocked starts that grace timer (the key stays in memory
	// only until it ends, and decrypted content is already gone because the page unmounted). Chat
	// keeps its own key and is unaffected. A pending key (after setting the master password, before
	// choosing a code) is kept only in Settings and on the way to Spicy.
	afterNavigate(({ to }) => {
		const toPath = to?.url.pathname ?? '';
		// Recompute the Chat dock dot as soon as a tab is left/entered (hidden while on /chat).
		void chatUnread.refresh();
		if (isSpicyPath(toPath)) {
			if (awayExpired()) spicy.lock();
			clearAwayTimer();
		} else {
			if (spicy.unlocked) startAwayTimer();
			else clearAwayTimer();
			if (spicy.pendingCode && !toPath.startsWith('/settings')) spicy.lock();
		}
	});

	// Unauthenticated visitors go to the invite screen. Every screen (Home, History, Map,
	// Settings) is shared by both roles now — there are no role-based route redirects.
	$effect(() => {
		if (session.loading) return;
		if (!session.me && !offline && !session.offline) void goto('/join', { replace: true });
	});

	// Locking by any path (timer, manual Lock, reset, code entry) cancels a running away timer.
	$effect(() => {
		if (!spicy.unlocked) clearAwayTimer();
	});

	// If the auto-lock setting changes while an away timer is running (e.g. you raised or lowered it
	// in Settings after leaving Spicy), re-time the remaining grace period with the new value.
	let lastLockSetting: number | null = null;
	$effect(() => {
		const minutes = spicyLockMinutes();
		if (spicy.unlocked && awaySince !== null && lastLockSetting !== null && minutes !== lastLockSetting) {
			const since = awaySince;
			clearAwayTimer();
			const remainingMs = minutes <= 0 ? 0 : minutes * 60_000 - (Date.now() - since);
			if (remainingMs <= 0) {
				spicy.lock();
			} else {
				awaySince = since;
				awayTimer = setTimeout(() => {
					awayTimer = null;
					awaySince = null;
					spicy.lock();
				}, remainingMs);
			}
		}
		lastLockSetting = minutes;
	});

	// Signing out / session expiry forgets the in-memory Spicy key state.
	$effect(() => {
		if (!session.loading && !session.me) {
			clearAwayTimer();
			spicy.resetState();
			chatUnread.reset();
			gameStore.reset();
			flightsStore.reset();
			stopLiveEvents();
		}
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
	{#if showOffline}
		<div
			class="screen sticky top-0 z-30 pt-2"
			style="padding-top: calc(8px + env(safe-area-inset-top));"
			role="status"
		>
			<div
				class="flex items-center justify-center gap-2 rounded-full border-2 border-[var(--pop-border)] bg-[var(--butter)] px-4 py-1.5 font-display text-[13px] font-semibold text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			>
				<Icon name="wifi-off" size={15} /> Offline — showing saved data{#if outbox.pendingCount > 0}{' · '}{outbox.pendingCount}
					queued{/if}
			</div>
		</div>
	{/if}
	{@render children()}
	<SectionSwipe />
	<BottomNav unread={unread.count} />
{/if}
