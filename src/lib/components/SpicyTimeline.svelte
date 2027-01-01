<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { confirmAction } from '#lib/client/confirm.ts';
	import { formatBytes, formatClock, dayLabel, formatDurationMs } from '#lib/client/format.ts';
	import { isVideoFile } from '#lib/client/images.ts';
	import { readLiveEvent } from '#lib/client/live-events.ts';
	import { LIVE_EVENT_NAME } from '#lib/shared/live-events.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { prepareSpicyImage, prepareSpicyVideo } from '#lib/client/spicy-images.ts';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import {
		budgetForEncryptedBlob,
		budgetForEncryptedLarge,
		encryptedBlobBytes,
		encryptedLargeBytes,
		formatLimitBytes,
		multipartRequestBytes
	} from '#lib/shared/upload-limits.ts';
	import { TooBigController, serverUploadLimit } from '#lib/client/upload-guard.svelte.ts';
	import { groupByDay } from '#lib/shared/day-group.ts';
	import {
		likeFilterValue,
		likesAriaSuffix,
		matchesLikeFilter,
		type LikeFilter,
		type LikeFilterState
	} from '#lib/shared/likes.ts';
	import { ratingColor } from '#lib/shared/rating-color.ts';
	import { normalizeSpicyMeta } from '#lib/shared/spicy-meta.ts';
	import {
		bytesToBlob,
		decryptLargeBlob,
		decryptRaw,
		decryptString,
		encryptBlob,
		encryptLargeBlob,
		encryptString
	} from '#lib/shared/spicy-crypto.ts';
	import { videoExtension } from '#lib/shared/media.ts';
	import type {
		Role,
		SpicyImageMeta,
		SpicyItem,
		SpicyItemsResponse
	} from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';
	import LikeBadges from './LikeBadges.svelte';
	import LikeSummary from './LikeSummary.svelte';
	import MediaTooBigDialog from './MediaTooBigDialog.svelte';
	import UploadProgressBar from './UploadProgressBar.svelte';
	import Pip from './Pip.svelte';
	import Sheet from './Sheet.svelte';
	import StorageFootprint from './StorageFootprint.svelte';

	// The Spicy Timeline: encrypted photos and videos listed newest first, grouped by day like
	// History. Ciphertext is fetched from /api/v1/spicy/items/{id}/{thumb|meta|full} and decrypted
	// in memory with the unlocked content key; decrypted blobs are shown through blob: URLs that
	// are revoked when this component unmounts / the detail closes (unmount happens on lock or
	// leaving the section). Video payloads use chunked AES-GCM (`encryptLargeBlob` /
	// `decryptLargeBlob`) and their encrypted metadata says kind: 'video' + the playable MIME.

	const MAX_BATCH = 12;

	let me = $derived(session.me);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner && me.partner.claimed ? me.partner.displayName : 'your person');
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let otherColor = $derived(me?.partner?.accentColor ?? DEFAULT_ACCENTS[otherRole]);
	function colorFor(role: Role): string {
		return role === myRole ? myColor : otherColor;
	}

	let nowMs = $state(Date.now());

	// ---- timeline list + decrypted caches (memory only)
	let items = $state<SpicyItem[]>([]);
	let metas = $state<Record<string, SpicyImageMeta>>({});
	let metaFailed = $state<Record<string, boolean>>({});
	let thumbs = $state<Record<string, string>>({});
	let decodeErrors = $state<Record<string, boolean>>({});
	let itemsLoaded = $state(false);
	let itemsLoading = $state(false);
	let itemsError = $state<string | null>(null);
	let hasMore = $state(false);
	let nextCursor = $state<string | null>(null);

	// ---- per-person likes (flames, like the History timeline): "Liked by you" / "Liked by <name>"
	// can be combined — both pressed = only pictures liked by both people. The server filters the
	// list (`likedBy=me|other|both`), so paging + decryption only ever cover matching pictures.
	let likeByYou = $state(false);
	let likeByOther = $state(false);
	let likeFilterState = $derived<LikeFilterState>({ you: likeByYou, other: likeByOther });
	let activeLikeFilter = $derived<LikeFilter | null>(likeFilterValue(likeFilterState));
	let likingId = $state<string | null>(null);
	/** Bumped on every fresh list load (filter change / retry) so stale responses + decodes are ignored. */
	let loadToken = 0;

	/** Every decrypted blob: URL created here so lock/unmount can revoke them all. */
	const objectUrls = new Set<string>();
	let disposed = false;

	function trackUrl(url: string): string {
		objectUrls.add(url);
		return url;
	}

	function revokeUrl(url: string | null | undefined): void {
		if (!url) return;
		try {
			URL.revokeObjectURL(url);
		} catch {
			// ignore
		}
		objectUrls.delete(url);
	}

	function requireKey(): CryptoKey {
		const key = spicy.key;
		if (!key) throw new Error('Spicy is locked.');
		return key;
	}

	async function fetchCipher(path: string): Promise<Uint8Array> {
		const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
		if (res.status === 401) window.dispatchEvent(new CustomEvent('am:unauthorized'));
		if (!res.ok) throw new Error(`Request failed (${res.status}).`);
		return new Uint8Array(await res.arrayBuffer());
	}

	async function loadItems(initial: boolean): Promise<void> {
		if (!initial && (itemsLoading || !hasMore || !nextCursor)) return;
		const token = initial ? ++loadToken : loadToken;
		const filter = activeLikeFilter;
		itemsLoading = true;
		if (initial) itemsError = null;
		try {
			const query = `limit=${LIMITS.spicyPageDefault}${
				!initial && nextCursor ? `&before=${encodeURIComponent(nextCursor)}` : ''
			}${filter ? `&likedBy=${filter}` : ''}`;
			const res = await api.get<SpicyItemsResponse>(`/api/v1/spicy/items?${query}`);
			if (disposed || token !== loadToken) return;
			if (initial) {
				for (const url of Object.values(thumbs)) revokeUrl(url);
				items = res.items;
				thumbs = {};
				metas = {};
				metaFailed = {};
				decodeErrors = {};
			} else {
				const known = new Set(items.map((item) => item.id));
				const fresh = res.items.filter((item) => !known.has(item.id));
				items = [...items, ...fresh];
				void decodeItems(fresh, token);
			}
			hasMore = res.hasMore;
			nextCursor = res.nextCursor;
			itemsLoaded = true;
			if (initial) void decodeItems(res.items, token);
		} catch (err) {
			if (disposed || token !== loadToken) return;
			if (initial) {
				for (const url of Object.values(thumbs)) revokeUrl(url);
				items = [];
				thumbs = {};
				metas = {};
				metaFailed = {};
				decodeErrors = {};
				hasMore = false;
				nextCursor = null;
				itemsError = errorMessage(err, "Couldn't load Spicy items.");
				itemsLoaded = true;
			} else {
				toasts.show(errorMessage(err, "Couldn't load older items."), 'error');
			}
		} finally {
			if (token === loadToken) itemsLoading = false;
		}
	}

	/**
	 * Content-free SSE doorbell: pull the newest page and prepend any new items (decrypting only
	 * those) / refresh known items' like + rating fields, without resetting the whole list.
	 */
	async function refreshNewest(): Promise<void> {
		if (disposed || adding || itemsLoading || !spicy.unlocked || addOpen) return;
		const token = loadToken;
		const filter = activeLikeFilter;
		try {
			const query = `limit=${LIMITS.spicyPageDefault}${filter ? `&likedBy=${filter}` : ''}`;
			const res = await api.get<SpicyItemsResponse>(`/api/v1/spicy/items?${query}`);
			if (disposed || token !== loadToken) return;
			const known = new Set(items.map((item) => item.id));
			const fresh = res.items.filter((item) => !known.has(item.id));
			const byId = new Map(res.items.map((item) => [item.id, item]));
			let changed = false;
			const merged = items.map((item) => {
				const next = byId.get(item.id);
				if (!next) return item;
				if (JSON.stringify(next) === JSON.stringify(item)) return item;
				changed = true;
				return next;
			});
			if (fresh.length > 0) {
				items = [...fresh, ...merged];
				itemsLoaded = true;
				void decodeItems(fresh, token);
			} else if (changed) {
				items = merged;
			}
			if (detail) {
				const freshDetail = byId.get(detail.id);
				if (freshDetail && JSON.stringify(freshDetail) !== JSON.stringify(detail)) detail = freshDetail;
			}
		} catch {
			// transient — the next doorbell or full reload retries
		}
	}

	/** Content-free SSE doorbell: new Spicy content/note was committed by the other person. */
	function onLiveEvent(event: Event): void {
		if (disposed || readLiveEvent(event)?.type !== 'spicy') return;
		void refreshNewest();
	}

	/** Toggle one of the timeline's like filters ("Liked by you" / "Liked by <name>"). */
	function toggleLikeFilter(which: 'you' | 'other'): void {
		if (itemsLoading) return;
		if (which === 'you') likeByYou = !likeByYou;
		else likeByOther = !likeByOther;
		void loadItems(true);
	}

	/** Clear both like filter buttons (back to all Spicy items). */
	function clearLikeFilters(): void {
		if (itemsLoading) return;
		likeByYou = false;
		likeByOther = false;
		void loadItems(true);
	}

	/** Decrypt thumbnails + metadata for a page of items (3 at a time), then show them. */
	async function decodeItems(list: SpicyItem[], token: number): Promise<void> {
		if (list.length === 0) return;
		const sessionAtStart = spicy.sessionId;
		const queue = [...list];
		const stale = () =>
			disposed || !spicy.unlocked || spicy.sessionId !== sessionAtStart || token !== loadToken;
		const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
			while (queue.length > 0) {
				const item = queue.shift();
				if (!item || stale()) return;
				try {
					const key = spicy.key;
					if (!key) return;
					const [thumbCipher, metaCipher] = await Promise.all([
						fetchCipher(`/api/v1/spicy/items/${item.id}/thumb`),
						fetchCipher(`/api/v1/spicy/items/${item.id}/meta`)
					]);
					if (stale()) return;
					// Metadata first (caption, dimensions, and photo-vs-video + MIME for videos) — small
					// JSON inside ciphertext. Older photos simply have no kind and normalise to 'image'.
					try {
						const parsed = JSON.parse(await decryptString(key, metaCipher)) as unknown;
						metas = { ...metas, [item.id]: normalizeSpicyMeta(parsed) };
					} catch {
						metaFailed = { ...metaFailed, [item.id]: true };
					}
					if (stale()) return;
					const thumbPlain = await decryptRaw(key, thumbCipher);
					if (stale()) return;
					const url = trackUrl(URL.createObjectURL(bytesToBlob(thumbPlain, 'image/jpeg')));
					thumbs = { ...thumbs, [item.id]: url };
				} catch {
					if (!stale()) decodeErrors = { ...decodeErrors, [item.id]: true };
				}
			}
		});
		await Promise.all(workers);
	}

	let grouped = $derived(groupByDay(items, (item) => item.createdAt, nowMs));

	function itemWhen(iso: string): string {
		return `${dayLabel(iso, nowMs)} · ${formatClock(iso)}`;
	}

	function isVideoItem(item: SpicyItem): boolean {
		return metas[item.id]?.kind === 'video';
	}

	function tileAria(item: SpicyItem): string {
		const who = item.addedBy === myRole ? 'you' : otherName;
		const kind = isVideoItem(item) ? 'video' : 'photo';
		const ratingSuffix = item.rating !== null ? ` · rated ${item.rating}/5` : '';
		return `Spicy ${kind} from ${who}, ${itemWhen(item.createdAt)}${decodeErrors[item.id] ? ", couldn't decrypt" : ''}${ratingSuffix}${likesAriaSuffix(item.likes, myRole, otherName)}`;
	}

	// ---- spiciness rating (0–5, whole steps): only the person who did NOT add the picture can rate
	// it; the uploader only sees the grade the other person gave. In the sheet the grades are the
	// app's round colour swatches (0 blue → 5 red) — tap one to save it, no slider.
	const RATING_STEPS = Array.from(
		{ length: LIMITS.spicyRatingMax - LIMITS.spicyRatingMin + 1 },
		(_, index) => LIMITS.spicyRatingMin + index
	);
	/** The draft/selected grade in the open sheet (null = not graded yet). */
	let ratingDraft = $state<number | null>(null);
	let ratingSaving = $state(false);

	/** Save the open photo's spiciness grade (0–5) for the signed-in non-uploader. */
	async function rateDetail(rating: number): Promise<void> {
		const item = detail;
		if (!item || ratingSaving) return;
		if (item.addedBy === myRole) return; // the uploader can't grade their own picture
		if (item.rating === rating) return; // already that grade — nothing to save
		if (!navigator.onLine || session.readOnly) {
			toasts.show("You're offline — ratings need a connection.", 'error');
			return;
		}
		ratingDraft = rating;
		ratingSaving = true;
		try {
			const res = await api.patch<{ item: SpicyItem }>(`/api/v1/spicy/items/${item.id}/rating`, {
				rating
			});
			if (disposed) return;
			const updated = res.item;
			items = items.map((entry) =>
				entry.id === updated.id ? { ...entry, rating: updated.rating } : entry
			);
			if (detail?.id === updated.id) {
				detail = { ...detail, rating: updated.rating };
				ratingDraft = updated.rating;
			}
			toasts.show(`Rated ${updated.rating}/5`, 'success');
		} catch (err) {
			if (detail?.id === item.id) ratingDraft = detail.rating;
			toasts.show(errorMessage(err, "Couldn't save that rating."), 'error');
		} finally {
			ratingSaving = false;
		}
	}

	/** Flame / unflame a Spicy photo as the signed-in person; keeps the list + open sheet in sync. */
	async function favoriteDetail(item: SpicyItem, favorite: boolean): Promise<void> {
		if (likingId) return;
		if (!navigator.onLine || session.readOnly) {
			toasts.show("You're offline — likes need a connection.", 'error');
			return;
		}
		likingId = item.id;
		try {
			const res = await api.patch<{ item: SpicyItem }>(`/api/v1/spicy/items/${item.id}/favorite`, {
				favorite
			});
			if (disposed) return;
			const updated = res.item;
			const matches = activeLikeFilter
				? matchesLikeFilter(updated.likes, myRole, likeFilterState)
				: true;
			const has = items.some((entry) => entry.id === updated.id);
			if (!matches) {
				items = items.filter((entry) => entry.id !== updated.id);
			} else if (has) {
				items = items.map((entry) =>
					entry.id === updated.id
						? { ...entry, favorite: updated.favorite, likes: updated.likes }
						: entry
				);
			} else {
				// Re-liked while its filter is active: put it back in newest-first order.
				const byNewest = (a: SpicyItem, b: SpicyItem) =>
					Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
				items = [...items, updated].sort(byNewest);
			}
			if (detail?.id === updated.id) {
				detail = { ...detail, favorite: updated.favorite, likes: updated.likes };
			}
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that like."), 'error');
		} finally {
			likingId = null;
		}
	}

	// ---- detail sheet (decrypts the full photo/video on demand)
	let detail = $state<SpicyItem | null>(null);
	let detailUrl = $state<string | null>(null);
	let detailLoading = $state(false);
	let detailError = $state<string | null>(null);
	let deleting = $state(false);
	let detailMeta = $derived(detail ? metas[detail.id] : undefined);
	let detailVideo = $derived(detailMeta?.kind === 'video');

	async function loadDetail(item: SpicyItem): Promise<void> {
		detailError = null;
		detailLoading = true;
		if (detailUrl) {
			revokeUrl(detailUrl);
			detailUrl = null;
		}
		const current = () => !disposed && detail?.id === item.id && spicy.unlocked;
		try {
			const key = requireKey();
			// Make sure the metadata is decrypted (it says photo vs video and the video MIME).
			let meta: SpicyImageMeta | undefined = metas[item.id];
			if (!meta || metaFailed[item.id]) {
				try {
					const metaCipher = await fetchCipher(`/api/v1/spicy/items/${item.id}/meta`);
					if (!current()) return;
					meta = normalizeSpicyMeta(JSON.parse(await decryptString(key, metaCipher)));
					metas = { ...metas, [item.id]: meta };
					if (metaFailed[item.id]) {
						const next = { ...metaFailed };
						delete next[item.id];
						metaFailed = next;
					}
				} catch {
					meta = undefined;
				}
			}
			if (!current()) return;
			const cipher = await fetchCipher(`/api/v1/spicy/items/${item.id}/full`);
			if (!current()) return;
			let blob: Blob;
			if (meta?.kind === 'video') {
				// Videos are chunked AES-GCM; decrypt into a video/* Blob for the <video> element.
				blob = await decryptLargeBlob(key, cipher, meta.mime || 'video/mp4');
			} else {
				// Photos are single-shot AES-GCM (IV || ciphertext + tag) decoded as JPEG.
				blob = bytesToBlob(await decryptRaw(key, cipher), 'image/jpeg');
			}
			if (!current()) return;
			detailUrl = trackUrl(URL.createObjectURL(blob));
		} catch {
			if (!disposed && detail?.id === item.id) detailError = "Couldn't decrypt this Spicy item.";
		} finally {
			if (detail?.id === item.id) detailLoading = false;
		}
	}

	function openDetail(item: SpicyItem): void {
		if (detailUrl) {
			revokeUrl(detailUrl);
			detailUrl = null;
		}
		detail = item;
		detailError = null;
		ratingDraft = item.rating;
		ratingSaving = false;
		void loadDetail(item);
	}

	function closeDetail(): void {
		if (deleting) return;
		detail = null;
		detailLoading = false;
		detailError = null;
		if (detailUrl) {
			revokeUrl(detailUrl);
			detailUrl = null;
		}
	}

	async function deleteDetail(): Promise<void> {
		const item = detail;
		if (!item || deleting) return;
		const noun = detailVideo ? 'video' : 'photo';
		if (
			!(await confirmAction({
				title: `Delete ${noun}?`,
				message: `Delete this Spicy ${noun} for both of you? This cannot be undone.`,
				confirmLabel: 'Delete',
				tone: 'danger'
			}))
		) {
			return;
		}
		deleting = true;
		try {
			await api.del(`/api/v1/spicy/items/${item.id}`);
			items = items.filter((entry) => entry.id !== item.id);
			revokeUrl(thumbs[item.id]);
			const nextThumbs = { ...thumbs };
			delete nextThumbs[item.id];
			thumbs = nextThumbs;
			const nextMetas = { ...metas };
			delete nextMetas[item.id];
			metas = nextMetas;
			const nextFailed = { ...metaFailed };
			delete nextFailed[item.id];
			metaFailed = nextFailed;
			const nextErrors = { ...decodeErrors };
			delete nextErrors[item.id];
			decodeErrors = nextErrors;
			closeDetailNow();
			toasts.show('Deleted');
		} catch (err) {
			toasts.show(errorMessage(err, `Couldn't delete that ${detailVideo ? 'video' : 'photo'}.`), 'error');
		} finally {
			deleting = false;
		}
	}

	function closeDetailNow(): void {
		detail = null;
		detailLoading = false;
		detailError = null;
		if (detailUrl) {
			revokeUrl(detailUrl);
			detailUrl = null;
		}
	}

	// ---- add sheet (prepare + encrypt + upload on the device)
	interface PendingFile {
		file: File;
		previewUrl: string;
		video: boolean;
	}
	let addOpen = $state(false);
	let addFileInput = $state<HTMLInputElement | undefined>(undefined);
	let addCameraInput = $state<HTMLInputElement | undefined>(undefined);
	let addRecordInput = $state<HTMLInputElement | undefined>(undefined);
	let pending = $state<PendingFile[]>([]);
	let caption = $state('');
	let adding = $state(false);
	let addProgress = $state('');
	/** 0–100 while a video compresses / an item uploads (null during encryption). */
	let addPercent = $state<number | null>(null);
	/** "This media is too big" preflight dialog (server per-request body limit). */
	const tooBig = new TooBigController();
	/** Re-compresses the pending item paused on the too-big dialog (set by submitAdd). */
	let tooBigCompressHandler: (() => Promise<void>) | null = null;
	let addError = $state<string | null>(null);

	async function onTooBigCompress(): Promise<void> {
		if (!tooBigCompressHandler) return;
		tooBig.setBusy(true, null);
		tooBig.setProgress(null);
		try {
			await tooBigCompressHandler();
		} catch (err) {
			tooBig.setBusy(
				false,
				err instanceof Error && err.message ? err.message : "Couldn't compress that item enough."
			);
		}
	}

	const pendingPreviewUrls = new Set<string>();

	function trackPendingPreview(url: string): string {
		pendingPreviewUrls.add(url);
		return url;
	}

	function revokePendingPreview(url: string): void {
		try {
			URL.revokeObjectURL(url);
		} catch {
			// ignore
		}
		pendingPreviewUrls.delete(url);
	}

	function clearPending(): void {
		for (const entry of pending) revokePendingPreview(entry.previewUrl);
		pending = [];
	}

	function openAdd(): void {
		addError = null;
		addProgress = '';
		addPercent = null;
		addOpen = true;
	}

	function closeAdd(): void {
		if (adding) return;
		addOpen = false;
		addError = null;
		addProgress = '';
		addPercent = null;
		clearPending();
		caption = '';
	}

	function addPickedFiles(incoming: File[]): void {
		if (incoming.length === 0) return;
		addError = null;
		const maxVideoMb = Math.round(LIMITS.maxVideoUploadBytes / (1024 * 1024));
		const tooLargeVideo = incoming.some(
			(file) => isVideoFile(file) && file.size > LIMITS.maxVideoUploadBytes
		);
		// Oversized videos are skipped (they never reach compression/encryption/upload); others continue.
		const usable = incoming.filter(
			(file) => !(isVideoFile(file) && (file.size <= 0 || file.size > LIMITS.maxVideoUploadBytes))
		);
		const room = MAX_BATCH - pending.length;
		const accepted = usable.slice(0, Math.max(0, room));
		if (tooLargeVideo) {
			addError = `That video is too large — videos can be up to ${maxVideoMb} MB.`;
		} else if (incoming.length > accepted.length) {
			addError = `You can add up to ${MAX_BATCH} photos or videos at a time.`;
		}
		const next: PendingFile[] = accepted.map((file) => ({
			file,
			video: isVideoFile(file),
			previewUrl: trackPendingPreview(URL.createObjectURL(file))
		}));
		pending = [...pending, ...next];
	}

	function onAddPicked(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		// Copy the FileList before clearing the input — clearing empties the live FileList too.
		const picked = Array.from(input.files ?? []);
		input.value = '';
		addPickedFiles(picked);
	}

	function removePending(index: number): void {
		if (adding) return;
		const entry = pending[index];
		if (!entry) return;
		revokePendingPreview(entry.previewUrl);
		pending = pending.filter((_, i) => i !== index);
	}

	async function submitAdd(): Promise<void> {
		if (adding || pending.length === 0) return;
		adding = true;
		addError = null;
		addProgress = '';
		addPercent = null;
		let added = 0;
		try {
			const key = requireKey();
			const text = caption.trim().slice(0, LIMITS.spicyCaptionMax);
			while (pending.length > 0) {
				const current = pending[0];
				const total = added + pending.length;
				let meta!: SpicyImageMeta;
				let fullCipher: Blob;
				let thumbCipher: Blob;
				let metaPlain: Uint8Array;
				let fullPlain!: Blob;
				let thumbPlain!: Blob;
				let localThumb!: Blob;
				/** Prepare (or re-prepare under a tighter budget) the plaintext blobs for this item. */
				const preparePlain = async (
					maxEdgesBytes: number | undefined,
					onProgress?: (fraction: number) => void
				): Promise<void> => {
					if (current.video) {
						// Videos: compressed to the 1080p/FHD box (≤ 60 MB / tighter budget) in chunked
						// AES-GCM + canvas poster JPEG + encrypted JSON meta.
						const prepared = await prepareSpicyVideo(current.file, {
							...(maxEdgesBytes !== undefined ? { maxBytes: maxEdgesBytes } : {}),
							onProgress:
								onProgress ??
								((fraction) => {
									addPercent = Math.min(99, Math.round(fraction * 100));
									addProgress = `Compressing video ${addPercent}%…`;
								})
						});
						meta = {
							v: 1,
							caption: text,
							width: prepared.width,
							height: prepared.height,
							kind: 'video',
							mime: prepared.mime,
							durationSec: prepared.durationSec
						};
						fullPlain = prepared.full;
						thumbPlain = prepared.thumb;
						localThumb = prepared.thumb;
					} else {
						// Photos: re-encoded canvas JPEGs (metadata stripped) in single-shot AES-GCM.
						const prepared = await prepareSpicyImage(
							current.file,
							maxEdgesBytes !== undefined ? { maxBytes: maxEdgesBytes } : {}
						);
						meta = {
							v: 1,
							caption: text,
							width: prepared.width,
							height: prepared.height,
							kind: 'image'
						};
						fullPlain = prepared.full;
						thumbPlain = prepared.thumb;
						localThumb = prepared.thumb;
					}
				};
				addProgress = current.video ? 'Compressing video…' : 'Preparing photo…';
				addPercent = current.video ? 0 : null;
				await preparePlain(undefined);
				addPercent = null;
				if (disposed) return;
				// Server upload limit preflight (one request carries full + thumb + meta ciphertext).
				while (true) {
					const limit = serverUploadLimit();
					const metaBytes = new TextEncoder().encode(JSON.stringify(meta)).length + 28;
					const estimateBytes = () =>
						multipartRequestBytes(
							current.video ? encryptedLargeBytes(fullPlain.size) : encryptedBlobBytes(fullPlain.size),
							encryptedBlobBytes(thumbPlain.size) + metaBytes
						);
					const totalEstimate = estimateBytes();
					if (limit === null || totalEstimate <= limit) break;
					tooBigCompressHandler = async () => {
						// Leave room for the thumbnail, encrypted meta and multipart overhead.
						const metaNow = new TextEncoder().encode(JSON.stringify(meta)).length + 28;
						const roomForFull =
							limit - 64 * 1024 - encryptedBlobBytes(thumbPlain.size) - metaNow - 8192;
						const budget = Math.max(
							64 * 1024,
							Math.min(
								current.video ? budgetForEncryptedLarge(limit) : budgetForEncryptedBlob(limit),
								roomForFull
							)
						);
						await preparePlain(budget, (fraction) => tooBig.setProgress(fraction * 100));
						const nextMeta = new TextEncoder().encode(JSON.stringify(meta)).length + 28;
						const nextTotal = multipartRequestBytes(
							current.video ? encryptedLargeBytes(fullPlain.size) : encryptedBlobBytes(fullPlain.size),
							encryptedBlobBytes(thumbPlain.size) + nextMeta
						);
						if (nextTotal > limit) {
							tooBig.setProgress(null);
							tooBig.setBusy(
								false,
								`Still about ${formatBytes(nextTotal)} after compression — the server allows ${formatLimitBytes(limit)} per request. Try a shorter clip.`
							);
							return;
						}
						tooBig.finish('compressed');
					};
					const choice = await tooBig.ask({
						label: current.video ? 'video' : 'photo',
						sizeBytes: totalEstimate,
						limitBytes: limit,
						canCompress: true
					});
					tooBigCompressHandler = null;
					if (choice === 'cancel') {
						addProgress = '';
						addPercent = null;
						return;
					}
					if (choice === 'ignore') break;
				}
				addProgress = `Encrypting ${added + 1} of ${total}…`;
				addPercent = null;
				const encrypted = await Promise.all([
					current.video ? encryptLargeBlob(key, fullPlain) : encryptBlob(key, fullPlain),
					encryptBlob(key, thumbPlain),
					encryptString(key, JSON.stringify(meta))
				]);
				fullCipher = encrypted[0];
				thumbCipher = encrypted[1];
				metaPlain = encrypted[2];
				addProgress = `Uploading ${added + 1} of ${total}…`;
				addPercent = 0;
				const form = new FormData();
				form.append('full', fullCipher, 'full.bin');
				form.append('thumb', thumbCipher, 'thumb.bin');
				form.append('meta', bytesToBlob(metaPlain), 'meta.bin');
				const res = await api.upload<{ item: SpicyItem }>('/api/v1/spicy/items', form, {
					onProgress: ({ percent }) => {
						addPercent = percent;
						addProgress = `Uploading ${added + 1} of ${total} — ${percent}%…`;
					}
				});
				addPercent = null;
				if (disposed) return;
				// Show the item straight away from the local plaintext thumbnail/poster (no re-download).
				const thumbUrl = trackUrl(URL.createObjectURL(localThumb));
				thumbs = { ...thumbs, [res.item.id]: thumbUrl };
				metas = { ...metas, [res.item.id]: meta };
				items = [res.item, ...items];
				itemsLoaded = true;
				revokePendingPreview(current.previewUrl);
				pending = pending.slice(1);
				added += 1;
			}
			addOpen = false;
			addProgress = '';
			addPercent = null;
			caption = '';
			toasts.show(
				added === 1 ? 'Added 1 item to Spicy 🔒' : `Added ${added} items to Spicy 🔒`,
				'success'
			);
		} catch (err) {
			addError =
				err instanceof Error && !(err as { status?: number }).status
					? err.message
					: errorMessage(err, "Couldn't add that item. Try again.");
			if (added > 0) {
				toasts.show(
					added === 1 ? 'Added 1 item before the error' : `Added ${added} items before the error`,
					'default'
				);
			}
		} finally {
			adding = false;
			addProgress = '';
			addPercent = null;
			tooBigCompressHandler = null;
			tooBig.reset();
		}
	}

	// ---- lifecycle
	let ticker: number | undefined;

	onMount(() => {
		window.addEventListener(LIVE_EVENT_NAME, onLiveEvent);
		void loadItems(true);
		ticker = window.setInterval(() => (nowMs = Date.now()), 60_000);
	});

	onDestroy(() => {
		disposed = true;
		window.removeEventListener(LIVE_EVENT_NAME, onLiveEvent);
		tooBig.reset();
		if (ticker) clearInterval(ticker);
		for (const url of objectUrls) {
			try {
				URL.revokeObjectURL(url);
			} catch {
				// ignore
			}
		}
		objectUrls.clear();
		for (const url of pendingPreviewUrls) {
			try {
				URL.revokeObjectURL(url);
			} catch {
				// ignore
			}
		}
		pendingPreviewUrls.clear();
	});

