<script lang="ts">
	import { onMount } from 'svelte';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { enablePush, pushReadiness, type PushReadiness } from '#lib/client/push.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from './Icon.svelte';

	interface Props {
		/** Called after a test or a state change, so a parent (e.g. device list) can refresh. */
		onchanged?: () => void | Promise<void>;
	}

	let { onchanged }: Props = $props();

	type PushState = PushReadiness | 'checking' | 'enabling';
	let pushState = $state<PushState>('checking');
	let sendingTest = $state(false);

	async function refresh() {
		const config = session.me?.config;
		if (!config) {
			pushState = 'unsupported';
			return;
		}
		const readiness = await pushReadiness(config);
		if (pushState !== 'enabling') pushState = readiness;
	}

	async function enable() {
		const vapid = session.me?.config.vapidPublicKey;
		if (!vapid || pushState === 'enabling') return;
		pushState = 'enabling';
		const result = await enablePush(vapid);
		if (result === 'granted') {
			toasts.show('Notifications are on for this device', 'success');
			await onchanged?.();
		} else if (result === 'error') {
			toasts.show("Couldn't turn on notifications here. Check /help.", 'error');
		}
		// Resolve the real state again (granted / denied / back to default / needs-sw …).
		pushState = 'checking';
		await refresh();
	}

	async function sendTest() {
		if (sendingTest) return;
		sendingTest = true;
		try {
			const res = await api.post<{ sent: number; failed: number; errors: string[] }>('/api/v1/push/test');
			if (res.sent > 0 && res.failed === 0) {
				toasts.show('Test sent — check your phone 🔔', 'success');
			} else if (res.sent > 0) {
				toasts.show(`Sent to ${res.sent}, failed for ${res.failed} (${res.errors.join(', ')})`, 'default');
			} else {
				toasts.show(`Test failed: ${res.errors.join(', ') || 'no subscription on this device'}`, 'error');
			}
			await onchanged?.();
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't send a test notification."), 'error');
		} finally {
			sendingTest = false;
		}
	}

	onMount(() => {
		void refresh();
	});
</script>

{#if pushState === 'checking'}
	<div class="skeleton h-16 w-full !rounded-[18px]"></div>
{:else if pushState === 'granted'}
	<div class="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3">
		<div>
			<p class="font-display text-[15px] leading-tight">Notifications are on for this device</p>
			<p class="text-xs text-[var(--ink-soft)]">Buzzes arrive even when the app is closed.</p>
		</div>
		<button type="button" class="btn btn-sm btn-primary" disabled={sendingTest} onclick={sendTest}>
			<Icon name="bell" size={15} /> {sendingTest ? 'Sending…' : 'Send test'}
		</button>
	</div>
{:else if pushState === 'default' || pushState === 'enabling'}
	<div class="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3">
		<div>
			<p class="font-display text-[15px] leading-tight">Turn on notifications here</p>
			<p class="text-xs text-[var(--ink-soft)]">One tap — this is how you hear from them.</p>
		</div>
		<button
			type="button"
			class="btn btn-sm btn-primary"
			disabled={pushState === 'enabling'}
			onclick={enable}
		>
			<Icon name="bell" size={15} /> {pushState === 'enabling' ? 'Turning on…' : 'Turn on'}
		</button>
	</div>
{:else if pushState === 'ios-install'}
	<div class="rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3">
		<p class="font-display text-[15px] leading-tight">Add to Home Screen to get notifications</p>
		<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
			On iPhone, notifications only work in the Home Screen app. Tap Share → Add to Home Screen, then open the new icon.
		</p>
		<div class="mt-2 flex gap-2">
			<a class="btn btn-sm" href="/help">Show me how</a>
			<button type="button" class="btn btn-sm btn-quiet" onclick={refresh}>I've installed it</button>
		</div>
	</div>
{:else if pushState === 'denied'}
	<div class="rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3">
		<p class="font-display text-[15px] leading-tight">Notifications are blocked in this browser</p>
		<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
			Allow them for this site (lock icon → Permissions → Notifications), then reload this page.
		</p>
		<a class="link-quiet mt-1 inline-block text-xs" href="/help">How to allow them</a>
	</div>
{:else if pushState === 'insecure'}
	<div class="rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3">
		<p class="font-display text-[15px] leading-tight">Notifications need HTTPS</p>
		<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
			You're on a plain http:// address, so push isn't available. Open the app from an https:// link (or localhost) —
			on your local network, use a tunnel or the deployed site.
		</p>
		<a class="link-quiet mt-1 inline-block text-xs" href="/help">How to enable notifications</a>
	</div>
{:else if pushState === 'needs-sw'}
	<div class="rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3">
		<p class="font-display text-[15px] leading-tight">Notifications need the installed app</p>
		<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
			The dev server has no service worker, so push can't be turned on here. Run the production build
			(<code class="rounded bg-[var(--sunken)] px-1 font-mono text-[11px]">npm run build &amp;&amp; npm start</code>) or open the
			deployed https:// site, then check again.
		</p>
		<button type="button" class="btn btn-sm btn-quiet mt-2 -ml-2" onclick={refresh}>Check again</button>
	</div>
{:else if pushState === 'disabled'}
	<p class="rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-3 text-xs text-[var(--ink-soft)]">
		Push notifications are not configured on the server yet — run <code class="rounded bg-[var(--sunken)] px-1 font-mono text-[11px]">npm run setup</code> to generate VAPID keys, then restart.
	</p>
{:else}
	<p class="rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-3 text-xs text-[var(--ink-soft)]">
		This browser can't show notifications. Try Chrome on Android or Safari on iPhone (Add to Home Screen).
	</p>
{/if}
