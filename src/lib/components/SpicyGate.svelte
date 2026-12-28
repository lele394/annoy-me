<script lang="ts">
	import { onMount } from 'svelte';
	import { SpicyUnlockError, spicy } from '#lib/client/spicy.svelte.ts';
	import { isSpicyCryptoAvailable } from '#lib/shared/spicy-crypto.ts';
	import Icon from './Icon.svelte';
	import Pip from './Pip.svelte';
	import SecretInput from './SecretInput.svelte';
	import SpicyKeypad from './SpicyKeypad.svelte';

	// The lock screen for the E2E-encrypted sections (Spicy and Chat). Shown when the vault exists
	// but this session is not unlocked yet. Three sub-states, driven by the shared store:
	//  1. pendingCode  → the master password was just verified: choose (or replace) this device's
	//                     6-digit code on the keypad, then unlock;
	//  2. deviceCache  → enter the 6-digit code on the keypad (local only, auto-submits on the 6th
	//                     digit) to unlock;
	//  3. neither      → first time on this device (or code forgotten): enter the master password
	//                     to unwrap the content key, then choose a 6-digit code.
	// 6-digit codes are only ever entered on the keypad (no input → no system keyboard, no
	// password-manager prompt). The master password uses SecretInput (masked, but not type=password).

	interface Props {
		/** Which section is showing the gate ("Spicy" or "Chat") — affects copy + unlock behavior. */
		section?: 'Spicy' | 'Chat';
		/**
		 * 'spicy' (default): classic Spicy gate (code keypad / master password → choose device code).
		 * 'chat': unlock manually locked Chat with the code (or master password) — no code setup step,
		 *         and it does not unlock Spicy.
		 */
		purpose?: 'spicy' | 'chat';
	}

	let { section = 'Spicy', purpose = 'spicy' }: Props = $props();

	const MAX_CODE_ATTEMPTS = 5;
	const LOCKOUT_MS = 30_000;

	let mode = $state<'code' | 'master'>('code');
	let password = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);
	let attempts = $state(0);
	let blockedUntil = $state(0);
	let nowMs = $state(Date.now());

	// ---- code keypad (locked screen)
	let keypadReset = $state(0);
	// ---- choose-code keypad (two steps: new → confirm)
	let chooseStep = $state<'new' | 'confirm'>('new');
	let firstCode = $state('');
	let chooseReset = $state(0);
	let chooseError = $state<string | null>(null);

	let cryptoAvailable = $derived(isSpicyCryptoAvailable());
	let blockedSec = $derived(Math.max(0, Math.ceil((blockedUntil - nowMs) / 1000)));

	// Whenever the gate switches screen (e.g. master password accepted → choose code), drop stale state.
	let phase = $derived(
		!spicy.hasKey
			? 'none'
			: purpose === 'chat'
				? spicy.deviceCache
					? mode === 'master'
						? 'master'
						: 'code'
					: 'first'
				: spicy.pendingCode
					? 'choose'
					: spicy.deviceCache
						? mode === 'master'
							? 'master'
							: 'code'
						: 'first'
	);
	let lastPhase = '';
	$effect(() => {
		if (phase !== lastPhase) {
			lastPhase = phase;
			error = null;
			password = '';
			attempts = 0;
			keypadReset += 1;
			chooseError = null;
			chooseStep = 'new';
			firstCode = '';
			chooseReset += 1;
			if (phase === 'code') mode = 'code';
		}
	});

	onMount(() => {
		// Refresh the public key info from the server when the gate appears (picks up a master
		// password change / reset made on the other device); falls back to the cached copy offline.
		void spicy.loadMeta(true);
		const ticker = window.setInterval(() => {
			nowMs = Date.now();
			if (blockedUntil > 0 && nowMs >= blockedUntil) blockedUntil = 0;
		}, 500);
		return () => clearInterval(ticker);
	});

	async function retryMeta(): Promise<void> {
		await spicy.loadMeta(true);
	}

	/** Called automatically when the 6th digit is tapped on the lock screen (no Enter needed). */
	async function submitCode(code: string): Promise<void> {
		if (busy) return;
		busy = true;
		error = null;
		try {
			if (purpose === 'chat') await spicy.unlockChatWithCode(code);
			else await spicy.unlockWithCode(code);
			attempts = 0;
		} catch (err) {
			if (err instanceof SpicyUnlockError && err.code === 'no_device_key') {
				mode = 'master';
				error = null;
			} else if (attempts + 1 >= MAX_CODE_ATTEMPTS) {
				attempts = 0;
				blockedUntil = Date.now() + LOCKOUT_MS;
				nowMs = Date.now();
			} else {
				attempts += 1;
				const left = MAX_CODE_ATTEMPTS - attempts;
				error =
					err instanceof SpicyUnlockError && err.code === 'wrong_code'
						? `Wrong code — try again. ${left} ${left === 1 ? 'try' : 'tries'} left.`
						: err instanceof Error
							? err.message
							: 'Wrong code — try again.';
			}
		} finally {
			busy = false;
			keypadReset += 1;
		}
	}

	/** Two-step keypad flow: tap the new code, then tap the same digits again to confirm. */
	async function submitChoose(code: string): Promise<void> {
		if (busy) return;
		chooseError = null;
		if (chooseStep === 'new') {
			firstCode = code;
			chooseStep = 'confirm';
			chooseReset += 1;
			return;
		}
		if (code !== firstCode) {
			chooseError = "The codes don't match. Start again.";
			chooseStep = 'new';
			firstCode = '';
			chooseReset += 1;
			return;
		}
		busy = true;
		try {
			await spicy.setDeviceCode(code, { unlock: true });
			firstCode = '';
		} catch (err) {
			chooseError = err instanceof Error ? err.message : "Couldn't set the code.";
			chooseStep = 'new';
			firstCode = '';
			chooseReset += 1;
		} finally {
			busy = false;
		}
	}

	async function submitMaster(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy) return;
		if (!password) {
			error = 'Enter the master password.';
			return;
		}
		busy = true;
		error = null;
		try {
			if (purpose === 'chat') await spicy.unlockChatWithMasterPassword(password);
			else await spicy.verifyMasterPassword(password);
			password = '';
		} catch (err) {
			error = err instanceof Error ? err.message : 'Wrong master password.';
		} finally {
			busy = false;
		}
	}

	function switchToMaster(): void {
		mode = 'master';
		error = null;
	}

	function switchToCode(): void {
		mode = 'code';
		password = '';
		error = null;
		keypadReset += 1;
	}
