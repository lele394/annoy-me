<script lang="ts">
	import { onDestroy } from 'svelte';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import SpicyGate from '#lib/components/SpicyGate.svelte';
	import SpicyNotes from '#lib/components/SpicyNotes.svelte';
	import SpicyTimeline from '#lib/components/SpicyTimeline.svelte';

	type SpicyTab = 'timeline' | 'notes';
	let tab = $state<SpicyTab>('timeline');

	// ---- change 6-digit code sheet (only while unlocked)
	let codeOpen = $state(false);
	let oldCode = $state('');
	let newCode = $state('');
	let confirmCode = $state('');
	let savingCode = $state(false);
	let codeError = $state<string | null>(null);

	function digitsOnly(value: string): string {
		return value.replace(/\D/g, '').slice(0, 6);
	}

	function openCodeSheet(): void {
		oldCode = '';
		newCode = '';
		confirmCode = '';
		codeError = null;
		codeOpen = true;
	}

	function closeCodeSheet(): void {
		if (savingCode) return;
		codeOpen = false;
		oldCode = '';
		newCode = '';
		confirmCode = '';
		codeError = null;
	}

	async function saveCode(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (savingCode) return;
		codeError = null;
		if (!/^\d{6}$/.test(oldCode)) {
			codeError = 'Enter your current 6-digit code.';
			return;
		}
		if (!/^\d{6}$/.test(newCode)) {
			codeError = 'The new code must be exactly 6 digits.';
			return;
		}
		if (newCode !== confirmCode) {
			codeError = "The new codes don't match.";
			return;
		}
		savingCode = true;
		try {
			await spicy.changeCode(oldCode, newCode);
			codeOpen = false;
			oldCode = '';
			newCode = '';
			confirmCode = '';
			toasts.show('Code changed', 'success');
		} catch (err) {
			codeError = err instanceof Error ? err.message : "Couldn't change the code.";
		} finally {
			savingCode = false;
		}
	}

	function lockNow(): void {
		spicy.lock();
		toasts.show('Spicy locked 🔒');
	}

	// Leaving the Spicy route (or the layout unmounting) always drops the content key, so coming
	// back asks for the 6-digit code again. (The (app) layout also locks on navigation + app hide.)
	onDestroy(() => {
		spicy.lock();
	});
</script>

<svelte:head>
	<title>Spicy · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<header class="flex items-start justify-between gap-3 pt-2">
		<div>
			<p class="eyebrow">just for the two of you</p>
			<h1 class="mt-1 flex items-center gap-2.5 text-[32px] leading-none">
				<span
					class="flex h-10 w-10 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					aria-hidden="true"
				>
					<Icon name="flame" size={21} />
				</span>
				Spicy
			</h1>
		</div>
		{#if spicy.unlocked}
			<div class="flex items-center gap-1.5">
				<button
					type="button"
					class="icon-btn card-pop-sm !h-11 !w-11"
					aria-label="Change 6-digit code"
					title="Change 6-digit code"
					onclick={openCodeSheet}
				>
					<Icon name="key" size={19} />
				</button>
				<button
					type="button"
					class="icon-btn card-pop-sm !h-11 !w-11"
					aria-label="Lock Spicy"
					title="Lock Spicy"
					onclick={lockNow}
				>
					<Icon name="lock" size={19} />
				</button>
			</div>
		{/if}
	</header>
	<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
		Private photos and shared notes, encrypted on your devices before they reach the server. Only your master
		password and your 6-digit code unlock them. No notifications are sent from here.
	</p>

	{#if spicy.unlocked}
		<!-- sub tabs -->
		<div class="mt-4 grid grid-cols-2 gap-2" role="tablist" aria-label="Spicy view">
			<button
				type="button"
				role="tab"
				aria-selected={tab === 'timeline'}
				onclick={() => (tab = 'timeline')}
				class="flex min-h-11 items-center justify-center gap-1.5 rounded-[16px] border-2 px-1 font-display text-[14px] font-semibold transition-transform active:scale-[0.98] {tab ===
				'timeline'
					? 'border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
					: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
			>
				<Icon name="clock" size={17} /> Timeline
			</button>
			<button
				type="button"
				role="tab"
				aria-selected={tab === 'notes'}
				onclick={() => (tab = 'notes')}
				class="flex min-h-11 items-center justify-center gap-1.5 rounded-[16px] border-2 px-1 font-display text-[14px] font-semibold transition-transform active:scale-[0.98] {tab ===
				'notes'
					? 'border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
					: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
			>
				<Icon name="note" size={17} /> Notes
			</button>
		</div>

		{#if tab === 'timeline'}
			<SpicyTimeline />
		{:else}
			<SpicyNotes />
		{/if}
	{:else}
		<SpicyGate />
	{/if}

	<p class="mt-8 text-center text-xs leading-relaxed text-[var(--ink-soft)]">
		Encrypted end-to-end with AES-256-GCM · keys derived on your devices · the server stores ciphertext only
	</p>
</main>

<!-- Change this device's 6-digit unlock code -->
<Sheet open={codeOpen} title="Change 6-digit code" onclose={closeCodeSheet}>
	<form onsubmit={saveCode}>
		<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
			Your 6-digit code unlocks Spicy on this device. The new code replaces the old one here right away; your
			master password doesn't change.
		</p>
		<label class="field-label mt-4" for="spicy-old-code">Current code</label>
		<input
			id="spicy-old-code"
			class="input text-center font-display !text-[24px] tracking-[0.45em] tabular-nums"
			type="password"
			inputmode="numeric"
			pattern="[0-9]*"
			maxlength="6"
			autocomplete="off"
			placeholder="••••••"
			value={oldCode}
			oninput={(event) => {
				oldCode = digitsOnly(event.currentTarget.value);
				codeError = null;
			}}
			disabled={savingCode}
		/>
		<label class="field-label mt-3" for="spicy-next-code">New 6-digit code</label>
		<input
			id="spicy-next-code"
			class="input text-center font-display !text-[24px] tracking-[0.45em] tabular-nums"
			type="password"
			inputmode="numeric"
			pattern="[0-9]*"
			maxlength="6"
			autocomplete="off"
			placeholder="••••••"
			value={newCode}
			oninput={(event) => {
				newCode = digitsOnly(event.currentTarget.value);
				codeError = null;
			}}
			disabled={savingCode}
		/>
		<label class="field-label mt-3" for="spicy-next-code-confirm">Confirm new code</label>
		<input
			id="spicy-next-code-confirm"
			class="input text-center font-display !text-[24px] tracking-[0.45em] tabular-nums"
			type="password"
			inputmode="numeric"
			pattern="[0-9]*"
			maxlength="6"
			autocomplete="off"
			placeholder="••••••"
			value={confirmCode}
			oninput={(event) => {
				confirmCode = digitsOnly(event.currentTarget.value);
				codeError = null;
			}}
			disabled={savingCode}
		/>
		{#if codeError}
			<p
				class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
				role="alert"
			>
				{codeError}
			</p>
		{/if}
		<button type="submit" class="btn btn-primary btn-lg btn-block mt-4" disabled={savingCode}>
			{#if savingCode}
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
				Saving…
			{:else}
				<Icon name="key" size={19} /> Save new code
			{/if}
		</button>
		<button type="button" class="btn btn-quiet btn-block mt-2" disabled={savingCode} onclick={closeCodeSheet}>
			Cancel
		</button>
	</form>
</Sheet>
