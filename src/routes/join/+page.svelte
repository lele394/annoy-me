<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { api, ApiError, errorMessage } from '#lib/client/api.ts';
	import { clearLocalData } from '#lib/client/idb.ts';
	import { freshInvites } from '#lib/client/invites.svelte.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import type { FirstAccountResponse, InstallState, Platform } from '#lib/shared/types.ts';

	function detectPlatform(): Platform {
		const ua = navigator.userAgent;
		if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
		if (/Android/.test(ua)) return 'android';
		return 'other';
	}

	const platform = detectPlatform();

	// ---- fresh install: the first person creates user one's account and gets user two's link
	let checkingState = $state(true);
	let firstAccount = $state(false);
	let notice = $state<string | null>(null);
	let yourName = $state('');
	let deviceName = $state(
		platform === 'ios' ? 'My iPhone' : platform === 'android' ? 'My phone' : 'This device'
	);
	let creating = $state(false);
	let createError = $state<string | null>(null);

	// ---- existing install: paste an invite link
	let pasted = $state('');
	let pasteError = $state<string | null>(null);

	onMount(() => {
		void (async () => {
			try {
				const state = await api.get<InstallState>('/api/v1/auth/state');
				firstAccount = state.firstAccountAvailable;
			} catch {
				// Server unreachable: fall back to the invite-link form.
			} finally {
				checkingState = false;
			}
		})();
	});

	async function createFirstAccount(event: SubmitEvent) {
		event.preventDefault();
		if (creating || checkingState) return;
		createError = null;
		const name = yourName.trim();
		const device = deviceName.trim();
		if (!name) {
			createError = 'Pick a name first — it is what your person will see.';
			return;
		}
		if (!device) {
			createError = 'Give this device a name first.';
			return;
		}
		creating = true;
		try {
			const res = await api.post<FirstAccountResponse>('/api/v1/auth/first-account', {
				displayName: name,
				deviceName: device,
				platform
			});
			// Home shows this link right away with Copy / Share (the server only stores its hash).
			freshInvites.set({
				id: res.invite.id,
				url: res.invite.url,
				expiresAt: res.invite.expiresAt,
				kind: res.invite.kind
			});
			await clearLocalData();
			session.clear();
			await goto('/', { replace: true });
		} catch (err) {
			if (err instanceof ApiError && err.status === 409) {
				// Someone else created the first account a moment ago — show the invite form instead.
				firstAccount = false;
				notice = err.message;
			} else {
				createError = errorMessage(err, "Couldn't create your account. Try again.");
			}
		} finally {
			creating = false;
		}
	}

	function extractCode(value: string): string | null {
		const trimmed = value.trim();
		if (!trimmed) return null;
		const match = trimmed.match(/\/join\/([A-Za-z0-9_-]+)/);
		if (match) return match[1];
		if (/^[A-Za-z0-9_-]{20,}$/.test(trimmed)) return trimmed;
		return null;
	}

	function go(event: SubmitEvent) {
		event.preventDefault();
		const code = extractCode(pasted);
		if (!code) {
			pasteError = "That doesn't look like an invite link. Paste the whole link or just the code.";
			return;
		}
		pasteError = null;
		void goto(`/join/${code}`);
	}
</script>

<svelte:head>
	<title>{firstAccount && !checkingState ? 'Set up' : 'Join'} · Annoy Me</title>
</svelte:head>

<main class="screen flex min-h-dvh flex-col justify-center py-10">
	<div class="flex flex-col items-center text-center">
		<Pip size={128} pose="wink" class="animate-pop-in" />
		<p class="mt-1 font-display text-[28px] font-semibold leading-none tracking-tight">annoy me</p>
		<p class="mt-1.5 text-sm text-[var(--ink-soft)]">a tiny private place for two</p>
	</div>

	<div class="card-pop mt-6 p-5">
		{#if checkingState}
			<div class="flex items-center justify-center gap-2.5 py-6 text-sm text-[var(--ink-soft)]" role="status">
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
				Checking this install…
			</div>
		{:else if firstAccount}
			<p class="eyebrow">fresh start</p>
			<h1 class="mt-1 text-[26px] leading-tight">You're first. This is your account.</h1>
			<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
				This install is just for two. Pick a name and name this device — you'll get a 24-hour invite
				link for your person right after.
			</p>
			<form class="mt-5 space-y-4" onsubmit={createFirstAccount}>
				<div>
					<label class="field-label" for="first-name">Your name</label>
					<input
						id="first-name"
						class="input"
						type="text"
						maxlength="40"
						autocomplete="given-name"
						placeholder="Shown to your person"
						value={yourName}
						oninput={(event) => (yourName = event.currentTarget.value)}
						disabled={creating}
					/>
				</div>
				<div>
					<label class="field-label" for="first-device">Name this device</label>
					<input
						id="first-device"
						class="input"
						type="text"
						maxlength="60"
						value={deviceName}
						oninput={(event) => (deviceName = event.currentTarget.value)}
						disabled={creating}
					/>
				</div>
				{#if createError}
					<p
						class="rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
						role="alert"
					>
						{createError}
					</p>
				{/if}
				<button type="submit" class="btn btn-primary btn-lg btn-block" disabled={creating}>
					{#if creating}
						<span
							class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
							aria-hidden="true"
						></span>
						Creating…
					{:else}
						<Icon name="heart" size={19} /> Create account &amp; get invite link
					{/if}
				</button>
			</form>
			<p class="mt-3 text-xs leading-relaxed text-[var(--ink-soft)]">
				After this, nobody can create another account here — your person joins with your invite link.
			</p>
		{:else}
			<p class="eyebrow">invite only</p>
			<h1 class="mt-1 text-[26px] leading-tight">You need an invite link</h1>
			<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
				This little app is just for two. If someone sent you an invite link, open it — or paste it
				below. If your session was cleared (for example after deleting the Home Screen icon on
				iPhone), ask for a fresh link.
			</p>
			{#if notice}
				<p
					class="mt-3 rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--butter-soft)] px-3.5 py-2.5 text-sm font-medium"
					role="status"
				>
					{notice}
				</p>
			{/if}
			<form class="mt-5 space-y-3" onsubmit={go}>
				<label class="field-label" for="invite-input">Invite link or code</label>
				<input
					id="invite-input"
					class="input"
					type="text"
					inputmode="url"
					autocapitalize="off"
					autocorrect="off"
					spellcheck="false"
					placeholder="https://…/join/…"
					value={pasted}
					oninput={(event) => (pasted = event.currentTarget.value)}
				/>
				{#if pasteError}
					<p
						class="rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
						role="alert"
					>
						{pasteError}
					</p>
				{/if}
				<button type="submit" class="btn btn-primary btn-lg btn-block" disabled={!pasted.trim()}>
					<Icon name="chevron-right" size={19} /> Continue
				</button>
			</form>
		{/if}
	</div>

	<a class="link-quiet mt-6 self-center text-sm" href="/help">How installing works</a>
</main>
