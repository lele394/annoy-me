<script lang="ts">
	import { page } from '$app/state';
	import Icon from './Icon.svelte';

	interface Props {
		unread?: number;
	}

	let { unread = 0 }: Props = $props();

	interface NavItem {
		href: string;
		label: string;
		icon: string;
		match: (path: string) => boolean;
	}

	// Same five tabs for both people, with Send (the paperplane) in the exact centre (3rd):
	// Home (latest + shared thread), Chat (E2E encrypted, stored locally on devices), Send (the
	// dedicated "send something" page for messages, photos/videos, doodles and voice notes),
	// History (picture timeline & photo map) and Spicy (end-to-end encrypted photos & shared
	// notes). Chat and Spicy share the E2E vault (master password / 6-digit code). Settings is
	// reached from the Home header (its small avatar/settings button), so Home stays highlighted
	// while Settings is open. The live map is a page reached from Home (and Settings → Sharing).
	const ITEMS: NavItem[] = [
		{
			href: '/',
			label: 'Home',
			icon: 'inbox',
			match: (p) =>
				p === '/' ||
				p.startsWith('/inbox') ||
				p.startsWith('/sent') ||
				p.startsWith('/map') ||
				p.startsWith('/settings')
		},
		{
			href: '/chat',
			label: 'Chat',
			icon: 'chat',
			match: (p) => p.startsWith('/chat')
		},
		{
			href: '/send',
			label: 'Send',
			icon: 'send',
			match: (p) => p.startsWith('/send')
		},
		{
			href: '/history',
			label: 'History',
			icon: 'clock',
			match: (p) => p.startsWith('/history') || p.startsWith('/trips')
		},
		{
			href: '/spicy',
			label: 'Spicy',
			icon: 'flame',
			match: (p) => p.startsWith('/spicy')
		}
	];

	let pathname = $derived(page.url.pathname);
</script>

<nav class="nav-dock" style="--nav-active: var(--coral);" aria-label="Main">
	<div class="nav-dock-inner">
		{#each ITEMS as item (item.href)}
			{const active = $derived(item.match(pathname))}
			<a href={item.href} class="nav-link" aria-current={active ? 'page' : undefined}>
				<span class="relative">
					<Icon name={item.icon} size={22} />
					{#if item.href === '/' && unread > 0}
						<span
							class="absolute -right-2.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--coral)] px-1 text-[10px] font-bold leading-none text-[var(--on-accent)]"
						>
							{unread > 9 ? '9+' : unread}
						</span>
					{/if}
				</span>
				<span>{item.label}</span>
			</a>
		{/each}
	</div>
</nav>
