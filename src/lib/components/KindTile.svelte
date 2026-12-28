<script lang="ts">
	import type { MessageKind } from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';

	interface Props {
		kind: MessageKind;
		size?: 'sm' | 'md';
		/** True for a Picture message whose media is a video (shows the video-camera icon). */
		video?: boolean;
	}

	let { kind, size = 'md', video = false }: Props = $props();

	const CONF: Record<MessageKind, { icon: string; bg: string }> = {
		silent: { icon: 'send', bg: 'var(--butter)' },
		notify: { icon: 'bell', bg: 'var(--coral)' },
		picture: { icon: 'image', bg: 'var(--sky)' },
		drawing: { icon: 'pencil', bg: 'var(--mint)' },
		voice: { icon: 'mic', bg: 'var(--butter)' }
	};

	let conf = $derived(CONF[kind]);
	let px = $derived(size === 'sm' ? 38 : 46);
	let iconSize = $derived(size === 'sm' ? 18 : 22);
	let iconName = $derived(video ? 'video' : conf.icon);
</script>

<span
	class="flex shrink-0 items-center justify-center border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
	style="width: {px}px; height: {px}px; border-radius: {size === 'sm' ? 13 : 16}px; background: {conf.bg};"
	aria-hidden="true"
>
	<Icon name={iconName} size={iconSize} />
</span>
