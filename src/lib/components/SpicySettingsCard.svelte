<script lang="ts">
	import { onMount } from 'svelte';
	import { errorMessage } from '#lib/client/api.ts';
	import { formatDateTime } from '#lib/client/format.ts';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { isSpicyCryptoAvailable } from '#lib/shared/spicy-crypto.ts';
	import type { Role } from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';
	import Sheet from './Sheet.svelte';

	interface Props {
		myRole: Role;
		otherName: string;
	}

	let { myRole, otherName }: Props = $props();

	let busy = $state<'setup' | 'change' | 'code' | 'forget' | 'reset' | null>(null);
	let error = $state<string | null>(null);

	// ---- first-time master password setup
	let newPassword = $state('');
	let confirmPassword = $state('');

	// ---- this device's 6-digit code (offered right after setup while the key is in memory)
	let code1 = $state('');
	let code2 = $state('');
	let codeError = $state<string | null>(null);

	// ---- change master password sheet
	let changeOpen = $state(false);
	let currentPw = $state('');
	let nextPw = $state('');
	let confirmPw = $state('');
	let changeError = $state<string | null>(null);

	let cryptoAvailable = $derived(isSpicyCryptoAvailable());
	let keyInfo = $derived(spicy.keyInfo);
	let hasKey = $derived(spicy.hasKey);
	let deviceCode = $derived(spicy.hasDeviceCode);
	let pending = $derived(spicy.pendingCode);
	let setByLabel = $derived(
		keyInfo?.setBy ? (keyInfo.setBy === myRole ? 'you' : otherName) : null
	);
	let setAt = $derived(keyInfo ? formatDateTime(keyInfo.updatedAt) : '');

	onMount(() => {
		void spicy.loadMeta(true);
	});

	function digitsOnly(value: string): string {
		return value.replace(/\D/g, '').slice(0, 6);
	}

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

	async function setDeviceCode(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy) return;
		codeError = null;
		if (!/^\d{6}$/.test(code1)) {
			codeError = 'The code must be exactly 6 digits.';
			return;
		}
		if (code1 !== code2) {
			codeError = "The codes don't match.";
			return;
		}
		busy = 'code';
		try {
			await spicy.setDeviceCode(code1, { unlock: false });
			code1 = '';
			code2 = '';
			toasts.show('6-digit code set for this device', 'success');
		} catch (err) {
			codeError = err instanceof Error ? err.message : "Couldn't set the code.";
		} finally {
			busy = null;
		}
	}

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
				'Erase every Spicy photo, note and the master password for both of you? This cannot be undone.'
			)
		) {
			return;
		}
		busy = 'reset';
		try {
			await spicy.resetAll();
			newPassword = '';
			confirmPassword = '';
			code1 = '';
			code2 = '';
			error = null;
			codeError = null;
			toasts.show('Spicy was erased', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't erase Spicy."), 'error');
		} finally {
			busy = null;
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
			An extra-private, end-to-end encrypted space for photos and shared notes. The master password derives the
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
			<form class="mt-3" onsubmit={setupMaster}>
				<label class="field-label" for="spicy-master-new">Master password</label>
				<input
					id="spicy-master-new"
					class="input"
					type="password"
					autocomplete="new-password"
					autocapitalize="off"
					autocorrect="off"
					spellcheck="false"
					placeholder="a few words or a sentence"
					value={newPassword}
					oninput={(event) => {
						newPassword = event.currentTarget.value;
						error = null;
					}}
					disabled={busy === 'setup' || !cryptoAvailable}
				/>
				<label class="field-label mt-3" for="spicy-master-confirm">Confirm master password</label>
				<input
					id="spicy-master-confirm"
					class="input"
					type="password"
					autocomplete="new-password"
					autocapitalize="off"
					autocorrect="off"
					spellcheck="false"
					placeholder="type it again"
					value={confirmPassword}
					oninput={(event) => {
						confirmPassword = event.currentTarget.value;
						error = null;
					}}
					disabled={busy === 'setup' || !cryptoAvailable}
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
					locally and only the wrapped key is stored on the server. If you lose it, the Spicy photos and notes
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
								Spicy asks for it whenever you open the section or come back to the app.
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
					<form class="mt-3" onsubmit={setDeviceCode}>
						<div class="grid grid-cols-2 gap-2">
							<div>
								<label class="field-label" for="spicy-settings-code">6-digit code</label>
								<input
									id="spicy-settings-code"
									class="input text-center font-display !text-[20px] tracking-[0.35em] tabular-nums"
									type="password"
									inputmode="numeric"
									pattern="[0-9]*"
									maxlength="6"
									autocomplete="off"
									placeholder="••••••"
									value={code1}
									oninput={(event) => {
										code1 = digitsOnly(event.currentTarget.value);
										codeError = null;
									}}
									disabled={busy === 'code'}
								/>
							</div>
							<div>
								<label class="field-label" for="spicy-settings-code2">Confirm code</label>
								<input
									id="spicy-settings-code2"
									class="input text-center font-display !text-[20px] tracking-[0.35em] tabular-nums"
									type="password"
									inputmode="numeric"
									pattern="[0-9]*"
									maxlength="6"
									autocomplete="off"
									placeholder="••••••"
									value={code2}
									oninput={(event) => {
										code2 = digitsOnly(event.currentTarget.value);
										codeError = null;
									}}
									disabled={busy === 'code'}
								/>
							</div>
						</div>
						{#if codeError}
							<p
								class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
								role="alert"
							>
								{codeError}
							</p>
						{/if}
						<button type="submit" class="btn btn-sm btn-primary mt-3" disabled={busy === 'code'}>
							{busy === 'code' ? 'Saving…' : 'Set code'}
						</button>
					</form>
				{:else}
					<p class="font-display text-[15px] leading-tight">No 6-digit code on this device yet</p>
					<p class="mt-1 text-xs leading-snug text-[var(--ink-soft)]">
						Open Spicy to choose one. It is what unlocks the section on this device; the code stays on the
						device and is never sent to the server.
					</p>
					<a class="link-quiet mt-2 inline-block text-sm" href="/spicy">Open Spicy</a>
				{/if}
			</div>

			<div class="mt-3 flex items-start justify-between gap-3 border-t-2 border-dashed border-[var(--hairline)] pt-3">
				<p class="text-xs leading-snug text-[var(--ink-soft)]">
					Erasing removes every Spicy photo, note and the master password for both of you. It cannot be undone.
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
	</div>
</section>

<!-- Change master password -->
<Sheet open={changeOpen} title="Change master password" onclose={closeChange}>
	<form onsubmit={submitChange}>
		<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
			Your new master password re-wraps the same content key — photos and notes stay readable. A device's saved
			6-digit code keeps working; other devices only need the new master password if their code is cleared.
		</p>
		<label class="field-label mt-4" for="spicy-current-pw">Current master password</label>
		<input
			id="spicy-current-pw"
			class="input"
			type="password"
			autocomplete="current-password"
			autocapitalize="off"
			autocorrect="off"
			spellcheck="false"
			value={currentPw}
			oninput={(event) => {
				currentPw = event.currentTarget.value;
				changeError = null;
			}}
			disabled={busy === 'change'}
		/>
		<label class="field-label mt-3" for="spicy-next-pw">New master password</label>
		<input
			id="spicy-next-pw"
			class="input"
			type="password"
			autocomplete="new-password"
			autocapitalize="off"
			autocorrect="off"
			spellcheck="false"
			placeholder="a few words or a sentence"
			value={nextPw}
			oninput={(event) => {
				nextPw = event.currentTarget.value;
				changeError = null;
			}}
			disabled={busy === 'change'}
		/>
		<label class="field-label mt-3" for="spicy-next-pw-confirm">Confirm new master password</label>
		<input
			id="spicy-next-pw-confirm"
			class="input"
			type="password"
			autocomplete="new-password"
			autocapitalize="off"
			autocorrect="off"
			spellcheck="false"
			value={confirmPw}
			oninput={(event) => {
				confirmPw = event.currentTarget.value;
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
