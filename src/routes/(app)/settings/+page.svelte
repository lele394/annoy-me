<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { confirmAction } from '#lib/client/confirm.ts';
	import { clearLocalData } from '#lib/client/idb.ts';
	import { freshInvites, inviteUrlForClient } from '#lib/client/invites.svelte.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import { disablePush } from '#lib/client/push.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { waitForSheetHistory } from '#lib/client/sheet-history.ts';
	import { telemetry } from '#lib/client/telemetry.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { update } from '#lib/client/update.svelte.ts';
	import { formatBytes, formatClock, formatDateTime, timeAgo } from '#lib/client/format.ts';
	import {
		ACCENT_PRESETS,
		DEFAULT_ACCENTS,
		normalizeAccentColor,
		resolveAccentColor
	} from '#lib/shared/accents.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import { complementaryInk } from '#lib/shared/hls.ts';
	import { APP_BUILD, formatBuild } from '#lib/shared/version.ts';
	import ColorPicker from '#lib/components/ColorPicker.svelte';
	import E2ESettingsCard from '#lib/components/E2ESettingsCard.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import PushControls from '#lib/components/PushControls.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import SpicySettingsCard from '#lib/components/SpicySettingsCard.svelte';
	import Switch from '#lib/components/Switch.svelte';
	import type {
		DeviceListItem,
		InstallResetResponse,
		InviteKind,
		InviteListItem,
		Me,
		Role,
		SharingSettings,
		StatusResponse,
		StorageUsage,
		StorageUsageResponse,
		TripPhotoOrder,
		VersionResponse
	} from '#lib/shared/types.ts';

	let me = $derived(session.me);
	let isOwner = $derived(me?.user.role === 'owner');
	let myRole = $derived(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(
		me?.partner && me.partner.claimed ? me.partner.displayName : 'your person'
	);
	let partnerClaimed = $derived(me?.partner?.claimed ?? false);
	// Each person's chosen colour (Settings → Your color); defaults: owner sky, partner coral.
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let otherColor = $derived(
		me?.partner?.accentColor ?? resolveAccentColor(otherRole, DEFAULT_ACCENTS[otherRole])
	);

	// ---- shared state (both people get the same screens)
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let nowMs = $state(Date.now());
	let nameInput = $state('');
	let savingName = $state(false);
	let mapLimitInput = $state('30');
	let savingLimit = $state(false);
	let savingOrder = $state(false);
	let savingIncludeTrip = $state(false);
	let savingWindow = $state(false);
	let savingStep = $state(false);
	let savingAccent = $state(false);
	let signingOut = $state(false);
	let tripPhotoOrder = $derived<TripPhotoOrder>(me?.config.tripPhotoOrder === 'newest' ? 'newest' : 'oldest');
	let includeTripMedia = $derived(me?.config.includeTripMediaInTimeline !== false);
	let timelineWindowValue = $derived(me?.config.timelineWindow ?? LIMITS.timelineWindowDefault);
	let timelineStepValue = $derived(me?.config.timelineStep ?? LIMITS.timelineStepDefault);
	let timelineWindowInput = $state('50');
	let timelineStepInput = $state('25');
	/** Colour picker draft ("#rrggbb") — the saved accent, or the colour last chosen in the picker. */
	let accentInput = $state('#6b9bff');
	/** Custom colour picker sheet (HLS circle + luminance slider) + its live draft. */
	let accentPickerOpen = $state(false);
	let accentDraft = $state('#6b9bff');

	// ---- sharing (own settings, both people)
	let sharing = $state<SharingSettings | null>(null);
	let savingSharing = $state(false);
	let deletingHistory = $state(false);

	// ---- devices & invites (server scopes the lists: owner sees all devices/invites; everyone sees their own)
	let devices = $state<DeviceListItem[]>([]);
	let removingDeviceId = $state<string | null>(null);
	let invites = $state<InviteListItem[]>([]);
	// Shared with Home: the newest link (person or device) is shown once, with Copy / Share.
	let freshInvite = $derived(freshInvites.fresh);
	let freshInviteUrl = $derived(freshInvite ? inviteUrlForClient(freshInvite.url) : '');
	let creatingInviteKind = $state<InviteKind | null>(null);

	// ---- reset install (owner only): moves the data dir into a backup, then starts fresh
	let resetOpen = $state(false);
	let resetConfirm = $state('');
	let resetting = $state(false);
	let resetError = $state<string | null>(null);

	// ---- server data-folder size (cached scan; Recompute asks the server to scan again)
	let storageUsage = $state<StorageUsage | null>(null);
	let storageLoading = $state(true);
	let storageRecomputing = $state(false);
	let storageError = $state<string | null>(null);

	async function loadStorageUsage() {
		if (online.offline || session.readOnly) {
			storageLoading = false;
			storageError = "You're offline — storage size needs a connection.";
			return;
		}
		try {
			const res = await api.get<StorageUsageResponse>('/api/v1/storage/usage');
			storageUsage = res.usage;
			storageError = null;
		} catch (err) {
			storageError = errorMessage(err, "Couldn't load the storage size.");
		} finally {
			storageLoading = false;
		}
	}

	async function recomputeStorage() {
		if (storageRecomputing) return;
		if (online.offline || session.readOnly) {
			toasts.show("You're offline — storage size needs a connection.", 'error');
			return;
		}
		storageRecomputing = true;
		storageError = null;
		try {
			const res = await api.post<StorageUsageResponse>('/api/v1/storage/usage/recompute');
			storageUsage = res.usage;
			toasts.show('Storage size updated', 'success');
		} catch (err) {
			const message = errorMessage(err, "Couldn't recompute the storage size.");
			storageError = message;
			toasts.show(message, 'error');
		} finally {
			storageRecomputing = false;
		}
	}

	// ---- version: this app's build vs the server's running build vs the repo checkout
	// `APP_BUILD` is baked into this page's bundle when it was built; `/api/v1/version` reports
	// the build the server is running right now.
	let version = $state<VersionResponse | null>(null);
	let versionError = $state<string | null>(null);
	let versionLoading = $state(true);
	/** True when the server is running exactly this build (same buildId). */
	let sameBuild = $derived(version !== null && version.running.buildId === APP_BUILD.buildId);
	/** The server's build differs from the one this app loaded → reload picks it up. */
	let updateAvailable = $derived(version !== null && !sameBuild);

	async function loadVersion() {
		if (online.offline || session.readOnly) {
			versionLoading = false;
			versionError = "You're offline — the server version needs a connection.";
			return;
		}
		try {
			const res = await api.get<VersionResponse>('/api/v1/version');
			version = res;
			versionError = null;
			// A different server build → the app-wide "A new version is ready" banner too.
			if (res.running.buildId !== APP_BUILD.buildId) update.markReady(res.running.buildId);
		} catch (err) {
			versionError = errorMessage(err, "Couldn't check the server version.");
		} finally {
			versionLoading = false;
		}
	}

	function reloadForUpdate() {
		update.reload();
	}

	async function load(initial = true) {
		if (!me) return;
		if (online.offline || session.readOnly) {
			sharing = session.sharing;
			loading = false;
			loadError = "You're offline — showing saved settings. Changes need a connection.";
			return;
		}
		try {
			const [statusRes, devicesRes, invitesRes, freshMe] = await Promise.all([
				api.get<StatusResponse>('/api/v1/status'),
				api.get<{ devices: DeviceListItem[] }>('/api/v1/devices'),
				api.get<{ invites: InviteListItem[] }>('/api/v1/invites'),
				api.get<Me>('/api/v1/me')
			]);
			// Pick up the other person's name / colour (and keep our own config in sync).
			session.setMe(freshMe);
			sharing = statusRes.self.sharing;
			session.setSharing(sharing);
			telemetry.applyExternalSharing(sharing);
			devices = devicesRes.devices;
			invites = invitesRes.invites;
			loadError = null;
		} catch (err) {
			if (initial) loadError = errorMessage(err, "Couldn't load settings.");
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		nameInput = me?.user.displayName ?? '';
		mapLimitInput = String(me?.config.historyMapLimit ?? 30);
		timelineWindowInput = String(me?.config.timelineWindow ?? LIMITS.timelineWindowDefault);
		timelineStepInput = String(me?.config.timelineStep ?? LIMITS.timelineStepDefault);
		accentInput = resolveAccentColor(myRole, me?.user.accentColor);
		const ticker = window.setInterval(() => (nowMs = Date.now()), 20_000);
		void load(true);
		void loadStorageUsage();
		void loadVersion();
		const versionPoller = createVisiblePoller(() => void loadVersion(), 20_000);
		versionPoller.start();
		const onOnline = () => void loadVersion();
		window.addEventListener('online', onOnline);
		return () => {
			clearInterval(ticker);
			versionPoller.stop();
			window.removeEventListener('online', onOnline);
		};
	});

	// ---- sharing
	async function patchSharing(patch: Partial<SharingSettings>) {
		if (savingSharing) return;
		savingSharing = true;
		const body: Record<string, unknown> = {};
		if (patch.locationEnabled !== undefined) body.locationEnabled = patch.locationEnabled;
		if (patch.shareBattery !== undefined) body.shareBattery = patch.shareBattery;
		if (patch.shareHeartRate !== undefined) body.shareHeartRate = patch.shareHeartRate;
		try {
			const next = await api.patch<SharingSettings>('/api/v1/settings/sharing', body);
			sharing = next;
			session.setSharing(next);
			telemetry.applyExternalSharing(next);
			toasts.show('Sharing updated', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update sharing."), 'error');
		} finally {
			savingSharing = false;
		}
	}

	async function deleteHistory() {
		if (deletingHistory) return;
		if (
			!(await confirmAction({
				title: 'Delete location history?',
				message: "Delete your location history? They won't see your spots anymore.",
				confirmLabel: 'Delete history',
				tone: 'danger'
			}))
		) {
			return;
		}
		deletingHistory = true;
		try {
			const res = await api.del<{ sharing: SharingSettings }>('/api/v1/telemetry/locations');
			sharing = res.sharing;
			session.setSharing(res.sharing);
			telemetry.applyExternalSharing(res.sharing);
			toasts.show('Location history deleted', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't delete the history."), 'error');
		} finally {
			deletingHistory = false;
		}
	}

	// ---- devices
	async function removeDevice(device: DeviceListItem) {
		if (removingDeviceId) return;
		const isThisDevice = device.id === me?.device.id;
		const question = isThisDevice
			? `Remove "${device.name}"? This is the device you're using — you'll be signed out.`
			: `Remove "${device.name}"? It will be signed out and stop receiving notifications.`;
		if (
			!(await confirmAction({
				title: 'Remove device?',
				message: question,
				confirmLabel: isThisDevice ? 'Remove & sign out' : 'Remove device',
				tone: 'danger'
			}))
		) {
			return;
		}
		removingDeviceId = device.id;
		try {
			await api.del(`/api/v1/devices/${device.id}`);
			if (isThisDevice) {
				session.clear();
				await clearLocalData();
				await goto('/join', { replace: true });
				return;
			}
			toasts.show('Device removed', 'success');
			await load(false);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't remove that device."), 'error');
		} finally {
			removingDeviceId = null;
		}
	}

	// ---- invites
	async function createInvite(kind: InviteKind) {
		if (creatingInviteKind || !me) return;
		creatingInviteKind = kind;
		try {
			const ownRole = me.user.role;
			const otherRole = ownRole === 'owner' ? 'partner' : 'owner';
			const res = await api.post<{ id: string; url: string; expiresAt: string; kind: InviteKind }>(
				'/api/v1/invites',
				{
					role: kind === 'person' ? otherRole : ownRole,
					kind,
					expiresInHours: 24
				}
			);
			freshInvites.set({ id: res.id, url: res.url, expiresAt: res.expiresAt, kind: res.kind });
			await load(false);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't create an invite."), 'error');
		} finally {
			creatingInviteKind = null;
		}
	}

	async function copyInvite() {
		if (!freshInvite) return;
		try {
			await navigator.clipboard.writeText(freshInviteUrl);
			toasts.show('Invite link copied', 'success');
		} catch {
			toasts.show('Copy failed — long-press the link to copy it.', 'error');
		}
	}

	async function shareInvite() {
		if (!freshInvite) return;
		const nav = navigator as Navigator & { share?: (data: ShareData) => Promise<void> };
		if (nav.share) {
			try {
				const text =
					freshInvite.kind === 'person' ? 'Come annoy me:' : 'Add this device to Annoy Me:';
				await nav.share({ title: 'Annoy Me', text, url: freshInviteUrl });
				return;
			} catch {
				// user dismissed or share unavailable — fall through to copy
			}
		}
		await copyInvite();
	}

	// ---- reset install
	function openReset() {
		resetConfirm = '';
		resetError = null;
		resetOpen = true;
	}

	async function resetInstall() {
		if (resetting || resetConfirm.trim() !== 'RESET') return;
		resetting = true;
		resetError = null;
		try {
			const res = await api.post<InstallResetResponse>('/api/v1/admin/reset', { confirm: 'RESET' });
			resetOpen = false;
			// Close the sheet's history guard before the session teardown navigates to /join.
			await waitForSheetHistory();
			telemetry.stop();
			freshInvites.clear();
			session.clear();
			await clearLocalData();
			toasts.show(`Install reset — old data saved in ${res.backupPath}`, 'success');
			await goto('/join', { replace: true });
		} catch (err) {
			resetError = errorMessage(err, "Couldn't reset the install.");
		} finally {
			resetting = false;
		}
	}

	function expiryLabel(iso: string): string {
		const ms = Date.parse(iso) - nowMs;
		if (!Number.isFinite(ms) || ms <= 0) return 'expired';
		const hours = Math.round(ms / 3_600_000);
		if (hours >= 1) return `in ${hours} h`;
		return `in ${Math.max(1, Math.round(ms / 60_000))} min`;
	}

	function inviteLabel(invite: InviteListItem): string {
		if (invite.kind === 'person') {
			return invite.role === me?.user.role ? 'Your account’s first-join invite' : 'Invite for your person';
		}
		return invite.role === me?.user.role ? 'Your device link' : 'Their device link';
	}

	function inviteStatus(invite: InviteListItem): string {
		if (invite.usedAt) {
			return `Used ${timeAgo(invite.usedAt, nowMs)}${invite.usedByDevice ? ` · ${invite.usedByDevice}` : ''}`;
		}
		if (Date.parse(invite.expiresAt) <= nowMs) return 'Expired';
		return `Open · expires ${formatClock(invite.expiresAt)}`;
	}

	// ---- profile, sign out
	async function saveName(event: SubmitEvent) {
		event.preventDefault();
		if (savingName || !me) return;
		const trimmed = nameInput.trim();
		if (!trimmed) {
			toasts.show('Name cannot be empty.', 'error');
			return;
		}
		if (trimmed === me.user.displayName) {
			toasts.show('Already saved');
			return;
		}
		savingName = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>('/api/v1/me', {
				displayName: trimmed
			});
			session.setMe({ ...me, user: res.user, config: res.config });
			nameInput = res.user.displayName;
			toasts.show('Name saved', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save your name."), 'error');
		} finally {
			savingName = false;
		}
	}

	async function saveMapLimit(event: SubmitEvent) {
		event.preventDefault();
		if (savingLimit || !me) return;
		const value = Number(mapLimitInput);
		if (!Number.isInteger(value) || value < 1 || value > 100) {
			toasts.show('Pick a number from 1 to 100.', 'error');
			return;
		}
		if (value === me.config.historyMapLimit) {
			toasts.show('Already saved');
			return;
		}
		savingLimit = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>('/api/v1/me', {
				historyMapLimit: value
			});
			session.setMe({ ...me, user: res.user, config: res.config });
			mapLimitInput = String(res.config.historyMapLimit);
			toasts.show('Saved', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save that setting."), 'error');
		} finally {
			savingLimit = false;
		}
	}

	async function saveTripOrder(order: TripPhotoOrder) {
		if (savingOrder || !me) return;
		if (order === me.config.tripPhotoOrder) return;
		savingOrder = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>('/api/v1/me', {
				tripPhotoOrder: order
			});
			session.setMe({ ...me, user: res.user, config: res.config });
			toasts.show(order === 'newest' ? 'Trip photos: newest first' : 'Trip photos: oldest first', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save that setting."), 'error');
		} finally {
			savingOrder = false;
		}
	}

	async function saveIncludeTripMedia(next: boolean) {
		if (savingIncludeTrip || !me) return;
		savingIncludeTrip = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>('/api/v1/me', {
				includeTripMediaInTimeline: next
			});
			session.setMe({ ...me, user: res.user, config: res.config });
			toasts.show(
				next ? 'Trip photos & videos will show in the timeline' : 'Trip photos & videos hidden from the timeline',
				'success'
			);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save that setting."), 'error');
		} finally {
			savingIncludeTrip = false;
		}
	}

	async function saveTimelineWindow(event: SubmitEvent) {
		event.preventDefault();
		if (savingWindow || !me) return;
		const value = Number(timelineWindowInput);
		if (
			!Number.isInteger(value) ||
			value < LIMITS.timelineWindowMin ||
			value > LIMITS.timelineWindowMax
		) {
			toasts.show(`Pick a number from ${LIMITS.timelineWindowMin} to ${LIMITS.timelineWindowMax}.`, 'error');
			return;
		}
		if (value === me.config.timelineWindow) {
			toasts.show('Already saved');
			return;
		}
		savingWindow = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>('/api/v1/me', {
				timelineWindow: value
			});
			session.setMe({ ...me, user: res.user, config: res.config });
			timelineWindowInput = String(res.config.timelineWindow);
			toasts.show(`Timeline shows up to ${res.config.timelineWindow} images at once`, 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save that setting."), 'error');
		} finally {
			savingWindow = false;
		}
	}

	async function saveTimelineStep(event: SubmitEvent) {
		event.preventDefault();
		if (savingStep || !me) return;
		const value = Number(timelineStepInput);
		if (
			!Number.isInteger(value) ||
			value < LIMITS.timelineStepMin ||
			value > LIMITS.timelineStepMax
		) {
			toasts.show(`Pick a number from ${LIMITS.timelineStepMin} to ${LIMITS.timelineStepMax}.`, 'error');
			return;
		}
		if (value === me.config.timelineStep) {
			toasts.show('Already saved');
			return;
		}
		savingStep = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>('/api/v1/me', {
				timelineStep: value
			});
			session.setMe({ ...me, user: res.user, config: res.config });
			timelineStepInput = String(res.config.timelineStep);
			toasts.show(`Timeline loads & unloads ${res.config.timelineStep} images per scroll`, 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save that setting."), 'error');
		} finally {
			savingStep = false;
		}
	}

	/** Save the person's accent colour (preset tap or the custom colour picker sheet). */
	async function saveAccent(next: string): Promise<boolean> {
		if (savingAccent || !me) return false;
		const normalized = normalizeAccentColor(next);
		if (!normalized) {
			toasts.show('Pick a colour like #6b9bff.', 'error');
			return false;
		}
		if (normalized === me.user.accentColor) {
			accentInput = normalized;
			return true;
		}
		savingAccent = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>('/api/v1/me', {
				accentColor: normalized
			});
			session.setMe({ ...me, user: res.user, config: res.config });
			accentInput = res.user.accentColor;
			accentDraft = res.user.accentColor;
			toasts.show('Your color was saved', 'success');
			return true;
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save your color."), 'error');
			return false;
		} finally {
			savingAccent = false;
		}
	}

	/** Open the custom colour picker sheet at the currently saved accent colour. */
	function openAccentPicker(): void {
		if (savingAccent) return;
		accentDraft = resolveAccentColor(myRole, me?.user.accentColor);
		accentPickerOpen = true;
	}

	function closeAccentPicker(): void {
		if (savingAccent) return;
		accentPickerOpen = false;
	}

	/** Sheet primary action: save the picked custom colour (closes only when the save succeeded). */
	async function savePickedAccent(): Promise<void> {
		const ok = await saveAccent(accentDraft);
		if (ok) accentPickerOpen = false;
	}

	async function signOut() {
		if (signingOut) return;
		if (
			!(await confirmAction({
				title: 'Sign out?',
				message: 'Sign out on this device? You will need a device link to come back.',
				confirmLabel: 'Sign out'
			}))
		) {
			return;
		}
		signingOut = true;
		try {
			await disablePush();
			await api.post('/api/v1/auth/logout');
		} catch {
			// even if the request fails, clear local state
		}
		telemetry.stop();
		session.clear();
		await clearLocalData();
		await goto('/join', { replace: true });
	}
</script>

<svelte:head>
	<title>Settings · Annoy Me</title>
</svelte:head>

<!-- ---------- shared snippets (both people use the same markup) ---------- -->
{#snippet deviceList()}
	<div class="space-y-2">
		{#each devices as device (device.id)}
			{const isThis = $derived(device.id === me?.device.id)}
			<div class="flex items-center gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3.5 py-3">
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] text-[var(--on-accent)]"
					style="background: {device.userRole === myRole ? myColor : otherColor};"
				>
					<Icon name="smartphone" size={19} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="truncate font-display text-[15px] leading-tight">
						{device.name}
						{#if isThis}<span class="ml-1 text-[11px] font-medium text-[var(--ink-soft)]">· this device</span>{/if}
					</p>
					<p class="truncate text-xs text-[var(--ink-soft)]">
						{device.userRole === me?.user.role ? 'Yours' : otherName} · seen {timeAgo(device.lastSeenAt, nowMs)}
					</p>
					<p class="mt-1 flex flex-wrap items-center gap-1.5">
						{#if device.pushSubscriptions === 0}
							<span class="pill pill-ghost !px-2 !py-0.5 !text-[10px]">No push here</span>
						{:else if device.pushHealthy}
							<span class="pill pill-mint !px-2 !py-0.5 !text-[10px]">Notifications on</span>
						{:else}
							<span class="pill !bg-[var(--cherry)] !px-2 !py-0.5 !text-[10px]">
								Push failing{device.pushLastError ? `: ${device.pushLastError}` : ''}
							</span>
						{/if}
					</p>
				</div>
				<button
					type="button"
					class="icon-btn shrink-0 !text-[var(--ink-soft)] hover:!text-[var(--ink)]"
					aria-label={`Remove ${device.name}`}
					disabled={removingDeviceId === device.id}
					onclick={() => removeDevice(device)}
				>
					<Icon name="trash" size={18} />
				</button>
			</div>
		{/each}
		{#if devices.length === 0 && loading}
			<div class="skeleton h-16 w-full"></div>
		{/if}
	</div>
{/snippet}

{#snippet ownDeviceBlock()}
	<div class="mt-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] p-3.5">
		<p class="font-display text-[15px] leading-tight">Add a device to your account</p>
		<p class="mt-1 text-xs leading-relaxed text-[var(--ink-soft)]">
			One-time link for another phone, tablet or browser. It only adds a device to your own account — it never
			renames you or changes settings, and it doesn't sign out your other devices.
		</p>
		<button
			type="button"
			class="btn btn-sm mt-3"
			disabled={creatingInviteKind !== null}
			onclick={() => createInvite('device')}
		>
			<Icon name="smartphone" size={16} /> {creatingInviteKind === 'device'
				? 'Creating…'
				: freshInvite?.kind === 'device'
					? 'New device link'
					: 'Create device link'}
		</button>
	</div>
{/snippet}

{#snippet freshInviteCard()}
	{#if freshInvite}
		<div class="mt-3 rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--butter-soft)] p-3.5 shadow-[2px_2px_0_0_var(--pop-shadow)]">
			<p class="eyebrow text-[10px]">
				{freshInvite.kind === 'person' ? 'fresh invite link for your person · single use' : 'fresh device link · adds one device'} ·
				expires {expiryLabel(freshInvite.expiresAt)}
			</p>
			<p class="mt-1 break-all font-mono text-[13px] leading-snug">{freshInviteUrl}</p>
			<div class="mt-3 flex flex-wrap gap-2">
				<button type="button" class="btn btn-sm btn-primary" onclick={copyInvite}>
					<Icon name="copy" size={15} /> Copy link
				</button>
				<button type="button" class="btn btn-sm" onclick={shareInvite}>
					<Icon name="share" size={15} /> Share…
				</button>
			</div>
			<p class="mt-2 text-[11px] text-[var(--ink-soft)]">
				This link is shown only once. Send it privately.
				{freshInvite.kind === 'person'
					? 'It lets your person join once and pick their own name — after that, only device links can be created.'
					: 'It adds this device to your account and cannot change your name.'}
			</p>
		</div>
	{/if}
{/snippet}

{#snippet inviteList()}
	{#if invites.length > 0}
		<ul class="mt-3 space-y-1.5">
			{#each invites.slice(0, 5) as invite (invite.id)}
				<li class="flex items-center justify-between gap-3 text-xs text-[var(--ink-soft)]">
					<span>{inviteLabel(invite)}</span>
					<span class="text-right">{inviteStatus(invite)}</span>
				</li>
			{/each}
		</ul>
	{/if}
{/snippet}

<main class="screen page-pad">
	<header class="flex items-start justify-between gap-3 pt-2">
		<div>
			<p class="eyebrow">the controls</p>
			<h1 class="mt-1 text-[32px] leading-none">Settings</h1>
		</div>
		<Pip size={36} pose="happy" soft />
	</header>

	{#if loadError}
		<div class="card-pop-sm mt-4 flex items-center justify-between gap-3 p-4">
			<p class="text-sm text-[var(--ink-soft)]">{loadError}</p>
			<button type="button" class="btn btn-sm" onclick={() => load(true)}>Retry</button>
		</div>
	{/if}

	<!-- Sharing (your own switches — both people share with each other) -->
	<section class="card mt-5 overflow-hidden" aria-labelledby="sharing-heading">
		<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
			<h2 id="sharing-heading" class="font-display text-[19px]">Sharing</h2>
			{#if sharing}
				<span class="pill {sharing.locationEnabled ? 'pill-mint' : 'pill-soft'}">
					{sharing.locationEnabled ? 'Sharing active' : 'Paused'}
				</span>
			{/if}
		</div>
		{#if sharing}
			<div class="px-4 pb-4 pt-1">
				<div class="flex items-center justify-between gap-3 py-2.5">
					<div class="min-w-0">
						<p class="font-display text-[15px] leading-tight">Location sharing</p>
						<p class="text-xs leading-snug text-[var(--ink-soft)]">Off = nothing is collected or shared.</p>
					</div>
					<Switch
						checked={sharing.locationEnabled}
						onchange={(next) => patchSharing({ locationEnabled: next })}
						label="Location sharing"
						tone="sky"
						disabled={savingSharing}
					/>
				</div>
				<hr class="dashed-divider" />
				<div class="flex items-center justify-between gap-3 py-1.5">
					<div class="min-w-0">
						<p class="font-display text-[15px] leading-tight">Share battery</p>
						<p class="text-xs leading-snug text-[var(--ink-soft)]">Shown on {otherName}'s status card.</p>
					</div>
					<Switch
						checked={sharing.shareBattery}
						onchange={(next) => patchSharing({ shareBattery: next })}
						label="Share battery"
						tone="sky"
						disabled={savingSharing || !sharing.locationEnabled}
					/>
				</div>
				<hr class="dashed-divider" />
				<div class="flex flex-wrap items-center justify-between gap-3">
					<p class="text-xs text-[var(--ink-soft)]">Updated {timeAgo(sharing.updatedAt, nowMs)}</p>
					<button type="button" class="btn btn-danger btn-sm" disabled={deletingHistory} onclick={deleteHistory}>
						<Icon name="trash" size={15} /> {deletingHistory ? 'Deleting…' : 'Delete location history'}
					</button>
				</div>
				<a class="link-quiet mt-3 inline-flex items-center gap-1 text-sm" href="/map">
					<Icon name="map-pin" size={15} /> Open the live map
				</a>
			</div>
		{:else if loading}
			<div class="space-y-2 p-4">
				<div class="skeleton h-10 w-full"></div>
				<div class="skeleton h-10 w-full"></div>
			</div>
		{/if}
	</section>

	<!-- Notifications (same for both people) -->
	<section class="card mt-4 overflow-hidden" aria-labelledby="notif-heading">
		<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
			<h2 id="notif-heading" class="font-display text-[19px]">Notifications</h2>
			<Icon name="bell" size={19} class="text-[var(--ink-soft)]" />
		</div>
		<div class="px-4 pb-4 pt-3">
			<p class="mb-3 text-sm leading-relaxed text-[var(--ink-soft)]">
				Turn this on to get a buzz when <span class="font-semibold text-[var(--ink)]">{otherName}</span> sends
				you something. Quiet notes never buzz. On iPhone, add the app to your Home Screen first.
			</p>
			<PushControls onchanged={() => load(false)} />
		</div>
	</section>

	<!-- Devices (owner sees all devices; everyone else sees their own; both people can add a device to their own account) -->
	<section class="card mt-4 overflow-hidden" aria-labelledby="devices-heading">
		<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
			<h2 id="devices-heading" class="font-display text-[19px]">Devices</h2>
			<Icon name="smartphone" size={19} class="text-[var(--ink-soft)]" />
		</div>
		<div class="px-4 pb-4 pt-3">
			<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
				Only the two of you, ever. Each person joins once; after that, links can only add a device to your own
				account — they never change a name or settings.
			</p>

			{#if me?.partner}
				{#if !partnerClaimed}
					<div class="mt-3 rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--coral-soft)] p-3.5">
						<p class="font-display text-[15px] leading-tight">Invite your person</p>
						<p class="mt-1 text-xs leading-relaxed text-[var(--ink-soft)]">
							A one-time link, valid for 24 hours, so they can join this install. They choose their own name.
							Once they join, this option disappears for good — nobody can create a second account for them.
						</p>
						<button
							type="button"
							class="btn btn-sm btn-coral mt-3"
							disabled={creatingInviteKind !== null}
							onclick={() => createInvite('person')}
						>
							<Icon name="heart" size={16} /> {creatingInviteKind === 'person'
								? 'Creating…'
								: freshInvite?.kind === 'person'
									? 'New invite link'
									: 'Create invite link'}
						</button>
					</div>
				{:else}
					<p class="mt-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-3 text-sm leading-relaxed text-[var(--ink-soft)]">
						<span class="font-semibold text-[var(--ink)]">{me.partner.displayName}</span> has joined — both
						accounts are locked. Nobody can create another account on this install.
					</p>
				{/if}
			{/if}

			<div class="mt-3">
				{@render deviceList()}
			</div>
			{@render ownDeviceBlock()}
			{@render freshInviteCard()}
			{@render inviteList()}
		</div>
	</section>

	<!-- History: how many located pictures the History map shows -->
	<section class="card mt-4 overflow-hidden" aria-labelledby="history-heading">
		<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
			<h2 id="history-heading" class="font-display text-[19px]">History</h2>
			<Icon name="clock" size={19} class="text-[var(--ink-soft)]" />
		</div>
		<form class="flex items-end gap-2 px-4 pb-4 pt-3" onsubmit={saveMapLimit}>
			<div class="min-w-0 flex-1">
				<label class="field-label" for="map-limit">Photos on the map (1–100)</label>
				<p class="mb-2 text-xs leading-snug text-[var(--ink-soft)]">
					Only the newest photos with a location appear as pins on the History map.
				</p>
				<input
					id="map-limit"
					class="input"
					type="number"
					min="1"
					max="100"
					step="1"
					inputmode="numeric"
					value={mapLimitInput}
					oninput={(event) => (mapLimitInput = event.currentTarget.value)}
					disabled={savingLimit}
				/>
			</div>
			<button
				type="submit"
				class="btn"
				disabled={savingLimit || mapLimitInput.trim() === String(me?.config.historyMapLimit ?? 30)}
			>
				{savingLimit ? 'Saving…' : 'Save'}
			</button>
		</form>
		<div class="border-t-2 border-dashed border-[var(--hairline)] px-4 pb-4 pt-3">
			<p class="field-label" id="trip-order-label">Order photos in trips</p>
			<p class="mb-2 text-xs leading-snug text-[var(--ink-soft)]">
				Days on a trip's photo wall, and the photos inside each day. Photos are grouped by the day they were taken
				(from each image's own date).
			</p>
			<div class="flex gap-2" role="group" aria-labelledby="trip-order-label">
				<button
					type="button"
					class="btn btn-sm flex-1 {tripPhotoOrder === 'oldest' ? 'btn-primary' : ''}"
					aria-pressed={tripPhotoOrder === 'oldest'}
					disabled={savingOrder}
					onclick={() => saveTripOrder('oldest')}
				>
					Oldest first
				</button>
				<button
					type="button"
					class="btn btn-sm flex-1 {tripPhotoOrder === 'newest' ? 'btn-primary' : ''}"
					aria-pressed={tripPhotoOrder === 'newest'}
					disabled={savingOrder}
					onclick={() => saveTripOrder('newest')}
				>
					Newest first
				</button>
			</div>
		</div>
		<div class="grid gap-4 border-t-2 border-dashed border-[var(--hairline)] px-4 pb-4 pt-3 min-[480px]:grid-cols-2">
			<form onsubmit={saveTimelineWindow}>
				<label class="field-label" for="timeline-window">Images loaded at once (10–200)</label>
				<p class="mb-2 text-xs leading-snug text-[var(--ink-soft)]">
					Most tiles shown at the same time in the History timeline and on trip walls. 50 by default.
				</p>
				<div class="flex items-end gap-2">
					<input
						id="timeline-window"
						class="input"
						type="number"
						min={LIMITS.timelineWindowMin}
						max={LIMITS.timelineWindowMax}
						step="1"
						inputmode="numeric"
						value={timelineWindowInput}
						oninput={(event) => (timelineWindowInput = event.currentTarget.value)}
						disabled={savingWindow}
					/>
					<button
						type="submit"
						class="btn"
						disabled={savingWindow || timelineWindowInput.trim() === String(timelineWindowValue)}
					>
						{savingWindow ? 'Saving…' : 'Save'}
					</button>
				</div>
			</form>
			<form onsubmit={saveTimelineStep}>
				<label class="field-label" for="timeline-step">Load / unload per scroll (5–100)</label>
				<p class="mb-2 text-xs leading-snug text-[var(--ink-soft)]">
					Scrolling to the bottom loads this many more tiles and unloads the same number from the top (and the reverse
					when scrolling up). 25 by default.
				</p>
				<div class="flex items-end gap-2">
					<input
						id="timeline-step"
						class="input"
						type="number"
						min={LIMITS.timelineStepMin}
						max={LIMITS.timelineStepMax}
						step="1"
						inputmode="numeric"
						value={timelineStepInput}
						oninput={(event) => (timelineStepInput = event.currentTarget.value)}
						disabled={savingStep}
					/>
					<button
						type="submit"
						class="btn"
						disabled={savingStep || timelineStepInput.trim() === String(timelineStepValue)}
					>
						{savingStep ? 'Saving…' : 'Save'}
					</button>
				</div>
			</form>
		</div>
		<div class="flex items-start justify-between gap-3 border-t-2 border-dashed border-[var(--hairline)] px-4 pb-4 pt-3">
			<div class="min-w-0">
				<p class="font-display text-[15px] leading-tight">Include trips in the timeline</p>
				<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
					Also show the photos and videos you added to trips in the History timeline, grouped by the day they were
					taken. On by default.
				</p>
			</div>
			<Switch
				checked={includeTripMedia}
				onchange={(next) => void saveIncludeTripMedia(next)}
				label="Include trip photos & videos in the timeline"
				tone="coral"
				disabled={savingIncludeTrip}
			/>
		</div>
	</section>

	<!-- Your name -->
	<section class="card mt-4 overflow-hidden" aria-labelledby="profile-heading">
		<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
			<h2 id="profile-heading" class="font-display text-[19px]">Your name</h2>
			<Pip size={34} pose="happy" soft />
		</div>
		<form class="flex items-end gap-2 px-4 pb-4 pt-3" onsubmit={saveName}>
			<div class="min-w-0 flex-1">
				<label class="field-label" for="display-name">Shown to {otherName} and on their notifications</label>
				<input
					id="display-name"
					class="input"
					type="text"
					maxlength="40"
					value={nameInput}
					oninput={(event) => (nameInput = event.currentTarget.value)}
					disabled={savingName}
				/>
			</div>
			<button type="submit" class="btn" disabled={savingName || nameInput.trim() === me?.user.displayName}>
				{savingName ? 'Saving…' : 'Save'}
			</button>
		</form>
	</section>

	<!-- Your color: each person picks the colour that shows up as them everywhere -->
	<section class="card mt-4 overflow-hidden" aria-labelledby="color-heading">
		<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
			<h2 id="color-heading" class="font-display text-[19px]">Your color</h2>
			<span
				class="flex h-8 w-8 items-center justify-center rounded-full border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				style="background: {accentInput};"
				aria-hidden="true"
			>
				<Icon name="user" size={16} />
			</span>
		</div>
		<div class="px-4 pb-4 pt-3">
			<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
				The colour that shows up as you — your status card, your map pin, your messages and trip uploader dots.
				{otherName} sees it too.
			</p>
			<div class="mt-3 grid grid-cols-4 gap-2" role="group" aria-label="Color presets">
				{#each ACCENT_PRESETS as preset (preset.value)}
					{const active = $derived(me?.user.accentColor === preset.value)}
					<button
						type="button"
						class="flex min-h-11 items-center justify-center gap-1.5 rounded-[14px] border-2 px-2 font-display text-[13px] font-semibold leading-none transition-transform active:scale-[0.97] disabled:opacity-60 {active
							? 'border-[var(--pop-border)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
							: 'border-[var(--hairline)]'}"
						style="background: {preset.value}; color: var(--on-accent);"
						aria-pressed={active}
						aria-label={`Use ${preset.name} (${preset.value})`}
						disabled={savingAccent}
						onclick={() => void saveAccent(preset.value)}
					>
						{#if active}<Icon name="check" size={15} stroke={2.6} />{/if}
						{preset.name}
					</button>
				{/each}
			</div>
			<div class="mt-3">
				<p class="field-label">Custom color</p>
				<button
					type="button"
					class="flex w-full items-center gap-3 rounded-[16px] border-2 border-[var(--field-border)] bg-[var(--card)] p-2 pr-3 text-left shadow-[2px_2px_0_0_color-mix(in_srgb,var(--pop-shadow)_35%,transparent)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:cursor-not-allowed disabled:opacity-60"
					aria-label="Custom color {accentInput}, open the color picker"
					aria-haspopup="dialog"
					aria-expanded={accentPickerOpen}
					disabled={savingAccent}
					onclick={openAccentPicker}
				>
					<span
						class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[12px] border-2 border-[var(--pop-border)]"
						style="background: {accentInput}; color: {complementaryInk(accentInput)};"
						aria-hidden="true"
					>
						<Icon name="droplet" size={20} />
					</span>
					<span class="min-w-0 flex-1">
						<span class="block font-display text-[15px] leading-tight">Pick a custom color</span>
						<span class="mt-0.5 block font-mono text-xs tabular-nums text-[var(--ink-soft)]">
							{accentInput}
						</span>
					</span>
					<Icon name="chevron-right" size={18} class="shrink-0 text-[var(--ink-soft)]" />
				</button>
			</div>
		</div>
	</section>

	<!-- E2E Encryption: shared master password + this device's 6-digit code (Spicy & Chat) -->
	<E2ESettingsCard />

	<!-- Spicy: end-to-end encrypted photos/videos & notes — notifications + erase Spicy content -->
	<SpicySettingsCard {otherName} />

	<!-- Data & backups (same info for both people) -->
	<section class="card mt-4 overflow-hidden" aria-labelledby="data-heading">
		<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
			<h2 id="data-heading" class="font-display text-[19px]">Data &amp; backups</h2>
			<Icon name="shield" size={19} class="text-[var(--ink-soft)]" />
		</div>
		<!-- Server data-folder size: cached scan + Recompute button -->
		<div class="border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5" data-storage-usage>
			<div class="flex items-start gap-3">
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					aria-hidden="true"
				>
					<Icon name="database" size={19} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="eyebrow text-[10px]">Server storage · data folder</p>
					{#if storageUsage}
						<p class="font-display text-[20px] leading-tight">{formatBytes(storageUsage.totalBytes)}</p>
						<p class="text-xs leading-snug text-[var(--ink-soft)]">
							Computed {timeAgo(storageUsage.computedAt, nowMs)} · {formatDateTime(storageUsage.computedAt)}
						</p>
					{:else if storageLoading}
						<div class="skeleton mt-1 h-6 w-28"></div>
						<div class="skeleton mt-1.5 h-3 w-44"></div>
					{:else if storageError}
						<p class="text-sm leading-snug text-[var(--ink-soft)]">{storageError}</p>
					{:else}
						<p class="text-sm leading-snug text-[var(--ink-soft)]">Not computed yet.</p>
					{/if}
				</div>
				<button
					type="button"
					class="btn btn-sm shrink-0"
					disabled={storageRecomputing || storageLoading}
					onclick={() => void recomputeStorage()}
				>
					<Icon name="refresh" size={15} />
					{storageRecomputing ? 'Computing…' : storageUsage ? 'Recompute' : 'Compute size'}
				</button>
			</div>
			{#if storageUsage}
				<div class="mt-3 flex flex-wrap gap-1.5" aria-label="Storage breakdown">
					<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">Uploads {formatBytes(storageUsage.uploadsBytes)}</span>
					<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">Spicy {formatBytes(storageUsage.spicyBytes)}</span>
					<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">Chat {formatBytes(storageUsage.chatBytes ?? 0)}</span>
					<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">Stickers {formatBytes(storageUsage.stickersBytes ?? 0)}</span>
					<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">Cache {formatBytes(storageUsage.cacheBytes)}</span>
					<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">Database {formatBytes(storageUsage.databaseBytes)}</span>
					{#if storageUsage.otherBytes > 0}
						<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">Other {formatBytes(storageUsage.otherBytes)}</span>
					{/if}
				</div>
				<p class="mt-2 text-[11px] leading-relaxed text-[var(--ink-soft)]">
					Sums every file in the server's data folder: uploads &amp; thumbnails, Spicy ciphertext, temporary Chat relay
					blobs, stickers, picture caches and database files. Tap Recompute after adding or deleting things.
				</p>
			{/if}
		</div>
		<ul class="space-y-2 px-4 py-3.5 text-sm leading-relaxed text-[var(--ink-soft)]">
			<li>• Location spots are auto-deleted after the retention window (30 days by default).</li>
			<li>• Photos, videos, voice messages and notes stay until either of you deletes them.</li>
			<li>• Backups run on the server with <code class="rounded bg-[var(--sunken)] px-1 font-mono text-[12px]">npm run backup</code>. Deleted data can linger in old backups (up to ~4 weeks), so keep backups somewhere you trust.</li>
			<li>• Everything lives on your server: one SQLite file plus the data folder (uploads, Spicy ciphertext, caches).</li>
		</ul>
		{#if isOwner}
			<div class="border-t-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
				<p class="font-display text-[15px] leading-tight">Start over</p>
				<p class="mt-1 text-xs leading-relaxed text-[var(--ink-soft)]">
					Reset this install: the database and every picture are moved into a backup folder on the server, then
					the app starts fresh with no accounts. <code class="rounded bg-[var(--sunken)] px-1 font-mono text-[11px]">.env</code>
					(including push keys) stays. Everyone is signed out and you create the first account again.
				</p>
				<button type="button" class="btn btn-danger btn-sm mt-3" onclick={openReset}>
					<Icon name="trash" size={15} /> Reset install…
				</button>
			</div>
		{/if}
	</section>

	<!-- Version: this app vs the running server build vs the repo checkout (same for both people) -->
	<section class="card mt-4 overflow-hidden" aria-labelledby="version-heading">
		<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
			<h2 id="version-heading" class="font-display text-[19px]">Version</h2>
			{#if version}
				<span class="pill {!sameBuild ? 'pill-coral' : version.rebuildNeeded ? 'pill-butter' : 'pill-mint'}">
					{#if !sameBuild}
						<Icon name="refresh" size={13} /> New version on the server
					{:else if version.rebuildNeeded}
						<Icon name="alert" size={13} /> Server needs a rebuild
					{:else}
						<Icon name="check" size={13} /> Up to date
					{/if}
				</span>
			{:else if versionLoading}
				<div class="skeleton h-6 w-24 !rounded-full"></div>
			{/if}
		</div>

		<div class="space-y-3 px-4 py-3.5">
			<!-- This app (the bundle loaded on this device) -->
			<div class="flex items-start gap-3">
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name="smartphone" size={19} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="eyebrow text-[10px]">This app · on this device</p>
					<p class="font-display text-[17px] leading-tight">v{formatBuild(APP_BUILD)}</p>
					<p class="break-words text-xs leading-snug text-[var(--ink-soft)]">
						{APP_BUILD.commitSubject || 'Built without git info'}
					</p>
					{#if APP_BUILD.dirty}
						<p class="text-[11px] font-semibold text-[var(--ink-soft)]">Built with uncommitted local changes</p>
					{/if}
				</div>
			</div>

			<hr class="dashed-divider !my-1" />

			<!-- Server (the build the server is running right now) -->
			<div class="flex items-start gap-3">
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name="shield" size={19} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="eyebrow text-[10px]">Server · running build</p>
					{#if version}
						<p class="font-display text-[17px] leading-tight">v{formatBuild(version.running)}</p>
						<p class="break-words text-xs leading-snug text-[var(--ink-soft)]">
							{version.running.commitSubject || 'Built without git info'}
							{#if version.running.dirty} · local changes{/if}
						</p>
						{#if version.running.builtAt}
							<p class="text-[11px] text-[var(--ink-soft)]">Built {formatDateTime(version.running.builtAt)}</p>
						{/if}
					{:else if versionError}
						<p class="text-sm leading-snug text-[var(--ink-soft)]">{versionError}</p>
						<button type="button" class="btn btn-sm mt-2" onclick={() => loadVersion()}>
							<Icon name="refresh" size={15} /> Check again
						</button>
					{:else}
						<p class="skeleton h-4 w-40"></p>
					{/if}
				</div>
			</div>

			{#if updateAvailable && version}
				<div class="rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--butter-soft)] px-3.5 py-3 shadow-[2px_2px_0_0_var(--pop-shadow)]">
					<p class="font-display text-[16px] leading-tight">A newer version is on the server</p>
					<p class="mt-1 text-xs leading-relaxed text-[var(--ink-soft)]">
						This app is running <span class="font-semibold text-[var(--ink)]">{formatBuild(APP_BUILD)}</span>, the server
						is on <span class="font-semibold text-[var(--ink)]">{formatBuild(version.running)}</span>. Reload to pick up the
						new version (your session stays signed in).
					</p>
					<button type="button" class="btn btn-sm btn-primary mt-2.5" onclick={reloadForUpdate}>
						<Icon name="refresh" size={15} /> Reload to update
					</button>
				</div>
			{/if}

			{#if version && version.rebuildNeeded && version.checkout}
				<div class="rounded-[18px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-3">
					<p class="font-display text-[16px] leading-tight">The server checkout is ahead of its running build</p>
					<p class="mt-1 text-xs leading-relaxed text-[var(--ink-soft)]">
						Repo checkout: <span class="font-semibold text-[var(--ink)]">{version.checkout.commit}</span> ·
						{version.checkout.commitSubject}<br />
						Running build: <span class="font-semibold text-[var(--ink)]">{formatBuild(version.running)}</span> ·
						{version.running.commitSubject}
					</p>
					<p class="mt-1.5 text-xs leading-relaxed">
						The repo was updated (pulled) but the server is still running an older build. Rebuild and restart it:
						<code class="mt-1 block rounded bg-[var(--sunken)] px-2 py-1 font-mono text-[11px]">git pull &amp;&amp; ./install.sh</code>
					</p>
				</div>
			{/if}

			{#if version && !version.checkout && version.running.commit}
				<p class="text-[11px] leading-relaxed text-[var(--ink-soft)]">
					Server checkout: not checked (the server isn't running from a git checkout, or git isn't available).
				</p>
			{/if}
			{#if version && !version.running.commit}
				<p class="text-[11px] leading-relaxed text-[var(--ink-soft)]">
					The running server build was made without git info — rebuild it from the git checkout to see its commit.
				</p>
			{/if}

			<p class="text-[11px] leading-relaxed text-[var(--ink-soft)]">
				The version bumps automatically with every commit (pre-commit git hook, <code class="rounded bg-[var(--sunken)] px-1 font-mono text-[10px]">npm run hooks:install</code>);
				the short commit hash and subject are added at build time. The app checks the server build while it is open
				and offers Reload when it changes.
			</p>
		</div>
	</section>

	<!-- Help & about (same for both people) -->
	<section class="card mt-4 overflow-hidden" aria-labelledby="help-heading">
		<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
			<h2 id="help-heading" class="font-display text-[19px]">Help &amp; about</h2>
			<Icon name="info" size={19} class="text-[var(--ink-soft)]" />
		</div>
		<div class="divide-y-2 divide-dashed divide-[var(--hairline)]">
			<a class="flex items-center justify-between gap-3 px-4 py-3.5 text-[15px] font-medium" href="/help">
				<span>Install &amp; notification help</span>
				<Icon name="chevron-right" size={18} class="text-[var(--ink-soft)]" />
			</a>
			<a class="flex items-center justify-between gap-3 px-4 py-3.5 text-[15px] font-medium" href="/map">
				<span>Live map &amp; sharing status</span>
				<Icon name="chevron-right" size={18} class="text-[var(--ink-soft)]" />
			</a>
			<div class="flex items-center justify-between gap-3 px-4 py-3.5 text-sm text-[var(--ink-soft)]">
				<span>Annoy Me</span>
				<span>made for two</span>
			</div>
		</div>
	</section>

	<button type="button" class="btn btn-block mt-5" disabled={signingOut} onclick={signOut}>
		<Icon name="log-out" size={18} /> {signingOut ? 'Signing out…' : 'Sign out on this device'}
	</button>
	<p class="mt-3 text-center text-xs leading-relaxed text-[var(--ink-soft)]">
		Signing out ends this device's session. To come back, open a device link from another signed-in device (or ask
		the server admin for one).
	</p>
</main>

<!-- Custom user color picker: HLS circle + luminance slider + selected-colour preview. Saving here
     updates the person's accent colour directly; Cancel / Escape / Back discards the draft. -->
<Sheet open={accentPickerOpen} title="Custom color" onclose={closeAccentPicker}>
	<ColorPicker
		value={accentDraft}
		oninput={(hex) => (accentDraft = hex)}
		disabled={savingAccent}
	/>
	<div class="mt-4 grid grid-cols-2 gap-2">
		<button type="button" class="btn btn-quiet" disabled={savingAccent} onclick={closeAccentPicker}>
			Cancel
		</button>
		<button
			type="button"
			class="btn btn-primary"
			disabled={savingAccent || normalizeAccentColor(accentDraft) === me?.user.accentColor}
			onclick={() => void savePickedAccent()}
		>
			{#if savingAccent}
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
			{:else}
				<Icon name="check" size={17} />
			{/if}
			{savingAccent ? 'Saving…' : 'Save color'}
		</button>
	</div>
</Sheet>

<Sheet open={resetOpen} title="Reset this install?" onclose={() => (resetOpen = false)}>
	<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
		The database and all pictures are moved into a timestamped backup folder on the server, then this install
		starts fresh: no accounts, no messages, no invites.
		<span class="font-semibold text-[var(--ink)]">Both of you are signed out on every device</span>, and you
		create the first account again. <code class="rounded bg-[var(--sunken)] px-1 font-mono text-[12px]">.env</code> is not changed.
	</p>
	<form class="mt-4" onsubmit={(event) => { event.preventDefault(); void resetInstall(); }}>
		<label class="field-label" for="reset-confirm">Type RESET to confirm</label>
		<input
			id="reset-confirm"
			class="input"
			type="text"
			autocapitalize="characters"
			autocomplete="off"
			autocorrect="off"
			spellcheck="false"
			placeholder="RESET"
			value={resetConfirm}
			oninput={(event) => (resetConfirm = event.currentTarget.value)}
			disabled={resetting}
		/>
		{#if resetError}
			<p
				class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
				role="alert"
			>
				{resetError}
			</p>
		{/if}
		<div class="mt-4 flex gap-2">
			<button type="button" class="btn flex-1" disabled={resetting} onclick={() => (resetOpen = false)}>
				Cancel
			</button>
			<button
				type="submit"
				class="btn btn-danger flex-1"
				disabled={resetting || resetConfirm.trim() !== 'RESET'}
			>
				<Icon name="trash" size={16} /> {resetting ? 'Resetting…' : 'Reset install'}
			</button>
		</div>
	</form>
</Sheet>
