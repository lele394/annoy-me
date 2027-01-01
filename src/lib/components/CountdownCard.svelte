<script lang="ts">
	import { api, ApiError, errorMessage } from '#lib/client/api.ts';
	import { confirmAction } from '#lib/client/confirm.ts';
	import { formatTargetDateTime } from '#lib/client/format.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import {
		COUNTDOWN_DURATION_UNITS,
		addCountdownDuration,
		countdownBetween,
		countdownDisplayUnits,
		formatCountdownText,
		fromLocalDateTimeInput,
		toLocalDateTimeInput,
		type CountdownDurationUnit
	} from '#lib/shared/countdown.ts';
	import type { Countdown, CountdownResponse, Role } from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';
	import Sheet from './Sheet.svelte';

	interface Props {
		countdown: Countdown | null;
		/** Server-corrected "now" in ms (ticks every second in the parent). */
		nowMs: number;
		myRole: Role;
		otherName: string;
		onchanged: (next: Countdown | null, serverTime?: string) => void;
		/** Offline mode: the countdown still ticks from the saved copy, but edits need a connection. */
		offline?: boolean;
		/** Render only the detail (no outer card/heading) — used inside the Home countdown widget. */
		embedded?: boolean;
	}

	let {
		countdown,
		nowMs,
		myRole,
		otherName,
		offline = false,
		onchanged,
		embedded = false
	}: Props = $props();

	const OFFLINE_COUNTDOWN_MESSAGE = "You're offline — you can't change the countdown right now.";
	let isOffline = $derived(offline || (typeof navigator !== 'undefined' && navigator.onLine === false));

	type Mode = 'duration' | 'date';

	const QUICK_DURATIONS: Array<{ label: string; amount: number; unit: CountdownDurationUnit }> = [
		{ label: '1 day', amount: 1, unit: 'days' },
		{ label: '3 days', amount: 3, unit: 'days' },
		{ label: '1 week', amount: 1, unit: 'weeks' },
		{ label: '2 weeks', amount: 2, unit: 'weeks' },
		{ label: '1 month', amount: 1, unit: 'months' }
	];
	const HORIZON_YEARS = Math.round(LIMITS.countdownHorizonDays / 365);

	// ---- the live countdown
	let targetMs = $derived(countdown ? Date.parse(countdown.targetAt) : Number.NaN);
	let parts = $derived(countdown ? countdownBetween(nowMs, targetMs) : null);
	let units = $derived(parts ? countdownDisplayUnits(parts) : []);
	let expired = $derived(Boolean(parts?.expired));
	let setByLabel = $derived(
		countdown?.setBy ? (countdown.setBy === myRole ? 'you' : otherName) : null
	);

	// ---- set / edit sheet
	let sheetOpen = $state(false);
	let wasEditing = $state(false);
	let mode = $state<Mode>('duration');
	let labelInput = $state('');
	let dateInput = $state('');
	let amountInput = $state('1');
	let unitInput = $state<CountdownDurationUnit>('days');
	let saving = $state(false);
	let clearing = $state(false);
	let formError = $state<string | null>(null);

	/** Target computed from the form (ms; NaN when the input is incomplete). */
	let previewTargetMs = $derived.by(() => {
		if (mode === 'date') return fromLocalDateTimeInput(dateInput) ?? Number.NaN;
		const amount = Number(amountInput);
		if (!Number.isFinite(amount) || amount <= 0) return Number.NaN;
		return addCountdownDuration(nowMs, amount, unitInput);
	});
	let previewFinite = $derived(Number.isFinite(previewTargetMs));
	let previewFuture = $derived(previewFinite && previewTargetMs > nowMs);
	let previewTooFar = $derived(
		previewFinite && previewTargetMs > nowMs + LIMITS.countdownHorizonDays * 86_400_000
	);
	let previewIso = $derived(previewFinite ? new Date(previewTargetMs).toISOString() : '');
	let quickSelected = $derived((amount: number, unit: CountdownDurationUnit) =>
		Number(amountInput) === amount && unitInput === unit
	);

	function openNew(): void {
		wasEditing = false;
		mode = 'duration';
		labelInput = '';
		amountInput = '1';
		unitInput = 'days';
		dateInput = toLocalDateTimeInput(nowMs + 24 * 60 * 60 * 1000);
		formError = null;
		sheetOpen = true;
	}

	function openEdit(): void {
		if (!countdown) return openNew();
		wasEditing = true;
		labelInput = countdown.label;
		amountInput = '1';
		unitInput = 'days';
		formError = null;
		// An expired countdown can't be saved again as-is: start from a duration, keeping the label.
		if (Number.isFinite(targetMs) && targetMs > nowMs) {
			mode = 'date';
			dateInput = toLocalDateTimeInput(targetMs);
		} else {
			mode = 'duration';
			dateInput = toLocalDateTimeInput(nowMs + 24 * 60 * 60 * 1000);
		}
		sheetOpen = true;
	}

	function closeSheet(): void {
		if (saving || clearing) return;
		sheetOpen = false;
	}

	function chooseMode(next: Mode): void {
		mode = next;
		formError = null;
		if (next === 'duration' && !Number.isFinite(fromLocalDateTimeInput(dateInput))) {
			dateInput = toLocalDateTimeInput(nowMs + 24 * 60 * 60 * 1000);
		}
	}

	function pickQuick(amount: number, unit: CountdownDurationUnit): void {
		amountInput = String(amount);
		unitInput = unit;
		formError = null;
	}

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (saving) return;
		formError = null;
		if (isOffline) {
			formError = OFFLINE_COUNTDOWN_MESSAGE;
			return;
		}
		let target: number;
		if (mode === 'date') {
			const parsed = fromLocalDateTimeInput(dateInput);
			if (parsed === null) {
				formError = 'Pick a date and time.';
				return;
			}
			target = parsed;
		} else {
			const amount = Number(amountInput);
			if (!Number.isInteger(amount) || amount < 1 || amount > 9999) {
				formError = 'Enter a whole number of units from 1 to 9999.';
				return;
			}
			target = addCountdownDuration(nowMs, amount, unitInput);
			if (!Number.isFinite(target)) {
				formError = 'Enter a whole number of units from 1 to 9999.';
				return;
			}
		}
		if (target <= nowMs) {
			formError = 'Pick a time in the future.';
			return;
		}
		if (target > nowMs + LIMITS.countdownHorizonDays * 86_400_000) {
			formError = `Pick a time within the next ${HORIZON_YEARS} years.`;
			return;
		}
		saving = true;
		try {
			const res = await api.put<CountdownResponse>('/api/v1/countdown', {
				targetAt: new Date(target).toISOString(),
				label: labelInput.trim()
			});
			onchanged(res.countdown, res.serverTime);
			sheetOpen = false;
			toasts.show(wasEditing ? 'Countdown updated' : 'Countdown started', 'success');
		} catch (err) {
			formError =
				err instanceof ApiError && err.status === 0
					? OFFLINE_COUNTDOWN_MESSAGE
					: errorMessage(err, "Couldn't save the countdown.");
		} finally {
			saving = false;
		}
	}

	async function clearCountdown(): Promise<void> {
		if (clearing) return;
		if (isOffline) {
			toasts.show(OFFLINE_COUNTDOWN_MESSAGE, 'error');
			return;
		}
		if (
			!(await confirmAction({
				title: 'Remove countdown?',
				message: 'Remove the countdown for both of you?',
				confirmLabel: 'Remove',
				tone: 'danger'
			}))
		) {
			return;
		}
		clearing = true;
		try {
			await api.del('/api/v1/countdown');
			onchanged(null);
			sheetOpen = false;
			toasts.show('Countdown removed');
		} catch (err) {
			toasts.show(
				err instanceof ApiError && err.status === 0
					? OFFLINE_COUNTDOWN_MESSAGE
					: errorMessage(err, "Couldn't remove the countdown."),
				'error'
			);
		} finally {
			clearing = false;
		}
	}
