<script lang="ts">
	// Shared "This media is too big" popup: shown when a prepared upload would exceed the server's
	// per-request body limit. Offers "Increase compression" (when the surface can shrink the media),
	// "Ignore and upload anyway" (try the current bytes; may still be rejected by the server) or Cancel.
	import { formatBytes } from '#lib/client/format.ts';
	import type { TooBigController } from '#lib/client/upload-guard.svelte.ts';
	import Icon from './Icon.svelte';
	import Sheet from './Sheet.svelte';
	import UploadProgressBar from './UploadProgressBar.svelte';

	interface Props {
		controller: TooBigController;
		/** Called when the person taps "Increase compression"; the surface recompresses then calls controller.finish('compressed'). */
		oncompress: () => void;
	}

	let { controller, oncompress }: Props = $props();
	let p = $derived(controller.prompt);

	function onClose(): void {
		if (controller.prompt && !controller.prompt.busy) controller.cancel();
	}
</script>

<Sheet
	open={controller.prompt !== null}
	title="This media is too big"
	onclose={onClose}
>
	{#if p}
		<div
			data-too-big-dialog
			data-too-big-size={p.sizeBytes}
			data-too-big-limit={p.limitBytes}
			data-too-big-label={p.label}
		>
			<div class="flex items-start gap-3">
				<span
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					aria-hidden="true"
				>
					<Icon name="alert" size={20} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="font-display text-[17px] leading-tight">
						This {p.label} is too big to upload as-is
					</p>
					<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
						{#if p.limitBytes > 0}
							It needs about <span class="font-semibold text-[var(--ink)]">{formatBytes(p.sizeBytes)}</span>
							in one upload, but the server accepts requests up to
							<span class="font-semibold text-[var(--ink)]">{formatBytes(p.limitBytes)}</span>.
						{:else}
							It needs about <span class="font-semibold text-[var(--ink)]">{formatBytes(p.sizeBytes)}</span>
							in one upload, more than the server accepts per request.
						{/if}
					</p>
				</div>
			</div>

			{#if p.error}
				<p
					class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
					role="alert"
					data-too-big-error
				>
					{p.error}
				</p>
			{/if}

			{#if p.canCompress}
				<p class="mt-3 text-xs leading-relaxed text-[var(--ink-soft)]">
					Increase compression to resize and re-encode it on this phone so it fits under the
					server's upload limit.
				</p>
			{:else if p.limitBytes > 0}
				<p class="mt-3 text-xs leading-relaxed text-[var(--ink-soft)]">
					This kind of file is already compressed — there's nothing more to squeeze on this
					phone. You can still try uploading it anyway, or cancel and pick something smaller.
				</p>
			{/if}

			{#if p.busy && p.progress !== null}
				<UploadProgressBar
					percent={p.progress}
					label={`Compressing ${p.label}`}
					tone="bg-[var(--butter)]"
					testid="too-big-compress"
					class="mt-3"
				/>
			{/if}

			<div class="mt-4 flex flex-col gap-2">
				{#if p.canCompress}
					<button
						type="button"
						class="btn btn-primary btn-block"
						data-too-big-compress
						disabled={p.busy}
						onclick={oncompress}
					>
						{#if p.busy}
							<span
								class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
								aria-hidden="true"
							></span>
						{:else}
							<Icon name="pencil" size={17} />
						{/if}
						{p.busy ? 'Compressing…' : 'Increase compression'}
					</button>
				{/if}
				<button
					type="button"
					class="btn {p.canCompress ? 'btn-sky' : 'btn-primary'} btn-block"
					data-too-big-ignore
					disabled={p.busy}
					onclick={() => controller.finish('ignore')}
				>
					Ignore and upload anyway
				</button>
				<button
					type="button"
					class="btn btn-quiet btn-block"
					data-too-big-cancel
					disabled={p.busy}
					onclick={() => controller.cancel()}
				>
					Cancel
				</button>
			</div>
		</div>
	{/if}
</Sheet>
