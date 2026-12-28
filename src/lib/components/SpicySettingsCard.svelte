<script lang="ts">
	import { onMount } from 'svelte';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { formatDateTime } from '#lib/client/format.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { isSpicyCryptoAvailable } from '#lib/shared/spicy-crypto.ts';
	import type { Role } from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';
	import SecretInput from './SecretInput.svelte';
	import Sheet from './Sheet.svelte';
	import SpicyKeypad from './SpicyKeypad.svelte';
	import Switch from './Switch.svelte';

	interface Props {
		myRole: Role;
		otherName: string;
	}

	let { myRole, otherName }: Props = $props();

	let busy = $state<'setup' | 'change' | 'forget' | 'reset' | null>(null);
	let error = $state<string | null>(null);

	// ---- first-time master password setup
	let newPassword = $state('');
	let confirmPassword = $state('');

	// ---- change master password sheet
	let changeOpen = $state(false);
	let currentPw = $state('');
	let nextPw = $state('');
	let confirmPw = $state('');
	let changeError = $state<string | null>(null);

	// ---- set this device's 6-digit code (keypad sheet, 2 steps: new → confirm)
	let setCodeOpen = $state(false);
	let setCodeStep = $state<'new' | 'confirm'>('new');
	let setCodeFirst = $state('');
	let setCodeReset = $state(0);
	let savingSetCode = $state(false);
	let setCodeError = $state<string | null>(null);

	// ---- auto-lock grace period (minutes away from Spicy before the code is required again)
	let lockInput = $state('3');
	let savingLock = $state(false);

	let me = $derived(session.me);

	// ---- Spicy push notifications ("Something spicy happened 🔥") on/off
	let savingNotify = $state(false);
	let notifyEnabled = $derived(me?.config.spicyNotifications !== false);
	let cryptoAvailable = $derived(isSpicyCryptoAvailable());
	let keyInfo = $derived(spicy.keyInfo);
	let hasKey = $derived(spicy.hasKey);
	let deviceCode = $derived(spicy.hasDeviceCode);
	let pending = $derived(spicy.pendingCode);
	let lockMinutes = $derived(me?.config.spicyLockMinutes ?? 3);
	let lockDirty = $derived(lockInput.trim() !== String(lockMinutes));
	let setByLabel = $derived(
		keyInfo?.setBy ? (keyInfo.setBy === myRole ? 'you' : otherName) : null
	);
	let setAt = $derived(keyInfo ? formatDateTime(keyInfo.updatedAt) : '');

	onMount(() => {
		void spicy.loadMeta(true);
		lockInput = String(session.me?.config.spicyLockMinutes ?? 3);
	});

	async function retryMeta(): Promise<void> {
		await spicy.loadMeta(true);
	}

	async function setupMaster(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy) return;
		error = null;
		if (!cryptoAvailable) {
			error = 'Encryption needs HTTPS (or localhost) in this browser.';
			return;
		}
		if (!newPassword) {
			error = 'Enter a master password.';
			return;
		}
		if (newPassword !== confirmPassword) {
			error = "The master passwords don't match.";
			return;
		}
		busy = 'setup';
		try {
			await spicy.setupMasterPassword(newPassword);
			newPassword = '';
			confirmPassword = '';
			toasts.show('Master password set', 'success');
		} catch (err) {
			error = err instanceof Error ? err.message : "Couldn't set the master password.";
		} finally {
			busy = null;
		}
	}

	// ---- set-code keypad sheet
	// Note: resetSetCodeFlow must NOT touch setCodeError — the mismatch and failure paths set an
	// error and then reset the steps, so clearing it here would hide those messages.
	function resetSetCodeFlow(): void {
		setCodeStep = 'new';
		setCodeFirst = '';
		setCodeReset += 1;
	}

	function openSetCode(): void {
		setCodeError = null;
		resetSetCodeFlow();
		setCodeOpen = true;
	}

	function closeSetCode(): void {
		if (savingSetCode) return;
		setCodeOpen = false;
		setCodeError = null;
		resetSetCodeFlow();
	}

	async function onSetCodeComplete(code: string): Promise<void> {
		if (savingSetCode) return;
		setCodeError = null;
		if (setCodeStep === 'new') {
			setCodeFirst = code;
			setCodeStep = 'confirm';
			setCodeReset += 1;
			return;
		}
		if (code !== setCodeFirst) {
			setCodeError = "The codes don't match. Start again.";
			resetSetCodeFlow();
			return;
		}
		savingSetCode = true;
		try {
			await spicy.setDeviceCode(code, { unlock: false });
			setCodeOpen = false;
			resetSetCodeFlow();
			toasts.show('6-digit code set for this device', 'success');
		} catch (err) {
			setCodeError = err instanceof Error ? err.message : "Couldn't set the code.";
			resetSetCodeFlow();
		} finally {
			savingSetCode = false;
		}
	}

	// ---- change master password sheet
	function openChange(): void {
		currentPw = '';
		nextPw = '';
		confirmPw = '';
		changeError = null;
		changeOpen = true;
	}

	function closeChange(): void {
		if (busy === 'change') return;
		changeOpen = false;
		currentPw = '';
		nextPw = '';
		confirmPw = '';
		changeError = null;
	}

	async function submitChange(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy) return;
		changeError = null;
		if (!currentPw) {
			changeError = 'Enter your current master password.';
			return;
		}
		if (!nextPw) {
			changeError = 'Enter a new master password.';
			return;
		}
		if (nextPw !== confirmPw) {
			changeError = "The new master passwords don't match.";
			return;
		}
		busy = 'change';
		try {
			await spicy.changeMasterPassword(currentPw, nextPw);
			changeOpen = false;
			currentPw = '';
			nextPw = '';
			confirmPw = '';
			toasts.show('Master password changed', 'success');
		} catch (err) {
			changeError = err instanceof Error ? err.message : "Couldn't change the master password.";
		} finally {
			busy = null;
		}
	}

	async function forgetDevice(): Promise<void> {
		if (busy) return;
		if (
			!window.confirm(
				"Forget this device's 6-digit code and saved key? You'll need the master password to unlock Spicy here again."
			)
		) {
			return;
		}
		busy = 'forget';
		try {
			await spicy.forgetDevice();
			toasts.show('This device was forgotten', 'success');
		} catch {
			toasts.show("Couldn't forget this device.", 'error');
		} finally {
			busy = null;
		}
	}

	async function resetSpicy(): Promise<void> {
		if (busy) return;
		if (
			!window.confirm(
				'Erase every Spicy photo, video, note and the master password for both of you? This cannot be undone.'
			)
		) {
			return;
		}
		busy = 'reset';
		try {
			await spicy.resetAll();
			newPassword = '';
			confirmPassword = '';
			error = null;
			setCodeError = null;
			toasts.show('Spicy was erased', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't erase Spicy."), 'error');
		} finally {
			busy = null;
		}
	}

	async function saveLockMinutes(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (savingLock || !me) return;
		const value = Number(lockInput);
		if (!Number.isInteger(value) || value < 0 || value > 60) {
			toasts.show('Pick a number from 0 to 60.', 'error');
			return;
		}
		if (value === lockMinutes) {
			toasts.show('Already saved');
			return;
		}
		savingLock = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>(
				'/api/v1/me',
				{ spicyLockMinutes: value }
			);
			session.setMe({ ...me, user: res.user, config: res.config });
			lockInput = String(res.config.spicyLockMinutes);
			toasts.show(
				value === 0 ? 'Spicy locks as soon as you leave it' : `Spicy locks after ${value} min away`,
				'success'
			);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save that setting."), 'error');
		} finally {
			savingLock = false;
		}
	}

	async function saveSpicyNotifications(next: boolean): Promise<void> {
		if (savingNotify || !me) return;
		savingNotify = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>(
				'/api/v1/me',
				{ spicyNotifications: next }
			);
			session.setMe({ ...me, user: res.user, config: res.config });
			toasts.show(next ? 'Spicy notifications on' : 'Spicy notifications off', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save that setting."), 'error');
		} finally {
			savingNotify = false;
		}
	}
