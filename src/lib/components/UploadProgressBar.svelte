<script lang="ts">
	// Shared upload/compression progress bar with a whole-percent readout.
	interface Props {
		/** 0–100 */
		percent: number;
		/** Accessible label (e.g. "Uploading video"). */
		label?: string;
		/** Tailwind background class for the filled part. */
		tone?: string;
		/** Optional data attribute value for tests (`data-upload-progress`). */
		testid?: string;
		class?: string;
		/** Override the percent readout colour (e.g. on a dark overlay). */
		readoutClass?: string;
	}

	let {
		percent,
		label = 'Upload progress',
		tone = 'bg-[var(--coral)]',
		testid,
		class: className = '',
		readoutClass = 'text-[var(--ink-soft)]'
	}: Props = $props();

	let clamped = $derived(Math.max(0, Math.min(100, Math.round(Number.isFinite(percent) ? percent : 0))));
</script>

<div
	class="flex items-center gap-2 {className}"
	role="progressbar"
	aria-valuemin="0"
	aria-valuemax="100"
	aria-valuenow={clamped}
	aria-label={label}
	data-upload-progress={testid ?? ''}
>
	<div class="h-2 min-w-0 flex-1 overflow-hidden rounded-full border border-[var(--hairline)] bg-[var(--sunken)]">
		<div class="h-full rounded-full {tone} transition-[width] duration-200" style="width: {clamped}%"></div>
	</div>
	<span class="w-9 shrink-0 text-right text-[11px] font-semibold tabular-nums leading-none {readoutClass}">
		{clamped}%
	</span>
</div>
