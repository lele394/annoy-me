<script lang="ts">
	import { page } from '$app/state';
	import { chatUnread } from '#lib/client/chat-unread.svelte.ts';
	import { gameStore } from '#lib/client/game.svelte.ts';
	import { DOCK_SECTIONS } from '#lib/client/sections.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { getGameModule } from '#lib/shared/games/index.ts';
	import Icon from './Icon.svelte';

	interface Props {
		unread?: number;
	}

	let { unread = 0 }: Props = $props();

	// Same five tabs for both people, with Send (the paperplane) in the exact centre (3rd):
	// Home (latest + shared thread), Chat (E2E encrypted, stored locally on devices), Send (the
	// dedicated "send something" page for messages, photos/videos, doodles and voice notes),
	// History (picture timeline & photo map) and Spicy (end-to-end encrypted photos & shared
	// notes). Chat and Spicy share the E2E vault (master password / 6-digit code). Settings is
	// reached from the Home header (its small avatar/settings button), so Home stays highlighted
	// while Settings is open. The live map is a page reached from Home (and Settings → Sharing).
	// DOCK_SECTIONS is shared with SectionSwipe (horizontal swipe between these sections).
	let pathname = $derived(page.url.pathname);

	/** True when the active mini-game is waiting for this person's move (dot on the Home tab). */
	let gameTurn = $derived.by(() => {
		const active = gameStore.active;
		const role = session.me?.user.role;
		if (!active || !role) return false;
		const module = getGameModule(active.gameId);
		return Boolean(module && module.acceptsMove(active.state, role));
	});

	/** Tapping Chat while already on Chat jumps to the newest messages instead of re-navigating. */
	function onNavClick(event: MouseEvent, href: string, active: boolean): void {
		if (!active || href !== '/chat') return;
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		window.dispatchEvent(new CustomEvent('am:chat-open'));
	}
</script>

<nav class="nav-dock" style="--nav-active: var(--coral);" aria-label="Main">
	<div class="nav-dock-inner">
		{#each DOCK_SECTIONS as item (item.href)}
			{const active = $derived(item.match(pathname))}
			<a
				href={item.href}
				class="nav-link"
				aria-current={active ? 'page' : undefined}
				aria-label={item.href === '/chat' && chatUnread.count > 0 && !active
					? `${item.label} — unread messages`
					: item.href === '/' && gameTurn
						? unread > 0
							? `${item.label} — unread messages, your turn in a game`
							: `${item.label} — your turn in a game`
						: undefined}
				onclick={(event) => onNavClick(event, item.href, active)}
			>
				<span class="relative">
					<Icon name={item.icon} size={22} />
					{#if item.href === '/' && gameTurn}
						<span
							class="absolute -left-1.5 -top-1 h-3 w-3 rounded-full border-2 border-[var(--pop-border)] bg-[var(--coral)]"
							data-home-game-turn-dot
							aria-hidden="true"
						></span>
					{/if}
					{#if item.href === '/' && unread > 0}
						<span
							class="absolute -right-2.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--coral)] px-1 text-[10px] font-bold leading-none text-[var(--on-accent)]"
						>
							{unread > 9 ? '9+' : unread}
						</span>
					{/if}
					{#if item.href === '/chat' && chatUnread.count > 0 && !active}
						<span
							class="absolute -right-1.5 -top-1 h-3 w-3 rounded-full border-2 border-[var(--pop-border)] bg-[var(--coral)]"
							data-chat-unread-dot
							aria-hidden="true"
						></span>
					{/if}
				</span>
				<span>{item.label}</span>
			</a>
		{/each}
	</div>
</nav>