</script>

{#if !cryptoAvailable}
	<section class="card-pop mt-5 p-5" aria-labelledby="spicy-https-heading">
		<div class="flex items-center gap-3">
			<span
				class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			>
				<Icon name="lock" size={22} />
			</span>
			<div class="min-w-0">
				<h2 id="spicy-https-heading" class="font-display text-[22px] leading-tight">{section} needs HTTPS</h2>
			</div>
		</div>
		<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
			Open the app from its <span class="font-semibold text-[var(--ink)]">https://</span> address (or localhost) to
			unlock {section} here.
		</p>
	</section>
{:else if spicy.keyLoading && !spicy.keyInfo}
	<div class="card-pop mt-5 space-y-3 p-5" aria-hidden="true">
		<div class="skeleton h-6 w-36"></div>
		<div class="skeleton h-4 w-full"></div>
		<div class="skeleton h-12 w-full"></div>
	</div>
{:else if !spicy.keyInfo}
	{#if spicy.keyError}
		<section class="card-pop mt-5 p-5" aria-labelledby="spicy-error-heading">
			<div class="flex items-center gap-3">
				<Pip size={64} pose="sleepy" soft />
				<div>
					<h2 id="spicy-error-heading" class="font-display text-[19px] leading-tight">Couldn't check E2E encryption</h2>
					<p class="text-sm text-[var(--ink-soft)]">{spicy.keyError}</p>
				</div>
			</div>
			<button type="button" class="btn btn-sm mt-4" onclick={retryMeta}>
				<Icon name="refresh" size={16} /> Try again
			</button>
		</section>
	{:else}
		<section class="card-pop mt-5 p-5" aria-labelledby="spicy-setup-heading">
			<div class="flex items-center gap-3">
				<span
					class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] border-2 border-[var(--pop-border)] {purpose === 'chat'
						? 'bg-[var(--sky)]'
						: 'bg-[var(--coral)]'} text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name={purpose === 'chat' ? 'lock' : 'flame'} size={22} />
				</span>
				<div class="min-w-0">
					<h2 id="spicy-setup-heading" class="font-display text-[22px] leading-tight">
						{section} isn't set up yet
					</h2>
				</div>
			</div>
			<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
				Set a master password in <span class="font-semibold text-[var(--ink)]">Settings → E2E Encryption</span> first.
			</p>
			<a class="btn btn-primary btn-block mt-4" href="/settings">
				<Icon name="key" size={18} /> Open Settings → E2E Encryption
			</a>
		</section>
	{/if}
{:else if phase === 'choose'}
	<section class="card-pop mt-5 p-5" aria-labelledby="spicy-choose-heading">
		<div class="flex items-center gap-3">
			<span
				class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			>
				<Icon name="key" size={22} />
			</span>
			<div class="min-w-0">
				<p class="eyebrow">this device · step {chooseStep === 'new' ? '1' : '2'} of 2</p>
				<h2 id="spicy-choose-heading" class="mt-0.5 font-display text-[22px] leading-tight">
					Choose a 6-digit code
				</h2>
			</div>
		</div>
		<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
			{#if chooseStep === 'new'}
				Tap a new 6-digit code for this device.
			{:else}
				Tap the same 6 digits again to confirm.
			{/if}
		</p>
		<SpicyKeypad disabled={busy} clearSignal={chooseReset} oncomplete={submitChoose} />
		{#if busy}
			<p class="mt-3 flex items-center justify-center gap-2 text-sm text-[var(--ink-soft)]" role="status">
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
				Setting code…
			</p>
		{/if}
		{#if chooseError}
			<p
				class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
				role="alert"
			>
				{chooseError}
			</p>
		{/if}
		<button
			type="button"
			class="btn btn-quiet btn-block mt-3"
			disabled={busy}
			onclick={() => spicy.lock()}
		>
			Not now
		</button>
	</section>
{:else if phase === 'code'}
	<section
		class="flex flex-1 flex-col items-center justify-center py-6"
		aria-label={section}
	>
		<SpicyKeypad disabled={busy || blockedSec > 0} clearSignal={keypadReset} oncomplete={submitCode} />
		<div class="mt-4 min-h-[22px] text-center text-sm" role="status" aria-live="polite">
			{#if busy}
				<span class="text-[var(--ink-soft)]">Unlocking…</span>
			{:else if blockedSec > 0}
				<span class="font-medium text-[var(--cherry)]">Too many tries — wait {blockedSec} s</span>
			{:else if error}
				<span class="font-medium text-[var(--cherry)]">{error}</span>
			{/if}
		</div>
		<button
			type="button"
			class="mt-2 text-xs font-semibold text-[var(--ink-soft)] underline decoration-dotted underline-offset-4 disabled:opacity-50"
			disabled={busy}
			onclick={switchToMaster}
		>
			Forgot code?
		</button>
	</section>
{:else}
	<section class="card-pop mt-5 p-5" aria-labelledby="spicy-master-heading">
		<div class="flex items-center gap-3">
			<span
				class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			>
				<Icon name="key" size={22} />
			</span>
			<div class="min-w-0">
				<p class="eyebrow">{purpose === 'chat'
					? 'chat locked'
					: spicy.deviceCache
						? 'master password'
						: 'new device'}</p>
				<h2 id="spicy-master-heading" class="mt-0.5 font-display text-[22px] leading-tight">
					{purpose === 'chat' || spicy.deviceCache
						? 'Use your master password'
						: 'Set up E2E encryption on this device'}
				</h2>
			</div>
		</div>
		<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
			{#if purpose === 'chat'}
				Enter your master password to unlock Chat on this device. Spicy stays locked.
			{:else if spicy.deviceCache}
				Enter your master password, then choose a new 6-digit code for this device.
			{:else}
				Enter your master password, then choose a 6-digit code for this device.
			{/if}
		</p>
		<form class="mt-4" onsubmit={submitMaster} autocomplete="off">
			<label class="field-label" for="spicy-master-password">Master password</label>
			<SecretInput
				id="spicy-master-password"
				value={password}
				oninput={(next) => {
					password = next;
					error = null;
				}}
				disabled={busy}
				placeholder="The master password you set in Settings → E2E Encryption"
			/>
			{#if error}
				<p class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium" role="alert">
					{error}
				</p>
			{/if}
			<button type="submit" class="btn btn-primary btn-lg btn-block mt-4" disabled={busy}>
				{#if busy}
					<span
						class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
						aria-hidden="true"
					></span>
					Checking…
				{:else}
					<Icon name="key" size={19} /> Continue
				{/if}
			</button>
		</form>
		{#if spicy.deviceCache}
			<button type="button" class="btn btn-quiet btn-block mt-2" disabled={busy} onclick={switchToCode}>
				Use the 6-digit code instead
			</button>
		{/if}
	</section>
{/if}
