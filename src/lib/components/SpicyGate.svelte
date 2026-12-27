<script lang="ts">
	import { onMount } from 'svelte';
	import { session } from '#lib/client/session.svelte.ts';
	import { SpicyUnlockError, spicy } from '#lib/client/spicy.svelte.ts';
	import { isSpicyCryptoAvailable } from '#lib/shared/spicy-crypto.ts';
	import Icon from './Icon.svelte';
	import Pip from './Pip.svelte';

	// The lock screen for the Spicy section. Shown when the vault exists but this session is not
	// unlocked yet. Three sub-states, driven by the store:
	//  1. pendingCode  → the master password was just verified: choose (or replace) this device's
	//                     6-digit code, then unlock;
	//  2. deviceCache  → enter the 6-digit code (local only, no server round-trip) to unlock;
	//  3. neither      → first time on this device (or code forgotten): enter the master password
	//                     to unwrap the content key, then choose a 6-digit code.
	// The master password and the code never leave the page.

	const MAX_CODE_ATTEMPTS = 5;
	const LOCKOUT_MS = 30_000;

	let mode = $state<'code' | 'master'>('code');
	let code = $state('');
	let password = $state('');
	let newCode = $state('');
	let confirmCode = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);
	let attempts = $state(0);
	let blockedUntil = $state(0);
	let nowMs = $state(Date.now());

	let cryptoAvailable = $derived(isSpicyCryptoAvailable());
	let blockedSec = $derived(Math.max(0, Math.ceil((blockedUntil - nowMs) / 1000)));

	// Whenever the gate switches screen (e.g. master password accepted → choose code), drop stale text.
	let phase = $derived(
		!spicy.hasKey ? 'none' : spicy.pendingCode ? 'choose' : spicy.deviceCache ? (mode === 'master' ? 'master' : 'code') : 'first'
	);
	let lastPhase = '';
	$effect(() => {
		if (phase !== lastPhase) {
			lastPhase = phase;
			error = null;
			code = '';
			password = '';
			newCode = '';
			confirmCode = '';
			attempts = 0;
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

	function digitsOnly(value: string): string {
		return value.replace(/\D/g, '').slice(0, 6);
	}

	async function retryMeta(): Promise<void> {
		await spicy.loadMeta(true);
	}

	async function submitCode(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy || blockedSec > 0) return;
		if (code.length !== 6) {
			error = 'Enter all 6 digits.';
			return;
		}
		busy = true;
		error = null;
		try {
			await spicy.unlockWithCode(code);
			code = '';
			attempts = 0;
		} catch (err) {
			code = '';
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
			await spicy.verifyMasterPassword(password);
			password = '';
		} catch (err) {
			error = err instanceof Error ? err.message : 'Wrong master password.';
		} finally {
			busy = false;
		}
	}

	async function submitNewCode(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy) return;
		if (!/^\d{6}$/.test(newCode)) {
			error = 'The code must be exactly 6 digits.';
			return;
		}
		if (newCode !== confirmCode) {
			error = "The codes don't match.";
			return;
		}
		busy = true;
		error = null;
		try {
			await spicy.setDeviceCode(newCode, { unlock: true });
			newCode = '';
			confirmCode = '';
		} catch (err) {
			error = err instanceof Error ? err.message : "Couldn't set the code.";
		} finally {
			busy = false;
		}
	}

	function switchToMaster(): void {
		mode = 'master';
		code = '';
		error = null;
	}

	function switchToCode(): void {
		mode = 'code';
		password = '';
		error = null;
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
				<p class="eyebrow">secure context needed</p>
				<h2 id="spicy-https-heading" class="mt-0.5 font-display text-[22px] leading-tight">Spicy needs HTTPS</h2>
			</div>
		</div>
		<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
			Encryption runs in your browser with the Web Crypto API, which only works over
			<span class="font-semibold text-[var(--ink)]">https://</span> (or localhost). Open the app from its HTTPS
			address to unlock Spicy here.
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
					<h2 id="spicy-error-heading" class="font-display text-[19px] leading-tight">Couldn't check Spicy</h2>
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
					class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name="flame" size={22} />
				</span>
				<div class="min-w-0">
					<p class="eyebrow">not set up yet</p>
					<h2 id="spicy-setup-heading" class="mt-0.5 font-display text-[22px] leading-tight">
						Spicy isn't set up yet
					</h2>
				</div>
			</div>
			<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
				First set a master password in <span class="font-semibold text-[var(--ink)]">Settings → Spicy</span>. It derives
				the encryption keys on your devices — the server never sees it and only stores ciphertext.
			</p>
			<a class="btn btn-primary btn-block mt-4" href="/settings">
				<Icon name="key" size={18} /> Open Settings → Spicy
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
				<p class="eyebrow">this device</p>
				<h2 id="spicy-choose-heading" class="mt-0.5 font-display text-[22px] leading-tight">
					Choose a 6-digit code
				</h2>
			</div>
		</div>
		<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
			This code unlocks Spicy on this device — you'll enter it every time you open the section. The code never
			leaves this device; the master password is the way back if you forget it.
		</p>
		<form class="mt-4" onsubmit={submitNewCode}>
			<label class="field-label" for="spicy-new-code">New 6-digit code</label>
			<input
				id="spicy-new-code"
				class="input text-center font-display !text-[26px] tracking-[0.45em] tabular-nums"
				type="password"
				inputmode="numeric"
				pattern="[0-9]*"
				maxlength="6"
				autocomplete="off"
				placeholder="••••••"
				value={newCode}
				oninput={(event) => {
					newCode = digitsOnly(event.currentTarget.value);
					error = null;
				}}
				disabled={busy}
			/>
			<label class="field-label mt-3" for="spicy-confirm-code">Confirm code</label>
			<input
				id="spicy-confirm-code"
				class="input text-center font-display !text-[26px] tracking-[0.45em] tabular-nums"
				type="password"
				inputmode="numeric"
				pattern="[0-9]*"
				maxlength="6"
				autocomplete="off"
				placeholder="••••••"
				value={confirmCode}
				oninput={(event) => {
					confirmCode = digitsOnly(event.currentTarget.value);
					error = null;
				}}
				disabled={busy}
			/>
			{#if error}
				<p
					class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
					role="alert"
				>
					{error}
				</p>
			{/if}
			<button type="submit" class="btn btn-primary btn-lg btn-block mt-4" disabled={busy}>
				{#if busy}
					<span
						class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
						aria-hidden="true"
					></span>
					Setting code…
				{:else}
					<Icon name="lock" size={19} /> Set code &amp; unlock
				{/if}
			</button>
		</form>
		<button
			type="button"
			class="btn btn-quiet btn-block mt-2"
			disabled={busy}
			onclick={() => spicy.lock()}
		>
			Not now
		</button>
	</section>
{:else if phase === 'code'}
	<section class="card-pop mt-5 p-5" aria-labelledby="spicy-lock-heading">
		<div class="flex items-center gap-3">
			<span
				class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			>
				<Icon name="lock" size={22} />
			</span>
			<div class="min-w-0">
				<p class="eyebrow">locked</p>
				<h2 id="spicy-lock-heading" class="mt-0.5 font-display text-[22px] leading-tight">Spicy is locked</h2>
			</div>
		</div>
		<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
			Enter your 6-digit code to unlock this device. You'll be asked again whenever you leave Spicy or the app.
		</p>
		<form class="mt-4" onsubmit={submitCode}>
			<label class="field-label" for="spicy-code">6-digit code</label>
			<input
				id="spicy-code"
				class="input text-center font-display !text-[26px] tracking-[0.45em] tabular-nums"
				type="password"
				inputmode="numeric"
				pattern="[0-9]*"
				maxlength="6"
				autocomplete="off"
				placeholder="••••••"
				aria-label="6-digit code"
				aria-invalid={error || blockedSec > 0 ? 'true' : undefined}
				value={code}
				oninput={(event) => {
					code = digitsOnly(event.currentTarget.value);
					error = null;
				}}
				disabled={busy || blockedSec > 0}
			/>
			{#if blockedSec > 0}
				<p class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium" role="alert">
					Too many tries — wait {blockedSec} s and try again.
				</p>
			{:else if error}
				<p class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium" role="alert">
					{error}
				</p>
			{/if}
			<button type="submit" class="btn btn-primary btn-lg btn-block mt-4" disabled={busy || blockedSec > 0}>
				{#if busy}
					<span
						class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
						aria-hidden="true"
					></span>
					Unlocking…
				{:else}
					<Icon name="lock" size={19} /> Unlock
				{/if}
			</button>
		</form>
		<button type="button" class="btn btn-quiet btn-block mt-2" disabled={busy} onclick={switchToMaster}>
			Forgot the code? Use master password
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
				<p class="eyebrow">{spicy.deviceCache ? 'master password' : 'new device'}</p>
				<h2 id="spicy-master-heading" class="mt-0.5 font-display text-[22px] leading-tight">
					{spicy.deviceCache ? 'Use your master password' : 'Set up Spicy on this device'}
				</h2>
			</div>
		</div>
		<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
			{spicy.deviceCache
				? 'Enter the master password to unlock. You will then choose a new 6-digit code for this device.'
				: 'Enter the master password you set in Settings. It unwraps the key that decrypts your Spicy photos and notes on this device — then you pick a 6-digit code for quick unlocking.'}
		</p>
		<form class="mt-4" onsubmit={submitMaster}>
			<label class="field-label" for="spicy-master-password">Master password</label>
			<input
				id="spicy-master-password"
				class="input"
				type="password"
				autocomplete="current-password"
				autocapitalize="off"
				autocorrect="off"
				spellcheck="false"
				placeholder="The master password you set in Settings"
				value={password}
				oninput={(event) => {
					password = event.currentTarget.value;
					error = null;
				}}
				disabled={busy}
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
		{:else if session.me}
			<p class="mt-3 text-center text-xs leading-relaxed text-[var(--ink-soft)]">
				It's the same master password as on your other devices — set in Settings → Spicy.
			</p>
		{/if}
	</section>
{/if}
