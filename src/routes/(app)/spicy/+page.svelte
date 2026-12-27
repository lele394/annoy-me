<script lang="ts">
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import SpicyGate from '#lib/components/SpicyGate.svelte';
	import SpicyKeypad from '#lib/components/SpicyKeypad.svelte';
	import SpicyNotes from '#lib/components/SpicyNotes.svelte';
	import SpicyTimeline from '#lib/components/SpicyTimeline.svelte';

	type SpicyTab = 'timeline' | 'notes';
	let tab = $state<SpicyTab>('timeline');

	// ---- change 6-digit code sheet (only while unlocked) — 3 keypad steps: current → new → confirm
	let codeOpen = $state(false);
	let codeStep = $state<'current' | 'new' | 'confirm'>('current');
	let codeOld = $state('');
	let codeNew = $state('');
	let codeReset = $state(0);
	let savingCode = $state(false);
	let codeError = $state<string | null>(null);

	// Note: resetCodeFlow must NOT touch codeError — the mismatch and wrong-current paths set an
	// error and then reset the steps, so clearing it here would hide those messages.
	function resetCodeFlow(): void {
		codeStep = 'current';
		codeOld = '';
		codeNew = '';
		codeReset += 1;
	}

	function openCodeSheet(): void {
		codeError = null;
		resetCodeFlow();
		codeOpen = true;
	}

	function closeCodeSheet(): void {
		if (savingCode) return;
		codeOpen = false;
		codeError = null;
		resetCodeFlow();
	}

	async function onCodeComplete(code: string): Promise<void> {
		if (savingCode) return;
		codeError = null;
		if (codeStep === 'current') {
			codeOld = code;
			codeStep = 'new';
			codeReset += 1;
			return;
		}
		if (codeStep === 'new') {
			codeNew = code;
			codeStep = 'confirm';
			codeReset += 1;
			return;
		}
		if (code !== codeNew) {
			codeError = "The new codes don't match. Start again.";
			resetCodeFlow();
			return;
		}
		savingCode = true;
		try {
			await spicy.changeCode(codeOld, codeNew);
			codeOpen = false;
			resetCodeFlow();
			toasts.show('Code changed', 'success');
		} catch (err) {
			codeError = err instanceof Error ? err.message : "Couldn't change the code.";
			resetCodeFlow();
		} finally {
			savingCode = false;
		}
	}

	function lockNow(): void {
		spicy.lock();
		toasts.show('Spicy locked 🔒');
	}
</script>

<svelte:head>
	<title>Spicy · Annoy Me</title>
</svelte:head>

<main class="screen page-pad {spicy.unlocked ? '' : 'flex min-h-dvh flex-col'}">
	{#if spicy.unlocked}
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
		</header>
		<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
			Private photos and shared notes, encrypted on your devices before they reach the server. Only your master
			password and your 6-digit code unlock them. No notifications are sent from here.
		</p>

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

		<p class="mt-8 text-center text-xs leading-relaxed text-[var(--ink-soft)]">
			Encrypted end-to-end with AES-256-GCM · keys derived on your devices · the server stores ciphertext only
		</p>
	{:else}
		<SpicyGate />
	{/if}
</main>

<!-- Change this device's 6-digit unlock code (keypad, no keyboard) -->
<Sheet open={codeOpen} title="Change 6-digit code" onclose={closeCodeSheet}>
	<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
		Your 6-digit code unlocks Spicy on this device. The new code replaces the old one here right away; your
		master password doesn't change.
	</p>
	<p
		class="mt-3 rounded-[16px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-2.5 text-sm font-semibold"
		role="status"
	>
		{#if codeStep === 'current'}
			Step 1 of 3 · Tap your current 6-digit code
		{:else if codeStep === 'new'}
			Step 2 of 3 · Tap a new 6-digit code
		{:else}
			Step 3 of 3 · Tap the new code again to confirm
		{/if}
	</p>
	<SpicyKeypad disabled={savingCode} clearSignal={codeReset} oncomplete={onCodeComplete} />
	{#if savingCode}
		<p class="mt-3 flex items-center justify-center gap-2 text-sm text-[var(--ink-soft)]" role="status">
			<span
				class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
				aria-hidden="true"
			></span>
			Saving…
		</p>
	{/if}
	{#if codeError}
		<p
			class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
			role="alert"
		>
			{codeError}
		</p>
	{/if}
	<button type="button" class="btn btn-quiet btn-block mt-3" disabled={savingCode} onclick={closeCodeSheet}>
		Cancel
	</button>
</Sheet>
