<script lang="ts">
	import { onMount } from 'svelte';
	import { session } from '#lib/client/session.svelte.ts';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import type { Role } from '#lib/shared/types.ts';
	import ChatPanel from '#lib/components/ChatPanel.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import SpicyGate from '#lib/components/SpicyGate.svelte';

	let me = $derived(session.me);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner && me.partner.claimed ? me.partner.displayName : 'your person');
	let otherColor = $derived(me?.partner?.accentColor ?? DEFAULT_ACCENTS[otherRole]);
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let chatStatus = $state('End-to-end encrypted · stored on this device');

	async function lockChat(): Promise<void> {
		await spicy.lockChat();
		toasts.show('Chat locked 🔒');
	}

	// ---- mobile keyboard / visible viewport ------------------------------------------------
	// The Chat shell is fixed to the visual viewport. When the on-screen keyboard opens, iOS and
	// Android (resizes-visual) shrink only the visual viewport, not the layout viewport, so track
	// visualViewport height/offsetTop ourselves: the shell shrinks to the visible area above the
	// keyboard and the dock hides. Detection uses the height loss only (never the pan offset, which
	// changes while scrolling and used to make the dock flicker back in), with a little hysteresis
	// and an editable-focus guard.
	let viewportRaf = 0;

	function editableFocused(): boolean {
		const el = document.activeElement;
		return (
			el instanceof HTMLElement &&
			(el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)
		);
	}

	function syncChatViewport(): void {
		if (typeof window === 'undefined') return;
		const root = document.documentElement;
		const vv = window.visualViewport;
		const layoutH = window.innerHeight || document.documentElement.clientHeight;
		const visibleH = vv ? vv.height : layoutH;
		const offsetTop = vv ? vv.offsetTop : 0;
		const heightLoss = Math.max(0, layoutH - visibleH);
		const wasOpen = root.classList.contains('chat-keyboard-open');
		const open = wasOpen ? heightLoss > 80 : heightLoss > 120 && editableFocused();
		if (open) {
			const height = `${Math.max(1, Math.round(visibleH))}px`;
			const top = `${Math.max(0, Math.round(offsetTop))}px`;
			if (root.style.getPropertyValue('--chat-vv-height') !== height) {
				root.style.setProperty('--chat-vv-height', height);
			}
			if (root.style.getPropertyValue('--chat-vv-top') !== top) {
				root.style.setProperty('--chat-vv-top', top);
			}
		}
		if (open === wasOpen) return;
		if (open) {
			root.classList.add('chat-keyboard-open');
		} else {
			root.classList.remove('chat-keyboard-open');
			root.style.removeProperty('--chat-vv-height');
			root.style.removeProperty('--chat-vv-top');
		}
	}

	function onViewportChange(): void {
		if (viewportRaf) return;
		viewportRaf = requestAnimationFrame(() => {
			viewportRaf = 0;
			syncChatViewport();
		});
	}

	onMount(() => {
		// Loads the vault key info + this device's Chat key (and checks for a rotated vault key).
		void spicy.loadMeta(true);
		window.addEventListener('resize', onViewportChange);
		window.addEventListener('focusin', onViewportChange);
		window.addEventListener('focusout', onViewportChange);
		// Safari/Chrome fire visualViewport scroll on keyboard panning; keeping the shell pinned to
		// offsetTop + height means the composer never drifts under the keyboard.
		window.visualViewport?.addEventListener('resize', onViewportChange);
		window.visualViewport?.addEventListener('scroll', onViewportChange);
		syncChatViewport();
		return () => {
			if (viewportRaf) cancelAnimationFrame(viewportRaf);
			viewportRaf = 0;
			window.removeEventListener('resize', onViewportChange);
			window.removeEventListener('focusin', onViewportChange);
			window.removeEventListener('focusout', onViewportChange);
			window.visualViewport?.removeEventListener('resize', onViewportChange);
			window.visualViewport?.removeEventListener('scroll', onViewportChange);
			const root = document.documentElement;
			root.classList.remove('chat-keyboard-open');
			root.style.removeProperty('--chat-vv-height');
			root.style.removeProperty('--chat-vv-top');
		};
	});
</script>

<svelte:head>
	<title>Chat · Annoy Me</title>
</svelte:head>

<main class="screen chat-page flex flex-col">
	<!-- Top banner (classic chat header): partner avatar/name + contextual status line + lock. -->
	<header
		class="chat-top-banner z-30 -mx-5 mb-1 shrink-0 border-b-2 border-dashed border-[var(--hairline)] bg-[var(--paper)]/95 px-5 pb-2.5 backdrop-blur"
	>
		<div class="flex items-center gap-3">
			{#if spicy.chatReady}
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-[var(--pop-border)] font-display text-[18px] font-semibold leading-none text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					style="background: {otherColor};"
					aria-hidden="true"
				>
					{otherName.slice(0, 1).toUpperCase()}
				</span>
			{:else}
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					aria-hidden="true"
				>
					<Icon name="chat" size={20} />
				</span>
			{/if}
			<div class="min-w-0 flex-1">
				<p class="eyebrow text-[10px] leading-none">Chat</p>
				<h1 class="mt-0.5 truncate font-display text-[21px] leading-tight">
					{spicy.chatReady
						? otherName
						: spicy.hasKey && !spicy.chatKeyLoading
							? 'Locked'
							: 'Chat'}
				</h1>
				<p class="mt-0.5 truncate text-[11px] leading-tight text-[var(--ink-soft)]" role="status" aria-live="polite">
					{#if spicy.chatReady}
						<span
							class="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle"
							style="background: {myColor};"
							aria-hidden="true"
						></span>
						{chatStatus}
					{:else if spicy.chatKeyLoading || (spicy.keyLoading && !spicy.keyInfo)}
						End-to-end encrypted · checking…
					{:else if !spicy.hasKey}
						End-to-end encrypted · not set up yet
					{:else}
						End-to-end encrypted · unlock to see messages
					{/if}
				</p>
			</div>
			{#if spicy.chatReady}
				<button
					type="button"
					class="icon-btn card-pop-sm !h-10 !w-10 shrink-0"
					aria-label="Lock Chat"
					title="Lock Chat"
					onclick={lockChat}
				>
					<Icon name="lock" size={18} />
				</button>
			{/if}
		</div>
	</header>

	{#if spicy.chatKeyLoading && !spicy.chatReady}
		<div class="card-pop mt-5 space-y-3 p-5" aria-hidden="true">
			<div class="skeleton h-6 w-36"></div>
			<div class="skeleton h-4 w-full"></div>
			<div class="skeleton h-12 w-full"></div>
		</div>
	{:else if spicy.chatReady}
		<ChatPanel onstatus={(status) => (chatStatus = status)} />
	{:else}
		<SpicyGate section="Chat" purpose="chat" />
	{/if}
</main>
