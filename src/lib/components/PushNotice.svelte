<script lang="ts">
	import { onMount } from 'svelte';
	import { enablePush, pushReadiness, type PushReadiness } from '#lib/client/push.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from './Icon.svelte';

	interface Props {
		offline?: boolean;
	}

	let { offline = false }: Props = $props();

	type PushState = PushReadiness | 'checking' | 'enabling';
	let pushState = $state<PushState>('checking');

	async function refresh() {
		const config = session.me?.config;
		if (!config) return;
		const readiness = await pushReadiness(config);
		if (pushState !== 'enabling') pushState = readiness;
	}

	async function enable() {
		const vapid = session.me?.config.vapidPublicKey;
		if (!vapid || pushState === 'enabling') return;
		pushState = 'enabling';
		const result = await enablePush(vapid);
		if (result === 'granted') {
			toasts.show('Notifications on — send a test from Settings', 'success');
		} else if (result === 'error') {
			toasts.show("Couldn't turn on notifications here. See Settings → Help.", 'error');
		}
		pushState = 'checking';
		await refresh();
	}

	onMount(() => {
		const onVisible = () => {
			if (document.visibilityState === 'visible') void refresh();
		};
		document.addEventListener('visibilitychange', onVisible);
		void refresh();
		return () => document.removeEventListener('visibilitychange', onVisible);
	});

	/** What the notifications notice should say in the current state (null = show nothing). */
	let pushNotice = $derived.by(() => {
		if (offline) return null;
		switch (pushState) {
			case 'default':
			case 'enabling':
				return {
					tile: 'bg-[var(--coral)] text-[var(--on-accent)]',
					title: 'Get a buzz when they message you',
					body: 'Turn on notifications on this device. Quiet notes stay quiet either way.',
					action: 'enable' as const,
					helpLabel: ''
				};
			case 'denied':
				return {
					tile: 'bg-[var(--sunken)] text-[var(--ink)]',
					title: 'Notifications are blocked',
					body: 'Allow them for this site in your browser (lock icon → Permissions → Notifications), then send a test from Settings.',
					action: 'help' as const,
					helpLabel: 'How to allow them'
				};
			case 'ios-install':
				return {
					tile: 'bg-[var(--butter)] text-[var(--on-accent)]',
					title: 'Add to Home Screen for notifications',
					body: 'On iPhone, notifications only work from the Home Screen app. Tap Share → Add to Home Screen, then open the new icon.',
					action: 'help' as const,
					helpLabel: 'Show me how'
				};
			case 'insecure':
				return {
					tile: 'bg-[var(--butter)] text-[var(--on-accent)]',
					title: 'Notifications need HTTPS',
					body: "You're on a plain http:// address. Open the app from an https:// link (or localhost) to turn on push — on your local network, use a tunnel or the deployed site.",
					action: 'help' as const,
					helpLabel: 'How to enable them'
				};
			case 'needs-sw':
				return {
					tile: 'bg-[var(--sunken)] text-[var(--ink)]',
					title: 'Notifications need the installed app',
					body: "The dev server has no service worker, so push can't be turned on here. Use the production build (npm run build && npm start) or the deployed https:// site.",
					action: 'none' as const,
					helpLabel: ''
				};
			case 'unsupported':
				return {
					tile: 'bg-[var(--sunken)] text-[var(--ink)]',
					title: "This browser can't show notifications",
					body: 'Use Chrome on Android or Safari on iPhone (Add to Home Screen) for buzzes.',
					action: 'help' as const,
					helpLabel: 'See supported setups'
				};
			default:
				return null;
		}
	});
</script>

{#if pushNotice}
	<section class="card-pop-sm mt-4 p-4" aria-label="Notifications">
		<div class="flex items-start gap-3">
			<span
				class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] shadow-[2px_2px_0_0_var(--pop-shadow)] {pushNotice.tile}"
			>
				<Icon name="bell" size={21} />
			</span>
			<div class="min-w-0 flex-1">
				<p class="font-display text-[17px] leading-tight">{pushNotice.title}</p>
				<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">{pushNotice.body}</p>
				{#if pushNotice.action === 'enable'}
					<button
						type="button"
						class="btn btn-sm btn-primary mt-3"
						disabled={pushState === 'enabling'}
						onclick={enable}
					>
						<Icon name="bell" size={16} />
						{pushState === 'enabling' ? 'Turning on…' : 'Turn on notifications'}
					</button>
				{:else if pushNotice.action === 'help'}
					<a class="btn btn-sm btn-quiet mt-2 -ml-2" href="/help">{pushNotice.helpLabel}</a>
				{/if}
			</div>
		</div>
	</section>
{/if}
