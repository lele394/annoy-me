<script lang="ts">
	import { onMount } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { cache } from '#lib/client/cache-manager.ts';
	import { cacheResources } from '#lib/client/cache-resources.ts';
	import { cachedMessages, cacheMessages, deleteCachedMessage, kvGet, kvSet } from '#lib/client/idb.ts';
	import { warmOfflineMediaCache } from '#lib/client/offline-cache.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import { freshInvites, inviteUrlForClient } from '#lib/client/invites.svelte.ts';
	import { install } from '#lib/client/install.svelte.ts';
	import { readLiveEvent } from '#lib/client/live-events.ts';
	import { isIOS, isStandalone } from '#lib/client/push.ts';
	import { LIVE_EVENT_NAME } from '#lib/shared/live-events.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { unread } from '#lib/client/unread.svelte.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import {
		HOME_MESSAGE_LIMIT,
		HOME_WIDGETS,
		latestMediaMessage,
		recentInteractions
	} from '#lib/shared/home.ts';
	import CountdownWidget from '#lib/components/home/CountdownWidget.svelte';
	import FlightsWidget from '#lib/components/flights/FlightsWidget.svelte';
	import LastMediaWidget from '#lib/components/home/LastMediaWidget.svelte';
	import MiniGameSection from '#lib/components/games/MiniGameSection.svelte';
	import MessagesWidget from '#lib/components/home/MessagesWidget.svelte';
	import StatusMapWidget from '#lib/components/home/StatusMapWidget.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import MessageDetail from '#lib/components/MessageDetail.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import PushNotice from '#lib/components/PushNotice.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import type {
		Countdown,
		CountdownResponse,
		LocationInfo,
		Me,
		Message,
		MessagesResponse,
		PersonStatus,
		Role,
		StatusResponse
	} from '#lib/shared/types.ts';

	let me = $derived(session.me);
	let myRole = $derived(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(
		me?.partner && me.partner.claimed ? me.partner.displayName : 'your person'
	);
	// Each person's chosen colour (Settings → Your color); defaults: owner sky, partner coral.
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let otherColor = $derived(
		me?.partner?.accentColor ?? resolveAccentColor(otherRole, DEFAULT_ACCENTS[otherRole])
	);
	function colorFor(role: Role): string {
		return role === myRole ? myColor : otherColor;
	}
	/** True until user two has joined via the 24-hour invite link — Home shows the invite card. */
	let waitingForPerson = $derived(Boolean(me?.partner && !me.partner.claimed));

	// ---- the shared thread (both people's messages), kept to the newest 20 on Home
	let messages = $state<Message[]>([]); // newest first, at most HOME_MESSAGE_LIMIT
	let lastSeq = $state(0);
	let unreadCount = $state(0);
	let initialLoading = $state(true);
	let syncing = $state(false);
	let offlineMode = $state(false);
	let detail = $state<Message | null>(null);
	let deleting = $state(false);

	// ---- the last image or video sent through Send (Home's top "Last media" widget)
	let latestMedia = $state<Message | null>(null);
	let latestMediaLoading = $state(true);

	// ---- the other person's status card + live-map preview (same for both roles)
	let status = $state<PersonStatus | null>(null);
	/** Our own latest shared spot, used for the "distance between us" line. */
	let selfLocation = $state<LocationInfo | null>(null);
	let nowMs = $state(Date.now());

	// ---- shared countdown until we see each other again (server clock keeps both phones in sync)
	let countdown = $state<Countdown | null>(null);
	/** Server clock minus this device's clock (ms); applied to `nowMs` for the countdown. */
	let clockOffsetMs = $state(0);
	let serverNowMs = $derived(nowMs + clockOffsetMs);

	function onCountdownChanged(next: Countdown | null, serverTime?: string) {
		countdown = next;
		const server = serverTime ? Date.parse(serverTime) : Number.NaN;
		if (Number.isFinite(server)) {
			clockOffsetMs = server - Date.now();
			nowMs = Date.now();
		}
		void cache.set(cacheResources.homeCountdown, next);
	}

	/** True whenever the app should behave as offline (browser offline, server down, or cached view). */
	let offlineNow = $derived(online.offline || session.offline || offlineMode);
	/** Delayed offline flag used for visible offline labels (avoids a startup flash). */
	let showOffline = $derived(online.uiOffline || session.uiOffline);

	// ---- ui
	let showInstall = $state(false);
	let installing = $state(false);
	let creatingInvite = $state(false);

	let personInvite = $derived(freshInvites.fresh?.kind === 'person' ? freshInvites.fresh : null);
	let personInviteUrl = $derived(personInvite ? inviteUrlForClient(personInvite.url) : '');
	let personInviteExpired = $derived(
		personInvite ? Date.parse(personInvite.expiresAt) <= nowMs : false
	);
	/** The live person invite on the server (id + expiry only — the URL is never stored server-side). */
	let activeServerInvite = $derived(me?.partner?.invite ?? null);

	// ---- invite-link invalidation popup ("your link expired / was replaced" while user two hasn't joined)
	let invitePopup = $state<{ reason: 'expired' | 'replaced'; title: string; body: string } | null>(
		null
	);
	/** The live person invite we last knew about; a change or disappearance means the old link died. */
	let lastActiveInvite: { id: string; expiresAt: string } | null = null;
	/** Popup keys already shown/dismissed, so each dead link prompts at most once. */
	const inviteNoticesShown = new Set<string>();

	function flagInviteInvalid(invite: { id: string; expiresAt: string }, reason: 'expired' | 'replaced') {
		if (!session.me?.partner || session.me.partner.claimed) return;
		// Replacing a link on purpose from this app is not an invalidation surprise.
		if (freshInvites.wasSuperseded(invite.id)) return;
		const key = `${reason}:${invite.id}`;
		if (inviteNoticesShown.has(key)) return;
		inviteNoticesShown.add(key);
		invitePopup =
			reason === 'expired'
				? {
						reason,
						title: 'Your invite link expired',
						body: "The 24-hour link you made for your person has run out and they haven't joined yet. Make a new link and send it to them."
					}
				: {
						reason,
						title: 'Your invite link was replaced',
						body: 'A newer invite link was created for your person, so the old one no longer works. Make a new link if you need to send it again — only the newest link works.'
					};
	}

	/**
	 * Compare the link we hold (freshInvites) and the last live invite we saw with the server's
	 * current live invite (me.partner.invite) on every refresh while user two hasn't joined.
	 */
	function reconcileInvite(meNow: Me | null) {
		const partner = meNow?.partner ?? null;
		if (!partner || partner.claimed) {
			lastActiveInvite = null;
			invitePopup = null;
			return;
		}
		const server = partner.invite;
		const local = freshInvites.fresh?.kind === 'person' ? freshInvites.fresh : null;

		// The link shown on this device is no longer the live one → dead; stop showing it.
		if (local && (!server || server.id !== local.id)) {
			const reason = Date.parse(local.expiresAt) <= Date.now() ? 'expired' : 'replaced';
			flagInviteInvalid(local, reason);
			freshInvites.clearIf(local.id);
		}
		// The server-side live link we last saw disappeared (expired) or changed (replaced).
		if (lastActiveInvite && (!server || server.id !== lastActiveInvite.id)) {
			const reason = Date.parse(lastActiveInvite.expiresAt) <= Date.now() ? 'expired' : 'replaced';
			flagInviteInvalid(lastActiveInvite, reason);
		}
		lastActiveInvite = server ? { id: server.id, expiresAt: server.expiresAt } : null;
	}

	// The held link runs out while Home is open: flag it right away, before the next /me poll.
	$effect(() => {
		if (!waitingForPerson) return;
		const local = personInvite;
		if (local && Date.parse(local.expiresAt) <= nowMs) {
			flagInviteInvalid(local, 'expired');
			freshInvites.clearIf(local.id);
		}
	});

	function setUnread(count: number) {
		unreadCount = count;
		unread.set(count);
	}

	async function refreshStatus() {
		if (online.offline || session.readOnly) return;
		try {
			// Re-check /me on every poll too: picks up the other person's name / accent colour, and
			// notices as soon as user two joins from the invite link (so the invite card disappears).
			const [s, fresh, countdownRes] = await Promise.all([
				api.get<StatusResponse>('/api/v1/status'),
				api.get<Me>('/api/v1/me'),
				api.get<CountdownResponse>('/api/v1/countdown').catch(() => null)
			]);
			status = s.other;
			selfLocation = s.self.location;
			nowMs = Date.now();
			const serverClock = Date.parse(s.serverTime);
			if (Number.isFinite(serverClock)) clockOffsetMs = serverClock - nowMs;
			void cache.set(cacheResources.homeStatus, {
				self: s.self,
				other: s.other,
				selfLocation: s.self.location,
				serverTime: s.serverTime,
				savedAt: nowMs
			});
			if (countdownRes) {
				countdown = countdownRes.countdown;
				const countdownClock = Date.parse(countdownRes.serverTime);
				if (Number.isFinite(countdownClock)) clockOffsetMs = countdownClock - nowMs;
				void cache.set(cacheResources.homeCountdown, countdownRes.countdown);
			}
			const wasWaiting = Boolean(session.me?.partner && !session.me.partner.claimed);
			const joined = Boolean(fresh.partner?.claimed);
			session.setMe(fresh);
			if (wasWaiting && joined) {
				if (freshInvites.fresh?.kind === 'person') freshInvites.clear();
				lastActiveInvite = null;
				invitePopup = null;
				toasts.show(`${fresh.partner?.displayName ?? 'Your person'} joined! 🎉`, 'success');
			} else if (!joined) {
				reconcileInvite(fresh);
			}
		} catch {
			// keep the previous status; the next poll retries
		}
	}

	// ---- invite your person (Home onboarding card, shown until user two joins)
	async function createPersonInvite(): Promise<boolean> {
		if (creatingInvite || !me) return false;
		creatingInvite = true;
		try {
			const otherRole = me.user.role === 'owner' ? 'partner' : 'owner';
			const res = await api.post<{
				id: string;
				url: string;
				expiresAt: string;
				kind: 'person' | 'device';
			}>('/api/v1/invites', { role: otherRole, kind: 'person', expiresInHours: 24 });
			freshInvites.set({ id: res.id, url: res.url, expiresAt: res.expiresAt, kind: res.kind });
			// This new link is the live one now (the store marks the previous person link as
			// superseded, so replacing it on purpose never triggers the "replaced" popup).
			lastActiveInvite = { id: res.id, expiresAt: res.expiresAt };
			inviteNoticesShown.delete(`expired:${res.id}`);
			inviteNoticesShown.delete(`replaced:${res.id}`);
			nowMs = Date.now();
			return true;
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't create an invite link."), 'error');
			return false;
		} finally {
			creatingInvite = false;
		}
	}

	async function createInviteFromPopup() {
		const created = await createPersonInvite();
		if (created) invitePopup = null;
	}

	async function copyPersonInvite() {
		if (!personInvite) return;
		try {
			await navigator.clipboard.writeText(personInviteUrl);
			toasts.show('Invite link copied', 'success');
		} catch {
			toasts.show('Copy failed — long-press the link to copy it.', 'error');
		}
	}

	async function sharePersonInvite() {
		if (!personInvite) return;
		const nav = navigator as Navigator & { share?: (data: ShareData) => Promise<void> };
		if (nav.share) {
			try {
				await nav.share({ title: 'Annoy Me', text: 'Come annoy me:', url: personInviteUrl });
				return;
			} catch {
				// dismissed or unavailable — fall through to copy
			}
		}
		await copyPersonInvite();
	}

	function inviteExpiryLabel(iso: string): string {
		const ms = Date.parse(iso) - nowMs;
		if (!Number.isFinite(ms) || ms <= 0) return 'expired';
		const hours = Math.round(ms / 3_600_000);
		if (hours >= 1) return `in ${hours} h`;
		return `in ${Math.max(1, Math.round(ms / 60_000))} min`;
	}

	/** Newest image/video message for the top Home widget (kept fresh by sync + the 30 s poll). */
	async function refreshLatestMedia() {
		if (online.offline || session.readOnly) {
			latestMediaLoading = false;
			return;
		}
		try {
			const previousSeq = latestMedia?.seq ?? null;
			const res = await api.get<{ message: Message | null }>('/api/v1/messages/latest-media');
			latestMedia = res.message;
			void cache.set(cacheResources.homeLatestMedia, res.message);
			// A new picture/video/drawing arrived: refresh the offline media window + History snapshot.
			if ((res.message?.seq ?? null) !== previousSeq) void warmOfflineMediaCache();
		} catch {
			// keep the previous last media; the next poll retries
		} finally {
			latestMediaLoading = false;
		}
	}

	/**
	 * Apply the last saved offline snapshot: message window, countdown, latest media and status.
	 * Older devices stored countdown/latestMedia in the KV store; those are migrated on first read.
	 */
	async function loadCachedHome(readLatest = true): Promise<boolean> {
		const [cachedStatus, storedCountdown, legacyCountdown, storedLatest, legacyLatest, cached] =
			await Promise.all([
				cache.get(cacheResources.homeStatus),
				cache.get(cacheResources.homeCountdown),
				kvGet<Countdown | null>('countdown'),
				cache.get(cacheResources.homeLatestMedia),
				kvGet<Message | null>('latestMedia'),
				cachedMessages()
			]);
		const hadCache = Boolean(
			cachedStatus ||
				storedCountdown ||
				legacyCountdown !== undefined ||
				(readLatest && (storedLatest || legacyLatest !== undefined)) ||
				cached.length > 0 ||
				latestMedia
		);
		if (cachedStatus) {
			status = cachedStatus.value.other;
			selfLocation = cachedStatus.value.selfLocation;
			const server = Date.parse(cachedStatus.value.serverTime);
			if (Number.isFinite(server)) clockOffsetMs = server - Date.now();
		}
		if (storedCountdown) {
			countdown = storedCountdown.value;
		} else if (legacyCountdown !== undefined) {
			countdown = legacyCountdown;
			void cache.set(cacheResources.homeCountdown, legacyCountdown);
		}
		if (readLatest) {
			if (storedLatest) {
				latestMedia = storedLatest.value;
			} else if (legacyLatest !== undefined) {
				latestMedia = legacyLatest;
				void cache.set(cacheResources.homeLatestMedia, legacyLatest);
			}
		}
		messages = recentInteractions(cached);
		latestMedia = latestMedia ?? latestMediaMessage(messages);
		latestMediaLoading = false;
		lastSeq = messages[0]?.seq ?? 0;
		setUnread(messages.filter((item) => item.sender !== myRole && !item.readAt).length);
		return hadCache;
	}

	/** Queue a read high-water mark so opening messages offline still syncs on reconnect. */
	async function queuePendingRead(upTo: number): Promise<void> {
		const previous = await cache.get(cacheResources.homePendingRead);
		const next = Math.max(previous?.value ?? 0, upTo);
		if (next > 0) await cache.set(cacheResources.homePendingRead, next);
	}

	/** Send a read mark queued while offline; the server response supplies the true unread count. */
	async function flushPendingRead(): Promise<void> {
		if (online.offline || session.readOnly) return;
		const pending = await cache.get(cacheResources.homePendingRead);
		if (!pending || pending.value <= 0) return;
		try {
			const res = await api.post<{ unreadCount: number }>('/api/v1/messages/read', {
				upTo: pending.value
			});
			setUnread(res.unreadCount);
			await cache.remove(cacheResources.homePendingRead);
		} catch {
			// stays queued; the next reconnect/sync retries
		}
	}

	let deepLinkHandled = false;

	/** Open a `?m=<seq>` deep link once (after cached or fresh data is available). */
	async function handleDeepLink(): Promise<void> {
		if (deepLinkHandled) return;
		const deepLink = page.url.searchParams.get('m');
		if (!deepLink) return;
		const seq = Number(deepLink);
		if (!Number.isInteger(seq) || seq <= 0) return;
		deepLinkHandled = true;
		// Clean ?m= from the page entry BEFORE the detail sheet pushes its own history entry,
		// so closing the sheet simply pops back to a clean Home URL.
		await replaceState('/', {});
		await openBySeq(seq);
	}

	/** Online refresh of all Home widgets; keeps cached data visible until each piece arrives. */
	async function refreshHomeFromServer(): Promise<void> {
		if (online.offline || session.readOnly) return;
		try {
			// Read marks made offline go out first so the thread below already shows them as read.
			await flushPendingRead();
			// Both people load /status for the status & map widget; the thread is capped at 20.
			const statusTask = refreshStatus();
			const mediaTask = refreshLatestMedia();
			const res = await api.get<MessagesResponse>(`/api/v1/messages?limit=${HOME_MESSAGE_LIMIT}`);
			messages = recentInteractions(res.messages);
			lastSeq = res.latestSeq;
			setUnread(res.unreadCount);
			void cacheMessages(res.messages);
			offlineMode = false;
			await Promise.all([statusTask, mediaTask]);
			await handleDeepLink();
		} catch (err) {
			offlineMode = true;
			// No cache was available before this attempt → fall back to whatever local rows exist.
			if (messages.length === 0 && latestMedia === null) await loadCachedHome();
			if (messages.length === 0 && !online.offline) {
				toasts.show(errorMessage(err, "Couldn't load your messages."), 'error');
			}
		} finally {
			initialLoading = false;
		}
	}

	/**
	 * Cache-first startup: render the saved Home snapshot immediately (no network wait), then
	 * refresh from the server in the background and let widgets update as responses arrive.
	 */
	async function initialLoad() {
		const hadCache = await loadCachedHome();
		if (hadCache) {
			initialLoading = false;
		} else {
			initialLoading = true;
			latestMediaLoading = true;
		}
		if (online.offline || session.readOnly) {
			offlineMode = true;
			initialLoading = false;
			await handleDeepLink();
			return;
		}
		offlineMode = false;
		await refreshHomeFromServer();
	}

	async function sync() {
		if (syncing || online.offline || session.readOnly || offlineMode) return;
		syncing = true;
		let received = false;
		try {
			await flushPendingRead();
			for (let i = 0; i < 5; i += 1) {
				const res = await api.get<MessagesResponse>(`/api/v1/messages?after=${lastSeq}&limit=100`);
				if (res.messages.length > 0) {
					received = true;
					const incoming = res.messages;
					const incomingSeqs = new Set(incoming.map((item) => item.seq));
					messages = recentInteractions([
						...incoming
							.slice()
							.reverse()
							.map((item) => {
								const existing = messages.find((m) => m.seq === item.seq);
								return existing ? { ...item, readAt: item.readAt ?? existing.readAt } : item;
							}),
						...messages.filter((item) => !incomingSeqs.has(item.seq))
					]);
					lastSeq = Math.max(lastSeq, incoming[incoming.length - 1].seq);
					void cacheMessages(incoming);
				}
				setUnread(res.unreadCount);
				if (detail && detail.readAt === null) {
					const fresh = messages.find((item) => item.seq === detail?.seq);
					if (fresh && fresh.readAt) detail = { ...detail, readAt: fresh.readAt };
				}
				if (!res.hasMore) break;
			}
			if (received) void refreshLatestMedia();
		} catch {
			if (online.offline) offlineMode = true;
			// transient errors are retried on the next poll / reconnect
		} finally {
			syncing = false;
		}
	}

	/** Marks incoming (other person's) messages up to `upTo` as read — a high-water mark. */
	async function markUpTo(upTo: number) {
		if (!Number.isFinite(upTo) || upTo <= 0) return;
		const stamp = new Date().toISOString();
		let marked = 0;
		messages = messages.map((item) => {
			if (item.sender !== myRole && item.seq <= upTo && !item.readAt) {
				marked += 1;
				return { ...item, readAt: stamp };
			}
			return item;
		});
		if (detail && detail.sender !== myRole && detail.seq <= upTo && !detail.readAt) {
			detail = { ...detail, readAt: stamp };
		}
		if (marked > 0) {
			void cacheMessages(messages);
			// Also update the wider local cache so offline restarts don't resurrect unread dots.
			void (async () => {
				const all = await cachedMessages();
				const updated = all.map((item) =>
					item.sender !== myRole && item.seq <= upTo && !item.readAt
						? { ...item, readAt: stamp }
						: item
				);
				if (updated.some((item, index) => item !== all[index])) void cacheMessages(updated);
			})();
		}
		const applyLocalUnread = () => {
			if (marked > 0) {
				setUnread(upTo >= lastSeq ? 0 : Math.max(0, unreadCount - marked));
			}
		};
		if (online.offline || session.readOnly) {
			applyLocalUnread();
			await queuePendingRead(upTo);
			return;
		}
		try {
			const res = await api.post<{ unreadCount: number }>('/api/v1/messages/read', { upTo });
			setUnread(res.unreadCount);
			await cache.remove(cacheResources.homePendingRead);
		} catch {
			// Queue the high-water mark so it reaches the server when the connection is back.
			applyLocalUnread();
			await queuePendingRead(upTo);
		}
	}

	async function openMessage(message: Message) {
		detail = message;
		if (message.sender !== myRole && !message.readAt) await markUpTo(message.seq);
	}

	async function openBySeq(seq: number) {
		let found = messages.find((item) => item.seq === seq);
		if (!found) found = (await cachedMessages()).find((item) => item.seq === seq);
		if (!found && !online.offline) {
			try {
				const res = await api.get<{ message: Message }>(`/api/v1/messages/${seq}`);
				found = res.message;
			} catch {
				return;
			}
		}
		if (!found) {
			toasts.show("That message isn't saved on this device yet.", 'error');
			return;
		}
		await openMessage(found);
	}

	function closeDetail() {
		detail = null;
		if (page.url.searchParams.has('m')) replaceState('/', {});
	}

	async function markAllRead() {
		if (unreadCount === 0) return;
		// Marking up to the newest message reads everything, even older unread messages that are
		// outside Home's newest-20 window.
		await markUpTo(lastSeq);
	}

	async function deleteDetail() {
		const message = detail;
		if (!message || deleting) return;
		if (online.offline || session.readOnly) {
			toasts.show("You're offline — deleting needs a connection.", 'error');
			return;
		}
		deleting = true;
		try {
			await api.del(`/api/v1/messages/${message.seq}`);
			messages = messages.filter((item) => item.seq !== message.seq);
			await deleteCachedMessage(message.seq);
			if (latestMedia?.seq === message.seq) void refreshLatestMedia();
			toasts.show('Deleted');
			closeDetail();
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't delete that message."), 'error');
		} finally {
			deleting = false;
		}
	}

	/** Heart / unheart a picture or drawing (shared pair state). */
	async function favoriteDetail(message: Message, favorite: boolean) {
		if (online.offline || session.readOnly) {
			toasts.show("You're offline — favorites need a connection.", 'error');
			return;
		}
		try {
			const res = await api.patch<{ message: Message }>(`/api/v1/messages/${message.seq}/favorite`, {
				favorite
			});
			messages = messages.map((item) =>
				item.seq === res.message.seq
					? { ...item, favorite: res.message.favorite, likes: res.message.likes }
					: item
			);
			if (detail?.seq === res.message.seq) {
				detail = { ...detail, favorite: res.message.favorite, likes: res.message.likes };
			}
			if (latestMedia?.seq === res.message.seq) {
				latestMedia = { ...latestMedia, favorite: res.message.favorite, likes: res.message.likes };
			}
			void cacheMessages([res.message]);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that favorite."), 'error');
		}
	}

	async function dismissInstall() {
		showInstall = false;
		await kvSet('installAck', true);
	}

	async function installNow() {
		if (installing) return;
		installing = true;
		const outcome = await install.prompt();
		installing = false;
		if (outcome === 'accepted') void dismissInstall();
	}

	onMount(() => {
		const onServiceWorkerMessage = (event: MessageEvent) => {
			const data = event.data as { type?: string; seq?: number | null } | null;
			if (!data) return;
			if (data.type === 'open-message' && typeof data.seq === 'number') void openBySeq(data.seq);
		};
		const onResumed = () => {
			offlineMode = false;
			void sync();
			void refreshStatus();
			void refreshLatestMedia();
		};
		// Content-free live doorbell (SSE) / translated push hint: a new message was committed.
		const onLive = (event: Event) => {
			if (readLiveEvent(event)?.type === 'message') void sync();
		};
		navigator.serviceWorker?.addEventListener('message', onServiceWorkerMessage);
		window.addEventListener('am:resumed', onResumed);
		window.addEventListener(LIVE_EVENT_NAME, onLive);

		const poller = createVisiblePoller(() => {
			void sync();
			void refreshStatus();
			void refreshLatestMedia();
		}, 30_000);
		// 1 s tick so the countdown, presence and ages stay live.
		const ticker = window.setInterval(() => (nowMs = Date.now()), 1_000);

		// Start from what the boot /me already told us about the live invite link.
		reconcileInvite(session.me);

		void (async () => {
			const acked = await kvGet<boolean>('installAck');
			showInstall = !acked && !isStandalone();
			await initialLoad();
			poller.start();
		})();

		return () => {
			poller.stop();
			clearInterval(ticker);
			navigator.serviceWorker?.removeEventListener('message', onServiceWorkerMessage);
			window.removeEventListener('am:resumed', onResumed);
			window.removeEventListener(LIVE_EVENT_NAME, onLive);
		};
	});

	let canDeleteDetail = $derived(Boolean(detail));
</script>

<svelte:head>
	<title>Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<!-- header -->
	<header class="flex items-start justify-between gap-3 pt-2">
		<div>
			<h1 class="text-[30px] leading-none">
				annoy <span style="color: {otherColor};">{otherName}</span>
			</h1>
		</div>
		<a
			href="/settings"
			class="icon-btn card-pop-sm !h-11 !w-11 shrink-0"
			aria-label="Settings"
			title="Settings"
		>
			<Pip size={32} pose="happy" soft />
		</a>
	</header>

	<!-- onboarding: invite your person (shown until user two joins; 24-hour single-use link) -->
	{#if waitingForPerson && me?.partner && !offlineNow}
		<section class="card-pop mt-5 p-4" aria-labelledby="invite-person-heading">
			<div class="flex items-start gap-3">
				<span
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name="heart" size={21} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="eyebrow">one more step</p>
					<h2 id="invite-person-heading" class="mt-0.5 font-display text-[19px] leading-tight">
						Invite your person
					</h2>
					<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
						Send this one-time link to your person so they can join. Valid for 24 hours.
					</p>
				</div>
			</div>

			{#if personInvite && !personInviteExpired}
				<div
					class="mt-3 rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--butter-soft)] p-3.5 shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<p class="eyebrow text-[10px]">
						invite link · single use · expires {inviteExpiryLabel(personInvite.expiresAt)}
					</p>
					<p class="mt-1 break-all font-mono text-[13px] leading-snug">{personInviteUrl}</p>
					<div class="mt-3 flex flex-wrap gap-2">
						<button type="button" class="btn btn-sm btn-primary" onclick={copyPersonInvite}>
							<Icon name="copy" size={15} /> Copy link
						</button>
						<button type="button" class="btn btn-sm" onclick={sharePersonInvite}>
							<Icon name="share" size={15} /> Share…
						</button>
					</div>
					<p class="mt-2 text-[11px] text-[var(--ink-soft)]">Shown only once.</p>
				</div>
			{:else if activeServerInvite}
				<div
					class="mt-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-3 text-xs leading-relaxed text-[var(--ink-soft)]"
				>
					<span class="font-semibold text-[var(--ink)]">A link is already active</span> — expires
					{inviteExpiryLabel(activeServerInvite.expiresAt)}. Make a new link below to send it again.
				</div>
			{/if}

			<button
				type="button"
				class="btn btn-sm btn-coral mt-3"
				disabled={creatingInvite}
				onclick={createPersonInvite}
			>
				<Icon name="link" size={16} /> {creatingInvite
					? 'Creating…'
					: (personInvite && !personInviteExpired) || activeServerInvite
						? 'New invite link'
						: 'Create 24-hour invite link'}
			</button>
		</section>
	{/if}

	<!--
		Home widgets in display order (see HOME_WIDGETS in src/lib/shared/home.ts):
		last media → mini-game → flights → status & map → countdown → messages (last 20 interactions).
		Each widget is one compact line when collapsed and expands on tap; buttons inside it keep
		their own click. Add new widgets under src/lib/components/home/ and list them there.
	-->
	<section class="mt-5 space-y-3" aria-label="Home widgets">
		{#each HOME_WIDGETS as widget (widget.id)}
			{#if widget.id === 'last-media'}
				<LastMediaWidget
					message={latestMedia}
					viewerRole={myRole}
					{otherName}
					{nowMs}
					loading={latestMediaLoading}
					offline={showOffline}
					onopen={openMessage}
				/>
			{:else if widget.id === 'mini-game'}
				<MiniGameSection {myRole} {otherName} {myColor} {otherColor} offline={showOffline} />
			{:else if widget.id === 'flights'}
				<FlightsWidget {myRole} {otherName} {myColor} {otherColor} offline={showOffline} />
			{:else if widget.id === 'status-map'}
				<StatusMapWidget
					{status}
					{selfLocation}
					{otherName}
					{otherColor}
					{myColor}
					{nowMs}
					loading={initialLoading}
					offline={showOffline}
				/>
			{:else if widget.id === 'countdown'}
				<CountdownWidget
					{countdown}
					nowMs={serverNowMs}
					{myRole}
					{otherName}
					offline={showOffline}
					onchanged={onCountdownChanged}
				/>
			{:else if widget.id === 'messages'}
				<MessagesWidget
					{messages}
					viewerRole={myRole}
					{otherName}
					{unreadCount}
					{initialLoading}
					offlineMode={showOffline}
					{colorFor}
					onopen={openMessage}
					onmarkallread={markAllRead}
				/>
			{/if}
		{/each}
	</section>

	<!-- Notifications: on/off card, or an explanation of why push isn't available here -->
	<PushNotice offline={showOffline} />

	<!-- install notice (both roles) -->
	{#if showInstall && !offlineNow}
		<section class="card-pop-sm mt-4 p-4" aria-label="Install the app">
			<div class="flex items-start gap-3">
				<span
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name="smartphone" size={21} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="font-display text-[17px] leading-tight">Keep me on your Home Screen</p>
					{#if isIOS()}
						<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
							In Safari tap <span class="font-semibold text-[var(--ink)]">Share</span> → <span class="font-semibold text-[var(--ink)]">Add to Home Screen</span> → Add, then open the new icon.
						</p>
					{:else if install.available}
						<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
							Install it like an app — full screen, on your home screen. Notifications need the installed app.
						</p>
					{:else}
						<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
							Open the browser menu → <span class="font-semibold text-[var(--ink)]">Install app</span> (or "Add to Home screen").
						</p>
					{/if}
					<div class="mt-3 flex flex-wrap gap-2">
						{#if !isIOS() && install.available}
							<button type="button" class="btn btn-sm btn-butter" disabled={installing} onclick={installNow}>
								<Icon name="download" size={16} /> Install app
							</button>
						{/if}
						<button type="button" class="btn btn-sm btn-quiet" onclick={dismissInstall}>Later</button>
						<a class="btn btn-sm btn-quiet" href="/help">How?</a>
					</div>
				</div>
			</div>
		</section>
	{/if}

</main>

<Sheet open={detail !== null} title="Message" onclose={closeDetail}>
	{#if detail}
		<MessageDetail
			message={detail}
			viewerRole={myRole}
			{otherName}
			senderColor={colorFor(detail.sender)}
			{myColor}
			{otherColor}
			canDelete={canDeleteDetail}
			busy={deleting}
			ondelete={deleteDetail}
			onfavorite={favoriteDetail}
		/>
	{/if}
</Sheet>

<!-- "Your invite link expired / was replaced" popup while user two hasn't joined -->
<Sheet
	open={invitePopup !== null}
	title={invitePopup?.title ?? 'Invite link'}
	onclose={() => (invitePopup = null)}
>
	{#if invitePopup}
		<p class="text-sm leading-relaxed text-[var(--ink-soft)]">{invitePopup.body}</p>
		<div class="mt-4 flex flex-col gap-2">
			<button
				type="button"
				class="btn btn-primary btn-block"
				disabled={creatingInvite}
				onclick={createInviteFromPopup}
			>
				{#if creatingInvite}
					<span
						class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
						aria-hidden="true"
					></span>
					Creating…
				{:else}
					<Icon name="link" size={17} /> Create a new 24-hour link
				{/if}
			</button>
			<button type="button" class="btn btn-quiet btn-block" onclick={() => (invitePopup = null)}>
				Not now
			</button>
		</div>
		<p class="mt-3 text-xs leading-relaxed text-[var(--ink-soft)]">
			Only the newest link works, and a link can only be shown once.
		</p>
	{/if}
</Sheet>
