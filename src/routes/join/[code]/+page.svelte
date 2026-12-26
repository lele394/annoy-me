<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { api, errorMessage, ApiError } from '#lib/client/api.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import type { InviteKind, InvitePreview, Platform } from '#lib/shared/types.ts';

	function detectPlatform(): Platform {
		const ua = navigator.userAgent;
		if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
		if (/Android/.test(ua)) return 'android';
		return 'other';
	}

	const platform = detectPlatform();
	let code = $derived(page.params.code ?? '');
	let yourName = $state('');
	let deviceName = $state(
		platform === 'ios' ? 'My iPhone' : platform === 'android' ? 'My phone' : 'This device'
	);
	let submitting = $state(false);
	let error = $state<string | null>(null);
	let deadInvite = $state(false);
	/** `person` = first join (claim the account, pick a name); `device` = add this device to an existing account. */
	let inviteKind = $state<InviteKind>('person');
	let checking = $state(true);

	onMount(() => {
		void (async () => {
			try {
				const preview = await api.get<InvitePreview>(
					`/api/v1/auth/invite?code=${encodeURIComponent(code)}`
				);
				inviteKind = preview.kind;
			} catch (err) {
				if (
					err instanceof ApiError &&
					(err.status === 410 || err.code === 'invite_invalid' || err.code === 'already_claimed')
				) {
					deadInvite = true;
					error = errorMessage(err, "This invite link doesn't work.");
				}
			} finally {
				checking = false;
			}
		})();
	});

	async function join(event: SubmitEvent) {
		event.preventDefault();
		if (submitting || checking) return;
		error = null;
		const trimmedDevice = deviceName.trim();
		if (!trimmedDevice) {
			error = 'Give this device a name first.';
			return;
		}
		submitting = true;
		try {
			const payload: Record<string, unknown> = {
				code,
				deviceName: trimmedDevice,
				platform
			};
			// Only a first-time person invite can set the account's name (the server ignores it
			// for device links too).
			if (inviteKind === 'person' && yourName.trim()) payload.displayName = yourName.trim();
			await api.post('/api/v1/auth/redeem', payload);
			session.clear();
			await goto('/', { replace: true });
		} catch (err) {
			error = errorMessage(err, 'Could not use that invite. Try again.');
			if (
				err instanceof ApiError &&
				(err.status === 410 || err.code === 'invite_invalid' || err.code === 'already_claimed')
			) {
				deadInvite = true;
			}
		} finally {
			submitting = false;
		}
	}
</script>

<svelte:head>
	<title>Join · Annoy Me</title>
</svelte:head>

<main class="screen relative flex min-h-dvh flex-col justify-center py-10">
	<!-- doodles -->
	<svg class="pointer-events-none absolute right-3 top-10 opacity-90" width="54" height="54" viewBox="0 0 54 54" aria-hidden="true">
		<path
			d="M27 4 Q30 22 48 27 Q30 32 27 50 Q24 32 6 27 Q24 22 27 4 Z"
			fill="var(--butter)"
			stroke="var(--pop-border)"
			stroke-width="2.5"
			stroke-linejoin="round"
		/>
	</svg>
	<svg class="pointer-events-none absolute left-4 top-28 opacity-80" width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
		<path
			d="M15 3 Q16.5 12.5 26 15 Q16.5 17.5 15 27 Q13.5 17.5 4 15 Q13.5 12.5 15 3 Z"
			fill="var(--coral-soft)"
			stroke="var(--pop-border)"
			stroke-width="2"
			stroke-linejoin="round"
		/>
	</svg>

	<div class="flex flex-col items-center text-center">
		<Pip size={132} pose={deadInvite ? 'sleepy' : 'happy'} class="animate-pop-in" />
		<p class="mt-1 font-display text-[28px] font-semibold leading-none tracking-tight">annoy me</p>
		<p class="mt-1.5 text-sm text-[var(--ink-soft)]">a tiny private place for two</p>
	</div>

	<div class="card-pop mt-6 p-5 animate-pop-in">
		{#if deadInvite}
			<h1 class="text-[24px] leading-tight">This invite won't work</h1>
			<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
				{error}
			</p>
			<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
				Links are single-use and expire after a day. Ask for a fresh one, or paste a newer link below.
			</p>
			<a class="btn btn-primary btn-lg btn-block mt-5" href="/join">
				<Icon name="link" size={18} /> Use another link
			</a>
		{:else}
			{#if inviteKind === 'device'}
				<p class="eyebrow">you're already in</p>
				<h1 class="mt-1 text-[26px] leading-tight">Add this device.</h1>
				<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
					This link adds this device to your account. It can't change your name or settings.
				</p>
			{:else}
				<p class="eyebrow">you're invited</p>
				<h1 class="mt-1 text-[26px] leading-tight">You've got an invite.</h1>
				<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
					No account. No password. Pick a name for this device and you're in — there's only ever one of you.
				</p>
			{/if}

			<form class="mt-5 space-y-4" onsubmit={join}>
				{#if inviteKind === 'person'}
					<div>
						<label class="field-label" for="your-name">Your name <span class="normal-case tracking-normal opacity-70">(optional)</span></label>
						<input
							id="your-name"
							class="input"
							type="text"
							maxlength="40"
							autocomplete="given-name"
							placeholder="Shown to the other person"
							value={yourName}
							oninput={(event) => (yourName = event.currentTarget.value)}
							disabled={submitting}
						/>
					</div>
				{/if}
				<div>
					<label class="field-label" for="device-name">Name this device</label>
					<input
						id="device-name"
						class="input"
						type="text"
						maxlength="60"
						value={deviceName}
						oninput={(event) => (deviceName = event.currentTarget.value)}
						disabled={submitting}
					/>
				</div>

				{#if error}
					<p
						class="rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
						role="alert"
					>
						{error}
					</p>
				{/if}

				<button
					type="submit"
					class="btn btn-primary btn-lg btn-block"
					disabled={submitting || checking || !code}
				>
					{#if submitting}
						<span
							class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
							aria-hidden="true"
						></span>
						Joining…
					{:else if checking}
						Checking link…
					{:else if inviteKind === 'device'}
						<Icon name="smartphone" size={19} /> Add this device
					{:else}
						<Icon name="heart" size={19} /> Join
					{/if}
				</button>
			</form>
		{/if}
	</div>

	<a class="link-quiet mt-6 self-center text-sm" href="/help">How installing works</a>
</main>