</script>

<section class="card mt-4 overflow-hidden" id="spicy-settings" aria-labelledby="spicy-settings-heading">
	<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
		<h2 id="spicy-settings-heading" class="font-display text-[19px]">Spicy</h2>
		<span
			class="flex h-8 w-8 items-center justify-center rounded-[11px] border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			aria-hidden="true"
		>
			<Icon name="flame" size={16} />
		</span>
	</div>
	<div class="px-4 pb-4 pt-3">
		<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
			An extra-private, end-to-end encrypted space for photos, videos and shared notes. The master password derives the
			keys on your devices and is never sent to the server — the server only stores ciphertext. Set the same
			master password on every device; the 6-digit code is chosen per device and unlocks the Spicy tab.
		</p>

		{#if !cryptoAvailable}
			<p class="mt-3 rounded-[16px] border-2 border-[var(--butter)] bg-[var(--butter-soft)] px-3.5 py-2.5 text-sm leading-relaxed" role="status">
				Encryption needs a secure context (https:// or localhost). Open the app from its HTTPS address to set up or
				unlock Spicy on this device.
			</p>
		{/if}

		{#if spicy.keyLoading && !keyInfo}
			<div class="mt-3 space-y-2" aria-hidden="true">
				<div class="skeleton h-14 w-full"></div>
				<div class="skeleton h-10 w-full"></div>
			</div>
		{:else if !hasKey && spicy.keyError}
			<div class="mt-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3.5 py-3">
				<p class="text-sm text-[var(--ink-soft)]">{spicy.keyError}</p>
				<button type="button" class="btn btn-sm mt-2" onclick={retryMeta}>
					<Icon name="refresh" size={15} /> Try again
				</button>
			</div>
		{:else if !hasKey}
			<form class="mt-3" onsubmit={setupMaster} autocomplete="off">
				<label class="field-label" for="spicy-master-new">Master password</label>
				<SecretInput
					id="spicy-master-new"
					value={newPassword}
					oninput={(next) => {
						newPassword = next;
						error = null;
					}}
					disabled={busy === 'setup' || !cryptoAvailable}
					placeholder="a few words or a sentence"
				/>
				<label class="field-label mt-3" for="spicy-master-confirm">Confirm master password</label>
				<SecretInput
					id="spicy-master-confirm"
					value={confirmPassword}
					oninput={(next) => {
						confirmPassword = next;
						error = null;
					}}
					disabled={busy === 'setup' || !cryptoAvailable}
					placeholder="type it again"
				/>
				{#if error}
					<p
						class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
						role="alert"
					>
						{error}
					</p>
				{/if}
				<button
					type="submit"
					class="btn btn-primary btn-block mt-3"
					disabled={busy === 'setup' || !cryptoAvailable}
				>
					{#if busy === 'setup'}
						<span
							class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
							aria-hidden="true"
						></span>
						Deriving key…
					{:else}
						<Icon name="key" size={17} /> Set master password
					{/if}
				</button>
				<p class="mt-2 text-xs leading-relaxed text-[var(--ink-soft)]">
					No length limit — a few words or a sentence works. It never leaves your devices: the key is derived
					locally and only the wrapped key is stored on the server. If you lose it, the Spicy photos, videos and notes
					can't be recovered.
				</p>
			</form>
		{:else if keyInfo}
			<div class="mt-3 flex items-center justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3.5 py-3">
				<div class="min-w-0">
					<p class="font-display text-[15px] leading-tight">Master password is set</p>
					<p class="text-xs text-[var(--ink-soft)]">
						{#if setByLabel}Set by {setByLabel}{' · '}{/if}{setAt}
					</p>
				</div>
				<span class="pill pill-mint shrink-0"><Icon name="check" size={13} /> Encrypted</span>
			</div>

			<div class="mt-3 flex flex-wrap gap-2">
				<button type="button" class="btn btn-sm" disabled={!cryptoAvailable || busy !== null} onclick={openChange}>
					<Icon name="key" size={15} /> Change master password
				</button>
			</div>

			<!-- This device's 6-digit unlock code -->
			<div class="mt-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-3">
				{#if deviceCode}
					<div class="flex items-start justify-between gap-3">
						<div class="min-w-0">
							<p class="font-display text-[15px] leading-tight">6-digit code set on this device</p>
							<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
								Spicy asks for it when it locks — after the away time below, on app close, or when you tap
								Lock.
							</p>
						</div>
						<button
							type="button"
							class="btn btn-sm btn-quiet shrink-0"
							disabled={busy !== null || !cryptoAvailable}
							onclick={forgetDevice}
						>
							{busy === 'forget' ? 'Forgetting…' : 'Forget this device'}
						</button>
					</div>
				{:else if pending}
					<p class="font-display text-[15px] leading-tight">Set a 6-digit code for this device</p>
					<p class="mt-1 text-xs leading-snug text-[var(--ink-soft)]">
						Optional right now — if you skip, the Spicy tab asks for it (and the master password) when you open
						it. The code stays on this device and is never sent to the server.
					</p>
					<button type="button" class="btn btn-sm btn-primary mt-3" onclick={openSetCode}>
						<Icon name="key" size={15} /> Choose 6-digit code
					</button>
				{:else}
					<p class="font-display text-[15px] leading-tight">No 6-digit code on this device yet</p>
					<p class="mt-1 text-xs leading-snug text-[var(--ink-soft)]">
						Open Spicy to choose one. It is what unlocks the section on this device; the code stays on the
						device and is never sent to the server.
					</p>
					<a class="link-quiet mt-2 inline-block text-sm" href="/spicy">Open Spicy</a>
				{/if}
			</div>

			<!-- Auto-lock grace period -->
			<form
				class="mt-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-3"
				onsubmit={saveLockMinutes}
			>
				<label class="field-label" for="spicy-lock-minutes">Auto-lock after leaving (minutes)</label>
				<p class="mb-2 text-xs leading-snug text-[var(--ink-soft)]">
					Leaving Spicy or switching apps (for example to the camera) keeps it unlocked for this long — come back
					in time and no code is needed. If you're not back in Spicy by then it locks. Closing the app, reloading
					or tapping Lock locks immediately. <span class="font-semibold text-[var(--ink)]">0 = lock as soon as
					you leave</span> (max 60).
				</p>
				<div class="flex items-end gap-2">
					<input
						id="spicy-lock-minutes"
						class="input max-w-[110px]"
						type="number"
						min="0"
						max="60"
						step="1"
						inputmode="numeric"
						value={lockInput}
						oninput={(event) => (lockInput = event.currentTarget.value)}
						disabled={savingLock}
					/>
					<button type="submit" class="btn" disabled={savingLock || !lockDirty}>
						{savingLock ? 'Saving…' : 'Save'}
					</button>
				</div>
			</form>

			<div class="mt-3 flex items-start justify-between gap-3 border-t-2 border-dashed border-[var(--hairline)] pt-3">
				<p class="text-xs leading-snug text-[var(--ink-soft)]">
					Erasing removes every Spicy photo, video, note and the master password for both of you. It cannot be undone.
				</p>
				<button
					type="button"
					class="btn btn-danger btn-sm shrink-0"
					disabled={busy !== null}
					onclick={resetSpicy}
				>
					<Icon name="trash" size={15} /> {busy === 'reset' ? 'Erasing…' : 'Reset Spicy…'}
				</button>
			</div>
		{/if}

		<!-- Spicy-specific notifications (new Spicy photo, video or note) -->
		<div class="mt-4 flex items-start justify-between gap-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-3">
			<div class="min-w-0">
				<p class="font-display text-[15px] leading-tight">Spicy notifications</p>
				<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
					Notify me when {otherName} adds a Spicy photo, video or note — "Something spicy happened 🔥".
				</p>
			</div>
			<Switch
				checked={notifyEnabled}
				onchange={(next) => void saveSpicyNotifications(next)}
				label="Spicy notifications"
				tone="coral"
				disabled={savingNotify || !me}
			/>
		</div>
	</div>
</section>

<!-- Set this device's 6-digit code (keypad, no keyboard) -->
<Sheet open={setCodeOpen} title="Set 6-digit code" onclose={closeSetCode}>
	<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
		This code will unlock Spicy on this device. Tap it twice below — it's checked as soon as the 6th digit goes in,
		so no keyboard pops up. It stays on this device and is never sent to the server.
	</p>
	<p
		class="mt-3 rounded-[16px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-2.5 text-sm font-semibold"
		role="status"
	>
		{#if setCodeStep === 'new'}
			Step 1 of 2 · Tap a new 6-digit code
		{:else}
			Step 2 of 2 · Tap the same 6 digits again to confirm
		{/if}
	</p>
	<SpicyKeypad disabled={savingSetCode} clearSignal={setCodeReset} oncomplete={onSetCodeComplete} />
	{#if savingSetCode}
		<p class="mt-3 flex items-center justify-center gap-2 text-sm text-[var(--ink-soft)]" role="status">
			<span
				class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
				aria-hidden="true"
			></span>
			Saving…
		</p>
	{/if}
	{#if setCodeError}
		<p
			class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
			role="alert"
		>
			{setCodeError}
		</p>
	{/if}
	<button type="button" class="btn btn-quiet btn-block mt-3" disabled={savingSetCode} onclick={closeSetCode}>
		Cancel
	</button>
</Sheet>

<!-- Change master password -->
<Sheet open={changeOpen} title="Change master password" onclose={closeChange}>
	<form onsubmit={submitChange} autocomplete="off">
		<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
			Your new master password re-wraps the same content key — photos, videos and notes stay readable. A device's saved
			6-digit code keeps working; other devices only need the new master password if their code is cleared.
		</p>
		<label class="field-label mt-4" for="spicy-current-pw">Current master password</label>
		<SecretInput
			id="spicy-current-pw"
			value={currentPw}
			oninput={(next) => {
				currentPw = next;
				changeError = null;
			}}
			disabled={busy === 'change'}
		/>
		<label class="field-label mt-3" for="spicy-next-pw">New master password</label>
		<SecretInput
			id="spicy-next-pw"
			value={nextPw}
			oninput={(next) => {
				nextPw = next;
				changeError = null;
			}}
			disabled={busy === 'change'}
			placeholder="a few words or a sentence"
		/>
		<label class="field-label mt-3" for="spicy-next-pw-confirm">Confirm new master password</label>
		<SecretInput
			id="spicy-next-pw-confirm"
			value={confirmPw}
			oninput={(next) => {
				confirmPw = next;
				changeError = null;
			}}
			disabled={busy === 'change'}
		/>
		{#if changeError}
			<p
				class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
				role="alert"
			>
				{changeError}
			</p>
		{/if}
		<button type="submit" class="btn btn-primary btn-lg btn-block mt-4" disabled={busy === 'change'}>
			{#if busy === 'change'}
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
				Deriving key…
			{:else}
				<Icon name="key" size={19} /> Change master password
			{/if}
		</button>
		<button type="button" class="btn btn-quiet btn-block mt-2" disabled={busy === 'change'} onclick={closeChange}>
			Cancel
		</button>
	</form>
</Sheet>
