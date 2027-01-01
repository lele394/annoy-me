<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { api, ApiError, errorMessage } from '#lib/client/api.ts';
	import {
		CHAT_ACTION_FAILED_EVENT,
		CHAT_DELETE_OUTBOX_KIND,
		CHAT_EDIT_OUTBOX_KIND,
		CHAT_OUTBOX_KIND,
		CHAT_STATUS_EVENT,
		cancelQueuedChatActions,
		enqueueChatDeleteAction,
		enqueueChatEditAction,
		queueChatMessage,
		withChatMessageLock
	} from '#lib/client/chat-outbox.ts';
	import { readLiveEvent } from '#lib/client/live-events.ts';
	import { LIVE_EVENT_NAME } from '#lib/shared/live-events.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import { outbox } from '#lib/client/outbox.svelte.ts';
	import { formatBytes, formatClock, formatDurationMs, dayLabel } from '#lib/client/format.ts';
	import { isVideoFile } from '#lib/client/images.ts';
	import {
		cachedMessages,
		chatAllMessages,
		chatDeleteBlob,
		chatDeleteMessage,
		chatGetBlob,
		chatGetMessage,
		chatLatestMessages,
		chatNewerMessages,
		chatOlderMessages,
		chatPutBlob,
		chatPutMessage
	} from '#lib/client/idb.ts';
	import { chatUnread } from '#lib/client/chat-unread.svelte.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { TooBigController, serverUploadLimit } from '#lib/client/upload-guard.svelte.ts';
	import {
		budgetForEncryptedBlob,
		budgetForEncryptedLarge,
		encryptedBlobBytes,
		encryptedLargeBytes,
		formatLimitBytes,
		multipartRequestBytes
	} from '#lib/shared/upload-limits.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { prepareSpicyImage, prepareSpicyVideo } from '#lib/client/spicy-images.ts';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import { stickerStore } from '#lib/client/stickers.svelte.ts';
	import {
		CHAT_DELETED_TEXT,
		CHAT_NOTIFY_TAG,
		CHAT_REACTIONS,
		applyChatMutation,
		buildChatReplyRef,
		buildChatTypingPayload,
		parseChatTypingPayload,
		chatEntryStatus,
		chatLocalBlobKeys,
		chatLocalMediaFromWire,
		chatPendingActionLabel,
		chatReplyFallback,
		chatStatusLabel,
		normalizeChatAudioMime,
		parseChatPayload,
		type ChatDeletePayload,
		type ChatEditPayload,
		type ChatLocalMedia,
		type ChatLocalMessage,
		type ChatMessageStatus,
		type ChatPendingAction,
		type ChatReplyRef,
		type ChatSentItem,
		type ChatWirePayload
	} from '#lib/shared/chat.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import { isVideoMime } from '#lib/shared/media.ts';
	import {
		base64ToBytes,
		bytesToBase64,
		bytesToBlob,
		decryptLargeBlob,
		decryptRaw,
		decryptString,
		encryptString
	} from '#lib/shared/spicy-crypto.ts';
	import type {
		ChatEnvelopeListResponse,
		Message,
		Role,
		Sticker,
		TripDetail,
		TripImage
	} from '#lib/shared/types.ts';
	import ChatGameCard from './ChatGameCard.svelte';
	import ChatSentQuote from './ChatSentQuote.svelte';
	import Icon from './Icon.svelte';
	import MediaTooBigDialog from './MediaTooBigDialog.svelte';
	import MediaViewer from './MediaViewer.svelte';
	import MessageDetail from './MessageDetail.svelte';
	import Pip from './Pip.svelte';
	import Sheet from './Sheet.svelte';
	import StickerCropper from './StickerCropper.svelte';
	import StickerPanel from './StickerPanel.svelte';
	import TripImageDetail from './TripImageDetail.svelte';

	// E2E Chat panel: messages are encrypted/decrypted on this device with the dedicated Chat key
	// (derived one-way from the E2E vault CEK, stored locally and auto-unlocked until manually
	// locked), stored locally in IndexedDB, and relayed only as opaque ciphertext envelopes/blobs
	// until every active device has acknowledged them.
	//
	// The rendered list is a sliding window of ~60 messages: scrolling to the top loads the next
	// older slice (30) from IndexedDB and unloads the newest slice; scrolling to the bottom loads
	// the next newer slice and unloads the oldest. The first visible bubble is used as a scroll
	// anchor so variable-height messages (multiline text, media) never make the view jump.

	interface Props {
		/** Reports the sticky top-banner status line (loading older, start of chat, sync state…). */
		onstatus?: (status: string) => void;
	}

	let { onstatus }: Props = $props();

	interface PendingAttachment {
		key: string;
		kind: 'image' | 'video';
		file: File;
		previewUrl: string;
	}

	interface ViewerItem {
		id: string;
		kind: 'image' | 'video';
		mime: string;
		fullUrl: string;
		thumbUrl?: string | null;
		width: number;
		height: number;
		createdAt: number;
		alt?: string;
	}

	/** One rendered conversation entry: a normal message or an album of photos/videos sent together. */
	interface ChatEntry {
		key: string;
		messages: ChatLocalMessage[];
		primary: ChatLocalMessage;
		sender: Role;
		album: boolean;
	}

	const WINDOW_SIZE = LIMITS.chatWindowSize;
	const SLICE = LIMITS.chatWindowStep;
	const MAX_TEXT = LIMITS.chatMaxTextLength;
	/** Reaction chip order per message sender: the sender's own reaction is always the rightmost chip. */
	const REACTION_ORDER: Record<Role, readonly Role[]> = {
		owner: ['partner', 'owner'],
		partner: ['owner', 'partner']
	};
	const E2E_POLL_MS = 2500;
	/** Swipe-right-to-reply: drag distance that engages reply, and the maximum bubble offset. */
	const SWIPE_REPLY_THRESHOLD = 56;
	const SWIPE_REPLY_MAX = 84;
	/** Own-message long-press: opens the edit/delete sheet after this hold (movement cancels it). */
	const LONG_PRESS_MS = 520;
	const LONG_PRESS_MOVE_PX = 10;

	let me = $derived(session.me);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner && me.partner.claimed ? me.partner.displayName : 'your person');
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let otherColor = $derived(me?.partner?.accentColor ?? DEFAULT_ACCENTS[otherRole]);
	function colorFor(role: Role): string {
		return role === myRole ? myColor : otherColor;
	}

	function dayOf(ms: number): string {
		return dayLabel(new Date(ms).toISOString());
	}
	function clockOf(ms: number): string {
		return formatClock(new Date(ms).toISOString());
	}

	// ---- local message window
	let messages = $state<ChatLocalMessage[]>([]);
	/** Queued edit/delete actions per message id (delete wins when both somehow exist). */
	let pendingActionsByMessage = $derived.by(() => {
		const map = new Map<string, ChatPendingAction>();
		for (const item of outbox.items) {
			if (item.failedAt) continue;
			if (item.kind !== CHAT_EDIT_OUTBOX_KIND && item.kind !== CHAT_DELETE_OUTBOX_KIND) continue;
			const targetId = typeof item.payload?.targetId === 'string' ? item.payload.targetId : '';
			if (!targetId) continue;
			const action: ChatPendingAction = item.kind === CHAT_DELETE_OUTBOX_KIND ? 'delete' : 'edit';
			if (map.get(targetId) === 'delete') continue;
			map.set(targetId, action);
		}
		return map;
	});
	let loadingInitial = $state(true);
	let loaded = $state(false);
	let loadError = $state<string | null>(null);
	let hasOlder = $state(false);
	let hasNewer = $state(false);
	let sliding = $state(false);
	let pinnedToBottom = $state(true);
	let nearTop = $state(false);
	let reactingId = $state<string | null>(null);
	let sendingReactionId = $state<string | null>(null);
	const readInFlight = new Set<string>();
	/** Reply target shown above the composer (snapshot of the quoted message). */
	let replyTarget = $state<ChatReplyRef | null>(null);
	/** Live bubble offset while a swipe-right-to-reply drag is in progress (reactive for the UI). */
	let swipeView = $state<{ id: string; offset: number } | null>(null);
	interface SwipeGesture {
		id: string;
		pointerId: number;
		pointerType: string;
		startX: number;
		startY: number;
		swiping: boolean;
		/** Pending own-message long-press timer (null when not scheduled / already fired). */
		longPressTimer: number | null;
		/** True once the long press opened the action sheet; the release must not react/reply. */
		longPressFired: boolean;
		/** Pressed on a button inside the bubble (photo/album tile): only long-press, never swipe. */
		noSwipe: boolean;
	}
	let swipeGesture: SwipeGesture | null = null;
	/** While in the future, swallow the click a long-press would otherwise trigger (e.g. open a photo). */
	let suppressBubbleClickUntil = 0;

	// ---- own-message action sheet (long-press / right-click → Edit / Delete) -------------------
	type MessageDialogMode = 'actions' | 'edit';
	interface MessageDialogState {
		id: string;
		mode: MessageDialogMode;
	}
	let messageDialog = $state<MessageDialogState | null>(null);

	// ---- original-item card sheet (opened from a quoted "Answer in chat" item; stays inside Chat) --
	interface SentCardState {
		item: ChatSentItem;
		loading: boolean;
		/** The original item was removed from the server (the quote snapshot still exists). */
		missing: boolean;
	}
	let sentCard = $state<SentCardState | null>(null);
	let sentCardBusy = $state(false);
	let sentCardMessage = $derived(
		sentCard?.item.source === 'message' ? sentCard.item.message : null
	);
	let sentCardTrip = $derived(sentCard?.item.source === 'trip' ? sentCard.item.trip : null);
	let sentCardTitle = $derived.by(() => {
		const item = sentCard?.item;
		if (!item) return 'Message';
		if (item.source === 'trip') return isVideoMime(item.trip.image.media.mime) ? 'Video' : 'Photo';
		const m = item.message;
		if (m.kind === 'drawing') return 'Doodle';
		if (m.kind === 'voice') return 'Voice message';
		if (m.kind === 'picture') return isVideoMime(m.media?.mime) ? 'Video' : 'Picture';
		return 'Message';
	});

	// ---- typing indicator (ephemeral encrypted signals over SSE; see ChatPanel typing section) ---
	let partnerTyping = $state(false);
	let partnerTypingTimer: number | undefined;
	let typingSource: EventSource | null = null;
	let localTypingIdleTimer: number | undefined;
	let typingPostInFlight = false;
	let lastTypingPostAt = 0;

	// ---- sticker box + cropper (own library, cached per person; see client/stickers.svelte.ts) ----
	let stickerPanelOpen = $state(false);
	let stickerCropFile = $state<File | null>(null);
	let stickerInputEl = $state<HTMLInputElement | undefined>(undefined);

	$effect(() => {
		if (typeof document === 'undefined') return;
		// Collapse the dock (and drop its reserved bottom padding) while the sticker box is open.
		document.documentElement.classList.toggle('chat-stickers-open', stickerPanelOpen);
		return () => document.documentElement.classList.remove('chat-stickers-open');
	});

	let dialogEditText = $state('');
	let dialogBusy = $state<'edit' | 'delete' | null>(null);
	let dialogError = $state<string | null>(null);
	let dialogInputEl = $state<HTMLTextAreaElement | undefined>(undefined);
	let dialogMessage = $derived(
		messageDialog ? (messages.find((m) => m.id === messageDialog?.id) ?? null) : null
	);
	let dialogTitle = $derived(
		messageDialog?.mode === 'edit'
			? 'Edit message'
			: dialogMessage?.media?.kind === 'sticker'
				? 'Sticker'
				: 'Message'
	);
	let dialogCanSave = $derived.by(() => {
		const target = dialogMessage;
		if (!target || target.deletedAt !== undefined || dialogBusy !== null) return false;
		const text = dialogEditText.trim();
		if (text === target.text) return false;
		if (!text && !target.media) return false;
		return true;
	});

	let listEl = $state<HTMLDivElement | undefined>(undefined);
	let contentEl = $state<HTMLDivElement | undefined>(undefined);
	let composerEl = $state<HTMLDivElement | undefined>(undefined);

	// ---- decrypted local media blob URLs (memory only, revoked when a message leaves the window)
	let mediaUrls = $state<Record<string, { full: string; thumb: string | null }>>({});
	let disposed = false;
	const mediaObjectUrls = new Map<string, string[]>();
	const mediaLoading = new Set<string>();

	function revokeMessageMedia(id: string): void {
		const urls = mediaObjectUrls.get(id);
		if (urls) {
			for (const url of urls) {
				try {
					URL.revokeObjectURL(url);
				} catch {
					// ignore
				}
			}
			mediaObjectUrls.delete(id);
		}
		if (mediaUrls[id]) {
			const next = { ...mediaUrls };
			delete next[id];
			mediaUrls = next;
		}
	}

	function pruneMedia(keep: Set<string>): void {
		for (const id of [...mediaObjectUrls.keys()]) {
			if (!keep.has(id) && !viewerMediaIds.has(id)) revokeMessageMedia(id);
		}
		// Drop URLs still loading that are no longer in the window (their async loader re-checks too).
		for (const id of [...Object.keys(mediaUrls)]) {
			if (!keep.has(id) && !viewerMediaIds.has(id)) revokeMessageMedia(id);
		}
	}

	/**
	 * Collapse consecutive photo/video messages from the same sender on the same day into one
	 * displayed album entry — whether they came from one multi-pick batch or several separate
	 * sends in a row. Text/voice messages, the other person or a new day break the group.
	 */
	let entries = $derived.by(() => {
		const out: ChatEntry[] = [];
		const isPhotoOrVideo = (m: ChatLocalMessage): boolean =>
			m.media !== null && (m.media.kind === 'image' || m.media.kind === 'video');
		for (let i = 0; i < messages.length; i += 1) {
			const message = messages[i];
			if (isPhotoOrVideo(message)) {
				const firstDay = dayOf(message.createdAt);
				const group = [message];
				let j = i + 1;
				while (j < messages.length) {
					const next = messages[j];
					if (
						next.sender === message.sender &&
						isPhotoOrVideo(next) &&
						dayOf(next.createdAt) === firstDay
					) {
						group.push(next);
						j += 1;
					} else {
						break;
					}
				}
				out.push({
					key: `album:${message.id}`,
					messages: group,
					primary: message,
					sender: message.sender,
					album: true
				});
				i = j - 1;
			} else {
				out.push({
					key: message.id,
					messages: [message],
					primary: message,
					sender: message.sender,
					album: false
				});
			}
		}
		return out;
	});

	function entryCaption(entry: ChatEntry): string {
		if (!entry.album) return entry.primary.text;
		return entry.messages
			.map((m) => m.text)
			.filter((text) => text.trim().length > 0)
			.join('\n');
	}

	/** First reply snapshot in an album group (keeps quote context when separately-sent media merge). */
	function entryReplyTo(entry: ChatEntry): ChatReplyRef | null {
		for (const m of entry.messages) {
			if (m.replyTo) return m.replyTo;
		}
		return null;
	}

	function openViewer(entry: ChatEntry, startMessageId: string): void {
		const items: ViewerItem[] = [];
		let start = 0;
		for (const m of entry.messages) {
			const urls = mediaUrls[m.id];
			const media = m.media;
			if (!urls?.full || !media || (media.kind !== 'image' && media.kind !== 'video')) continue;
			if (m.id === startMessageId) start = items.length;
			items.push({
				id: m.id,
				kind: media.kind,
				mime: media.mime,
				fullUrl: urls.full,
				thumbUrl: urls.thumb,
				width: media.width,
				height: media.height,
				createdAt: m.createdAt,
				alt: m.text || (media.kind === 'video' ? 'Video' : 'Photo')
			});
		}
		if (items.length === 0) return;
		viewerMediaIds = new Set(items.map((i) => i.id));
		viewer = { items, index: start };
	}

	function closeViewer(): void {
		viewer = null;
		viewerMediaIds = new Set();
		pruneMedia(new Set(messages.map((m) => m.id)));
	}

	function ensureMediaLoaded(list: ChatLocalMessage[]): void {
		for (const message of list) {
			if (!message.media || mediaUrls[message.id] || mediaLoading.has(message.id)) continue;
			const messageId = message.id;
			mediaLoading.add(messageId);
			void (async () => {
				try {
					const keys = chatLocalBlobKeys(messageId);
					const fullBlob = await chatGetBlob(keys.full);
					if (!fullBlob) return;
					let thumbBlob: Blob | null = null;
					if (message.media?.posterMime) thumbBlob = await chatGetBlob(keys.thumb);
					if (disposed || !messages.some((m) => m.id === messageId)) return;
					const full = URL.createObjectURL(fullBlob);
					const thumb = thumbBlob ? URL.createObjectURL(thumbBlob) : null;
					mediaObjectUrls.set(messageId, thumb ? [full, thumb] : [full]);
					mediaUrls = { ...mediaUrls, [messageId]: { full, thumb } };
				} catch {
					// missing blob → the bubble stays on its placeholder
				} finally {
					mediaLoading.delete(messageId);
				}
			})();
		}
	}

	// ---- scroll anchoring + sliding window ------------------------------------------------

	/**
	 * Scroll target of our own last pin-to-bottom; lets the scroll handler recognize its own
	 * programmatic scroll even if content (e.g. a just-loaded image) grew before the scroll event.
	 */
	let pinnedScrollTarget: number | null = null;

	/** The message list is its own scroll container inside the fixed-height chat shell. */
	function scrollToBottom(): void {
		const el = listEl;
		if (!el) return;
		el.scrollTop = el.scrollHeight;
		pinnedScrollTarget = el.scrollTop;
	}

	interface Anchor {
		id: string;
		top: number;
		height: number;
	}

	function captureAnchor(): Anchor | null {
		if (!listEl) return null;
		const height = listEl.scrollHeight;
		const listTop = listEl.getBoundingClientRect().top;
		for (const el of listEl.querySelectorAll<HTMLElement>('[data-chat-id]')) {
			const rect = el.getBoundingClientRect();
			if (rect.bottom > listTop) return { id: el.dataset.chatId ?? '', top: rect.top, height };
		}
		return { id: '', top: listTop, height };
	}

	async function restoreAnchor(anchor: Anchor | null): Promise<void> {
		if (!anchor) return;
		await tick();
		if (!listEl) return;
		const el = anchor.id
			? listEl.querySelector<HTMLElement>(`[data-chat-id="${anchor.id.replace(/["\\]/g, '\\$&')}"]`)
			: null;
		if (el) listEl.scrollTop += el.getBoundingClientRect().top - anchor.top;
		else listEl.scrollTop += listEl.scrollHeight - anchor.height;
	}

	async function jumpToLatest(): Promise<void> {
		if (disposed) return;
		const res = await chatLatestMessages(WINDOW_SIZE);
		if (disposed) return;
		messages = res.messages;
		hasOlder = res.hasMore;
		hasNewer = false;
		loaded = true;
		loadingInitial = false;
		loadError = null;
		reactingId = null;
		pruneMedia(new Set(messages.map((m) => m.id)));
		await tick();
		ensureMediaLoaded(res.messages);
		pinnedToBottom = true;
		nearTop = false;
		scrollToBottom();
		void sendReadReceiptsForVisible();
	}

	async function slideOlder(): Promise<void> {
		if (sliding || !hasOlder || messages.length === 0) return;
		sliding = true;
		try {
			const first = messages[0];
			const res = await chatOlderMessages({ createdAt: first.createdAt, id: first.id }, SLICE);
			if (disposed) return;
			if (res.messages.length === 0) {
				hasOlder = false;
				return;
			}
			const anchor = captureAnchor();
			const combined = [...res.messages, ...messages];
			// Keep the oldest WINDOW_SIZE messages (the newly loaded older slice + the top of the
			// current window) and unload the newest SLICE from the bottom.
			const kept = combined.slice(0, WINDOW_SIZE);
			const dropped = combined.length - kept.length;
			messages = kept;
			hasOlder = res.hasMore;
			if (dropped > 0) hasNewer = true;
			if (reactingId && !kept.some((m) => m.id === reactingId)) reactingId = null;
			pruneMedia(new Set(kept.map((m) => m.id)));
			await restoreAnchor(anchor);
			ensureMediaLoaded(kept);
			nearTop = false;
			void sendReadReceiptsForVisible();
		} finally {
			sliding = false;
		}
	}

	async function slideNewer(): Promise<void> {
		if (sliding || !hasNewer || messages.length === 0) return;
		sliding = true;
		try {
			const last = messages[messages.length - 1];
			const res = await chatNewerMessages({ createdAt: last.createdAt, id: last.id }, SLICE);
			if (disposed) return;
			if (res.messages.length === 0) {
				hasNewer = false;
				return;
			}
			const anchor = captureAnchor();
			const combined = [...messages, ...res.messages];
			// Keep the newest WINDOW_SIZE messages and unload the oldest SLICE from the top.
			const dropped = Math.max(0, combined.length - WINDOW_SIZE);
			const kept = combined.slice(dropped);
			messages = kept;
			hasNewer = res.hasMore;
			if (dropped > 0) hasOlder = true;
			if (reactingId && !kept.some((m) => m.id === reactingId)) reactingId = null;
			pruneMedia(new Set(kept.map((m) => m.id)));
			await restoreAnchor(anchor);
			ensureMediaLoaded(kept);
			void sendReadReceiptsForVisible();
			if (!res.hasMore) {
				// Reached the live end: land on the newest message.
				pinnedToBottom = true;
				nearTop = false;
				scrollToBottom();
			}
		} finally {
			sliding = false;
		}
	}

	let rafId = 0;
	let lastScrollY = 0;
	let armedUp = false;
	let armedDown = false;

	function onScroll(): void {
		if (rafId) return;
		rafId = requestAnimationFrame(() => {
			rafId = 0;
			if (disposed || !listEl) return;
			const y = listEl.scrollTop;
			const dy = y - lastScrollY;
			lastScrollY = y;
			const atTop = y <= 100;
			const atBottom = y + listEl.clientHeight >= listEl.scrollHeight - 150;
			nearTop = atTop;
			if (pinnedScrollTarget !== null && Math.abs(y - pinnedScrollTarget) <= 2) {
				// This is still our own pin-to-bottom. Late content growth (async image blobs loading,
				// a taller composer, the keyboard resizing the list) must not look like "user scrolled
				// up" just because the scroll event ran after the content grew.
				pinnedToBottom = true;
				if (!atBottom && !sliding && loaded && !hasNewer) scrollToBottom();
			} else {
				pinnedScrollTarget = null;
				pinnedToBottom = atBottom;
			}
			if (dy > 2) {
				armedDown = true;
				armedUp = false;
			} else if (dy < -2) {
				armedUp = true;
				armedDown = false;
			}
			if (!loaded || sliding) return;
			if (atTop && armedUp && hasOlder) {
				armedUp = false;
				void slideOlder();
			} else if (atBottom && armedDown && hasNewer) {
				armedDown = false;
				void slideNewer();
			}
		});
	}

	// ---- relay sync ------------------------------------------------------------------------

	let syncing = false;
	let syncError = $state<string | null>(null);

	/** Number of durable outbox items waiting (queued Chat messages); reactive for the status line. */
	let queuedCount = $derived(outbox.pendingFor(CHAT_OUTBOX_KIND));

	/** Sticky top-banner status line (always visible, even when scrolled deep into the list). */
	let bannerStatus = $derived.by(() => {
		if (loadingInitial) return 'Loading messages on this device…';
		if (sliding && hasOlder) return 'Loading older messages…';
		if (partnerTyping) return 'typing…';
		if (queuedCount > 0) {
			const label = `${queuedCount} ${queuedCount === 1 ? 'message' : 'messages'} queued`;
			return online.uiOffline
				? `${label} — sends when you're back online`
				: `${label} — sending…`;
		}
		if (online.uiOffline) return 'Offline — showing saved messages on this device';
		if (syncError) return syncError;
		if (loaded && messages.length > 0 && !hasOlder) return 'Start of the conversation';
		if (hasOlder && nearTop) return 'Scroll up for older messages';
		return 'End-to-end encrypted · stored on this device';
	});
	$effect(() => {
		onstatus?.(bannerStatus);
	});

	async function fetchChatBlob(id: string): Promise<Uint8Array> {
		const res = await fetch(`/api/v1/chat/blobs/${id}`, { credentials: 'same-origin', cache: 'no-store' });
		if (res.status === 401) window.dispatchEvent(new CustomEvent('am:unauthorized'));
		if (!res.ok) throw new Error(`Request failed (${res.status}).`);
		return new Uint8Array(await res.arrayBuffer());
	}

	async function onNewLocalMessages(added: number): Promise<void> {
		if (disposed || added <= 0) return;
		if (pinnedToBottom && !hasNewer) {
			await jumpToLatest();
		} else {
			hasNewer = true;
		}
	}

	/** Mark one of our own messages as read after receiving an encrypted read receipt. */
	async function markOwnMessageRead(id: string): Promise<void> {
		const target = await chatGetMessage(id);
		if (!target || target.sender !== myRole || target.status === 'read') return;
		const updated: ChatLocalMessage = { ...target, status: 'read' };
		await chatPutMessage(updated);
		if (!disposed) {
			messages = messages.map((m) => (m.id === id ? { ...m, status: 'read' } : m));
		}
	}

	/** Mark one of our own messages as delivered after receiving an encrypted delivery receipt. */
	async function markOwnMessageDelivered(id: string): Promise<void> {
		const target = await chatGetMessage(id);
		if (
			!target ||
			target.sender !== myRole ||
			target.status === 'delivered' ||
			target.status === 'read'
		) {
			return;
		}
		const updated: ChatLocalMessage = { ...target, status: 'delivered' };
		await chatPutMessage(updated);
		if (!disposed) {
			messages = messages.map((m) => (m.id === id ? { ...m, status: 'delivered' } : m));
		}
	}

	/**
	 * Send one encrypted read receipt for every incoming message currently rendered in the window
	 * that this device hasn't confirmed yet. Only runs while the tab is visible + unlocked.
	 */
	async function sendReadReceiptsForVisible(): Promise<void> {
		if (disposed || !spicy.chatReady || online.offline || document.visibilityState !== 'visible') return;
		const key = spicy.chatKey;
		if (!key) return;
		const eligible = messages
			.filter((m) => m.sender !== myRole && !m.readReceiptSent && !readInFlight.has(m.id))
			.map((m) => m.id);
		if (eligible.length === 0) return;
		for (const id of eligible) readInFlight.add(id);
		try {
			const payload: ChatWirePayload = {
				v: 1,
				type: 'receipt',
				targetIds: eligible,
				createdAt: Date.now()
			};
			const cipher = await encryptString(key, JSON.stringify(payload));
			await api.post('/api/v1/chat/envelopes', {
				id: crypto.randomUUID(),
				ciphertext: bytesToBase64(cipher),
				blobIds: []
			});
			const done = new Set(eligible);
			for (const id of eligible) {
				const local = await chatGetMessage(id);
				if (local && !local.readReceiptSent) {
					await chatPutMessage({ ...local, readReceiptSent: true }).catch(() => {});
				}
			}
			if (!disposed) {
				messages = messages.map((m) =>
					done.has(m.id) ? { ...m, readReceiptSent: true } : m
				);
			}
		} catch {
			// Best effort — the next visible refresh / poll retries.
		} finally {
			for (const id of eligible) readInFlight.delete(id);
		}
	}

	let deliveredSending = false;

	/**
	 * Send one encrypted delivery receipt for every incoming message stored on this device that the
	 * partner has not been told about yet. Runs right after a sync stores new messages (even while
	 * Chat is hidden) so the sender's grey dot gains its coloured ring before any read receipt.
	 * Best effort: messages stay flagged until a POST succeeds, and the next sync retries.
	 */
	async function sendDeliveredReceipts(): Promise<void> {
		if (disposed || deliveredSending || !spicy.chatReady || online.offline) return;
		const key = spicy.chatKey;
		if (!key) return;
		deliveredSending = true;
		try {
			const all = await chatAllMessages();
			const pending = all
				.filter((m) => m.sender !== myRole && m.deliveredReceiptSent !== true)
				.slice(0, 200)
				.map((m) => m.id);
			if (pending.length === 0) return;
			const payload: ChatWirePayload = {
				v: 1,
				type: 'delivered',
				targetIds: pending,
				createdAt: Date.now()
			};
			const cipher = await encryptString(key, JSON.stringify(payload));
			await api.post('/api/v1/chat/envelopes', {
				id: crypto.randomUUID(),
				ciphertext: bytesToBase64(cipher),
				blobIds: []
			});
			const done = new Set(pending);
			for (const id of pending) {
				const local = await chatGetMessage(id);
				if (local && local.deliveredReceiptSent !== true) {
					await chatPutMessage({ ...local, deliveredReceiptSent: true }).catch(() => {});
				}
			}
			if (!disposed) {
				messages = messages.map((m) =>
					done.has(m.id) ? { ...m, deliveredReceiptSent: true } : m
				);
			}
		} catch {
			// Best effort — the next sync pass retries.
		} finally {
			deliveredSending = false;
		}
	}

	async function syncEnvelopes(): Promise<void> {
		if (syncing || disposed || !spicy.chatReady || online.offline) return;
		const key = spicy.chatKey;
		if (!key) return;
		syncing = true;
		let failed = false;
		// Message envelopes whose processing failed in this pass: an edit/delete for one of them
		// stays unacknowledged so it is retried once the original message lands.
		const failedMessageIds = new Set<string>();
		try {
			for (let round = 0; round < 5; round += 1) {
				if (disposed || !spicy.chatReady) return;
				const res = await api.get<ChatEnvelopeListResponse>('/api/v1/chat/envelopes?limit=50');
				if (disposed || !spicy.chatReady) return;
				if (res.envelopes.length === 0) break;
				const ackIds: string[] = [];
				let added = 0;
				for (const env of res.envelopes) {
					let envelopeTargetId: string | null = null;
					try {
						const plain = await decryptString(key, base64ToBytes(env.ciphertext));
						const payload = parseChatPayload(JSON.parse(plain));
						if (!payload) throw new Error('unsupported payload');
						if (payload.type === 'message') {
							envelopeTargetId = payload.id;
							if (payload.id !== env.id) throw new Error('id mismatch');
							const existing = await chatGetMessage(env.id);
							if (existing) {
								ackIds.push(env.id);
								continue;
							}
							let localMedia: ChatLocalMedia | null = null;
							if (payload.media) {
								const wire = payload.media;
								const keys = chatLocalBlobKeys(payload.id);
								if (wire.kind === 'video') {
									if (!wire.thumbBlobId) throw new Error('missing poster');
									const [fullCipher, posterCipher] = await Promise.all([
										fetchChatBlob(wire.fullBlobId),
										fetchChatBlob(wire.thumbBlobId)
									]);
									const fullPlain = await decryptLargeBlob(key, fullCipher, wire.mime);
									const posterPlain = await decryptRaw(key, posterCipher);
									if (disposed) return;
									await chatPutBlob(keys.full, fullPlain);
									await chatPutBlob(keys.thumb, bytesToBlob(posterPlain, 'image/jpeg'));
								} else {
									const fullCipher = await fetchChatBlob(wire.fullBlobId);
									const fullPlain = await decryptRaw(key, fullCipher);
									if (disposed) return;
									await chatPutBlob(keys.full, bytesToBlob(fullPlain, wire.mime));
								}
								localMedia = chatLocalMediaFromWire(wire);
							}
							if (disposed) return;
							const local: ChatLocalMessage = {
								id: payload.id,
								createdAt: payload.createdAt,
								sender: env.sender,
								text: payload.text,
								media: localMedia,
								reactions: { owner: null, partner: null },
								...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
								...(payload.game ? { game: payload.game } : {}),
								...(payload.albumId ? { albumId: payload.albumId } : {})
							};
							await chatPutMessage(local);
							// Their message arrived: they're no longer just typing.
							if (env.sender !== myRole) clearPartnerTyping();
							added += 1;
							ackIds.push(env.id);
						} else if (payload.type === 'reaction') {
							// Reaction (emoji or null) by the envelope's sender on an existing local message.
							// Tombstoned messages keep no reactions, so late reactions are acknowledged + dropped.
							const target = await chatGetMessage(payload.targetId);
							if (target && target.deletedAt === undefined) {
								if (target.reactions[env.sender] !== payload.emoji) {
									const updated: ChatLocalMessage = {
										...target,
										reactions: { ...target.reactions, [env.sender]: payload.emoji }
									};
									await chatPutMessage(updated);
									if (!disposed) {
										messages = messages.map((m) =>
											m.id === updated.id ? { ...m, reactions: updated.reactions } : m
										);
									}
								}
							}
							ackIds.push(env.id);
						} else if (payload.type === 'edit' || payload.type === 'delete') {
							// Sender-only mutation for a local message: edit text/caption or soft-delete
							// (tombstone). Only the original sender's devices may change it.
							const target = await chatGetMessage(payload.targetId);
							if (!target) {
								// Unknown message on this device (e.g. linked after the original envelope was
								// cleaned up): acknowledge + ignore. But if its message envelope failed earlier in
								// this same pass, retry so the edit/delete is not lost to ordering.
								if (failedMessageIds.has(payload.targetId)) throw new Error('original message pending');
								ackIds.push(env.id);
							} else if (target.sender !== env.sender) {
								ackIds.push(env.id);
							} else {
								const result = applyChatMutation(target, payload, env.id);
								if (result.changed) {
									const updated = result.message;
									await chatPutMessage(updated);
									if (payload.type === 'delete') {
										await removeMessageMedia(target);
										if (!disposed) {
											if (viewer?.items.some((item) => item.id === target.id)) closeViewer();
											if (replyTarget?.id === target.id) replyTarget = null;
											if (reactingId === target.id) reactingId = null;
										}
									}
									if (!disposed) {
										messages = messages.map((m) => (m.id === updated.id ? updated : m));
										if (messageDialog?.id === updated.id && updated.deletedAt !== undefined) {
											messageDialog = null;
											dialogEditText = '';
											dialogError = null;
										}
									}
								}
								ackIds.push(env.id);
							}
						} else if (payload.type === 'delivered') {
							// Encrypted delivery receipt: the partner's device stored our messages.
							for (const targetId of payload.targetIds) {
								await markOwnMessageDelivered(targetId);
							}
							ackIds.push(env.id);
						} else {
							// Encrypted read receipt: mark our own messages as read on this device.
							for (const targetId of payload.targetIds) {
								await markOwnMessageRead(targetId);
							}
							ackIds.push(env.id);
						}
					} catch {
						failed = true;
						if (envelopeTargetId) failedMessageIds.add(envelopeTargetId);
						// Leave this envelope unacknowledged so it is retried on the next poll.
					}
				}
				if (ackIds.length > 0) {
					try {
						await api.post('/api/v1/chat/envelopes/ack', { ids: ackIds });
					} catch {
						failed = true;
					}
				}
				if (added > 0) await onNewLocalMessages(added);
				if (res.envelopes.length < 50) break;
			}
			syncError = failed ? "Some messages couldn't be decrypted yet — retrying." : null;
			// Delivery receipts first (the recipient device stored them), then read receipts.
			if (!disposed && !online.offline) await sendDeliveredReceipts();
			if (!disposed && !online.offline && queuedCount === 0) void sendReadReceiptsForVisible();
			void chatUnread.refresh();
		} catch (err) {
			if (!disposed) {
				// Offline is a normal state for Chat (saved history stays usable): no error line,
				// the banner shows the offline/queued status instead.
				syncError =
					err instanceof ApiError && err.status === 0
						? null
						: errorMessage(err, "Couldn't check for new messages.");
			}
		} finally {
			syncing = false;
		}
	}

	// ---- typing indicator (ephemeral, E2E-encrypted, SSE) ---------------------------------

	/** Hide the incoming typing indicator and cancel its 1-second expiry timer. */
	function clearPartnerTyping(): void {
		if (partnerTypingTimer !== undefined) {
			window.clearTimeout(partnerTypingTimer);
			partnerTypingTimer = undefined;
		}
		if (partnerTyping) partnerTyping = false;
	}

	/** Show the incoming typing indicator and (re)start the 1s "no more typing" hide timer. */
	function markPartnerTyping(): void {
		if (disposed) return;
		partnerTyping = true;
		if (partnerTypingTimer !== undefined) window.clearTimeout(partnerTypingTimer);
		partnerTypingTimer = window.setTimeout(() => {
			partnerTypingTimer = undefined;
			partnerTyping = false;
		}, LIMITS.chatTypingHideMs);
		if (pinnedToBottom && loaded && !hasNewer) {
			void tick().then(() => {
				if (!disposed && partnerTyping && pinnedToBottom && !hasNewer) scrollToBottom();
			});
		}
	}

	/** Decrypt one opaque typing ciphertext from the SSE stream and show the indicator if valid. */
	async function onTypingCiphertext(ciphertext: string): Promise<void> {
		const key = spicy.chatKey;
		if (!key || disposed) return;
		try {
			const plain = await decryptString(key, base64ToBytes(ciphertext));
			const payload = parseChatTypingPayload(JSON.parse(plain));
			if (!payload || disposed) return;
			markPartnerTyping();
		} catch {
			// Wrong key or malformed signal: ignore silently; the indicator simply isn't shown.
		}
	}

	function stopTypingStream(): void {
		if (typingSource) {
			typingSource.close();
			typingSource = null;
		}
		clearPartnerTyping();
	}

	/**
	 * Open the live typing stream (visible Chat only). SSE delivers the other person's encrypted
	 * typing signals immediately (the regular 2.5 s envelope poll is far too slow for this); the
	 * browser reconnects automatically if the stream drops.
	 */
	function startTypingStream(): void {
		if (typingSource || disposed || !spicy.chatReady || online.offline || document.visibilityState !== 'visible') return;
		if (typeof EventSource === 'undefined') return;
		const source = new EventSource('/api/v1/chat/typing');
		typingSource = source;
		source.addEventListener('typing', (event) => {
			if (typingSource !== source) return;
			try {
				const data = JSON.parse((event as MessageEvent<string>).data) as { ciphertext?: unknown };
				if (typeof data.ciphertext === 'string') void onTypingCiphertext(data.ciphertext);
			} catch {
				// ignore malformed SSE data
			}
		});
		source.onerror = () => {
			// EventSource retries automatically while CONNECTING; if it closed for good, the next
			// visibility/foreground event reopens it.
			if (typingSource === source && source.readyState === EventSource.CLOSED) {
				typingSource = null;
				clearPartnerTyping();
			}
		};
	}

	/** Stop signalling after sending a message (there is nothing left to report). */
	function stopLocalTyping(): void {
		if (localTypingIdleTimer !== undefined) {
			window.clearTimeout(localTypingIdleTimer);
			localTypingIdleTimer = undefined;
		}
		lastTypingPostAt = 0;
	}

	/**
	 * Called on every composer input. While input keeps changing, encrypts and posts a typing
	 * signal at most every 450 ms; after 1 s without input the throttle resets and signalling
	 * stops. The receiver hides its indicator 1 s after the last signal. Best-effort only.
	 */
	function noteLocalTyping(): void {
		if (disposed || !spicy.chatReady || online.offline) return;
		const key = spicy.chatKey;
		if (!key) return;
		if (localTypingIdleTimer !== undefined) window.clearTimeout(localTypingIdleTimer);
		localTypingIdleTimer = window.setTimeout(() => {
			localTypingIdleTimer = undefined;
			lastTypingPostAt = 0;
		}, LIMITS.chatTypingIdleMs);
		const now = performance.now();
		if (typingPostInFlight || now - lastTypingPostAt < LIMITS.chatTypingThrottleMs) return;
		lastTypingPostAt = now;
		typingPostInFlight = true;
		void (async () => {
			try {
				const cipher = await encryptString(key, JSON.stringify(buildChatTypingPayload()));
				await api.post('/api/v1/chat/typing', { ciphertext: bytesToBase64(cipher) });
			} catch {
				// Best effort: a missed signal only delays/hides the indicator.
			} finally {
				typingPostInFlight = false;
			}
		})();
	}

	// ---- composer: draft, attachments, voice recording ------------------------------------

	let draft = $state('');
	let attachments = $state<PendingAttachment[]>([]);
	let attachMenuOpen = $state(false);
	let viewer = $state<{ items: ViewerItem[]; index: number } | null>(null);
	let viewerMediaIds = new Set<string>();
	let sending = $state(false);
	let sendStage = $state<'idle' | 'preparing' | 'encrypting' | 'uploading'>('idle');
	/** 0–100 while a picked video is being compressed on this device (null otherwise). */
	let sendPercent = $state<number | null>(null);
	let batchProgress = $state<{ index: number; total: number } | null>(null);
	let composerError = $state<string | null>(null);
	/** "This media is too big" preflight dialog (server per-request body limit). */
	const tooBig = new TooBigController();
	/** Re-compresses the attachment paused on the too-big dialog (set by sendMessage/sendAttachmentBatch). */
	let tooBigCompressHandler: (() => Promise<void>) | null = null;

	async function onTooBigCompress(): Promise<void> {
		if (!tooBigCompressHandler) return;
		tooBig.setBusy(true, null);
		tooBig.setProgress(null);
		try {
			await tooBigCompressHandler();
		} catch (err) {
			tooBig.setBusy(
				false,
				err instanceof Error && err.message ? err.message : "Couldn't compress that attachment enough."
			);
		}
	}

	let textareaEl = $state<HTMLTextAreaElement | undefined>(undefined);
	let libraryInput = $state<HTMLInputElement | undefined>(undefined);
	let cameraInput = $state<HTMLInputElement | undefined>(undefined);
	let recordVideoInput = $state<HTMLInputElement | undefined>(undefined);

	const VOICE_MIME_CANDIDATES = [
		'audio/mp4',
		'audio/webm;codecs=opus',
		'audio/webm',
		'audio/ogg;codecs=opus'
	];
	let recording = $state(false);
	let voiceStarting = $state(false);
	let voiceBlob = $state<Blob | null>(null);
	let voicePreviewUrl = $state<string | null>(null);
	let voiceDurationMs = $state(0);
	let voiceElapsedMs = $state(0);
	let voiceError = $state<string | null>(null);
	let mediaRecorder: MediaRecorder | null = null;
	let recordStream: MediaStream | null = null;
	let recordTimer: number | undefined;
	let recordStartedAt = 0;
	let recordToken = 0;

	let sendStageLabel = $derived.by(() => {
		const base =
			sendStage === 'preparing'
				? sendPercent !== null
					? `Compressing ${sendPercent}%`
					: 'Preparing'
				: sendStage === 'encrypting'
					? 'Encrypting'
					: sendStage === 'uploading'
						? 'Sending'
						: '';
		if (!base) return '';
		return batchProgress ? `${base} ${batchProgress.index}/${batchProgress.total}…` : `${base}…`;
	});
	let voiceBusy = $derived(recording || voiceStarting);
	let canSend = $derived(
		!voiceBusy &&
			(voiceBlob
				? voiceBlob.size > 0 &&
					voiceBlob.size <= LIMITS.maxVoiceBytes &&
					voiceDurationMs > 0 &&
					voiceDurationMs <= LIMITS.maxVoiceDurationMs
				: attachments.length > 0 || draft.trim().length > 0)
	);

	async function autoGrow(): Promise<void> {
		await tick();
		const el = textareaEl;
		if (!el) return;
		const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
		const maxHeight = Math.max(96, Math.min(Math.round(viewportHeight * 0.42), 420));
		el.style.height = 'auto';
		const next = Math.min(el.scrollHeight, maxHeight);
		el.style.height = `${next}px`;
		el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
		if (pinnedToBottom && loaded) scrollToBottom();
	}

	function onDraftInput(event: Event & { currentTarget: HTMLTextAreaElement }): void {
		draft = event.currentTarget.value;
		composerError = null;
		noteLocalTyping();
		void autoGrow();
	}

	function onInputKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
		// Desktop: Enter sends, Shift+Enter adds a newline. Touch keyboards: Enter adds a newline
		// (the Send button sends) so multiline messages stay easy to write on phones.
		const coarse = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
		if (coarse) return;
		event.preventDefault();
		void sendMessage();
	}

	function onAttachmentPicked(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		if (files.length === 0) return;
		composerError = null;
		attachMenuOpen = false;
		const maxMb = Math.round(LIMITS.maxVideoUploadBytes / (1024 * 1024));
		const maxCount = LIMITS.chatMaxAttachmentsPerBatch;
		const alreadyHave = attachments.length;
		if (alreadyHave === 0 && voiceBlob) {
			// An attachment replaces any recorded voice that was waiting to be sent.
			discardVoice();
		}
		const next: PendingAttachment[] = [];
		let error: string | null = null;
		for (const file of files) {
			if (alreadyHave + next.length >= maxCount) {
				error = `You can send up to ${maxCount} photos or videos at once.`;
				break;
			}
			const video = isVideoFile(file);
			if (!video && !file.type.toLowerCase().startsWith('image/')) {
				error = 'Pick photos or videos only.';
				continue;
			}
			if (video && file.size > LIMITS.maxVideoUploadBytes) {
				error = `That video is too large — videos can be up to ${maxMb} MB.`;
				continue;
			}
			next.push({
				key: crypto.randomUUID(),
				kind: video ? 'video' : 'image',
				file,
				previewUrl: URL.createObjectURL(file)
			});
		}
		if (next.length > 0) attachments = [...attachments, ...next];
		composerError = error;
		void autoGrow();
	}

	function removeAttachment(key: string): void {
		const target = attachments.find((item) => item.key === key);
		if (target) {
			try {
				URL.revokeObjectURL(target.previewUrl);
			} catch {
				// ignore
			}
		}
		attachments = attachments.filter((item) => item.key !== key);
		void autoGrow();
	}

	function clearAttachment(): void {
		for (const item of attachments) {
			try {
				URL.revokeObjectURL(item.previewUrl);
			} catch {
				// ignore
			}
		}
		attachments = [];
	}

	function pickVoiceMime(): string | undefined {
		if (typeof MediaRecorder === 'undefined') return undefined;
		return VOICE_MIME_CANDIDATES.find((mime) => MediaRecorder.isTypeSupported(mime));
	}

	function stopRecordTracks(): void {
		if (recordTimer !== undefined) {
			clearInterval(recordTimer);
			recordTimer = undefined;
		}
		if (recordStream) {
			for (const track of recordStream.getTracks()) track.stop();
			recordStream = null;
		}
	}

	function clearRecordedVoice(): void {
		if (voicePreviewUrl) {
			URL.revokeObjectURL(voicePreviewUrl);
			voicePreviewUrl = null;
		}
		voiceBlob = null;
		voiceDurationMs = 0;
		voiceElapsedMs = 0;
	}

	function cancelActiveRecording(): void {
		recordToken += 1;
		const recorder = mediaRecorder;
		mediaRecorder = null;
		recording = false;
		voiceStarting = false;
		if (recorder && recorder.state !== 'inactive') {
			try {
				recorder.stop();
			} catch {
				// already stopped
			}
		}
		stopRecordTracks();
		voiceElapsedMs = 0;
	}

	function discardVoice(): void {
		cancelActiveRecording();
		clearRecordedVoice();
		voiceError = null;
	}

	async function startRecording(): Promise<void> {
		if (recording || voiceStarting || sending) return;
		closeStickerPanel();
		voiceError = null;
		composerError = null;
		if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
			voiceError = "Recording isn't supported in this browser.";
			return;
		}
		clearAttachment();
		attachMenuOpen = false;
		const token = ++recordToken;
		voiceStarting = true;
		let stream: MediaStream;
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: true });
		} catch (err) {
			if (token === recordToken) {
				voiceStarting = false;
				const name = err instanceof DOMException ? err.name : '';
				voiceError =
					name === 'NotAllowedError' || name === 'SecurityError'
						? 'Microphone permission is needed to record.'
						: name === 'NotFoundError'
							? 'No microphone found.'
							: "Couldn't start recording.";
			}
			return;
		}
		if (token !== recordToken || !spicy.chatReady) {
			for (const track of stream.getTracks()) track.stop();
			return;
		}
		recordStream = stream;
		const chunks: Blob[] = [];
		const mime = pickVoiceMime();
		let recorder: MediaRecorder;
		try {
			recorder = mime
				? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64_000 })
				: new MediaRecorder(stream);
		} catch {
			stopRecordTracks();
			voiceStarting = false;
			voiceError = "Couldn't start recording.";
			return;
		}
		mediaRecorder = recorder;
		recorder.ondataavailable = (event) => {
			if (event.data && event.data.size > 0) chunks.push(event.data);
		};
		recorder.onerror = () => {
			if (mediaRecorder === recorder) voiceError = 'Recording stopped unexpectedly.';
		};
		recorder.onstop = () => {
			for (const track of stream.getTracks()) track.stop();
			if (mediaRecorder !== recorder) return; // cancelled or replaced
			mediaRecorder = null;
			recording = false;
			voiceStarting = false;
			if (recordTimer !== undefined) {
				clearInterval(recordTimer);
				recordTimer = undefined;
			}
			if (recordStream === stream) recordStream = null;
			const elapsed = Math.min(
				LIMITS.maxVoiceDurationMs,
				Math.max(0, Math.round(performance.now() - recordStartedAt))
			);
			const mimeOut = normalizeChatAudioMime(recorder.mimeType || mime || 'audio/webm');
			const blob = new Blob(chunks, { type: mimeOut });
			if (blob.size === 0) {
				voiceError = "Didn't catch any audio — try again.";
				voiceElapsedMs = 0;
				return;
			}
			if (blob.size > LIMITS.maxVoiceBytes) {
				voiceError = 'That voice message is too long — keep it under 5 minutes.';
				voiceElapsedMs = 0;
				return;
			}
			clearRecordedVoice();
			voiceBlob = blob;
			voiceDurationMs = Math.max(1, elapsed);
			voiceElapsedMs = voiceDurationMs;
			voicePreviewUrl = URL.createObjectURL(blob);
		};
		clearRecordedVoice();
		recordStartedAt = performance.now();
		voiceElapsedMs = 0;
		try {
			recorder.start();
		} catch {
			mediaRecorder = null;
			stopRecordTracks();
			voiceStarting = false;
			voiceError = "Couldn't start recording.";
			return;
		}
		recording = true;
		voiceStarting = false;
		recordTimer = window.setInterval(() => {
			voiceElapsedMs = Math.min(LIMITS.maxVoiceDurationMs, performance.now() - recordStartedAt);
			if (voiceElapsedMs >= LIMITS.maxVoiceDurationMs) stopRecording();
		}, 100);
	}

	function stopRecording(): void {
		if (!recording || !mediaRecorder) return;
		voiceElapsedMs = Math.min(LIMITS.maxVoiceDurationMs, performance.now() - recordStartedAt);
		try {
			mediaRecorder.stop();
		} catch {
			// already stopped
		}
	}

	// ---- sending ---------------------------------------------------------------------------

	/** Keep the composer textarea focused so sending from the Send button doesn't close the keyboard. */
	function keepComposerFocus(): void {
		if (disposed || recording || voiceBlob) return;
		const el = textareaEl;
		if (!el || document.activeElement === el) return;
		try {
			el.focus({ preventScroll: true });
		} catch {
			el.focus();
		}
	}

	/** Estimated single-request upload size + label + compressibility for one Chat attachment. */
	function chatUploadEstimate(
		media: ChatLocalMedia,
		fullPlain: Blob,
		thumbPlain: Blob | null
	): { label: string; canCompress: boolean; sizeBytes: number } {
		const label =
			media.kind === 'video'
				? 'video'
				: media.kind === 'voice'
					? 'voice message'
					: media.kind === 'sticker'
						? 'sticker'
						: 'photo';
		const canCompress = media.kind === 'video' || media.kind === 'image';
		// Videos upload the encrypted full blob as its own request (the poster is a tiny second one).
		const sizeBytes =
			media.kind === 'video' && thumbPlain
				? multipartRequestBytes(encryptedLargeBytes(fullPlain.size))
				: multipartRequestBytes(encryptedBlobBytes(fullPlain.size));
		return { label, canCompress, sizeBytes };
	}

	function chatCompressionBudget(media: ChatLocalMedia, limitBytes: number): number {
		return media.kind === 'video'
			? Math.max(64 * 1024, Math.floor(budgetForEncryptedLarge(limitBytes) * 0.95))
			: Math.max(32 * 1024, Math.floor(budgetForEncryptedBlob(limitBytes) * 0.95));
	}

	async function prepareAttachmentMedia(
		att: PendingAttachment,
		onProgress?: (fraction: number) => void,
		maxBytes?: number
	): Promise<{
		localMedia: ChatLocalMedia;
		fullPlain: Blob;
		thumbPlain: Blob | null;
	}> {
		if (att.kind === 'video') {
			const prepared = await prepareSpicyVideo(att.file, {
				onProgress,
				...(maxBytes !== undefined ? { maxBytes } : {})
			});
			return {
				fullPlain: new Blob([prepared.full], { type: prepared.mime }),
				thumbPlain: prepared.thumb,
				localMedia: {
					kind: 'video',
					mime: prepared.mime,
					width: prepared.width,
					height: prepared.height,
					durationMs: prepared.durationSec ? Math.round(prepared.durationSec * 1000) : null,
					posterMime: 'image/jpeg'
				}
			};
		}
		const prepared = await prepareSpicyImage(
			att.file,
			maxBytes !== undefined ? { maxBytes } : {}
		);
		return {
			fullPlain: prepared.full,
			thumbPlain: null,
			localMedia: {
				kind: 'image',
				mime: 'image/jpeg',
				width: prepared.width,
				height: prepared.height,
				durationMs: null,
				posterMime: null
			}
		};
	}

	/** Strictly increasing local timestamp so queued messages keep their send order. */
	function nextLocalCreatedAt(): number {
		const last = messages.length > 0 ? messages[messages.length - 1].createdAt : 0;
		return Math.max(Date.now(), last + 1);
	}

	/**
	 * Queue several photos/videos picked together: one queued local message per file sharing an
	 * `albumId`, so every device renders them as one grouped album bubble. All items are prepared
	 * locally (works offline) and added to the outbox before one flush; preparation failures return
	 * to the composer tray for retry.
	 */
	async function sendAttachmentBatch(items: PendingAttachment[], text: string): Promise<void> {
		stopLocalTyping();
		sending = true;
		composerError = null;
		sendStage = 'preparing';
		const savedDraft = draft;
		// Plain copies: $state proxies cannot be structured-cloned into IndexedDB.
		const savedReply: ChatReplyRef | null = replyTarget ? { ...replyTarget } : null;
		const albumId = crypto.randomUUID();
		const baseCreatedAt = nextLocalCreatedAt();
		// Keep preview URLs alive until each item settles (failed items go back into the tray).
		attachments = [];
		draft = '';
		replyTarget = null;
		await autoGrow();
		const failed: PendingAttachment[] = [];
		let localQueued = 0;
		let firstError: unknown = null;
		try {
			for (let i = 0; i < items.length; i += 1) {
				batchProgress = { index: i + 1, total: items.length };
				const att = items[i];
				const id = crypto.randomUUID();
				const createdAt = baseCreatedAt + i;
				const keys = chatLocalBlobKeys(id);
				const caption = i === 0 ? text : '';
				const reply = i === 0 && savedReply ? savedReply : null;
				let queued = false;
				try {
					sendStage = 'preparing';
					sendPercent = null;
					let prepared = await prepareAttachmentMedia(att, (fraction) => {
						sendPercent = Math.min(99, Math.round(fraction * 100));
					});
					sendPercent = null;
					// Server upload limit preflight: Increase compression / Ignore and upload anyway / Cancel.
					let itemCancelled = false;
					let ignoreLimit = false;
					while (!ignoreLimit) {
						const limit = serverUploadLimit();
						const info = chatUploadEstimate(
							prepared.localMedia,
							prepared.fullPlain,
							prepared.thumbPlain
						);
						if (limit === null || info.sizeBytes <= limit) break;
						tooBigCompressHandler = async () => {
							if (!info.canCompress) {
								tooBig.setBusy(false, "This kind of file can't be compressed further here.");
								return;
							}
							const budget = chatCompressionBudget(prepared.localMedia, limit);
							const next = await prepareAttachmentMedia(
								att,
								(fraction) => tooBig.setProgress(fraction * 100),
								budget
							);
							const nextInfo = chatUploadEstimate(next.localMedia, next.fullPlain, next.thumbPlain);
							if (nextInfo.sizeBytes > limit) {
								tooBig.setProgress(null);
								tooBig.setBusy(
									false,
									`Still about ${formatBytes(nextInfo.sizeBytes)} after compression — the server allows ${formatLimitBytes(limit)} per request. Try a shorter clip.`
								);
								return;
							}
							prepared = next;
							tooBig.finish('compressed');
						};
						const choice = await tooBig.ask({
							label: info.label,
							sizeBytes: info.sizeBytes,
							limitBytes: limit,
							canCompress: info.canCompress
						});
						tooBigCompressHandler = null;
						if (choice === 'cancel') {
							itemCancelled = true;
							break;
						}
						if (choice === 'ignore') {
							ignoreLimit = true;
							break;
						}
					}
					if (itemCancelled) {
						// Put this attachment and all remaining ones back in the composer tray.
						failed.push(att, ...items.slice(i + 1));
						i = items.length;
						continue;
					}
					await chatPutBlob(keys.full, prepared.fullPlain);
					if (prepared.thumbPlain) await chatPutBlob(keys.thumb, prepared.thumbPlain);
					const optimistic: ChatLocalMessage = {
						id,
						createdAt,
						sender: myRole,
						text: caption,
						media: prepared.localMedia,
						reactions: { owner: null, partner: null },
						status: 'queued',
						albumId,
						...(reply ? { replyTo: reply } : {})
					};
					await queueChatMessage(optimistic, { deferFlush: true });
					queued = true;
					localQueued += 1;
					try {
						URL.revokeObjectURL(att.previewUrl);
					} catch {
						// ignore
					}
				} catch (err) {
					if (!queued) {
						await chatDeleteMessage(id).catch(() => {});
						await Promise.allSettled([chatDeleteBlob(keys.full), chatDeleteBlob(keys.thumb)]);
					}
					failed.push(att);
					if (firstError === null) firstError = err;
				}
			}
			if (localQueued > 0) {
				await jumpToLatest().catch(() => {});
				void outbox.flush();
			}
			if (failed.length > 0) {
				if (!disposed) {
					attachments = [...attachments, ...failed.map((att) => ({ ...att, key: crypto.randomUUID() }))];
				} else {
					for (const att of failed) {
						try {
							URL.revokeObjectURL(att.previewUrl);
						} catch {
							// ignore
						}
					}
				}
				const captionLost = failed.some((att) => att.key === items[0].key);
				if (localQueued === 0 || captionLost) {
					if (!draft.trim()) draft = savedDraft;
					if (!replyTarget) replyTarget = savedReply;
				}
				if (firstError !== null) {
					const reason =
						firstError instanceof Error && !(firstError as { status?: number }).status
							? firstError.message
							: errorMessage(firstError, "Couldn't send those attachments.");
					composerError =
						failed.length === items.length
							? reason
							: `${failed.length} of ${items.length} couldn't be queued — ${reason}`;
				}
			}
			await autoGrow();
		} finally {
			sending = false;
			sendStage = 'idle';
			sendPercent = null;
			batchProgress = null;
			tooBigCompressHandler = null;
			tooBig.reset();
		}
	}

	async function sendMessage(): Promise<void> {
		if (sending || voiceBusy) return;
		if (!spicy.chatKey) return;
		const text = draft.trim();
		const voice = voiceBlob;
		const atts = attachments.map((item) => ({
			key: item.key,
			kind: item.kind,
			file: item.file,
			previewUrl: item.previewUrl
		}));
		const att = atts.length === 1 ? atts[0] : null;
		if (!voice && atts.length === 0 && !text) return;
		// Focus is restored synchronously inside the click/Enter gesture (mobile keyboards stay open).
		if (!voice) keepComposerFocus();
		if (text.length > MAX_TEXT) {
			composerError = `Messages can be up to ${MAX_TEXT} characters.`;
			return;
		}
		if (!voice && atts.length > 1) {
			await sendAttachmentBatch(atts, text);
			return;
		}
		stopLocalTyping();
		sending = true;
		composerError = null;
		const id = crypto.randomUUID();
		const createdAt = nextLocalCreatedAt();
		const keys = chatLocalBlobKeys(id);
		const savedDraft = draft;
		// Plain copy: $state proxies cannot be structured-cloned into IndexedDB.
		const savedReply: ChatReplyRef | null = replyTarget ? { ...replyTarget } : null;
		const savedAttachment = att;
		const savedVoice = voice ? { blob: voice, durationMs: Math.max(1, Math.round(voiceDurationMs)) } : null;
		let inserted = false;
		try {
			let localMedia: ChatLocalMedia | null = null;
			let fullPlain: Blob | null = null;
			let thumbPlain: Blob | null = null;

			// 1) Prepare the plaintext locally first (no network needed) so the bubble can show the
			//    right media immediately — online or offline.
			if (voice) {
				const mime = normalizeChatAudioMime(voice.type);
				fullPlain = new Blob([voice], { type: mime });
				localMedia = {
					kind: 'voice',
					mime,
					width: 0,
					height: 0,
					durationMs: Math.max(1, Math.round(voiceDurationMs)),
					posterMime: null
				};
			} else if (att) {
				sendStage = 'preparing';
				sendPercent = null;
				const prepared = await prepareAttachmentMedia(att, (fraction) => {
					sendPercent = Math.min(99, Math.round(fraction * 100));
				});
				sendPercent = null;
				fullPlain = prepared.fullPlain;
				thumbPlain = prepared.thumbPlain;
				localMedia = prepared.localMedia;
			}

			// Server upload limit preflight (before storing blobs / queueing): offers Increase
			// compression, Ignore and upload anyway, or Cancel (leaves the draft + attachment intact).
			let ignoreLimit = false;
			while (!ignoreLimit) {
				const limit = serverUploadLimit();
				const info =
					localMedia && fullPlain ? chatUploadEstimate(localMedia, fullPlain, thumbPlain) : null;
				if (!info || limit === null || info.sizeBytes <= limit) break;
				tooBigCompressHandler = async () => {
					if (!att || !info.canCompress || !localMedia) {
						tooBig.setBusy(false, "This kind of message can't be compressed further here.");
						return;
					}
					const budget = chatCompressionBudget(localMedia, limit);
					const next = await prepareAttachmentMedia(
						att,
						(fraction) => tooBig.setProgress(fraction * 100),
						budget
					);
					const nextInfo = chatUploadEstimate(next.localMedia, next.fullPlain, next.thumbPlain);
					if (nextInfo.sizeBytes > limit) {
						tooBig.setProgress(null);
						tooBig.setBusy(
							false,
							`Still about ${formatBytes(nextInfo.sizeBytes)} after compression — the server allows ${formatLimitBytes(limit)} per request. Try a shorter clip.`
						);
						return;
					}
					fullPlain = next.fullPlain;
					thumbPlain = next.thumbPlain;
					localMedia = next.localMedia;
					tooBig.finish('compressed');
				};
				const choice = await tooBig.ask({
					label: info.label,
					sizeBytes: info.sizeBytes,
					limitBytes: limit,
					canCompress: info.canCompress && att !== null
				});
				tooBigCompressHandler = null;
				if (choice === 'cancel') return;
				if (choice === 'ignore') {
					ignoreLimit = true;
					break;
				}
			}
			// Text-only messages have no media blob — only voice/attachment sends need one.
			if (voice || att) {
				if (!localMedia || !fullPlain) throw new Error('Missing attachment.');
				await chatPutBlob(keys.full, fullPlain);
				if (thumbPlain) await chatPutBlob(keys.thumb, thumbPlain);
			}

			// 2) Save the message locally and queue it in the durable outbox. Online it flushes right
			//    away (encrypt → upload ciphertext → relay); offline it waits as "queued" and sends
			//    automatically when a connection returns.
			const optimistic: ChatLocalMessage = {
				id,
				createdAt,
				sender: myRole,
				text,
				media: localMedia,
				reactions: { owner: null, partner: null },
				status: 'queued',
				...(savedReply ? { replyTo: savedReply } : {})
			};
			await queueChatMessage(optimistic);
			inserted = true;
			draft = '';
			replyTarget = null;
			clearAttachment();
			clearRecordedVoice();
			voiceError = null;
			composerError = null;
			await autoGrow();
			await jumpToLatest();
		} catch (err) {
			// Never leave orphaned local blobs behind if preparation/queueing failed part-way.
			await Promise.allSettled([chatDeleteBlob(keys.full), chatDeleteBlob(keys.thumb)]);
			if (inserted) {
				// Roll back the optimistic bubble + local blobs and put the draft back in the composer.
				revokeMessageMedia(id);
				await chatDeleteMessage(id).catch(() => {});
				await jumpToLatest().catch(() => {});
				// Keep anything typed while the send was in flight instead of overwriting it.
				if (!draft.trim()) draft = savedDraft;
				if (!replyTarget) replyTarget = savedReply;
				if (savedAttachment) {
					attachments = [
						{
							...savedAttachment,
							previewUrl: URL.createObjectURL(savedAttachment.file)
						}
					];
				}
				if (savedVoice) {
					voiceBlob = savedVoice.blob;
					voiceDurationMs = savedVoice.durationMs;
					voiceElapsedMs = savedVoice.durationMs;
					voicePreviewUrl = URL.createObjectURL(savedVoice.blob);
				}
				await autoGrow();
			}
			composerError =
				err instanceof Error && !(err as { status?: number }).status
					? err.message
					: errorMessage(err, "Couldn't save that message.");
		} finally {
			sending = false;
			sendStage = 'idle';
			sendPercent = null;
			tooBigCompressHandler = null;
			tooBig.reset();
		}
	}

	// ---- sticker box, cropper + sending stickers -------------------------------------------

	function closeStickerPanel(): void {
		if (stickerPanelOpen) stickerPanelOpen = false;
	}

	function toggleStickerPanel(): void {
		if (sending || voiceStarting) return;
		if (stickerPanelOpen) {
			stickerPanelOpen = false;
			return;
		}
		attachMenuOpen = false;
		reactingId = null;
		stickerPanelOpen = true;
		void stickerStore.refresh();
	}

	function toggleAttachMenu(): void {
		if (sending) return;
		closeStickerPanel();
		attachMenuOpen = !attachMenuOpen;
	}

	/** The "+" tile in the sticker box opens the gallery picker; a chosen image goes to the cropper. */
	function onStickerFilePicked(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0] ?? null;
		input.value = '';
		if (!file) return;
		const looksLikeImage =
			file.type.toLowerCase().startsWith('image/') ||
			/\.(jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i.test(file.name);
		if (!looksLikeImage) {
			toasts.show('Pick an image from your gallery to turn into a sticker.', 'error');
			return;
		}
		if (file.size > LIMITS.stickerMaxSourceBytes) {
			const mb = Math.round(LIMITS.stickerMaxSourceBytes / (1024 * 1024));
			toasts.show(`That image is too large — pick one under ${mb} MB.`, 'error');
			return;
		}
		stickerCropFile = file;
	}

	function closeStickerCropper(): void {
		stickerCropFile = null;
	}

	/** Cropper callback: upload the cropped/compressed image, cache it, and refresh the box. */
	async function saveStickerBlob(blob: Blob, onProgress?: (percent: number) => void): Promise<void> {
		await stickerStore.addSticker(blob, onProgress);
		stickerCropFile = null;
		if (!disposed) toasts.show('Sticker added', 'success');
	}

	/**
	 * Send one sticker as an encrypted Chat message (media kind `sticker`): the cached WebP is
	 * encrypted/uploaded like any other Chat attachment, so only the other person can decrypt it.
	 * The sender's sticker library itself is never shared. Any active reply target is attached.
	 */
	async function sendSticker(sticker: Sticker): Promise<void> {
		if (sending || voiceBusy) return;
		if (!spicy.chatKey) return;
		const stickerBlob = stickerStore.blobFor(sticker.id);
		if (!stickerBlob) {
			toasts.show("Couldn't load that sticker yet — try again in a moment.", 'error');
			return;
		}
		const stickerLimit = serverUploadLimit();
		const stickerRequestBytes = multipartRequestBytes(encryptedBlobBytes(stickerBlob.size));
		if (stickerLimit !== null && stickerRequestBytes > stickerLimit) {
			const choice = await tooBig.ask({
				label: 'sticker',
				sizeBytes: stickerRequestBytes,
				limitBytes: stickerLimit,
				canCompress: false
			});
			if (choice !== 'ignore') return;
		}
		stopLocalTyping();
		sending = true;
		composerError = null;
		const id = crypto.randomUUID();
		const createdAt = nextLocalCreatedAt();
		const keys = chatLocalBlobKeys(id);
		const savedReply: ChatReplyRef | null = replyTarget ? { ...replyTarget } : null;
		let inserted = false;
		try {
			const fullPlain = new Blob([stickerBlob], { type: 'image/webp' });
			const localMedia: ChatLocalMedia = {
				kind: 'sticker',
				mime: 'image/webp',
				width: Math.max(1, Math.round(sticker.width)),
				height: Math.max(1, Math.round(sticker.height)),
				durationMs: null,
				posterMime: null
			};
			await chatPutBlob(keys.full, fullPlain);
			const optimistic: ChatLocalMessage = {
				id,
				createdAt,
				sender: myRole,
				text: '',
				media: localMedia,
				reactions: { owner: null, partner: null },
				status: 'queued',
				...(savedReply ? { replyTo: savedReply } : {})
			};
			// Queue it (works offline); the outbox bumps the sticker's latest-use order once the
			// encrypted message has actually been accepted by the relay.
			await queueChatMessage(optimistic, { payload: { stickerId: sticker.id } });
			inserted = true;
			replyTarget = null;
			if (!disposed) {
				// The sticker panel sends directly (no textarea focus); leave it open for more.
				await jumpToLatest();
			} else {
				await autoGrow();
			}
		} catch (err) {
			await Promise.allSettled([chatDeleteBlob(keys.full), chatDeleteBlob(keys.thumb)]);
			if (inserted) {
				revokeMessageMedia(id);
				await chatDeleteMessage(id).catch(() => {});
				await jumpToLatest().catch(() => {});
				if (!replyTarget && savedReply && !disposed) replyTarget = savedReply;
				await autoGrow();
			}
			composerError =
				err instanceof Error && !(err as { status?: number }).status
					? err.message
					: errorMessage(err, "Couldn't queue that sticker.");
		} finally {
			sending = false;
			sendStage = 'idle';
		}
	}

	// ---- reactions -------------------------------------------------------------------------

	const HEART_REACTION = '❤️';
	let lastTouchTap: { id: string; at: number; x: number; y: number } = { id: '', at: 0, x: 0, y: 0 };
	let lastHeartTrigger: { id: string; at: number } = { id: '', at: 0 };

	function toggleReactionPicker(id: string): void {
		if (sendingReactionId || messageDialog !== null) return;
		const current = messages.find((m) => m.id === id);
		if (!current || current.deletedAt !== undefined) return;
		reactingId = reactingId === id ? null : id;
	}

	/** Ignore double-taps on controls inside a bubble (video/audio controls, buttons, links). */
	function isInteractiveTarget(target: EventTarget | null): boolean {
		return (
			target instanceof Element &&
			Boolean(target.closest('button, a, input, textarea, select, audio, video'))
		);
	}

	/** Mobile double-tap on a bubble (two quick primary touch taps close together) → ❤️ reaction. */
	function onBubblePointerUp(event: PointerEvent, message: ChatLocalMessage): void {
		const g = swipeGesture;
		if (g && g.id === message.id && g.pointerId === event.pointerId) {
			clearLongPressTimer(g);
			if (g.longPressFired) {
				swipeGesture = null;
				swipeView = null;
				lastTouchTap = { id: '', at: 0, x: 0, y: 0 };
				return;
			}
			if (g.noSwipe) {
				// Pressed on a button inside the bubble: let its normal click/double-tap behavior run.
				swipeGesture = null;
				return;
			}
			if (g.swiping) {
				swipeGesture = null;
				const offset = swipeOffset(message.id);
				swipeView = null;
				lastTouchTap = { id: '', at: 0, x: 0, y: 0 };
				if (offset >= SWIPE_REPLY_THRESHOLD) beginReply(message);
				return;
			}
			// A simple tap/click without a horizontal drag: clear the gesture and continue.
			swipeGesture = null;
		}
		if (message.deletedAt !== undefined || messageDialog !== null) return;
		if (event.pointerType !== 'touch' || !event.isPrimary) return;
		if (isInteractiveTarget(event.target)) return;
		const now = performance.now();
		const doubleTap =
			lastTouchTap.id === message.id &&
			now - lastTouchTap.at <= 350 &&
			Math.hypot(event.clientX - lastTouchTap.x, event.clientY - lastTouchTap.y) <= 32;
		if (doubleTap) {
			lastTouchTap = { id: '', at: 0, x: 0, y: 0 };
			reactWithHeart(message);
			return;
		}
		lastTouchTap = { id: message.id, at: now, x: event.clientX, y: event.clientY };
	}

	/** Desktop double-click on a bubble → ❤️ reaction. */
	function onBubbleDoubleClick(event: MouseEvent, message: ChatLocalMessage): void {
		if (message.deletedAt !== undefined || messageDialog !== null || isInteractiveTarget(event.target)) return;
		reactWithHeart(message);
	}

	function reactWithHeart(message: ChatLocalMessage): void {
		if (message.deletedAt !== undefined || messageDialog !== null) return;
		const now = performance.now();
		// A touch double-tap can also emit a synthetic dblclick; trigger only once per gesture.
		if (lastHeartTrigger.id === message.id && now - lastHeartTrigger.at < 600) return;
		lastHeartTrigger = { id: message.id, at: now };
		void setHeartReaction(message.id);
	}

	/** Double-tap shortcut: make sure this person's reaction is ❤️ (switching from another emoji). */
	async function setHeartReaction(messageId: string): Promise<void> {
		if (sendingReactionId) return;
		// Look up the latest in-memory copy — the event's message may predate an optimistic update.
		const current = messages.find((m) => m.id === messageId);
		if (!current || current.deletedAt !== undefined) return;
		const previous = current.reactions[myRole] ?? null;
		if (previous === HEART_REACTION) return; // already hearted; removing is done from the picker
		await setReaction(current, HEART_REACTION);
	}

	async function toggleReaction(message: ChatLocalMessage, emoji: string): Promise<void> {
		if (message.deletedAt !== undefined) return;
		const previous = message.reactions[myRole] ?? null;
		await setReaction(message, previous === emoji ? null : emoji);
	}

	async function setReaction(message: ChatLocalMessage, next: string | null): Promise<void> {
		if (sendingReactionId || message.deletedAt !== undefined) return;
		const key = spicy.chatKey;
		if (!key) return;
		if (online.offline) {
			toasts.show("You're offline — reactions need a connection.", 'error');
			return;
		}
		const previous = message.reactions[myRole] ?? null;
		sendingReactionId = message.id;
		// Plain snapshot first: $state proxies (message + nested media/replyTo) cannot be stored in IDB.
		const plain = $state.snapshot(message) as ChatLocalMessage;
		// Optimistic local update (kept even if the relay is slow; rolled back on failure).
		const optimistic: ChatLocalMessage = {
			...plain,
			reactions: { ...plain.reactions, [myRole]: next }
		};
		messages = messages.map((m) => (m.id === message.id ? optimistic : m));
		try {
			await chatPutMessage(optimistic);
			const payload: ChatWirePayload = {
				v: 1,
				type: 'reaction',
				targetId: message.id,
				emoji: next,
				createdAt: Date.now()
			};
			const cipher = await encryptString(key, JSON.stringify(payload));
			await api.post('/api/v1/chat/envelopes', {
				id: crypto.randomUUID(),
				ciphertext: bytesToBase64(cipher),
				blobIds: []
			});
			reactingId = null;
		} catch (err) {
			// Roll back only this person's reaction (keep any reaction the other person set meanwhile).
			const current = (await chatGetMessage(message.id)) ?? optimistic;
			const reverted: ChatLocalMessage = {
				...current,
				reactions: { ...current.reactions, [myRole]: previous }
			};
			await chatPutMessage(reverted).catch(() => {});
			if (!disposed) {
				messages = messages.map((m) =>
					m.id === message.id ? { ...m, reactions: reverted.reactions } : m
				);
			}
			toasts.show(errorMessage(err, "Couldn't send that reaction."), 'error');
		} finally {
			sendingReactionId = null;
		}
	}

	// ---- edit + soft delete (long-press own message) ----------------------------------------

	/** Remove the decrypted media blobs + object URLs belonging to a deleted message. */
	async function removeMessageMedia(message: ChatLocalMessage): Promise<void> {
		if (!message.media) return;
		const keys = chatLocalBlobKeys(message.id);
		if (!disposed) revokeMessageMedia(message.id);
		await Promise.all([chatDeleteBlob(keys.full), chatDeleteBlob(keys.thumb)]);
	}

	function focusDialogInput(): void {
		void tick().then(() => {
			if (disposed || !dialogInputEl || messageDialog?.mode !== 'edit') return;
			dialogInputEl.focus({ preventScroll: true });
			const end = dialogInputEl.value.length;
			try {
				dialogInputEl.setSelectionRange(end, end);
			} catch {
				// ignore
			}
		});
	}

	/** Long-press / right-click on one of our own bubbles opens the Edit / Delete sheet. */
	function openMessageDialog(message: ChatLocalMessage, mode: MessageDialogMode = 'actions'): void {
		if (
			message.sender !== myRole ||
			message.deletedAt !== undefined ||
			dialogBusy !== null
		) {
			return;
		}
		if (messageDialog?.id === message.id) return;
		closeStickerPanel();
		reactingId = null;
		attachMenuOpen = false;
		dialogError = null;
		dialogEditText = '';
		messageDialog = { id: message.id, mode };
	}

	function openEditDialog(target: ChatLocalMessage): void {
		if (
			dialogBusy !== null ||
			target.sender !== myRole ||
			target.deletedAt !== undefined ||
			target.media?.kind === 'sticker' ||
			target.status === 'failed'
		) {
			return;
		}
		dialogError = null;
		dialogEditText = target.text;
		messageDialog = { id: target.id, mode: 'edit' };
		focusDialogInput();
	}

	function backToMessageActions(): void {
		if (dialogBusy !== null || !messageDialog) return;
		dialogError = null;
		messageDialog = { id: messageDialog.id, mode: 'actions' };
	}

	function closeMessageDialog(): void {
		if (dialogBusy !== null) return;
		messageDialog = null;
		dialogEditText = '';
		dialogError = null;
	}

	function onDialogEditKeydown(event: KeyboardEvent): void {
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
			event.preventDefault();
			void saveMessageEdit();
		}
	}

	/**
	 * Save an edit. A still-queued message is edited in place (the send handler reads the updated
	 * local message when it runs, so no edit envelope is needed). If the message already went out
	 * (sent/read), or is being sent right now, apply the edit optimistically and queue an encrypted
	 * edit envelope — i.e. it is treated as sent-then-edited. The per-message lock makes the queued
	 * path and the send handler's claim/snapshot step atomic, so an edit can never be lost to a send
	 * that raced it.
	 */
	async function saveMessageEdit(): Promise<void> {
		const dialog = messageDialog;
		const target = dialogMessage;
		if (!dialog || dialog.mode !== 'edit' || !target || dialogBusy !== null) return;
		const key = spicy.chatKey;
		if (!key) {
			dialogError = 'Unlock Chat to edit messages.';
			return;
		}
		if (
			target.sender !== myRole ||
			target.deletedAt !== undefined ||
			target.status === 'failed'
		) {
			dialogError = 'This message can no longer be edited.';
			return;
		}
		if (target.media?.kind === 'sticker') {
			dialogError = "Stickers can't be edited — delete it and send another.";
			return;
		}
		const text = dialogEditText.trim();
		if (!text && !target.media) {
			dialogError = "A message can't be empty.";
			return;
		}
		if (text === target.text) return;
		dialogBusy = 'edit';
		dialogError = null;
		try {
			type EditResult =
				| { mode: 'noop' }
				| { mode: 'queued-send'; updated: ChatLocalMessage }
				| { mode: 'queued-edit'; optimistic: ChatLocalMessage };
			const result = await withChatMessageLock(
				target.id,
				async (): Promise<EditResult> => {
					const current =
						(await chatGetMessage(target.id)) ?? ($state.snapshot(target) as ChatLocalMessage);
					if (
						current.sender !== myRole ||
						current.deletedAt !== undefined ||
						current.status === 'failed'
					) {
						throw new Error('This message can no longer be edited.');
					}
					if (text === current.text) return { mode: 'noop' };
					if (current.status === 'queued') {
						// Edit the queued send itself: the send handler reads the local message when it
						// runs. Any earlier queued edit envelopes for this message are superseded by this
						// newer text, so cancel them before the send goes out.
						const beforeEdit = $state.snapshot(current) as ChatLocalMessage;
						const updated: ChatLocalMessage = { ...beforeEdit, text };
						delete updated.editedAt;
						delete updated.editId;
						await chatPutMessage(updated);
						await cancelQueuedChatActions(target.id, { actions: ['edit'] });
						return { mode: 'queued-send', updated };
					}
					// sending (already claimed by the outbox) / sent / read → sent-then-edited.
					const beforeEdit = $state.snapshot(current) as ChatLocalMessage;
					const payload: ChatEditPayload = {
						v: 1,
						type: 'edit',
						targetId: target.id,
						text,
						createdAt: Math.max(Date.now(), (current.editedAt ?? 0) + 1)
					};
					const envelopeId = crypto.randomUUID();
					const applied = applyChatMutation(beforeEdit, payload, envelopeId);
					if (!applied.changed) throw new Error("Couldn't apply that edit.");
					await chatPutMessage(applied.message);
					try {
						await enqueueChatEditAction({
							targetId: target.id,
							text,
							createdAt: payload.createdAt,
							envelopeId
						});
					} catch (queueErr) {
						await chatPutMessage(beforeEdit).catch(() => {});
						throw queueErr;
					}
					return { mode: 'queued-edit', optimistic: applied.message };
				}
			);

			if (result.mode === 'noop') {
				messageDialog = null;
				dialogEditText = '';
				return;
			}
			if (result.mode === 'queued-send') {
				messages = messages.map((m) => (m.id === target.id ? result.updated : m));
				toasts.show('Queued message updated — it will send with your changes.', 'success');
			} else {
				messages = messages.map((m) => (m.id === target.id ? result.optimistic : m));
				if (online.offline) {
					toasts.show('Edit queued — it will sync when you are back online.', 'success');
				}
			}
			messageDialog = null;
			dialogEditText = '';
		} catch (err) {
			dialogError =
				err instanceof Error && !(err as { status?: number }).status
					? err.message
					: errorMessage(err, "Couldn't save that edit.");
		} finally {
			dialogBusy = null;
		}
	}

	/**
	 * Delete a message. Queued sends are simply cancelled and removed locally (the other person
	 * never saw them); failed local sends are removed too. For a message being sent/sent/read, apply
	 * the tombstone optimistically and queue the encrypted delete envelope (with status shown on the
	 * bubble until it syncs). Superseded queued edits on the same message are cancelled.
	 */
	async function deleteMessageWithDialog(): Promise<void> {
		const target = dialogMessage;
		if (!messageDialog || !target || dialogBusy !== null) return;
		const key = spicy.chatKey;
		if (!key) {
			dialogError = 'Unlock Chat to delete messages.';
			return;
		}
		if (target.sender !== myRole || target.deletedAt !== undefined) {
			dialogError = 'This message can no longer be deleted.';
			return;
		}
		dialogBusy = 'delete';
		dialogError = null;
		try {
			type DeleteResult =
				| { mode: 'removed-local' }
				| { mode: 'queued-delete'; optimistic: ChatLocalMessage; before: ChatLocalMessage };
			const result = await withChatMessageLock(
				target.id,
				async (): Promise<DeleteResult> => {
					const current =
						(await chatGetMessage(target.id)) ?? ($state.snapshot(target) as ChatLocalMessage);
					if (current.sender !== myRole || current.deletedAt !== undefined) {
						throw new Error('This message can no longer be deleted.');
					}
					if (current.status === 'failed') {
						// Never reached the relay: nothing to delete remotely.
						await cancelQueuedChatActions(current.id);
						await chatDeleteMessage(current.id);
						return { mode: 'removed-local' };
					}
					if (current.status === 'queued') {
						// Still waiting for its send: cancel the queued send and any queued actions for it.
						// If the outbox already picked the send and is waiting on this lock, deleting the
						// local message makes that handler stop without sending anything.
						await cancelQueuedChatActions(current.id);
						await outbox.cancel(current.id);
						await chatDeleteMessage(current.id);
						return { mode: 'removed-local' };
					}
					// sending / sent / read: tombstone locally + queue the encrypted delete envelope.
					const before = $state.snapshot(current) as ChatLocalMessage;
					const payload: ChatDeletePayload = {
						v: 1,
						type: 'delete',
						targetId: target.id,
						createdAt: Date.now()
					};
					const envelopeId = crypto.randomUUID();
					const applied = applyChatMutation(before, payload, envelopeId);
					if (!applied.changed) throw new Error("Couldn't delete that message.");
					await chatPutMessage(applied.message);
					try {
						await enqueueChatDeleteAction({
							targetId: target.id,
							createdAt: payload.createdAt,
							envelopeId
						});
					} catch (queueErr) {
						await chatPutMessage(before).catch(() => {});
						throw queueErr;
					}
					// The delete supersedes any waiting edits on the same message.
					await cancelQueuedChatActions(target.id, { actions: ['edit'], exceptId: envelopeId });
					return { mode: 'queued-delete', optimistic: applied.message, before };
				}
			);

			if (result.mode === 'removed-local') {
				const snapshot = $state.snapshot(target) as ChatLocalMessage;
				revokeMessageMedia(target.id);
				messages = messages.filter((m) => m.id !== target.id);
				if (replyTarget?.id === target.id) replyTarget = null;
				if (reactingId === target.id) reactingId = null;
				if (viewer?.items.some((item) => item.id === target.id)) closeViewer();
				await removeMessageMedia(snapshot);
				toasts.show('Queued message removed');
			} else {
				messages = messages.map((m) => (m.id === target.id ? result.optimistic : m));
				if (replyTarget?.id === target.id) replyTarget = null;
				if (reactingId === target.id) reactingId = null;
				if (viewer?.items.some((item) => item.id === target.id)) closeViewer();
				await removeMessageMedia(result.before);
			}
			messageDialog = null;
			dialogEditText = '';
		} catch (err) {
			dialogError =
				err instanceof Error && !(err as { status?: number }).status
					? err.message
					: errorMessage(err, "Couldn't delete that message.");
		} finally {
			dialogBusy = null;
		}
	}
	// ---- swipe-to-reply + reply composer ---------------------------------------------------

	function replySnippet(reply: ChatReplyRef): string {
		return reply.preview || chatReplyFallback(reply.mediaKind, reply.sent?.kind ?? null);
	}

	function replyIcon(reply: ChatReplyRef): string | null {
		const item = reply.sentItem;
		if (item?.source === 'trip') {
			return isVideoMime(item.trip.image.media.mime) ? 'video' : 'image';
		}
		if (item?.source === 'message') {
			const kind = item.message.kind;
			if (kind === 'silent') return 'send';
			if (kind === 'notify') return 'bell';
			if (kind === 'picture') return isVideoMime(item.message.media?.mime) ? 'video' : 'image';
			if (kind === 'drawing') return 'pencil';
			if (kind === 'voice') return 'mic';
		}
		if (reply.sent) {
			if (reply.sent.kind === 'silent') return 'send';
			if (reply.sent.kind === 'notify') return 'bell';
			if (reply.sent.kind === 'picture') return reply.mediaKind === 'video' ? 'video' : 'image';
			if (reply.sent.kind === 'drawing') return 'pencil';
			if (reply.sent.kind === 'voice') return 'mic';
		}
		if (reply.mediaKind === 'image' || reply.mediaKind === 'sticker') return 'image';
		if (reply.mediaKind === 'video') return 'video';
		if (reply.mediaKind === 'voice') return 'mic';
		return null;
	}

	function replySender(reply: ChatReplyRef): string {
		return reply.sender === myRole ? 'You' : otherName;
	}

	// ---- quoted item card sheet (stays in Chat; fresh copy replaces the snapshot when online) ----

	function closeSentCard(): void {
		sentCard = null;
		sentCardBusy = false;
	}

	async function openSentCard(item: ChatSentItem): Promise<void> {
		closeStickerPanel();
		reactingId = null;
		attachMenuOpen = false;
		sentCard = { item, loading: true, missing: false };
		if (online.offline || session.readOnly) {
			if (sentCard?.item === item) sentCard = { ...sentCard, loading: false };
			return;
		}
		if (item.source === 'message') {
			const seq = item.message.seq;
			try {
				let fresh = (await api.get<{ message: Message }>(`/api/v1/messages/${seq}`)).message;
				// Opening the card counts as reading it (same as Home's detail sheet).
				if (fresh.sender !== myRole && !fresh.readAt) {
					await api.post('/api/v1/messages/read', { upTo: seq }).catch(() => {});
					try {
						fresh = (await api.get<{ message: Message }>(`/api/v1/messages/${seq}`)).message;
					} catch {
						// keep the earlier copy; the next open refreshes it
					}
				}
				if (
					sentCard?.item.source === 'message' &&
					sentCard.item.message.seq === seq
				) {
					sentCard = {
						item: { source: 'message', message: fresh },
						loading: false,
						missing: false
					};
				}
			} catch (err) {
				if (sentCard?.item.source !== 'message' || sentCard.item.message.seq !== seq) return;
				if (err instanceof ApiError && err.status === 404) {
					sentCard = { ...sentCard, loading: false, missing: true };
				} else {
					sentCard = { ...sentCard, loading: false };
				}
			}
			return;
		}
		const tripId = item.trip.id;
		const imageId = item.trip.image.id;
		try {
			const fresh = (await api.get<{ trip: TripDetail }>(`/api/v1/trips/${tripId}`)).trip;
			const image = fresh.images.find((entry) => entry.id === imageId);
			if (
				sentCard?.item.source === 'trip' &&
				sentCard.item.trip.id === tripId &&
				sentCard.item.trip.image.id === imageId
			) {
				if (image) {
					sentCard = {
						item: {
							source: 'trip',
							trip: { id: fresh.id, title: fresh.title, kind: fresh.kind, image }
						},
						loading: false,
						missing: false
					};
				} else {
					sentCard = { ...sentCard, loading: false, missing: true };
				}
			}
		} catch (err) {
			if (
				sentCard?.item.source !== 'trip' ||
				sentCard.item.trip.id !== tripId ||
				sentCard.item.trip.image.id !== imageId
			) {
				return;
			}
			if (err instanceof ApiError && err.status === 404) {
				sentCard = { ...sentCard, loading: false, missing: true };
			} else {
				sentCard = { ...sentCard, loading: false };
			}
		}
	}

	/** Older `sent`-only quotes: resolve the message and open its card in Chat too (never Home). */
	async function openLegacySentCard(seq: number): Promise<void> {
		let found = (await cachedMessages()).find((entry) => entry.seq === seq);
		if (!found && !online.offline && !session.readOnly) {
			try {
				found = (await api.get<{ message: Message }>(`/api/v1/messages/${seq}`)).message;
			} catch (err) {
				toasts.show(
					err instanceof ApiError && err.status === 404
						? 'That message was deleted.'
						: errorMessage(err, "Couldn't load that message."),
					'error'
				);
				return;
			}
		}
		if (!found) {
			toasts.show("That message isn't saved on this device yet.", 'error');
			return;
		}
		await openSentCard({ source: 'message', message: found });
	}

	async function favoriteSentCard(message: Message, favorite: boolean): Promise<void> {
		if (online.offline || session.readOnly) {
			toasts.show("You're offline — likes need a connection.", 'error');
			return;
		}
		try {
			const res = await api.patch<{ message: Message }>(
				`/api/v1/messages/${message.seq}/favorite`,
				{ favorite }
			);
			if (sentCard?.item.source === 'message' && sentCard.item.message.seq === res.message.seq) {
				sentCard = { ...sentCard, item: { source: 'message', message: res.message } };
			}
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that like."), 'error');
		}
	}

	async function favoriteSentTripImage(image: TripImage, favorite: boolean): Promise<void> {
		const state = sentCard;
		if (!state || state.item.source !== 'trip' || state.item.trip.id !== image.tripId) return;
		if (online.offline || session.readOnly) {
			toasts.show("You're offline — likes need a connection.", 'error');
			return;
		}
		try {
			const res = await api.patch<{ image: TripImage }>(
				`/api/v1/trips/${image.tripId}/images/${image.id}/favorite`,
				{ favorite }
			);
			if (
				sentCard?.item.source === 'trip' &&
				sentCard.item.trip.id === image.tripId &&
				sentCard.item.trip.image.id === res.image.id
			) {
				sentCard = {
					...sentCard,
					item: {
						source: 'trip',
						trip: { ...sentCard.item.trip, image: res.image }
					}
				};
			}
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that like."), 'error');
		}
	}

	async function deleteSentCard(): Promise<void> {
		const state = sentCard;
		if (!state || sentCardBusy) return;
		if (online.offline || session.readOnly) {
			toasts.show("You're offline — deleting needs a connection.", 'error');
			return;
		}
		sentCardBusy = true;
		try {
			if (state.item.source === 'message') {
				await api.del(`/api/v1/messages/${state.item.message.seq}`);
				toasts.show('Deleted');
			} else {
				const { trip } = state.item;
				await api.del(`/api/v1/trips/${trip.id}/images/${trip.image.id}`);
				toasts.show(isVideoMime(trip.image.media.mime) ? 'Video deleted' : 'Photo deleted');
			}
			sentCard = null;
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't delete that item."), 'error');
		} finally {
			sentCardBusy = false;
		}
	}

	/** Engage "replying to": show the quote above the composer and focus the input. */
	function beginReply(message: ChatLocalMessage): void {
		if (message.deletedAt !== undefined) return;
		closeStickerPanel();
		replyTarget = buildChatReplyRef({
			id: message.id,
			sender: message.sender,
			text: message.text,
			mediaKind: message.media?.kind ?? null
		});
		reactingId = null;
		composerError = null;
		attachMenuOpen = false;
		if (!recording && !voiceBlob) {
			requestAnimationFrame(() => {
				if (!disposed) textareaEl?.focus({ preventScroll: true });
			});
		}
	}

	function cancelReply(): void {
		replyTarget = null;
	}

	function swipeOffset(id: string): number {
		return swipeView?.id === id ? swipeView.offset : 0;
	}

	function swipeProgress(id: string): number {
		return Math.min(1, swipeOffset(id) / SWIPE_REPLY_THRESHOLD);
	}

	function swipeReady(id: string): boolean {
		return swipeOffset(id) >= SWIPE_REPLY_THRESHOLD;
	}

	function clearLongPressTimer(g: SwipeGesture | null): void {
		if (g && g.longPressTimer !== null) {
			window.clearTimeout(g.longPressTimer);
			g.longPressTimer = null;
		}
	}

	/** Cancel any in-progress bubble press (pending long-press timer + swipe visual). */
	function cancelBubbleGesture(): void {
		clearLongPressTimer(swipeGesture);
		swipeGesture = null;
		swipeView = null;
	}

	/** Capture-phase click guard: a long-press release must not also activate a photo tile/button. */
	function onBubbleClickCapture(event: MouseEvent): void {
		if (suppressBubbleClickUntil === 0) return;
		if (performance.now() <= suppressBubbleClickUntil) {
			event.preventDefault();
			event.stopPropagation();
		}
		suppressBubbleClickUntil = 0;
	}

	/** Own-message long press: after LONG_PRESS_MS without movement open the Edit / Delete sheet. */
	function scheduleLongPress(gesture: SwipeGesture, message: ChatLocalMessage): void {
		// Queued/sending own messages can be opened too: editing one edits the queued send (or becomes
		// a sent-then-edited mutation if it goes out first), and deleting one cancels/queues it.
		if (message.sender !== myRole || message.deletedAt !== undefined) return;
		gesture.longPressTimer = window.setTimeout(() => {
			gesture.longPressTimer = null;
			if (swipeGesture !== gesture || gesture.swiping || gesture.longPressFired) return;
			if (messageDialog !== null) return;
			gesture.longPressFired = true;
			swipeGesture = null;
			swipeView = null;
			suppressBubbleClickUntil = performance.now() + 700;
			lastTouchTap = { id: '', at: 0, x: 0, y: 0 };
			try {
				navigator.vibrate?.(8);
			} catch {
				// haptics are best-effort
			}
			openMessageDialog(message, 'actions');
		}, LONG_PRESS_MS);
	}

	/**
	 * Swipe-to-reply gesture: press on a bubble, drag right past SWIPE_REPLY_THRESHOLD and release.
	 * Vertical/diagonal drags are ignored (normal scrolling). Works with touch, pen and mouse; the
	 * bubble follows the finger with the reply arrow fading/scaling in on the left of the row.
	 * Holding our own bubble still for LONG_PRESS_MS instead opens the Edit / Delete sheet, and a
	 * right-click / context-menu key on it does the same.
	 */
	function onBubblePointerDown(event: PointerEvent, message: ChatLocalMessage): void {
		if (message.deletedAt !== undefined || messageDialog !== null) return;
		if (!event.isPrimary) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		// Own photo/album/expand buttons still support long-press (click is swallowed if it fires),
		// but never start a swipe there. Native audio/video controls keep their own press behavior.
		const interactive = isInteractiveTarget(event.target);
		const nativeMedia =
			event.target instanceof Element && Boolean(event.target.closest('audio, video'));
		if (interactive && (message.sender !== myRole || nativeMedia)) return;
		if (swipeGesture) return;
		const gesture: SwipeGesture = {
			id: message.id,
			pointerId: event.pointerId,
			pointerType: event.pointerType,
			startX: event.clientX,
			startY: event.clientY,
			swiping: false,
			longPressTimer: null,
			longPressFired: false,
			noSwipe: interactive
		};
		swipeGesture = gesture;
		scheduleLongPress(gesture, message);
	}

	function onBubblePointerMove(event: PointerEvent, message: ChatLocalMessage): void {
		const g = swipeGesture;
		if (!g || g.id !== message.id || g.pointerId !== event.pointerId) return;
		const dx = event.clientX - g.startX;
		const dy = event.clientY - g.startY;
		if (g.noSwipe) {
			if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_PX) {
				clearLongPressTimer(g);
				swipeGesture = null;
			}
			return;
		}
		if (!g.swiping) {
			// Any real movement before the hold completes cancels the long-press timer.
			if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_PX) clearLongPressTimer(g);
			// A vertical (or leftward) drag is not a swipe-to-reply: let scrolling/taps continue.
			if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
				clearLongPressTimer(g);
				swipeGesture = null;
				return;
			}
			if (dx < -8 && Math.abs(dx) > Math.abs(dy)) {
				clearLongPressTimer(g);
				swipeGesture = null;
				return;
			}
			if (dx < 8 || dx < Math.abs(dy) * 1.15) return;
			g.swiping = true;
			clearLongPressTimer(g);
			try {
				(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
			} catch {
				// pointer capture is best-effort
			}
			if (g.pointerType === 'mouse') window.getSelection()?.removeAllRanges();
		}
		if (event.cancelable) event.preventDefault();
		swipeView = { id: message.id, offset: Math.max(0, Math.min(SWIPE_REPLY_MAX, dx)) };
	}

	function onBubblePointerCancel(event: PointerEvent): void {
		const g = swipeGesture;
		if (!g || g.pointerId !== event.pointerId) return;
		clearLongPressTimer(g);
		swipeGesture = null;
		swipeView = null;
	}

	/** Right-click / long-press context menu on our own bubble → Edit / Delete sheet. */
	function onBubbleContextMenu(event: MouseEvent, message: ChatLocalMessage): void {
		if (message.sender !== myRole || message.deletedAt !== undefined) return;
		event.preventDefault();
		cancelBubbleGesture();
		suppressBubbleClickUntil = performance.now() + 700;
		lastTouchTap = { id: '', at: 0, x: 0, y: 0 };
		openMessageDialog(message, 'actions');
	}

	// ---- lifecycle -------------------------------------------------------------------------

	function statusOf(message: ChatLocalMessage): ChatMessageStatus {
		return message.status ?? 'sent';
	}

	function statusLabel(status: ChatMessageStatus): string {
		return chatStatusLabel(status);
	}

	/** Album status: surfaces any pending/failed item, otherwise read only once every file was read. */
	function entryStatus(entry: ChatEntry): ChatMessageStatus {
		return chatEntryStatus(
			entry.messages.map((m) => statusOf(m)),
			entry.album
		);
	}

	/** Tell the server whether this user currently has Chat open + visible (skips/cancels pushes). */
	function sendChatPresence(active: boolean): void {
		if (typeof fetch === 'undefined') return;
		try {
			void fetch('/api/v1/chat/presence', {
				method: 'POST',
				credentials: 'same-origin',
				keepalive: true,
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ active })
			}).catch(() => {});
		} catch {
			// best effort — the server presence expires after 20 s anyway
		}
	}

	async function dismissChatNotifications(): Promise<void> {
		try {
			if (!('serviceWorker' in navigator)) return;
			const reg = await navigator.serviceWorker.getRegistration();
			if (!reg) return;
			const notifications = await reg.getNotifications({ tag: CHAT_NOTIFY_TAG });
			for (const notification of notifications) notification.close();
		} catch {
			// notifications unavailable / permission denied
		}
	}

	function onPageHide(): void {
		stopTypingStream();
		stopLocalTyping();
		sendChatPresence(false);
	}

	/** Open a mini-game link card: go Home and let the mini-game section open the game/vote sheet. */
	async function openGameFromChat(): Promise<void> {
		if (disposed) return;
		await goto('/');
		await tick();
		window.dispatchEvent(new CustomEvent('am:game-open'));
	}

	/** Notification opened while Chat is already mounted: jump to the newest messages. */
	function onChatOpenRequest(): void {
		if (disposed) return;
		startTypingStream();
		void jumpToLatest()
			.then(() => {
				if (!disposed && spicy.chatReady) return syncEnvelopes();
			})
			.catch(() => {});
	}

	/** The service worker tells open pages when a Chat push arrives / its notification is opened. */
	function onServiceWorkerMessage(event: MessageEvent): void {
		const data = event.data as { type?: string } | null;
		if (disposed || !spicy.chatReady) return;
		if (data?.type === 'open-chat') onChatOpenRequest();
		else if (data?.type === 'chat-received') void syncEnvelopes();
	}

	/** SSE doorbell: an envelope (message, reaction, edit, delete, receipt) was committed. */
	function onLiveEvent(event: Event): void {
		if (disposed || !spicy.chatReady) return;
		if (readLiveEvent(event)?.type === 'chat') void syncEnvelopes();
	}

	function onVisibilityChange(): void {
		if (document.visibilityState === 'visible') {
			if (spicy.chatReady) {
				sendChatPresence(true);
				startTypingStream();
				void dismissChatNotifications();
				void syncEnvelopes();
				void sendReadReceiptsForVisible();
			}
		} else {
			stopTypingStream();
			stopLocalTyping();
			sendChatPresence(false);
		}
	}

	let ticker: number | undefined;
	let presenceTimer: number | undefined;

	/** Outbox handler changed a queued message's status: mirror it in the rendered window. */
	function onChatStatusEvent(event: Event): void {
		const detail = (event as CustomEvent<{ id?: string; status?: ChatMessageStatus; error?: string }>).detail;
		if (disposed || !detail?.id || !detail.status) return;
		const nextStatus = detail.status;
		messages = messages.map((m) => (m.id === detail.id ? { ...m, status: nextStatus } : m));
		if (nextStatus === 'failed') {
			toasts.show(
				detail.error
					? `A queued message couldn't be sent — ${detail.error}`
					: "A queued message couldn't be sent.",
				'error'
			);
		}
	}

	/** A queued edit/delete was permanently rejected by the relay: tell the person with the error. */
	function onChatActionFailedEvent(event: Event): void {
		const detail = (event as CustomEvent<{ action?: ChatPendingAction; error?: string }>).detail;
		if (disposed || !detail?.action) return;
		toasts.show(
			detail.error
				? `Couldn't sync that queued ${detail.action} — ${detail.error}`
				: `Couldn't sync that queued ${detail.action}.`,
			'error'
		);
	}

	/** Connectivity is back and the session re-booted: sync envelopes + let the outbox drain. */
	function onResumed(): void {
		if (disposed || !spicy.chatReady) return;
		syncError = null;
		startTypingStream();
		void outbox.flush();
		void syncEnvelopes();
		void sendReadReceiptsForVisible();
	}

	// Unlocking Chat (or first load of the key) lets any queued messages drain.
	$effect(() => {
		if (!disposed && spicy.chatReady) void outbox.flush();
	});

	// The message list scrolls inside the fixed-height Chat shell (see `.chat-page` in app.css), so
	// page-level scrolling/restoration never moves the conversation. Keep the newest messages
	// pinned while content or the list viewport resizes (media loading, composer growth, keyboard).
	$effect(() => {
		if (typeof ResizeObserver === 'undefined') return;
		const list = listEl;
		const content = contentEl;
		const composer = composerEl;
		const observer = new ResizeObserver(() => {
			if (!disposed && pinnedToBottom && !sliding && loaded && !hasNewer) scrollToBottom();
		});
		if (list) observer.observe(list);
		if (content) observer.observe(content);
		if (composer) observer.observe(composer);
		return () => observer.disconnect();
	});

	onMount(async () => {
		document.documentElement.classList.add('chat-scroll-lock');
		// Warm the signed-in person's sticker cache (IndexedDB → memory) and reconcile with the server.
		void stickerStore.init(myRole);
		document.addEventListener('visibilitychange', onVisibilityChange);
		window.addEventListener('pagehide', onPageHide);
		window.addEventListener('resize', onResize);
		window.addEventListener('am:chat-open', onChatOpenRequest);
		window.addEventListener(CHAT_STATUS_EVENT, onChatStatusEvent);
		window.addEventListener(CHAT_ACTION_FAILED_EVENT, onChatActionFailedEvent);
		window.addEventListener('am:resumed', onResumed);
		window.addEventListener(LIVE_EVENT_NAME, onLiveEvent);
		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.addEventListener('message', onServiceWorkerMessage);
		}
		if (document.visibilityState === 'visible') {
			sendChatPresence(true);
			startTypingStream();
			void dismissChatNotifications();
		}
		presenceTimer = window.setInterval(() => {
			if (document.visibilityState === 'visible' && spicy.chatReady) sendChatPresence(true);
		}, LIMITS.chatPresencePingMs);
		await tick();
		lastScrollY = listEl?.scrollTop ?? 0;
		listEl?.addEventListener('scroll', onScroll, { passive: true });
		try {
			await jumpToLatest();
			// A send interrupted by closing the app mid-flight stays 'sending' in IndexedDB. Offline
			// there is no in-flight handler, so show it honestly as queued (the outbox retries it).
			const staleSending = new Set(
				messages.filter((m) => m.sender === myRole && m.status === 'sending').map((m) => m.id)
			);
			if (online.offline && staleSending.size > 0) {
				const normalized = messages.map((m) =>
					staleSending.has(m.id) ? { ...m, status: 'queued' as const } : m
				);
				for (const m of normalized) {
					if (staleSending.has(m.id)) await chatPutMessage($state.snapshot(m) as ChatLocalMessage);
				}
				messages = normalized;
			}
		} catch (err) {
			loadingInitial = false;
			loadError = errorMessage(err, "Couldn't load chat history on this device.");
		}
		// One extra pin after the first paint (fonts/layout settling) before the observer settles.
		requestAnimationFrame(() => {
			if (!disposed && pinnedToBottom && !hasNewer && loaded) scrollToBottom();
		});
		void autoGrow();
		const poller = createVisiblePoller(() => void syncEnvelopes(), E2E_POLL_MS);
		poller.start();
		stopPoller = () => poller.stop();
		ticker = window.setInterval(() => {
			// Keep relative day labels ("Today") fresh across midnight.
			if (messages.length > 0) messages = [...messages];
		}, 60_000);
	});

	let stopPoller: (() => void) | null = null;

	function onResize(): void {
		void autoGrow();
	}

	onDestroy(() => {
		disposed = true;
		tooBig.reset();
		tooBigCompressHandler = null;
		stopTypingStream();
		stopLocalTyping();
		sendChatPresence(false);
		document.documentElement.classList.remove('chat-scroll-lock');
		document.removeEventListener('visibilitychange', onVisibilityChange);
		window.removeEventListener('pagehide', onPageHide);
		window.removeEventListener('resize', onResize);
		window.removeEventListener('am:chat-open', onChatOpenRequest);
		window.removeEventListener(CHAT_STATUS_EVENT, onChatStatusEvent);
		window.removeEventListener(CHAT_ACTION_FAILED_EVENT, onChatActionFailedEvent);
		window.removeEventListener('am:resumed', onResumed);
		window.removeEventListener(LIVE_EVENT_NAME, onLiveEvent);
		listEl?.removeEventListener('scroll', onScroll);
		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.removeEventListener('message', onServiceWorkerMessage);
		}
		if (rafId) cancelAnimationFrame(rafId);
		if (presenceTimer) clearInterval(presenceTimer);
		if (ticker) clearInterval(ticker);
		stopPoller?.();
		closeStickerPanel();
		stickerCropFile = null;
		cancelBubbleGesture();
		cancelActiveRecording();
		clearRecordedVoice();
		clearAttachment();
		for (const id of [...mediaObjectUrls.keys()]) revokeMessageMedia(id);
	});
