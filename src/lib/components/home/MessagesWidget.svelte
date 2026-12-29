<script lang="ts">
	// Home widget (bottom): the shared thread, limited to the last 20 interactions.
	// Collapsed it is one line (title + unread count or message count). Expanded it lists the
	// newest interactions with day headings and a "Mark all read" button.
	import type { Message, Role } from '#lib/shared/types.ts';
	import { dayLabel } from '#lib/client/format.ts';
	import { HOME_MESSAGE_LIMIT, recentInteractions } from '#lib/shared/home.ts';
	import Icon from '../Icon.svelte';
	import Pip from '../Pip.svelte';
	import MessageListItem from '../MessageListItem.svelte';
	import HomeWidget from './HomeWidget.svelte';

	interface Props {
		/** Thread messages (newest first); only the last 20 are shown regardless of what is passed. */
		messages: Message[];
		viewerRole: Role;
		otherName: string;
		unreadCount: number;
		initialLoading?: boolean;
		offlineMode?: boolean;
		colorFor: (role: Role) => string;
		onopen: (message: Message) => void;
		onmarkallread: () => void;
	}

	let {
		messages,
		viewerRole,
		otherName,
		unreadCount,
		initialLoading = false,
		offlineMode = false,
		colorFor,
		onopen,
		onmarkallread
	}: Props = $props();

	let expanded = $state(false);

	let visible = $derived(recentInteractions(messages));
	let summaryText = $derived.by(() => {
		if (initialLoading) return 'Loading…';
		if (unreadCount > 0) return `${unreadCount} new`;
		if (visible.length === 0) return 'Nothing yet';
		if (visible.length >= HOME_MESSAGE_LIMIT) return `Last ${HOME_MESSAGE_LIMIT}`;
		return `${visible.length} message${visible.length === 1 ? '' : 's'}`;
	});
	let countLabel = $derived.by(() => {
		if (visible.length === 0) return 'Your shared thread';
		if (visible.length >= HOME_MESSAGE_LIMIT) return `Last ${HOME_MESSAGE_LIMIT} interactions`;
		return `${visible.length} interaction${visible.length === 1 ? '' : 's'}`;
	});
</script>

<HomeWidget
	id="messages"
	label="Messages"
	icon="inbox"
	tone="bg-[var(--butter)] text-[var(--on-accent)]"
	bind:expanded
>
	{#snippet summary()}
		<span class={unreadCount > 0 ? 'font-semibold text-[var(--ink)]' : ''}>{summaryText}</span>
	{/snippet}

	<div class="flex min-h-[40px] items-center justify-between gap-2">
		<p class="text-xs leading-snug text-[var(--ink-soft)]">{countLabel}</p>
		{#if unreadCount > 0}
			<button type="button" class="btn btn-sm shrink-0" onclick={onmarkallread}>
				<Icon name="check" size={16} /> Mark all read
			</button>
		{/if}
	</div>

	{#if offlineMode}
		<p class="mt-2 text-sm text-[var(--ink-soft)]">
			Saved on this device — read marks and new messages sync when you reconnect.
		</p>
	{/if}

	<div class="mt-3">
		{#if initialLoading}
			<div class="space-y-2.5">
				{#each [0, 1, 2] as index (index)}
					<div class="card-pop-sm flex items-center gap-3 px-3.5 py-3">
						<div class="skeleton h-11 w-11 !rounded-[16px]"></div>
						<div class="flex-1 space-y-2">
							<div class="skeleton h-3.5 w-24"></div>
							<div class="skeleton h-3.5 w-3/5"></div>
						</div>
					</div>
				{/each}
			</div>
		{:else if visible.length === 0}
			<div class="card-pop-sm flex flex-col items-center px-6 py-7 text-center">
				<Pip size={96} pose="sleepy" />
				<h3 class="mt-2 text-[20px] leading-tight">Nothing here yet</h3>
				<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
					Send the first note — quiet, loud, a picture or a doodle — and it will show up here.
				</p>
			</div>
		{:else}
			{#each visible as message, index (message.seq)}
				{const label = $derived(dayLabel(message.createdAt))}
				{#if index === 0 || dayLabel(visible[index - 1].createdAt) !== label}
					<p class="eyebrow mb-2 mt-4 px-1 first:mt-0">{label}</p>
				{/if}
				<div class="mb-2.5">
					<MessageListItem
						{message}
						{viewerRole}
						{otherName}
						senderColor={colorFor(message.sender)}
						{onopen}
					/>
				</div>
			{/each}
		{/if}
	</div>
</HomeWidget>
