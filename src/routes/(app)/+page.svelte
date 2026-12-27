<script lang="ts">
	import { onMount } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { cachedMessages, cacheMessages, kvGet, kvSet } from '#lib/client/idb.ts';
	import { freshInvites, inviteUrlForClient } from '#lib/client/invites.svelte.ts';
	import { install } from '#lib/client/install.svelte.ts';
	import { isIOS, isStandalone } from '#lib/client/push.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { unread } from '#lib/client/unread.svelte.ts';
	import { dayLabel, timeAgo } from '#lib/client/format.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import { formatDistance, haversineMeters } from '#lib/shared/distance.ts';
	import Composer from '#lib/components/Composer.svelte';
	import CountdownCard from '#lib/components/CountdownCard.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import MessageDetail from '#lib/components/MessageDetail.svelte';
	import MessageListItem from '#lib/components/MessageListItem.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import PushNotice from '#lib/components/PushNotice.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import StatusCard from '#lib/components/StatusCard.svelte';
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

	type ComposeKind = 'silent' | 'notify' | 'picture' | 'drawing';

	const SEND_TILES: Array<{
		id: ComposeKind;
		label: string;
		hint: string;
		icon: string;
		bg: string;
	}> = [
		{ id: 'silent', label: 'Quiet note', hint: 'no buzz', icon: 'send', bg: 'var(--butter)' },
		{ id: 'notify', label: 'Notify', hint: 'buzz their phone', icon: 'bell', bg: 'var(--coral)' },
		{ id: 'picture', label: 'Picture', hint: 'share a moment', icon: 'image', bg: 'var(--sky)' },
		{ id: 'drawing', label: 'Draw', hint: 'doodle for them', icon: 'pencil', bg: 'var(--mint)' }
	];

	let me = $derived(session.me);
	let config = $derived(me?.config);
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
	let sendTiles = $derived(SEND_TILES.filter((tile) => tile.id !== 'drawing' || config?.drawingEnabled));

	// ---- the shared thread (both people's messages)
	let messages = $state<Message[]>([]); // newest first
	let lastSeq = $state(0);
	let hasMoreOlder = $state(false);
	let loadingOlder = $state(false);
	let unreadCount = $state(0);
	let initialLoading = $state(true);
	let syncing = $state(false);
	let offlineMode = $state(false);
	let detail = $state<Message | null>(null);
	let deleting = $state(false);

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
	/** Straight-line distance between our last spot and theirs (null until you both have one), in m/km. */
	let distanceMeters = $derived(
		selfLocation && status?.location ? haversineMeters(selfLocation, status.location) : null
	);
	let distanceLabel = $derived(
		distanceMeters !== null && Number.isFinite(distanceMeters)
			? formatDistance(distanceMeters)
			: null
	);

	function onCountdownChanged(next: Countdown | null, serverTime?: string) {
		countdown = next;
		const server = serverTime ? Date.parse(serverTime) : Number.NaN;
		if (Number.isFinite(server)) {
			clockOffsetMs = server - Date.now();
			nowMs = Date.now();
		}
		void kvSet('countdown', next);
	}

	// ---- ui
	let composerOpen = $state(false);
	let composerTab = $state<ComposeKind>('silent');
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
		if (!navigator.onLine || session.readOnly) return;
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
			if (countdownRes) {
				countdown = countdownRes.countdown;
				const countdownClock = Date.parse(countdownRes.serverTime);
				if (Number.isFinite(countdownClock)) clockOffsetMs = countdownClock - nowMs;
				void kvSet('countdown', countdownRes.countdown);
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

	async function initialLoad() {
		// Show the countdown straight away from the last known copy — it keeps ticking offline.
		const cachedCountdown = await kvGet<Countdown | null>('countdown');
		if (cachedCountdown !== undefined) countdown = cachedCountdown;
		if (!navigator.onLine || session.readOnly) {
			offlineMode = true;
			messages = await cachedMessages();
			lastSeq = messages[0]?.seq ?? 0;
			setUnread(0);
			initialLoading = false;
			return;
		}
		try {
			// Both people load /status for the other person's status card and the live-map preview.
			const statusTask = refreshStatus();
			const res = await api.get<MessagesResponse>('/api/v1/messages?limit=50');
			messages = res.messages.slice().reverse();
			lastSeq = res.latestSeq;
			hasMoreOlder = res.hasMore;
			setUnread(res.unreadCount);
			void cacheMessages(res.messages);
			await statusTask;
			const deepLink = page.url.searchParams.get('m');
			if (deepLink) {
				const seq = Number(deepLink);
				if (Number.isInteger(seq) && seq > 0) await openBySeq(seq);
			}
		} catch (err) {
			offlineMode = true;
			messages = await cachedMessages();
			setUnread(0);
			if (messages.length === 0) {
				toasts.show(errorMessage(err, "Couldn't load your messages."), 'error');
			}
		} finally {
			initialLoading = false;
		}
	}

	async function sync() {
		if (syncing || !navigator.onLine || session.readOnly || offlineMode) return;
		syncing = true;
		try {
			for (let i = 0; i < 5; i += 1) {
				const res = await api.get<MessagesResponse>(`/api/v1/messages?after=${lastSeq}&limit=100`);
				if (res.messages.length > 0) {
					const incoming = res.messages;
					const incomingSeqs = new Set(incoming.map((item) => item.seq));
					messages = [
						...incoming
							.slice()
							.reverse()
							.map((item) => {
								const existing = messages.find((m) => m.seq === item.seq);
								return existing ? { ...item, readAt: item.readAt ?? existing.readAt } : item;
							}),
						...messages.filter((item) => !incomingSeqs.has(item.seq))
					];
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
		} catch {
			// transient errors are retried by the next poll
		} finally {
			syncing = false;
		}
	}

	async function loadOlder() {
		if (loadingOlder || !hasMoreOlder || !navigator.onLine || offlineMode) return;
		const oldest = messages[messages.length - 1]?.seq;
		if (!oldest) return;
		loadingOlder = true;
		try {
			const res = await api.get<MessagesResponse>(`/api/v1/messages?before=${oldest}&limit=50`);
			messages = [...messages, ...res.messages.slice().reverse()];
			hasMoreOlder = res.hasMore;
			void cacheMessages(res.messages);
			setUnread(res.unreadCount);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't load older messages."), 'error');
		} finally {
			loadingOlder = false;
		}
	}

	/** Marks incoming (other person's) messages up to `upTo` as read — a high-water mark. */
	async function markUpTo(upTo: number) {
		if (session.readOnly || session.offline || !navigator.onLine) return;
		const stamp = new Date().toISOString();
		messages = messages.map((item) =>
			item.sender !== myRole && item.seq <= upTo && !item.readAt ? { ...item, readAt: stamp } : item
		);
		if (detail && detail.sender !== myRole && detail.seq <= upTo && !detail.readAt) {
			detail = { ...detail, readAt: stamp };
		}
		try {
			const res = await api.post<{ unreadCount: number }>('/api/v1/messages/read', { upTo });
			setUnread(res.unreadCount);
		} catch {
			// reconciled on the next sync
		}
	}

	async function openMessage(message: Message) {
		detail = message;
		if (message.sender !== myRole && !message.readAt) await markUpTo(message.seq);
	}

	async function openBySeq(seq: number) {
		let found = messages.find((item) => item.seq === seq);
		if (!found) {
			try {
				const res = await api.get<{ message: Message }>(`/api/v1/messages/${seq}`);
				found = res.message;
			} catch {
				return;
			}
		}
		await openMessage(found);
	}

	function closeDetail() {
		detail = null;
		if (page.url.searchParams.has('m')) replaceState('/', {});
	}

	async function markAllRead() {
		const newestIncoming = messages.find((item) => item.sender !== myRole && !item.readAt);
		if (!newestIncoming || unreadCount === 0) return;
		await markUpTo(newestIncoming.seq);
	}

	async function deleteDetail() {
		const message = detail;
		if (!message || deleting) return;
		if (!window.confirm('Delete this message for good?')) return;
		deleting = true;
		try {
			await api.del(`/api/v1/messages/${message.seq}`);
			messages = messages.filter((item) => item.seq !== message.seq);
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
		if (!navigator.onLine || session.readOnly) {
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
			void cacheMessages([res.message]);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that favorite."), 'error');
		}
	}

	function openComposer(tab: ComposeKind) {
		composerTab = tab;
		composerOpen = true;
	}

	function onSent(message: Message) {
		messages = [message, ...messages.filter((item) => item.seq !== message.seq)];
		lastSeq = Math.max(lastSeq, message.seq);
		void cacheMessages([message]);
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
			if (data.type === 'push-received') void sync();
			if (data.type === 'open-message' && typeof data.seq === 'number') void openBySeq(data.seq);
		};
		const onOnline = () => {
			offlineMode = false;
			void sync();
			void refreshStatus();
		};
		navigator.serviceWorker?.addEventListener('message', onServiceWorkerMessage);
		window.addEventListener('online', onOnline);

		const poller = createVisiblePoller(() => {
			void sync();
			void refreshStatus();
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
			window.removeEventListener('online', onOnline);
		};
	});

	let mapSubtitle = $derived.by(() => {
		if (!status) return `See where you both are`;
		if (!status.sharing.locationEnabled) return 'Sharing is paused';
		if (!status.location) return 'No location yet';
		if (distanceLabel) return `${distanceLabel} apart · Updated ${timeAgo(status.location.recordedAt, nowMs)}`;
		return `Updated ${timeAgo(status.location.recordedAt, nowMs)}`;
	});

	let latest = $derived(messages.slice(0, 3));

	function scrollToMessages() {
		document.getElementById('messages')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	let canDeleteDetail = $derived(Boolean(detail));
</script>

<svelte:head>
	<title>Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<!-- header -->
	<header class="flex items-start justify-between gap-3 pt-2">
		<div>
			<p class="eyebrow">hey there</p>
			<h1 class="mt-1 text-[30px] leading-none">
				annoy <span style="color: {otherColor};">{otherName}</span>
			</h1>
		</div>
		<a href="/settings" class="icon-btn card-pop-sm !h-11 !w-11 shrink-0" aria-label="Settings">
			<Pip size={32} pose="happy" soft />
		</a>
	</header>

	<!-- onboarding: invite your person (shown until user two joins; 24-hour single-use link) -->
	{#if waitingForPerson && me?.partner && !offlineMode}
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
						You're in. Send this one-time link to your person so they can join and pick their own name.
						It's valid for 24 hours.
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
					<p class="mt-2 text-[11px] text-[var(--ink-soft)]">
						Shown only once. Lost it or it expired? Make a new link below — the newest link replaces the
						old one.
					</p>
				</div>
			{:else if activeServerInvite}
				<div
					class="mt-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-3 text-xs leading-relaxed text-[var(--ink-soft)]"
				>
					<span class="font-semibold text-[var(--ink)]">A link is already active</span> — it expires
					{inviteExpiryLabel(activeServerInvite.expiresAt)}. A link can only be shown once, so if you need
					to send it again, make a new one below.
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

	<!-- Shared countdown until you see each other again (both people see and can edit it) -->
	<CountdownCard
		{countdown}
		nowMs={serverNowMs}
		{myRole}
		{otherName}
		onchanged={onCountdownChanged}
	/>

	<!-- Latest: the last 3 messages in the shared thread, for one-tap access at the top -->
	{#if !initialLoading && latest.length > 0}
		<section class="mt-5" aria-labelledby="latest-heading">
			<div class="flex items-end justify-between gap-2">
				<h2 id="latest-heading" class="text-[24px] leading-none">Latest</h2>
				<button
					type="button"
					class="text-xs font-semibold text-[var(--ink-soft)]"
					onclick={scrollToMessages}
				>
					All messages ↓
				</button>
			</div>
			<div class="mt-3 space-y-2.5">
				{#each latest as message (message.seq)}
					<MessageListItem
						{message}
						viewerRole={myRole}
						{otherName}
						senderColor={colorFor(message.sender)}
						onopen={openMessage}
					/>
				{/each}
			</div>
		</section>
	{/if}

	<!-- Notifications: on/off card, or an explanation of why push isn't available here -->
	<PushNotice offline={offlineMode} />

	<!-- install notice (both roles) -->
	{#if showInstall && !offlineMode}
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

	<!-- The other person's status card + live-map preview (same for both people) -->
	<section class="mt-5" aria-label="Their status">
		{#if status}
			<StatusCard {status} {nowMs} color={otherColor} />
		{:else if initialLoading}
			<div class="card-pop space-y-3 p-5">
				<div class="skeleton h-5 w-28"></div>
				<div class="skeleton h-8 w-44"></div>
				<div class="skeleton h-14 w-full"></div>
				<div class="skeleton h-16 w-full"></div>
			</div>
		{:else}
			<div class="card-pop p-5">
				<div class="flex items-center gap-3">
					<Pip size={64} pose="sleepy" soft />
					<div>
						<p class="font-display text-[17px] leading-tight">
							{session.offline ? "Can't check on them right now" : "Couldn't load their status"}
						</p>
						<p class="text-sm text-[var(--ink-soft)]">
							{session.offline ? "You're offline. This will refresh when you reconnect." : 'It will show up again in a moment.'}
						</p>
					</div>
				</div>
			</div>
		{/if}
	</section>

	<a
		href="/map"
		class="card-pop-sm mt-4 flex items-center gap-3 p-3.5 transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
	>
		<span
			class="relative flex h-14 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sky-soft)]"
			aria-hidden="true"
		>
			<svg width="64" height="56" viewBox="0 0 64 56" fill="none">
				<path
					d="M8 44 C 18 44 16 28 26 28 C 36 28 34 14 50 14"
					stroke={myColor}
					stroke-width="4"
					stroke-linecap="round"
					stroke-dasharray="0.5 8"
				/>
				<circle cx="50" cy="14" r="7" fill={otherColor} stroke="var(--pop-border)" stroke-width="2.5" />
				<circle cx="8" cy="44" r="4" fill="var(--butter)" stroke="var(--pop-border)" stroke-width="2.5" />
			</svg>
		</span>
		<span class="min-w-0 flex-1">
			<span class="font-display text-[17px] leading-tight">Open the live map</span>
			{#if distanceLabel && status?.location}
				<span class="block truncate text-sm text-[var(--ink-soft)]">
					<span class="font-display text-[15px] font-semibold text-[var(--ink)]">{distanceLabel} apart</span>
					· Updated {timeAgo(status.location.recordedAt, nowMs)}
				</span>
			{:else}
				<span class="block truncate text-sm text-[var(--ink-soft)]">{mapSubtitle}</span>
			{/if}
		</span>
		<Icon name="chevron-right" size={20} class="shrink-0 text-[var(--ink-soft)]" />
	</a>

	<!-- send something (both roles) -->
	<section class="mt-7" aria-labelledby="send-heading">
		<div class="flex items-end justify-between gap-2">
			<h2 id="send-heading" class="text-[24px] leading-none">Send something</h2>
			<span class="text-xs text-[var(--ink-soft)]">pick your weapon</span>
		</div>
		<div class="mt-3 grid grid-cols-2 gap-2.5">
			{#each sendTiles as tile (tile.id)}
				<button
					type="button"
					class="card-pop-sm flex items-center gap-3 !rounded-[20px] p-3 text-left transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
					onclick={() => openComposer(tile.id)}
				>
					<span
						class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
						style="background: {tile.bg};"
					>
						<Icon name={tile.icon} size={21} />
					</span>
					<span class="min-w-0">
						<span class="block font-display text-[16px] font-semibold leading-tight">{tile.label}</span>
						<span class="block truncate text-xs leading-tight text-[var(--ink-soft)]">{tile.hint}</span>
					</span>
				</button>
			{/each}
		</div>
	</section>

	<!-- shared thread -->
	<section id="messages" class="mt-7 scroll-mt-4" aria-labelledby="thread-heading">
		<div class="flex items-center justify-between gap-2">
			<div class="flex items-center gap-2.5">
				<h2 id="thread-heading" class="text-[24px] leading-none">Messages</h2>
				{#if unreadCount > 0}
					<span class="pill pill-coral">{unreadCount} new</span>
				{/if}
			</div>
			{#if unreadCount > 0 && !offlineMode}
				<button type="button" class="btn btn-sm" onclick={markAllRead}>
					<Icon name="check" size={16} /> Mark all read
				</button>
			{/if}
		</div>
		<p class="mt-2 text-sm text-[var(--ink-soft)]">
			{#if offlineMode}
				Saved messages — reconnect to sync.
			{:else}
				Everything you two send each other lands here.
			{/if}
		</p>

		<div class="mt-3">
			{#if initialLoading}
				<div class="space-y-2.5">
					{#each [0, 1, 2] as index (index)}
						<div class="card-pop-sm flex items-center gap-3 px-3.5 py-3">
							<div class="skeleton h-11 w-11 !rounded-[16px]"></div>
							<div class="flex-1 space-y-2">
								<div class="skeleton h-3.5 w-24"></div>
								<div class="skeleton h-3.5 w-3/5"></div>
							</div>
						</div>
					{/each}
				</div>
			{:else if messages.length === 0}
				<div class="card-pop flex flex-col items-center px-6 py-8 text-center">
					<Pip size={116} pose="sleepy" />
					<h3 class="mt-2 text-[22px] leading-tight">Nothing here yet</h3>
					<p class="mt-1 max-w-[260px] text-sm leading-relaxed text-[var(--ink-soft)]">
						Send the first note — quiet, loud, a picture or a doodle — and it will show up here.
					</p>
				</div>
			{:else}
				{#each messages as message, index (message.seq)}
					{const label = $derived(dayLabel(message.createdAt))}
					{#if index === 0 || dayLabel(messages[index - 1].createdAt) !== label}
						<p class="eyebrow mb-2 mt-5 px-1 first:mt-0">{label}</p>
					{/if}
					<div class="mb-2.5">
						<MessageListItem
							{message}
							viewerRole={myRole}
							{otherName}
							senderColor={colorFor(message.sender)}
							onopen={openMessage}
						/>
					</div>
				{/each}
				{#if hasMoreOlder && !offlineMode}
					<button type="button" class="btn btn-sm btn-block mt-2" disabled={loadingOlder} onclick={loadOlder}>
						{loadingOlder ? 'Loading…' : 'Load older'}
					</button>
				{/if}
			{/if}
		</div>
	</section>

	<p class="mt-8 text-center text-xs text-[var(--ink-soft)]">made for two · self-hosted with love</p>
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

{#if composerOpen && config}
	<Composer
		open={composerOpen}
		initialTab={composerTab}
		config={config}
		onclose={() => (composerOpen = false)}
		onsent={onSent}
	/>
{/if}