</script>

{#snippet detail()}
	{#if countdown && parts}
		{#if expired}
			<div
				class="rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--butter-soft)] px-4 py-4 shadow-[2px_2px_0_0_var(--pop-shadow)]"
				role="status"
			>
				<p class="font-display text-[24px] leading-tight">It's time! 🎉</p>
				<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
					{formatTargetDateTime(countdown.targetAt)}
				</p>
			</div>
		{:else}
			<div
				class="flex flex-wrap items-stretch gap-2"
				role="timer"
				aria-label="Countdown: {formatCountdownText(parts)}"
			>
				{#each units as item (item.unit)}
					<div
						class="flex min-w-[62px] flex-1 flex-col items-center rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--paper)] px-2 py-2 shadow-[2px_2px_0_0_var(--pop-shadow)]"
					>
						<span class="font-display text-[28px] leading-none tabular-nums">
							{String(item.value).padStart(2, '0')}
						</span>
						<span class="mt-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-soft)]">
							{item.short}
						</span>
					</div>
				{/each}
			</div>
		{/if}

		<p class="mt-3 text-xs leading-relaxed text-[var(--ink-soft)]">
			{#if !expired}
				Counting down to
				<span class="font-semibold text-[var(--ink)]">{formatTargetDateTime(countdown.targetAt)}</span>
				(your time).
			{/if}
			{#if setByLabel}Set by {setByLabel}.{/if}
		</p>

		<div class="mt-3 flex flex-wrap items-center gap-2">
			<button type="button" class="btn btn-sm" onclick={openEdit}>
				<Icon name="pencil" size={15} />
				{expired ? 'Set a new countdown' : 'Edit'}
			</button>
			<button type="button" class="btn btn-sm btn-quiet" disabled={clearing} onclick={clearCountdown}>
				{clearing ? 'Removing…' : 'Clear'}
			</button>
		</div>
	{/if}
{/snippet}

{#if countdown && parts}
	{#if embedded}
		{@render detail()}
	{:else}
		<section class="card-pop mt-5 overflow-hidden" aria-labelledby="countdown-heading">
			<div class="flex items-start justify-between gap-3 px-5 pt-4">
				<div class="min-w-0">
					<h2 id="countdown-heading" class="break-words font-display text-[20px] leading-tight">
						{countdown.label || 'Until we see each other again'}
					</h2>
				</div>
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					aria-hidden="true"
				>
					<Icon name="hourglass" size={19} />
				</span>
			</div>
			<div class="px-5 pb-5 pt-3">
				{@render detail()}
			</div>
		</section>
	{/if}
{:else if embedded}
	<div
		class="flex items-center gap-3 rounded-[16px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] p-3"
	>
		<span
			class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--card)] text-[var(--ink)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			aria-hidden="true"
		>
			<Icon name="hourglass" size={20} />
		</span>
		<div class="min-w-0 flex-1">
			<p class="font-display text-[16px] leading-tight">When do you see each other again?</p>
			<p class="mt-1 text-xs leading-relaxed text-[var(--ink-soft)]">
				Set a shared countdown — you'll both see it here.
			</p>
		</div>
		<button type="button" class="btn btn-sm btn-primary shrink-0" onclick={openNew}>Set</button>
	</div>
{:else}
	<section
		class="mt-5 rounded-[20px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] p-3.5"
		aria-labelledby="countdown-empty-heading"
	>
		<div class="flex items-center gap-3">
			<span
				class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--card)] text-[var(--ink)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				aria-hidden="true"
			>
				<Icon name="hourglass" size={20} />
			</span>
			<div class="min-w-0 flex-1">
				<p id="countdown-empty-heading" class="font-display text-[17px] leading-tight">
					When do you see each other again?
				</p>
			</div>
			<button type="button" class="btn btn-sm btn-primary shrink-0" onclick={openNew}>Set</button>
		</div>
	</section>
{/if}

<Sheet open={sheetOpen} title={wasEditing ? 'Edit countdown' : 'Set a countdown'} onclose={closeSheet}>
	<form onsubmit={submit}>
		<label class="field-label" for="countdown-label">Label (optional)</label>
		<input
			id="countdown-label"
			class="input"
			type="text"
			maxlength={LIMITS.countdownLabelMax}
			placeholder="Next visit"
			value={labelInput}
			oninput={(event) => (labelInput = event.currentTarget.value)}
			disabled={saving}
		/>

		<p class="field-label mt-4" id="countdown-mode-label">How do you want to set it?</p>
		<div class="grid grid-cols-2 gap-2" role="group" aria-labelledby="countdown-mode-label">
			<button
				type="button"
				class="btn btn-sm {mode === 'duration' ? 'btn-primary' : ''}"
				aria-pressed={mode === 'duration'}
				disabled={saving}
				onclick={() => chooseMode('duration')}
			>
				Add a duration
			</button>
			<button
				type="button"
				class="btn btn-sm {mode === 'date' ? 'btn-primary' : ''}"
				aria-pressed={mode === 'date'}
				disabled={saving}
				onclick={() => chooseMode('date')}
			>
				Pick a date
			</button>
		</div>

		{#if mode === 'duration'}
			<div class="mt-3 grid grid-cols-[1fr_1.3fr] gap-2">
				<div>
					<label class="field-label" for="countdown-amount">Amount</label>
					<input
						id="countdown-amount"
						class="input"
						type="number"
						min="1"
						max="9999"
						step="1"
						inputmode="numeric"
						value={amountInput}
						oninput={(event) => {
							amountInput = event.currentTarget.value;
							formError = null;
						}}
						disabled={saving}
					/>
				</div>
				<div>
					<label class="field-label" for="countdown-unit">Unit</label>
					<select id="countdown-unit" class="input" bind:value={unitInput} disabled={saving}>
						{#each COUNTDOWN_DURATION_UNITS as option (option.id)}
							<option value={option.id}>{option.label}</option>
						{/each}
					</select>
				</div>
			</div>
			<div class="mt-2.5 flex flex-wrap gap-1.5" role="group" aria-label="Quick durations">
				{#each QUICK_DURATIONS as quick (quick.label)}
					{const selected = $derived(quickSelected(quick.amount, quick.unit))}
					<button
						type="button"
						class="min-h-8 rounded-full border-2 px-3 font-display text-[12px] font-semibold {selected
							? 'border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)]'
							: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
						aria-pressed={selected}
						disabled={saving}
						onclick={() => pickQuick(quick.amount, quick.unit)}
					>
						{quick.label}
					</button>
				{/each}
			</div>
		{:else}
			<label class="field-label mt-3" for="countdown-date">Date and time (your time)</label>
			<input
				id="countdown-date"
				class="input"
				type="datetime-local"
				value={dateInput}
				oninput={(event) => {
					dateInput = event.currentTarget.value;
					formError = null;
				}}
				disabled={saving}
			/>
		{/if}

		{#if previewFinite}
			<div
				class="mt-3 rounded-[16px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-2.5 text-xs leading-relaxed"
				aria-live="polite"
			>
				<p class="eyebrow text-[10px]">Preview</p>
				{#if previewFuture && !previewTooFar}
					<p class="mt-1">
						<span class="font-semibold text-[var(--ink)]">{formatTargetDateTime(previewIso)}</span>
						— {formatCountdownText(countdownBetween(nowMs, previewTargetMs))} from now.
					</p>
				{:else if previewTooFar}
					<p class="mt-1 font-medium text-[var(--cherry)]">
						That's too far away — pick a time within the next {HORIZON_YEARS} years.
					</p>
				{:else}
					<p class="mt-1 font-medium text-[var(--cherry)]">That time has already passed — pick a future time.</p>
				{/if}
			</div>
		{/if}

		{#if formError}
			<p
				class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
				role="alert"
			>
				{formError}
			</p>
		{/if}

		<button type="submit" class="btn btn-primary btn-lg btn-block mt-4" disabled={saving || clearing}>
			{#if saving}
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
			{:else}
				<Icon name="hourglass" size={19} />
			{/if}
			{saving ? 'Saving…' : wasEditing ? 'Save countdown' : 'Start countdown'}
		</button>
		{#if wasEditing}
			<button
				type="button"
				class="btn btn-quiet btn-block mt-2"
				disabled={saving || clearing}
				onclick={clearCountdown}
			>
				{clearing ? 'Removing…' : 'Remove countdown'}
			</button>
		{/if}
	</form>
</Sheet>
