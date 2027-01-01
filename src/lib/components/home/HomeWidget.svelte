<script lang="ts">
	// Shared shell for Home's minimalist widgets: one compact line (chip + title + right-aligned
	// summary + chevron) that expands to the detailed content on tap and collapses on the next
	// tap. Only the header row toggles — buttons, links, media controls and the message list in
	// the expanded body keep their own clicks. New Home widgets only need to wrap their content in
	// this component (see src/lib/shared/home.ts for the order registry).
	import type { Snippet } from 'svelte';
	import Icon from '../Icon.svelte';

	interface Props {
		/** Stable widget id (DOM ids + `data-home-widget` for tests/analytics). */
		id: string;
		/** Title shown on the compact line (also the section's accessible name). */
		label: string;
		/** Icon shown in the small colour chip when no `leading` snippet is given. */
		icon: string;
		/** Tailwind classes for the chip (background + text colour), e.g. "bg-[var(--coral)] text-[var(--on-accent)]". */
		tone?: string;
		/** Optional custom chip content (e.g. the last-media thumbnail or a presence dot). */
		leading?: Snippet;
		/** Minimal main info shown on the right of the compact line. */
		summary?: Snippet;
		/** Optional action buttons shown on the right of the header row (outside the toggle button). */
		actions?: Snippet;
		/** Expanded, detailed content. */
		children: Snippet;
		/** Open state (bindable; defaults to collapsed). */
		expanded?: boolean;
	}

	let {
		id,
		label,
		icon,
		tone = 'bg-[var(--sunken)] text-[var(--ink)]',
		leading,
		summary,
		actions,
		children,
		expanded = $bindable(false)
	}: Props = $props();

	const titleId = $derived(`home-widget-${id}-title`);
	const bodyId = $derived(`home-widget-${id}-body`);
</script>

<section
	class="home-widget card-pop-sm overflow-hidden"
	aria-labelledby={titleId}
	data-home-widget={id}
	data-expanded={expanded ? 'true' : 'false'}
>
	<div class="home-widget-head-row">
		<button
			type="button"
			class="home-widget-head"
			aria-expanded={expanded}
			aria-controls={bodyId}
			onclick={() => (expanded = !expanded)}
		>
			<span class="home-widget-chip {tone}" aria-hidden="true">
				{#if leading}
					{@render leading()}
				{:else}
					<Icon name={icon} size={17} />
				{/if}
			</span>
			<span id={titleId} class="home-widget-title">{label}</span>
			{#if summary}
				<span class="home-widget-summary">{@render summary()}</span>
			{/if}
			<span class="home-widget-chevron {expanded ? 'is-open' : ''}" aria-hidden="true">
				<Icon name="chevron-down" size={18} />
			</span>
		</button>
		{#if actions}
			<div class="home-widget-actions">{@render actions()}</div>
		{/if}
	</div>
	{#if expanded}
		<div id={bodyId} class="home-widget-body">
			{@render children()}
		</div>
	{/if}
</section>

<style>
	.home-widget-head-row {
		display: flex;
		align-items: stretch;
	}

	.home-widget-head {
		display: flex;
		flex: 1 1 auto;
		min-width: 0;
		min-height: 54px;
		align-items: center;
		gap: 10px;
		padding: 10px 12px;
		border: 0;
		background: transparent;
		color: var(--ink);
		text-align: left;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.home-widget-head:hover {
		background: color-mix(in srgb, var(--sunken) 55%, transparent);
	}

	.home-widget-head:active {
		background: color-mix(in srgb, var(--sunken) 85%, transparent);
	}

	.home-widget-head:focus-visible {
		outline: 3px solid var(--sky);
		outline-offset: -3px;
		border-radius: 17px;
	}

	.home-widget-actions {
		display: flex;
		flex: 0 0 auto;
		align-items: center;
		gap: 4px;
		padding-right: 10px;
	}

	.home-widget-chip {
		display: inline-flex;
		flex: 0 0 auto;
		width: 34px;
		height: 34px;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		border: 2px solid var(--pop-border);
		border-radius: 12px;
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
	}

	.home-widget-title {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family: var(--font-display);
		font-size: 16px;
		font-weight: 600;
		line-height: 1.15;
	}

	.home-widget-summary {
		display: block;
		flex: 0 0 auto;
		max-width: 58%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 13px;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		color: var(--ink-soft);
	}

	.home-widget-chevron {
		display: inline-flex;
		flex: 0 0 auto;
		color: var(--ink-soft);
		transition: transform 160ms ease-out;
	}

	.home-widget-chevron.is-open {
		transform: rotate(180deg);
	}

	.home-widget-body {
		padding: 14px 14px 16px;
		border-top: 2px dashed var(--hairline);
		animation: home-widget-reveal 160ms ease-out;
	}

	@keyframes home-widget-reveal {
		from {
			opacity: 0;
			transform: translateY(-4px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
</style>