</script>

<div class="chat-panel flex min-h-0 flex-1 flex-col">
	<div bind:this={listEl} class="chat-list flex-1" data-chat-list>
		{#if loadingInitial}
			<div class="mt-4 space-y-3" aria-hidden="true">
				<div class="skeleton h-14 w-2/3 !rounded-[20px]"></div>
				<div class="ml-auto skeleton h-12 w-1/2 !rounded-[20px]"></div>
				<div class="skeleton h-20 w-3/4 !rounded-[20px]"></div>
			</div>
			<p class="mt-3 text-center text-xs text-[var(--ink-soft)]" role="status">Loading messages on this device…</p>
		{:else if loadError && messages.length === 0}
			<div class="card-pop mt-4 p-5">
				<div class="flex items-center gap-3">
					<Pip size={64} pose="sleepy" soft />
					<div>
						<p class="font-display text-[17px] leading-tight">Couldn't load chat</p>
						<p class="text-sm text-[var(--ink-soft)]">{loadError}</p>
					</div>
				</div>
				<button type="button" class="btn btn-sm mt-4" onclick={() => void jumpToLatest()}>
					<Icon name="refresh" size={16} /> Try again
				</button>
			</div>
		{:else if messages.length === 0}
			<div class="card-pop mt-4 flex flex-col items-center px-6 py-8 text-center">
				<Pip size={96} pose="happy" soft />
				<h2 class="mt-2 text-[21px] leading-tight">No messages yet</h2>
				<p class="mt-1 max-w-[320px] text-sm leading-relaxed text-[var(--ink-soft)]">
					Messages are end-to-end encrypted with your master password and kept on your devices. The server only
					relays ciphertext until it's delivered.
				</p>
			</div>
		{:else}
			<div bind:this={contentEl} class="mt-auto pt-1">
								{#each entries as entry, index (entry.key)}
					{const primary = $derived(entry.primary)}
					{const lastMessage = $derived(entry.messages[entry.messages.length - 1])}
					{const mine = $derived(entry.sender === myRole)}
					{const deleted = $derived(primary.deletedAt !== undefined)}
					{const day = $derived(dayOf(primary.createdAt))}
					{const prev = $derived(index > 0 ? entries[index - 1] : null)}
					{const next = $derived(index < entries.length - 1 ? entries[index + 1] : null)}
					{const prevDay = $derived(prev ? dayOf(prev.messages[prev.messages.length - 1].createdAt) : '')}
					{const nextDay = $derived(next ? dayOf(next.messages[0].createdAt) : '')}
					{const showDay = $derived(!prev || prevDay !== day)}
					{const groupedPrev = $derived(
						Boolean(prev && !deleted && prev.primary.deletedAt === undefined && prev.sender === entry.sender && prevDay === day)
					)}
					{const groupedNext = $derived(
						Boolean(next && !deleted && next.primary.deletedAt === undefined && next.sender === entry.sender && nextDay === day)
					)}
					{const media = $derived(primary.media)}
					{const urls = $derived(mediaUrls[primary.id])}
					{const caption = $derived(entryCaption(entry))}
					{const replyTo = $derived(entryReplyTo(entry))}
					{const hasReactions = $derived(!deleted && Boolean(primary.reactions.owner || primary.reactions.partner))}
					{const status = $derived(entryStatus(entry))}
					{const pendingAction = $derived(pendingActionsByMessage.get(primary.id) ?? null)}
					{const reactionOpen = $derived(reactingId === primary.id)}
					{const showAlbum = $derived(entry.album && entry.messages.length > 1)}
					{const visibleAlbumItems = $derived(showAlbum ? entry.messages.slice(0, 4) : [])}
					{const albumOverflow = $derived(showAlbum ? Math.max(0, entry.messages.length - 4) : 0)}
					{#if showDay}
						<div class="flex justify-center pb-2 pt-4 first:pt-0">
							<span
								class="rounded-full border-2 border-[var(--hairline)] bg-[var(--card)] px-3 py-0.5 text-[11px] font-semibold leading-tight text-[var(--ink-soft)]"
							>
								{day}
							</span>
						</div>
					{/if}
					<div
						class="flex flex-col {mine ? 'items-end' : 'items-start'} {groupedPrev ? 'mt-1.5' : 'mt-3'}"
						data-chat-id={primary.id}
						data-chat-sender={entry.sender}
						data-chat-status={mine ? status : undefined}
						data-chat-album={showAlbum ? entry.messages.length : undefined}
						data-chat-deleted={deleted ? 'true' : undefined}
					>
						<!-- Sender label once per incoming group (no name/time repeated on follow-ups). -->
						{#if !mine && !groupedPrev}
							<p class="mb-1 flex items-center gap-1.5 px-1.5 text-[11px] font-semibold leading-none text-[var(--ink-soft)]">
								<span
									class="h-2 w-2 shrink-0 rounded-full border border-[var(--pop-border)]"
									style="background: {colorFor(entry.sender)};"
									aria-hidden="true"
								></span>
								{otherName}
							</p>
						{/if}

						<!-- Swipe row: the reply arrow sits behind the bubble on the left and fades in as
						     the bubble follows a rightward drag. -->
						<div class="relative flex w-full {mine ? 'justify-end' : 'justify-start'}">
							{#if !mine}
								<!-- Incoming: arrow lives at the row's left edge behind the bubble. -->
								<div
									class="pointer-events-none absolute left-0 top-1/2 z-0 flex h-9 w-9 items-center justify-center rounded-full border-2 border-[var(--pop-border)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-[opacity,background-color,color] duration-100"
									style="opacity: {swipeProgress(primary.id)}; transform: translateY(-50%) scale({0.65 + 0.35 * swipeProgress(primary.id)}); background: {swipeReady(primary.id) ? colorFor(entry.sender) : 'var(--card)'}; color: {swipeReady(primary.id) ? 'var(--on-accent)' : 'var(--ink)'};"
									aria-hidden="true"
								>
									<Icon name="reply" size={18} />
								</div>
							{/if}
							<div
								class="relative z-10 max-w-[80%]"
								style="transform: translateX({swipeOffset(primary.id)}px); transition: {swipeView?.id === primary.id
									? 'none'
									: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)'};"
							>
								{#if mine}
									<!-- Own message: arrow sits just left of the bubble's original spot and stays put
									     (counter-translated) while the bubble slides right. -->
									<div
										class="pointer-events-none absolute top-1/2 z-0 flex h-9 w-9 items-center justify-center rounded-full border-2 border-[var(--pop-border)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-[opacity,background-color,color] duration-100"
										style="right: calc(100% + 8px); opacity: {swipeProgress(primary.id)}; transform: translateX({-swipeOffset(primary.id)}px) translateY(-50%) scale({0.65 + 0.35 * swipeProgress(primary.id)}); background: {swipeReady(primary.id) ? colorFor(entry.sender) : 'var(--card)'}; color: {swipeReady(primary.id) ? 'var(--on-accent)' : 'var(--ink)'};"
										aria-hidden="true"
									>
										<Icon name="reply" size={18} />
									</div>
								{/if}
								<!-- Thin sender-colour rim around the bubble; inner card holds the content.
								     Double-click/tap adds ❤️; swipe right (or picker → reply) engages reply. -->
								<div
									class="chat-bubble rounded-[20px] p-[2.5px] shadow-[2px_2px_0_0_var(--pop-shadow)] {mine
										? 'rounded-br-[8px]'
										: 'rounded-bl-[8px]'}"
									style="background: {colorFor(entry.sender)}; touch-action: pan-y pinch-zoom;"
									role="group"
									onclickcapture={onBubbleClickCapture}
									aria-label={deleted
										? `Deleted message from ${mine ? 'you' : otherName} at ${clockOf(primary.createdAt)}`
										: `Message from ${mine ? 'you' : otherName} at ${clockOf(primary.createdAt)}`}
									onpointerdown={(event) => onBubblePointerDown(event, primary)}
									onpointermove={(event) => onBubblePointerMove(event, primary)}
									onpointerup={(event) => onBubblePointerUp(event, primary)}
									onpointercancel={onBubblePointerCancel}
									ondblclick={(event) => onBubbleDoubleClick(event, primary)}
									oncontextmenu={(event) => onBubbleContextMenu(event, primary)}
								>
								<div
									class="rounded-[16.5px] bg-[var(--card)] px-3 pb-2 pt-2 {mine
										? 'rounded-br-[6px]'
										: 'rounded-bl-[6px]'}"
								>
									{#if deleted}
										<p
											class="whitespace-pre-wrap break-words text-[15px] italic leading-relaxed text-[var(--ink-soft)]"
											data-chat-deleted-text
										>
											{CHAT_DELETED_TEXT}
										</p>
									{:else}
									{#if replyTo}
										<!-- Quoted snapshot of the message this one replies to (WhatsApp-style).
										     Answers created from a Home/History/trip card carry a rich snapshot with
										     the actual note/media and a top-corner button that opens its card right
										     here in Chat (never navigates to Home). -->
										{#if replyTo.sentItem || replyTo.sent}
											<ChatSentQuote
												reply={replyTo}
												viewerRole={myRole}
												{otherName}
												{myColor}
												{otherColor}
												onopen={(item) => void openSentCard(item)}
												onopenlegacy={(seq) => void openLegacySentCard(seq)}
											/>
										{:else}
											<div
												class="mb-1.5 flex items-stretch gap-2 rounded-[10px] border border-[var(--hairline)] bg-[var(--paper)] px-2 py-1.5"
												data-chat-reply
											>
												<span
													class="w-[3px] shrink-0 rounded-full"
													style="background: {colorFor(replyTo.sender)};"
													aria-hidden="true"
												></span>
												<div class="min-w-0 flex-1">
													<p
														class="font-display text-[11px] font-semibold leading-none"
														style="color: {colorFor(replyTo.sender)};"
													>
														{replySender(replyTo)}
													</p>
													<p class="mt-1 flex items-center gap-1 text-[12px] leading-snug text-[var(--ink-soft)]">
														{#if replyIcon(replyTo)}
															<Icon name={replyIcon(replyTo) ?? 'note'} size={12} class="shrink-0" />
														{/if}
														<span class="line-clamp-2 break-words">{replySnippet(replyTo)}</span>
													</p>
												</div>
											</div>
										{/if}
									{/if}
									{#if primary.game}
										<ChatGameCard
											game={primary.game}
											sender={primary.sender}
											viewerRole={myRole}
											{otherName}
											onopen={() => void openGameFromChat()}
										/>
									{/if}
									{#if showAlbum}
										<div class="grid w-[320px] max-w-full grid-cols-2 gap-1" data-chat-album-grid>
											{#each visibleAlbumItems as item, itemIndex (item.id)}
												{const itemMedia = $derived(item.media)}
												{const itemUrls = $derived(mediaUrls[item.id])}
												{const overflowTile = $derived(albumOverflow > 0 && itemIndex === 3)}
												{#if itemUrls?.full && itemMedia}
													<button
														type="button"
														class="relative block aspect-square w-full overflow-hidden rounded-[10px] border border-[var(--hairline)] bg-[var(--sunken)] transition-transform active:scale-[0.98]"
														aria-label={overflowTile
															? `Open album: ${entry.messages.length} photos and videos (${albumOverflow} more)`
															: `Open ${itemMedia.kind === 'video' ? 'video' : 'photo'} ${itemIndex + 1} of ${entry.messages.length} full screen`}
														onclick={() => openViewer(entry, item.id)}
													>
														{#if itemMedia.kind === 'video'}
															<img
																src={itemUrls.thumb ?? itemUrls.full}
																alt=""
																class="h-full w-full object-cover {overflowTile ? 'opacity-55 grayscale' : ''}"
																loading="lazy"
																draggable="false"
															/>
															{#if !overflowTile}
																<span
																	class="pointer-events-none absolute inset-0 flex items-center justify-center"
																	aria-hidden="true"
																>
																	<span
																		class="flex h-9 w-9 items-center justify-center rounded-full border-2 border-white/70 bg-black/55 pl-0.5 text-white shadow-[1px_1px_0_0_rgba(0,0,0,0.25)]"
																	>
																		<Icon name="play" size={17} />
																	</span>
																</span>
															{/if}
														{:else}
															<img
																src={itemUrls.full}
																alt={item.text || `Photo ${itemIndex + 1}`}
																class="h-full w-full object-cover {overflowTile ? 'opacity-55 grayscale' : ''}"
																loading="lazy"
																draggable="false"
															/>
														{/if}
														{#if overflowTile}
															<span
																class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/45 font-display text-[26px] font-semibold leading-none text-white"
																aria-hidden="true"
															>
																+{albumOverflow}
															</span>
														{/if}
													</button>
												{:else}
													<div class="skeleton aspect-square w-full !rounded-[10px]"></div>
												{/if}
											{/each}
										</div>
									{:else if media?.kind === 'image'}
										{#if urls?.full}
											<button
												type="button"
												class="relative block w-fit max-w-full overflow-hidden rounded-[12px] border border-[var(--hairline)] transition-transform active:scale-[0.99]"
												aria-label="Open photo full screen"
												onclick={() => openViewer(entry, primary.id)}
											>
												<img
													src={urls.full}
													alt={primary.text || 'Shared attachment'}
													class="block max-h-[300px] w-auto max-w-full object-contain"
													loading="lazy"
													draggable="false"
												/>
											</button>
										{:else}
											<div class="skeleton h-40 w-52 !rounded-[12px]"></div>
										{/if}
									{:else if media?.kind === 'video'}
										{#if urls?.full}
											<div class="relative w-fit max-w-full">
												<!-- svelte-ignore a11y_media_has_caption -->
												<video
													src={urls.full}
													poster={urls.thumb ?? undefined}
													controls
													playsinline
													preload="metadata"
													class="block max-h-[320px] w-full max-w-[280px] rounded-[12px] bg-black object-contain"
													aria-label={primary.text || 'Shared video'}
												></video>
												<button
													type="button"
													class="absolute right-2 top-2 z-10 flex h-9 w-9 items-center justify-center rounded-full border-2 border-white/70 bg-black/55 text-white shadow-[1px_1px_0_0_rgba(0,0,0,0.25)] transition-transform active:scale-90"
													aria-label="Open video full screen"
													title="Open full screen"
													onclick={() => openViewer(entry, primary.id)}
												>
													<Icon name="expand" size={16} />
												</button>
											</div>
										{:else}
											<div class="skeleton h-44 w-56 !rounded-[12px]"></div>
										{/if}
									{:else if media?.kind === 'voice'}
										{#if urls?.full}
											<div class="flex items-center gap-2">
												<span
													class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)]"
													aria-hidden="true"
												>
													<Icon name="mic" size={15} />
												</span>
												<!-- svelte-ignore a11y_media_has_caption -->
												<audio
													src={urls.full}
													controls
													preload="metadata"
													class="h-9 w-[190px] max-w-full"
													aria-label="Voice message"
												></audio>
											</div>
											{#if media.durationMs}
												<p class="mt-1 text-[10px] leading-none text-[var(--ink-soft)]">
													{formatDurationMs(media.durationMs)}
												</p>
											{/if}
										{:else}
											<div class="skeleton h-10 w-56 !rounded-full"></div>
										{/if}
									{:else if media?.kind === 'sticker'}
										{#if urls?.full}
											<img
												src={urls.full}
												alt="Sticker"
												class="block h-auto max-h-[168px] w-auto max-w-[176px] object-contain drop-shadow-[2px_2px_1px_rgba(0,0,0,0.22)]"
												data-chat-sticker
												loading="lazy"
												draggable="false"
											/>
										{:else}
											<div class="skeleton h-32 w-32 !rounded-[14px]"></div>
										{/if}
									{/if}
									{#if caption}
										<p
											class="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[var(--ink)] {media
												? 'mt-2'
												: ''}"
										>
											{caption}
										</p>
									{/if}
									{/if}

									<!-- Footer on the last bubble of a same-sender group: time + status icon.
									     A bubble with a queued offline edit/delete ALWAYS restores its own footer
									     (even when later messages follow) so that status stays visible. -->
									{#if !groupedNext || pendingAction}
										<div class="mt-1 flex items-center justify-end gap-1 text-[10px] leading-none text-[var(--ink-soft)]">
											<span>{clockOf(lastMessage.createdAt)}</span>
											{#if primary.editedAt !== undefined && !deleted}
												<span title={`Edited ${clockOf(primary.editedAt)}`}>· edited</span>
											{/if}
											{#if mine && outbox.progress[lastMessage.id] !== undefined && (status === 'sending' || status === 'queued')}
												<span
													class="text-[10px] font-semibold tabular-nums text-[var(--ink-soft)]"
													data-chat-upload-progress={outbox.progress[lastMessage.id]}
												>
													{outbox.progress[lastMessage.id]}%
												</span>
											{/if}
											{#if mine && pendingAction}
												<span
													class="inline-flex items-center gap-1 rounded-full border-2 border-[var(--pop-border)] bg-[var(--butter)] px-1.5 py-0.5 font-display text-[10px] font-semibold leading-none text-[var(--on-accent)]"
													role="status"
													title="Saved on this device — it syncs when you're online"
													data-chat-pending-action={pendingAction}
												>
													<Icon name="clock" size={10} />
													{chatPendingActionLabel(pendingAction)}
												</span>
											{:else if mine}
												<span
													class="inline-flex items-center"
													role="img"
													aria-label={statusLabel(status)}
													title={statusLabel(status)}
													data-chat-status-icon={status}
												>
													{#if status === 'sending'}
														<span class="inline-block h-[2px] w-2.5 rounded-full bg-[var(--ink-soft)]"></span>
													{:else if status === 'queued'}
														<Icon name="clock" size={12} />
													{:else if status === 'failed'}
														<Icon name="alert" size={12} class="text-[var(--cherry)]" />
													{:else if status === 'sent'}
														<span class="inline-block h-2 w-2 rounded-full bg-[var(--ink-soft)]/55"></span>
													{:else if status === 'delivered'}
														<span
															class="inline-flex h-2.5 w-2.5 items-center justify-center rounded-full border-[1.5px]"
															style="border-color: {colorFor(entry.sender)};"
														>
															<span class="inline-block h-1.5 w-1.5 rounded-full bg-[var(--ink-soft)]/70"></span>
														</span>
													{:else}
														<span
															class="inline-block h-2 w-2 rounded-full"
															style="background: {colorFor(entry.sender)};"
														></span>
													{/if}
												</span>
											{/if}
										</div>
									{/if}
								</div>
							</div>

							<!-- Reaction control: at the bubble's bottom corner facing the centre of the screen
							     — left for own (right-side) bubbles, right for the other person's (left-side) bubbles.
							     Soft-deleted tombstones keep no reaction control. -->
							{#if !deleted}
							<div
								class="absolute bottom-0.5 z-10 flex items-center gap-0.5 {mine ? '-left-3' : '-right-3'}"
							>
								{#if hasReactions}
									<button
										type="button"
										class="flex items-center gap-0.5 rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)] px-1 py-0.5 text-[13px] leading-none shadow-[1px_1px_0_0_var(--pop-shadow)] transition-transform active:scale-95 disabled:opacity-50"
										aria-label={`Reactions on message from ${mine ? 'you' : otherName} — tap to react`}
										aria-expanded={reactionOpen}
										disabled={Boolean(sendingReactionId)}
										onclick={() => toggleReactionPicker(primary.id)}
									>
										{#each REACTION_ORDER[primary.sender] as role (role)}
											{const reactionEmoji = $derived(primary.reactions[role])}
											{#if reactionEmoji}
												<span
													class="flex h-5 w-5 items-center justify-center rounded-full border text-[12px]"
													style="border-color: {colorFor(role)};"
													title={`${role === myRole ? 'You' : otherName} reacted ${reactionEmoji}`}
													aria-label={`${role === myRole ? 'You' : otherName} reacted ${reactionEmoji}`}
												>
													{reactionEmoji}
												</span>
											{/if}
										{/each}
									</button>
								{:else}
									<button
										type="button"
										class="flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-[var(--hairline)] bg-[var(--card)]/95 text-[var(--ink-soft)] opacity-70 shadow-[1px_1px_0_0_var(--pop-shadow)] transition-transform hover:text-[var(--ink)] hover:opacity-100 active:scale-90 disabled:opacity-50"
										aria-label={`React to message from ${mine ? 'you' : otherName} at ${clockOf(primary.createdAt)}`}
										aria-expanded={reactionOpen}
										disabled={Boolean(sendingReactionId)}
										onclick={() => toggleReactionPicker(primary.id)}
									>
										<Icon name="smile" size={13} />
									</button>
								{/if}
							</div>
							{/if}
							</div>
						</div>

						{#if reactionOpen && !deleted}
							<div
								class="mt-2.5 flex items-center gap-0.5 rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)] px-1 py-1 shadow-[2px_2px_0_0_var(--pop-shadow)]"
								role="group"
								aria-label="Choose a reaction"
							>
								{#each CHAT_REACTIONS as emoji (emoji)}
									{const active = $derived(primary.reactions[myRole] === emoji)}
									<button
										type="button"
										class="flex h-8 w-8 items-center justify-center rounded-full text-[18px] leading-none transition-transform active:scale-90 disabled:opacity-50 {active
											? 'bg-[var(--butter)] ring-2 ring-[var(--pop-border)]'
											: 'hover:bg-[var(--sunken)]'}"
										aria-label={active ? `Remove your ${emoji} reaction` : `React with ${emoji}`}
										aria-pressed={active}
										disabled={sendingReactionId === primary.id}
										onclick={() => void toggleReaction(primary, emoji)}
									>
										{emoji}
									</button>
								{/each}
								<span class="mx-0.5 h-5 w-px bg-[var(--hairline)]" aria-hidden="true"></span>
								<button
									type="button"
									class="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-soft)] transition-transform hover:bg-[var(--sunken)] hover:text-[var(--ink)] active:scale-90"
									aria-label="Reply to this message"
									title="Reply"
									onclick={() => beginReply(primary)}
								>
									<Icon name="reply" size={16} />
								</button>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
		{#if partnerTyping && loaded && !loadError}
			<!-- Incoming typing indicator: a small bubble with bouncing dots; dies 1 s after the last signal. -->
			<div
				class="flex shrink-0 justify-start {messages.length === 0 ? 'mt-auto' : 'mt-2'}"
				data-chat-typing
				role="status"
				aria-live="polite"
			>
				<div
					class="flex items-center gap-2 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3 py-2 shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<span
						class="h-2 w-2 shrink-0 rounded-full border border-[var(--pop-border)]"
						style="background: {otherColor};"
						aria-hidden="true"
					></span>
					<span class="chat-typing-dots" aria-hidden="true">
						<span></span><span></span><span></span>
					</span>
					<span class="sr-only">{otherName} is typing…</span>
				</div>
			</div>
		{/if}
	</div>

	<!-- Composer: last flex row of the fixed-height Chat shell (above the dock via the shell's
	     bottom padding); textarea auto-grows upward. -->
	<div bind:this={composerEl} class="chat-composer relative z-20 mt-3 shrink-0">
		<div class="rounded-[24px] border-2 border-[var(--pop-border)] bg-[var(--card)] p-2.5 shadow-[3px_3px_0_0_var(--pop-shadow)]">
			{#if hasNewer && !sending && !recording && !voiceBlob}
				<button
					type="button"
					class="mb-2 flex w-full items-center justify-center gap-1 rounded-full border-2 border-[var(--pop-border)] bg-[var(--sky)] px-3 py-1.5 font-display text-[12px] font-semibold leading-none text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
					onclick={() => void jumpToLatest()}
				>
					New messages ↓
				</button>
			{/if}

			{#if replyTarget}
				<!-- WhatsApp-style reply preview above the input: coloured bar, sender, snippet, X. -->
				<div
					class="mb-2 flex items-center gap-2 rounded-[16px] border-2 border-[var(--hairline)] bg-[var(--paper)] py-2 pl-2.5 pr-1.5"
					data-chat-reply-banner
				>
					<span
						class="h-9 w-1 shrink-0 rounded-full"
						style="background: {colorFor(replyTarget.sender)};"
						aria-hidden="true"
					></span>
					<div class="min-w-0 flex-1">
						<p
							class="font-display text-[12px] font-semibold leading-tight"
							style="color: {colorFor(replyTarget.sender)};"
						>
							{replySender(replyTarget)}
						</p>
						<p class="mt-0.5 flex items-center gap-1 text-[12px] leading-snug text-[var(--ink-soft)]">
							{#if replyIcon(replyTarget)}
								<Icon name={replyIcon(replyTarget) ?? 'note'} size={12} class="shrink-0" />
							{/if}
							<span class="truncate">{replySnippet(replyTarget)}</span>
						</p>
					</div>
					<button
						type="button"
						class="icon-btn !h-8 !w-8 shrink-0"
						aria-label="Cancel reply"
						title="Cancel reply"
						onclick={cancelReply}
					>
						<Icon name="x" size={15} />
					</button>
				</div>
			{/if}

			{#if recording}
				<div
					class="flex items-center gap-2.5 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--paper)] px-3 py-2.5"
					role="status"
				>
					<span
						class="flex h-10 w-10 shrink-0 animate-pulse items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)]"
						aria-hidden="true"
					>
						<Icon name="mic" size={18} />
					</span>
					<div class="min-w-0 flex-1">
						<p class="font-display text-[16px] leading-none tabular-nums" role="timer">
							{formatDurationMs(voiceElapsedMs)}
							<span class="text-xs text-[var(--ink-soft)]">/ {formatDurationMs(LIMITS.maxVoiceDurationMs)}</span>
						</p>
						<p class="mt-1 text-[11px] text-[var(--ink-soft)]">Recording voice message…</p>
					</div>
					<button type="button" class="btn btn-sm btn-coral !px-3" onclick={stopRecording}>
						<Icon name="stop" size={15} /> Stop
					</button>
					<button
						type="button"
						class="icon-btn !h-9 !w-9 shrink-0"
						aria-label="Cancel recording"
						onclick={discardVoice}
					>
						<Icon name="x" size={16} />
					</button>
				</div>
			{:else if voiceBlob && voicePreviewUrl}
				<div class="rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--paper)] px-3 py-2.5">
					<div class="flex items-center gap-2">
						<span
							class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)]"
							aria-hidden="true"
						>
							<Icon name="mic" size={15} />
						</span>
						<!-- svelte-ignore a11y_media_has_caption -->
						<audio
							controls
							src={voicePreviewUrl}
							class="h-9 min-w-0 flex-1"
							aria-label="Voice message preview"
						></audio>
					</div>
					<div class="mt-2 flex items-center justify-between gap-2">
						<span class="text-[11px] text-[var(--ink-soft)]">
							{formatDurationMs(voiceDurationMs)} · ready to encrypt
						</span>
						<div class="flex gap-2">
							<button type="button" class="btn btn-sm btn-quiet !min-h-[36px]" disabled={sending} onclick={discardVoice}>
								Discard
							</button>
							<button
								type="button"
								class="btn btn-sm btn-primary !min-h-[36px]"
								disabled={sending || !canSend}
								onclick={() => void sendMessage()}
							>
								{#if sending}
									<span
										class="inline-block h-3.5 w-3.5 animate-spin rounded-full border-[3px] border-current border-t-transparent"
										aria-hidden="true"
									></span>
								{:else}
									<Icon name="send" size={15} />
								{/if}
								Send voice
							</button>
						</div>
					</div>
				</div>
			{:else}
				{#if attachments.length > 0}
					<div
						class="mb-2 rounded-[16px] border-2 border-[var(--hairline)] bg-[var(--paper)] p-2"
						data-chat-attachments
					>
						<div class="flex items-center justify-between gap-2 px-0.5 pb-1.5">
							<p class="min-w-0 truncate text-[11px] leading-none text-[var(--ink-soft)]">
								{#if attachments.length === 1}
									{attachments[0].file.name || (attachments[0].kind === 'video' ? 'Video' : 'Photo')} · {attachments[0].kind === 'video'
										? 'Video'
										: 'Photo'} · encrypted before sending
								{:else}
									{attachments.length} photos &amp; videos · encrypted before sending
								{/if}
							</p>
							{#if attachments.length > 1}
								<button
									type="button"
									class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold text-[var(--ink-soft)] hover:bg-[var(--sunken)] hover:text-[var(--ink)] disabled:opacity-50"
									disabled={sending}
									onclick={clearAttachment}
								>
									Clear all
								</button>
							{/if}
						</div>
						<div class="flex gap-1.5 overflow-x-auto pb-0.5">
							{#each attachments as item (item.key)}
								<div class="relative h-16 w-16 shrink-0">
									{#if item.kind === 'video'}
										<!-- svelte-ignore a11y_media_has_caption -->
										<video
											src={`${item.previewUrl}#t=0.1`}
											muted
											playsinline
											preload="metadata"
											class="h-16 w-16 rounded-[10px] border border-[var(--hairline)] bg-black object-cover"
											aria-label="Selected video preview"
										></video>
										<span
											class="pointer-events-none absolute bottom-1 left-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-white"
											aria-hidden="true"
										>
											<Icon name="video" size={11} />
										</span>
									{:else}
										<img
											src={item.previewUrl}
											alt="Selected preview"
											class="h-16 w-16 rounded-[10px] border border-[var(--hairline)] object-cover"
										/>
									{/if}
									<button
										type="button"
										class="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)] text-[var(--ink)] shadow-[1px_1px_0_0_var(--pop-shadow)] disabled:opacity-50"
										aria-label={`Remove ${item.file.name || (item.kind === 'video' ? 'video' : 'photo')}`}
										title="Remove"
										disabled={sending}
										onclick={() => removeAttachment(item.key)}
									>
										<Icon name="x" size={12} />
									</button>
								</div>
							{/each}
						</div>
					</div>
				{/if}

				{#if attachMenuOpen}
					<div
						class="mb-2 grid grid-cols-3 gap-1.5 rounded-[16px] border-2 border-dashed border-[var(--hairline)] bg-[var(--paper)] p-1.5"
						role="group"
						aria-label="Add an attachment"
					>
						<button
							type="button"
							class="btn btn-sm !min-h-[40px] !px-2 !text-[12px]"
							disabled={sending}
							onclick={() => libraryInput?.click()}
						>
							<Icon name="image" size={16} /> Photo / video
						</button>
						<button
							type="button"
							class="btn btn-sm btn-sky !min-h-[40px] !px-2 !text-[12px]"
							disabled={sending}
							onclick={() => cameraInput?.click()}
						>
							<Icon name="camera" size={16} /> Take photo
						</button>
						<button
							type="button"
							class="btn btn-sm btn-sky !min-h-[40px] !px-2 !text-[12px]"
							disabled={sending}
							onclick={() => recordVideoInput?.click()}
						>
							<Icon name="video" size={16} /> Record video
						</button>
					</div>
				{/if}

				<!-- Textarea on its own row; Send lives in the bottom toolbar alongside + and mic. -->
				<div class="flex items-end">
					<textarea
						bind:this={textareaEl}
						id="chat-input"
						rows="1"
						class="chat-input block w-full min-w-0 resize-none border-0 bg-transparent px-1.5 py-2 text-[16px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-soft)] focus:outline-none disabled:opacity-60"
						placeholder="Message…"
						maxlength={MAX_TEXT}
						value={draft}
						oninput={onDraftInput}
						onkeydown={onInputKeydown}
						onfocus={() => closeStickerPanel()}
						aria-label="Message"
					></textarea>
				</div>
				<div class="mt-1 flex items-center justify-between gap-2">
					<div class="flex min-w-0 items-center gap-0.5">
						<button
							type="button"
							class="icon-btn !h-10 !w-10"
							aria-label="Add photo or video"
							aria-expanded={attachMenuOpen}
							disabled={sending}
							onclick={toggleAttachMenu}
						>
							<Icon name="plus" size={19} />
						</button>
						<button
							type="button"
							class="icon-btn !h-10 !w-10"
							aria-label={voiceStarting ? 'Starting microphone…' : 'Record voice message'}
							disabled={sending || voiceStarting}
							onclick={() => void startRecording()}
						>
							<Icon name="mic" size={19} />
						</button>
						<button
							type="button"
							class="icon-btn !h-10 !w-10 {stickerPanelOpen
								? 'border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
								: ''}"
							aria-label="Stickers"
							title="Stickers"
							aria-expanded={stickerPanelOpen}
							aria-controls="chat-sticker-panel"
							disabled={sending || voiceStarting}
							onclick={toggleStickerPanel}
						>
							<Icon name="image" size={19} />
						</button>
						{#if sending}
							<span class="ml-1 truncate text-[11px] leading-none text-[var(--ink-soft)]" role="status">
								{sendStageLabel || 'Sending…'}
							</span>
						{/if}
					</div>
					<button
						type="button"
						class="btn btn-primary !h-10 !min-h-[40px] !w-10 shrink-0 !rounded-[14px] !p-0"
						disabled={!canSend || sending}
						aria-label="Send message"
						title="Send"
						onmousedown={(event) => event.preventDefault()}
						onclick={() => void sendMessage()}
					>
						{#if sending}
							<span
								class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
								aria-hidden="true"
							></span>
						{:else}
							<Icon name="send" size={18} />
						{/if}
					</button>
				</div>
			{/if}

			{#if voiceError}
				<p class="mt-2 text-xs font-medium text-[var(--cherry)]" role="alert">{voiceError}</p>
			{/if}
			{#if composerError}
				<p
					class="mt-2 rounded-[12px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-xs font-medium"
					role="alert"
				>
					{composerError}
				</p>
			{/if}
		</div>
		{#if stickerPanelOpen}
			<div id="chat-sticker-panel" class="mt-2">
				<StickerPanel
					busy={sending || recording || voiceStarting}
					onsend={sendSticker}
					onadd={() => stickerInputEl?.click()}
					onclose={closeStickerPanel}
				/>
			</div>
		{/if}
		{#if syncError}
			<p class="mt-1.5 text-center text-[11px] leading-snug text-[var(--ink-soft)]" role="status">{syncError}</p>
		{/if}
	</div>

	<!-- Pickers: library (photos + videos), native camera (photo), native camcorder (video). -->
	<input
		bind:this={libraryInput}
		type="file"
		accept="image/*,video/*"
		multiple
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		onchange={onAttachmentPicked}
	/>
	<input
		bind:this={cameraInput}
		type="file"
		accept="image/*"
		capture="environment"
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		onchange={onAttachmentPicked}
	/>
	<input
		bind:this={recordVideoInput}
		type="file"
		accept="video/*"
		capture="environment"
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		onchange={onAttachmentPicked}
	/>
	<!-- Sticker gallery picker (no `capture`: the device gallery/photo picker opens). -->
	<input
		bind:this={stickerInputEl}
		type="file"
		accept="image/*"
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		onchange={onStickerFilePicked}
	/>

	{#if stickerCropFile}
		<StickerCropper file={stickerCropFile} onclose={closeStickerCropper} onsave={saveStickerBlob} />
	{/if}

	<!-- Own-message action sheet: long-press / right-click a bubble → Edit / Delete. -->
	<Sheet open={messageDialog !== null} title={dialogTitle} onclose={closeMessageDialog}>
		{#if messageDialog && dialogMessage}
			{#if messageDialog.mode === 'actions'}
				<div data-chat-message-dialog="actions">
					<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
						{#if dialogMessage.media?.kind === 'sticker'}
							Delete this sticker for both of you. It stays in the chat as
							<span class="italic">“{CHAT_DELETED_TEXT}”</span>.
						{:else}
							Edit the text or delete it for both of you. Deleted messages stay in the chat as
							<span class="italic">“{CHAT_DELETED_TEXT}”</span>.
						{/if}
					</p>
					{#if dialogError}
						<p
							class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
							role="alert"
						>
							{dialogError}
						</p>
					{/if}
					<div class="mt-4 grid gap-2">
						{#if dialogMessage.media?.kind !== 'sticker' && dialogMessage.status !== 'failed'}
							<button
								type="button"
								class="btn btn-block !justify-start"
								data-chat-action="edit"
								disabled={dialogBusy !== null}
								onclick={() => openEditDialog(dialogMessage)}
							>
								<Icon name="pencil" size={18} /> Edit message
							</button>
						{/if}
						<button
							type="button"
							class="btn btn-danger btn-block !justify-start"
							data-chat-action="delete"
							disabled={dialogBusy !== null}
							onclick={() => void deleteMessageWithDialog()}
						>
							{#if dialogBusy === 'delete'}
								<span
									class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
									aria-hidden="true"
								></span>
								Deleting…
							{:else}
								<Icon name="trash" size={18} />
								{dialogMessage.media?.kind === 'sticker' ? 'Delete sticker' : 'Delete message'}
							{/if}
						</button>
					</div>
				</div>
			{:else}
				<form
					class="mt-1"
					data-chat-message-dialog="edit"
					onsubmit={(event) => {
						event.preventDefault();
						void saveMessageEdit();
					}}
				>
					<label class="field-label" for="chat-edit-text">
						{dialogMessage.media ? 'Caption' : 'Message'}
					</label>
					<textarea
						bind:this={dialogInputEl}
						id="chat-edit-text"
						rows="3"
						class="input min-h-[96px] resize-y"
						maxlength={MAX_TEXT}
						placeholder={dialogMessage.media ? 'Add a caption…' : 'Message…'}
						value={dialogEditText}
						oninput={(event) => {
							dialogEditText = event.currentTarget.value;
							dialogError = null;
						}}
						onkeydown={onDialogEditKeydown}
						disabled={dialogBusy !== null}
						aria-describedby="chat-edit-hint"
					></textarea>
					<div
						id="chat-edit-hint"
						class="mt-1.5 flex items-start justify-between gap-2 text-[11px] leading-snug text-[var(--ink-soft)]"
					>
						<span>
							{dialogMessage.media
								? 'Caption is optional for photos, videos and voice notes.'
								: 'Ctrl + Enter saves.'}
						</span>
						<span class="shrink-0 tabular-nums">{dialogEditText.length}/{MAX_TEXT}</span>
					</div>
					{#if dialogError}
						<p
							class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
							role="alert"
						>
							{dialogError}
						</p>
					{/if}
					<div class="mt-4 flex gap-2">
						<button
							type="button"
							class="btn flex-1"
							disabled={dialogBusy !== null}
							onclick={backToMessageActions}
						>
							Back
						</button>
						<button
							type="submit"
							class="btn btn-primary flex-1"
							data-chat-action="save-edit"
							disabled={!dialogCanSave}
						>
							{#if dialogBusy === 'edit'}
								<span
									class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
									aria-hidden="true"
								></span>
								Saving…
							{:else}
								<Icon name="check" size={17} /> Save
							{/if}
						</button>
					</div>
				</form>
			{/if}
		{:else if messageDialog}
			<div data-chat-message-dialog="unavailable">
				<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
					This message is no longer available on this device.
				</p>
				<button type="button" class="btn btn-block mt-4" onclick={closeMessageDialog}>Close</button>
			</div>
		{/if}
	</Sheet>

	<!-- Original item card from a quoted "Answer in chat" reply: opens as a sheet above Chat,
	     so the Chat tab and its history entry stay put. -->
	<Sheet open={sentCard !== null} title={sentCardTitle} onclose={closeSentCard}>
		{#if sentCard}
			<div data-chat-sent-card data-chat-sent-card-source={sentCard.item.source}>
				{#if sentCard.missing}
					<div
						class="rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] p-4"
						role="status"
						data-chat-sent-card-missing
					>
						<div class="flex items-center gap-3">
							<span
								class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] text-[var(--ink-soft)]"
								aria-hidden="true"
							>
								<Icon name="trash" size={19} />
							</span>
							<div class="min-w-0">
								<p class="font-display text-[17px] leading-tight">This item was deleted</p>
								<p class="mt-0.5 text-sm leading-snug text-[var(--ink-soft)]">
									It's no longer on the server. The quote in Chat keeps its saved snapshot.
								</p>
							</div>
						</div>
					</div>
				{:else if sentCardMessage}
					<MessageDetail
						message={sentCardMessage}
						viewerRole={myRole}
						{otherName}
						senderColor={colorFor(sentCardMessage.sender)}
						{myColor}
						{otherColor}
						canDelete={true}
						busy={sentCardBusy}
						ondelete={() => void deleteSentCard()}
						onfavorite={favoriteSentCard}
					/>
				{:else if sentCardTrip}
					<TripImageDetail
						image={sentCardTrip.image}
						trip={{ id: sentCardTrip.id, title: sentCardTrip.title, kind: sentCardTrip.kind }}
						viewerRole={myRole}
						{otherName}
						{myColor}
						{otherColor}
						canDelete={sentCardTrip.kind === 'duo' || sentCardTrip.image.addedBy === myRole}
						busy={sentCardBusy}
						showOpenTrip={true}
						ondelete={() => void deleteSentCard()}
						onfavorite={favoriteSentTripImage}
					/>
				{/if}
			</div>
		{/if}
	</Sheet>

	{#if viewer}
		<MediaViewer items={viewer.items} index={viewer.index} onclose={closeViewer} />
	{/if}

	<MediaTooBigDialog controller={tooBig} oncompress={onTooBigCompress} />
</div>