</script>

<div class="mt-4">
	<div class="flex items-center justify-between gap-3">
		<p class="text-sm text-[var(--ink-soft)]">
			{#if itemsLoaded}
				<span class="font-display font-semibold text-[var(--ink)]">{items.length}{hasMore ? '+' : ''}</span>
				{items.length === 1 ? 'item' : 'items'}
			{:else}
				Decrypting…
			{/if}
		</p>
		<button type="button" class="btn btn-sm btn-coral shrink-0" onclick={openAdd}>
			<Icon name="plus" size={16} /> Add photos &amp; videos
		</button>
	</div>

	<!-- Like filters (flames): "Liked by you" and "Liked by <name>" can be combined -> liked by both -->
	{#if itemsLoaded && (items.length > 0 || hasMore || activeLikeFilter)}
		<div class="mt-4 flex flex-wrap items-center justify-between gap-2">
			<div class="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by likes">
				<button
					type="button"
					class="btn btn-sm {likeByYou ? 'btn-coral' : ''}"
					aria-pressed={likeByYou}
					disabled={itemsLoading}
					onclick={() => toggleLikeFilter('you')}
				>
					<Icon name="flame" size={16} />
					Liked by you
				</button>
				<button
					type="button"
					class="btn btn-sm {likeByOther ? 'btn-coral' : ''}"
					aria-pressed={likeByOther}
					disabled={itemsLoading}
					onclick={() => toggleLikeFilter('other')}
				>
					<Icon name="flame" size={16} />
					Liked by {otherName}
				</button>
			</div>
			{#if activeLikeFilter === 'both'}
				<span class="text-xs text-[var(--ink-soft)]">
					Showing Spicy items liked by both of you
					<button type="button" class="link-quiet ml-1" onclick={clearLikeFilters}>Show all</button>
				</span>
			{:else if activeLikeFilter === 'me'}
				<span class="text-xs text-[var(--ink-soft)]">
					Showing Spicy items liked by you
					<button type="button" class="link-quiet ml-1" onclick={clearLikeFilters}>Show all</button>
				</span>
			{:else if activeLikeFilter === 'other'}
				<span class="text-xs text-[var(--ink-soft)]">
					Showing Spicy items liked by {otherName}
					<button type="button" class="link-quiet ml-1" onclick={clearLikeFilters}>Show all</button>
				</span>
			{/if}
		</div>
	{/if}

	{#if !itemsLoaded && itemsLoading}
		<div class="mt-4 grid grid-cols-3 gap-2 min-[520px]:grid-cols-4" aria-hidden="true">
			{#each [0, 1, 2, 3] as index (index)}
				<div class="skeleton aspect-square !rounded-[16px]"></div>
			{/each}
		</div>
	{:else if itemsError && items.length === 0}
		<div class="card-pop mt-4 p-5">
			<div class="flex items-center gap-3">
				<Pip size={64} pose="sleepy" soft />
				<div>
					<p class="font-display text-[17px] leading-tight">Couldn't load Spicy</p>
					<p class="text-sm text-[var(--ink-soft)]">{itemsError}</p>
				</div>
			</div>
			<button type="button" class="btn btn-sm mt-4" onclick={() => void loadItems(true)}>
				<Icon name="refresh" size={16} /> Try again
			</button>
		</div>
	{:else if items.length === 0}
		{#if activeLikeFilter}
			<div class="card-pop mt-4 flex flex-col items-center px-6 py-8 text-center">
				<Pip size={104} pose="happy" soft />
				<h2 class="mt-2 text-[22px] leading-tight">
					{#if activeLikeFilter === 'both'}
						No Spicy items liked by both yet
					{:else if activeLikeFilter === 'me'}
						You haven't liked any Spicy items yet
					{:else}
						Nothing liked by {otherName} yet
					{/if}
				</h2>
				<button type="button" class="btn mt-4" onclick={clearLikeFilters}>
					<Icon name="chevron-left" size={16} /> Show all items
				</button>
			</div>
		{:else}
			<div class="card-pop mt-4 flex flex-col items-center px-6 py-8 text-center">
				<Pip size={104} pose="wink" soft />
				<h2 class="mt-2 text-[22px] leading-tight">No Spicy photos or videos yet</h2>
				<button type="button" class="btn btn-primary mt-4" onclick={openAdd}>
					<Icon name="plus" size={18} /> Add photos &amp; videos
				</button>
			</div>
		{/if}
	{:else}
		{#each grouped as day (day.key)}
			<section class="mt-5" aria-label={day.label}>
				<h3 class="eyebrow mb-2.5 px-1">{day.label}</h3>
				<div class="grid grid-cols-3 gap-2 min-[520px]:grid-cols-4">
					{#each day.items as item (item.id)}
						<button
							type="button"
							onclick={() => openDetail(item)}
							class="relative aspect-square overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
							aria-label={tileAria(item)}
						>
							{#if thumbs[item.id]}
								<img src={thumbs[item.id]} alt="" class="h-full w-full object-cover" />
							{:else if decodeErrors[item.id]}
								<span class="flex h-full w-full flex-col items-center justify-center gap-1 px-2 text-center text-[var(--ink-soft)]">
									<Icon name="alert" size={20} />
									<span class="text-[10px] font-semibold leading-tight">Couldn't decrypt</span>
								</span>
							{:else}
								<span class="skeleton absolute inset-0 !rounded-none" aria-hidden="true"></span>
								<span class="absolute inset-0 flex items-center justify-center text-[var(--ink-soft)]" aria-hidden="true">
									<Icon name="lock" size={20} />
								</span>
							{/if}
							{#if thumbs[item.id] && isVideoItem(item)}
								<!-- Encrypted video: poster frame + play badge, like trip videos in History -->
								<span class="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
									<span
										class="flex h-9 w-9 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)]/90 text-[var(--ink)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
									>
										<Icon name="play" size={16} />
									</span>
								</span>
							{/if}
							{#if item.likes.owner || item.likes.partner}
								<span class="pointer-events-none absolute left-1.5 top-1.5">
									<LikeBadges
										likes={item.likes}
										viewerRole={myRole}
										{otherName}
										{myColor}
										{otherColor}
										icon="flame"
									/>
								</span>
							{/if}
							<!-- Spiciness score: just the number in a circle, top-right (blue → red) -->
							{#if item.rating !== null}
								<span
									class="pointer-events-none absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pop-border)] font-display text-[13px] font-bold leading-none text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
									style="background: {ratingColor(item.rating)};"
									aria-hidden="true"
								>
									{item.rating}
								</span>
							{/if}
							<!-- Upload owner dot, like the History timeline / trip wall -->
							<span
								class="pointer-events-none absolute bottom-1.5 right-1.5 h-3.5 w-3.5 rounded-full border-2 border-[var(--pop-border)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
								style="background: {colorFor(item.addedBy)};"
								title={`Added by ${item.addedBy === myRole ? 'you' : otherName}`}
								aria-hidden="true"
							></span>
						</button>
					{/each}
				</div>
			</section>
		{/each}
		{#if hasMore}
			<button
				type="button"
				class="btn btn-sm btn-block mt-5"
				disabled={itemsLoading}
				onclick={() => void loadItems(false)}
			>
				{itemsLoading ? 'Decrypting…' : 'Load older'}
			</button>
		{/if}
	{/if}
</div>

<!-- Detail: decrypts the full photo or video on demand -->
<Sheet open={detail !== null} title={detailVideo ? 'Spicy video' : 'Spicy photo'} onclose={closeDetail}>
	{#if detail}
		<div class="space-y-4">
			<div class="flex items-center gap-3">
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					style="background: {colorFor(detail.addedBy)};"
				>
					<Icon name="flame" size={18} />
				</span>
				<div class="min-w-0">
					<p class="truncate font-display text-lg leading-tight">
						Added by {detail.addedBy === myRole ? 'you' : otherName}
					</p>
					<p class="text-xs text-[var(--ink-soft)]">{itemWhen(detail.createdAt)}</p>
				</div>
			</div>

			{#if detailLoading}
				<div class="skeleton w-full !rounded-[20px] {detailVideo ? 'aspect-video' : 'aspect-square'}"></div>
				<p class="flex items-center justify-center gap-2 text-center text-xs text-[var(--ink-soft)]" role="status">
					<Icon name="lock" size={14} /> Decrypting on this device…
				</p>
			{:else if detailError}
				<div class="rounded-[18px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-3 text-sm">
					<p class="font-semibold">{detailError}</p>
					<button type="button" class="btn btn-sm mt-2" onclick={() => { if (detail) void loadDetail(detail); }}>
						<Icon name="refresh" size={15} /> Try again
					</button>
				</div>
			{:else if detailUrl}
				{#if detailVideo}
					<figure
						class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-black shadow-[3px_3px_0_0_var(--pop-shadow)]"
					>
						<!-- svelte-ignore a11y_media_has_caption -->
						<video
							src={detailUrl}
							poster={thumbs[detail.id]}
							controls
							playsinline
							preload="metadata"
							class="block max-h-[58dvh] w-full bg-black object-contain"
							aria-label="Spicy video, decrypted on this device"
						></video>
					</figure>
				{:else}
					<figure class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[3px_3px_0_0_var(--pop-shadow)]">
						<img src={detailUrl} alt="Spicy, decrypted on this device" class="block max-h-[58dvh] w-full object-contain" />
					</figure>
				{/if}
			{/if}

			{#if detailMeta?.caption}
				<p class="rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3.5 py-3 text-sm leading-relaxed whitespace-pre-wrap break-words">
					{detailMeta.caption}
				</p>
			{/if}
			{#if detailMeta?.kind === 'video' && detailMeta.durationSec}
				<p class="flex items-center gap-1.5 text-xs text-[var(--ink-soft)]">
					<Icon name="video" size={14} /> {formatDurationMs(detailMeta.durationSec * 1000)} video
				</p>
			{/if}
			{#if metaFailed[detail.id]}
				<p class="text-xs text-[var(--ink-soft)]">This item's details couldn't be decrypted.</p>
			{/if}

			<!-- Spiciness rating: only the person who didn't add the item can grade it -->
			{#if detail.addedBy === myRole}
				<div class="flex items-center justify-between gap-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-3">
					<div class="min-w-0">
						<p class="font-display text-[15px] leading-tight">Spiciness rating</p>
						<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
							{#if detail.rating !== null}
								Rated <span class="font-semibold text-[var(--ink)]">{detail.rating}/5</span> by {otherName} — only
								they can rate something you added.
							{:else}
								Not rated yet — only {otherName} can rate something you added.
							{/if}
						</p>
					</div>
					{#if detail.rating !== null}
						<span
							class="pill shrink-0"
							style="background: {ratingColor(detail.rating)};"
							aria-label={`Rated ${detail.rating} out of 5`}
						>
							<Icon name="flame" size={13} /> {detail.rating}/5
						</span>
					{/if}
				</div>
			{:else}
				<div class="rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-3">
					<div class="flex items-center justify-between gap-3">
						<div class="min-w-0">
							<p class="font-display text-[15px] leading-tight">How spicy is it?</p>
							<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
								{#if detail.rating === null}
									Not rated yet — tap a number from 0 to 5.
								{:else}
									Tap another number to change your rating.
								{/if}
							</p>
						</div>
						{#if ratingDraft !== null}
							<span
								class="pill shrink-0"
								style="background: {ratingColor(ratingDraft)};"
								aria-label={`${ratingDraft} out of 5`}
							>
								<Icon name="flame" size={13} /> {ratingDraft}/5
							</span>
						{:else}
							<span class="pill pill-soft shrink-0">Not rated</span>
						{/if}
					</div>
					<div class="mt-3 flex items-center justify-between gap-1.5" role="group" aria-label="Spiciness rating">
						{#each RATING_STEPS as n (n)}
							{const selected = $derived(ratingDraft === n)}
							<button
								type="button"
								class="flex aspect-square max-w-10 flex-1 items-center justify-center rounded-full border-2 border-[var(--pop-border)] font-display text-[17px] font-bold leading-none text-[var(--on-accent)] transition-transform disabled:cursor-not-allowed disabled:opacity-60 {selected
									? 'scale-110 shadow-[0_0_0_2px_var(--paper),0_0_0_4px_var(--pop-border)]'
									: 'shadow-[2px_2px_0_0_var(--pop-shadow)] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none'}"
								style="background: {ratingColor(n)};"
								aria-label={`Rate ${n} out of 5`}
								aria-pressed={selected}
								disabled={ratingSaving}
								onclick={() => void rateDetail(n)}
							>
								{n}
							</button>
						{/each}
					</div>
					<div class="mt-2 flex items-center justify-between text-[11px] text-[var(--ink-soft)]" aria-hidden="true">
						<span>0 · not spicy</span>
						<span>5 · very spicy</span>
					</div>
					{#if ratingSaving}
						<p class="mt-2 flex items-center justify-center gap-2 text-xs text-[var(--ink-soft)]" role="status">
							<span
								class="inline-block h-3.5 w-3.5 animate-spin rounded-full border-[3px] border-current border-t-transparent"
								aria-hidden="true"
							></span>
							Saving…
						</p>
					{/if}
				</div>
			{/if}

			<LikeSummary likes={detail.likes} viewerRole={myRole} {otherName} {myColor} {otherColor} icon="flame" />
			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="btn btn-sm {detail.favorite ? 'btn-coral' : ''}"
					aria-pressed={detail.favorite}
					aria-label={detail.favorite ? 'Remove your like' : 'Like this'}
					disabled={likingId === detail.id}
					onclick={() => {
						if (detail) void favoriteDetail(detail, !detail.favorite);
					}}
				>
					<Icon name="flame" size={16} />
					{likingId === detail.id ? 'Saving…' : detail.favorite ? 'Liked' : 'Like'}
				</button>
				{#if detailUrl}
					<a
						class="btn btn-sm"
						href={detailUrl}
						download={`spicy-${detail.id}.${detailVideo ? videoExtension(detailMeta?.mime) : 'jpg'}`}
						rel="noopener"
					>
						<Icon name="download" size={16} /> {detailVideo ? 'Save video' : 'Save image'}
					</a>
				{/if}
				<button type="button" class="btn btn-sm btn-danger" disabled={deleting} onclick={deleteDetail}>
					<Icon name="trash" size={16} /> {deleting ? 'Deleting…' : 'Delete'}
				</button>
			</div>

			<StorageFootprint
				totalBytes={detail.storageBytes}
				fullLabel={detailVideo ? 'Encrypted video' : 'Encrypted photo'}
				fullBytes={detail.fullBytes}
				thumbLabel={detailVideo ? 'Encrypted poster' : 'Encrypted thumbnail'}
				thumbBytes={detail.thumbBytes}
				metaLabel="Encrypted details"
				metaBytes={detail.metaBytes}
			/>
		</div>
	{/if}
</Sheet>

<!-- Add photos & videos: choose / take / record → encrypt on device → upload ciphertext -->
<Sheet open={addOpen} title="Add to Spicy" onclose={closeAdd}>
	<input
		bind:this={addFileInput}
		type="file"
		accept="image/*,video/*"
		multiple
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		onchange={onAddPicked}
	/>
	<input
		bind:this={addCameraInput}
		type="file"
		accept="image/*"
		capture="environment"
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		onchange={onAddPicked}
	/>
	<input
		bind:this={addRecordInput}
		type="file"
		accept="video/*"
		capture="environment"
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		onchange={onAddPicked}
	/>
	{#if pending.length === 0}
		<div class="grid grid-cols-2 gap-2">
			<button type="button" class="btn col-span-2" onclick={() => addFileInput?.click()}>
				<Icon name="image" size={18} /> Choose photos or videos
			</button>
			<button type="button" class="btn btn-sky" onclick={() => addCameraInput?.click()}>
				<Icon name="camera" size={18} /> Take photo
			</button>
			<button type="button" class="btn btn-sky" onclick={() => addRecordInput?.click()}>
				<Icon name="video" size={18} /> Record video
			</button>
		</div>
		<p class="mt-3 text-center text-xs leading-relaxed text-[var(--ink-soft)]">
			Photos and videos are encrypted on this device before upload. Videos are resized to 1080p
			and compressed (source up to {Math.round(LIMITS.maxVideoUploadBytes / (1024 * 1024))} MB).
		</p>
	{:else}
		<div class="mt-4 grid grid-cols-3 gap-2 min-[520px]:grid-cols-4" aria-label="Selected photos and videos">
			{#each pending as entry, index (entry.previewUrl)}
				<div
					class="relative aspect-square overflow-hidden rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					{#if entry.video}
						<!-- svelte-ignore a11y_media_has_caption -->
						<video
							src={`${entry.previewUrl}#t=0.1`}
							muted
							playsinline
							preload="metadata"
							class="h-full w-full bg-black object-cover"
							aria-label="Selected video preview"
						></video>
						<span class="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
							<span
								class="flex h-8 w-8 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)]/90 text-[var(--ink)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
							>
								<Icon name="play" size={14} />
							</span>
						</span>
					{:else}
						<img src={entry.previewUrl} alt="" class="h-full w-full object-cover" />
					{/if}
					<button
						type="button"
						class="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)] text-[var(--ink)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
						aria-label={`Remove ${entry.file.name || (entry.video ? 'video' : 'photo')}`}
						disabled={adding}
						onclick={() => removePending(index)}
					>
						<Icon name="x" size={14} />
					</button>
				</div>
			{/each}
		</div>
		<div class="mt-2 grid grid-cols-2 gap-2">
			<button
				type="button"
				class="btn btn-sm col-span-2"
				disabled={adding || pending.length >= MAX_BATCH}
				onclick={() => addFileInput?.click()}
			>
				<Icon name="image" size={16} /> Choose more
			</button>
			<button
				type="button"
				class="btn btn-sm btn-sky"
				disabled={adding || pending.length >= MAX_BATCH}
				onclick={() => addCameraInput?.click()}
			>
				<Icon name="camera" size={16} /> Take photo
			</button>
			<button
				type="button"
				class="btn btn-sm btn-sky"
				disabled={adding || pending.length >= MAX_BATCH}
				onclick={() => addRecordInput?.click()}
			>
				<Icon name="video" size={16} /> Record video
			</button>
		</div>
		<label class="field-label mt-4" for="spicy-caption">Caption (optional)</label>
		<input
			id="spicy-caption"
			class="input"
			type="text"
			maxlength={LIMITS.spicyCaptionMax}
			placeholder="a little note for the two of you…"
			value={caption}
			oninput={(event) => (caption = event.currentTarget.value)}
			disabled={adding}
		/>
		<p class="mt-1 text-right text-xs text-[var(--ink-soft)]">{caption.length}/{LIMITS.spicyCaptionMax}</p>
	{/if}

	{#if addError}
		<p
			class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
			role="alert"
		>
			{addError}
		</p>
	{/if}

	{#if pending.length > 0}
		<button type="button" class="btn btn-primary btn-lg btn-block mt-4" disabled={adding} onclick={submitAdd}>
			{#if adding}
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
				{addProgress || 'Encrypting…'}
			{:else}
				<Icon name="lock" size={19} /> Encrypt &amp; add
				{pending.length === 1 ? (pending[0].video ? 'video' : 'photo') : `${pending.length} items`}
			{/if}
		</button>
		{#if adding && addPercent !== null}
			<UploadProgressBar
				percent={addPercent}
				label={addProgress || 'Uploading'}
				tone="bg-[var(--coral)]"
				testid="spicy-upload"
				class="mt-2.5"
			/>
		{/if}
		<button type="button" class="btn btn-quiet btn-block mt-2" disabled={adding} onclick={closeAdd}>
			Cancel
		</button>
	{/if}
</Sheet>

<MediaTooBigDialog controller={tooBig} oncompress={onTooBigCompress} />
