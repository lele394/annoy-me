<script lang="ts">
	import { formatBytes } from '#lib/client/format.ts';
	import Icon from './Icon.svelte';

	interface Props {
		/** Whole stored footprint on the server (full file + thumbnail/poster + optional metadata). */
		totalBytes: number;
		fullLabel: string;
		fullBytes: number;
		thumbLabel?: string;
		thumbBytes?: number;
		metaLabel?: string;
		metaBytes?: number;
	}

	let {
		totalBytes,
		fullLabel,
		fullBytes,
		thumbLabel = 'Thumbnail',
		thumbBytes = 0,
		metaLabel = 'Metadata',
		metaBytes = 0
	}: Props = $props();

	let total = $derived(totalBytes > 0 ? totalBytes : fullBytes + thumbBytes + metaBytes);
	let parts = $derived(
		[
			{ label: fullLabel, bytes: fullBytes },
			{ label: thumbLabel, bytes: thumbBytes },
			{ label: metaLabel, bytes: metaBytes }
		]
			.filter((part) => part.bytes > 0)
			.map((part) => `${part.label} ${formatBytes(part.bytes)}`)
	);
</script>

<!-- Small footnote for the bottom of a detail card: whole upload footprint (does not include temp cache files). -->
<div
	class="flex items-start gap-1.5 border-t-2 border-dashed border-[var(--hairline)] pt-3 text-[11px] leading-relaxed text-[var(--ink-soft)]"
	data-storage-footprint
	aria-label={`Stored on server: ${formatBytes(total)}${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`}
>
	<span class="mt-px shrink-0" aria-hidden="true">
		<Icon name="database" size={13} />
	</span>
	<p class="min-w-0">
		Stored on server: <span class="font-semibold text-[var(--ink)]">{formatBytes(total)}</span>
		{#if parts.length > 0}
			<span class="block break-words">{parts.join(' + ')}</span>
		{/if}
	</p>
</div>
