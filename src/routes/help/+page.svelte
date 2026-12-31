<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import Pip from '#lib/components/Pip.svelte';

	type Tab = 'ios' | 'android' | 'desktop';

	function detect(): Tab {
		const ua = navigator.userAgent;
		if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
		if (/Android/.test(ua)) return 'android';
		return 'desktop';
	}

	let tab = $state<Tab>('ios');
	let detected = $state<Tab | null>(null);

	$effect(() => {
		if (detected === null) {
			const value = detect();
			detected = value;
			tab = value;
		}
	});

	const TABS: Array<{ id: Tab; label: string }> = [
		{ id: 'ios', label: 'iPhone' },
		{ id: 'android', label: 'Android' },
		{ id: 'desktop', label: 'Computer' }
	];
</script>

<svelte:head>
	<title>Help · Annoy Me</title>
</svelte:head>

<main class="screen page-pad pb-16">
	<div class="flex items-center pt-2">
		<a class="btn btn-sm btn-quiet -ml-2" href="/"><Icon name="chevron-left" size={18} /> Back</a>
	</div>

	<div class="mt-3 flex flex-col items-center text-center">
		<Pip size={104} pose="wink" />
		<h1 class="mt-2 text-[30px] leading-tight">Installing &amp; notifications</h1>
	</div>

	<!-- platform tabs -->
	<div class="mt-5 grid grid-cols-3 gap-2" role="tablist" aria-label="Choose your device">
		{#each TABS as item (item.id)}
			{const active = $derived(tab === item.id)}
			<button
				type="button"
				role="tab"
				aria-selected={active}
				class="flex min-h-11 items-center justify-between rounded-[16px] border-2 px-3.5 font-display text-[14px] font-semibold {active
					? 'border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
					: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
				onclick={() => (tab = item.id)}
			>
				{item.label}
				{#if detected === item.id}
					<span class="text-[10px] font-medium {active ? 'text-[var(--on-accent)]' : 'text-[var(--ink-soft)]'}">you</span>
				{/if}
			</button>
		{/each}
	</div>

	{#if tab === 'ios'}
		<section class="card mt-4 p-4" aria-labelledby="ios-install">
			<h2 id="ios-install" class="font-display text-[20px]">Put it on your Home Screen</h2>
			<ol class="mt-3 space-y-2.5 text-[15px] leading-relaxed">
				<li class="flex gap-3">
					<span class="pill pill-coral h-7 w-7 shrink-0 !px-0 !py-0 justify-center">1</span>
					<span>Open your invite link in <span class="font-semibold">Safari</span> and tap Join (or Add this device for a device link).</span>
				</li>
				<li class="flex gap-3">
					<span class="pill pill-coral h-7 w-7 shrink-0 !px-0 !py-0 justify-center">2</span>
					<span>Tap the <span class="font-semibold">Share</span> button (square with an arrow), scroll down, tap <span class="font-semibold">Add to Home Screen</span> → <span class="font-semibold">Add</span>.</span>
				</li>
				<li class="flex gap-3">
					<span class="pill pill-coral h-7 w-7 shrink-0 !px-0 !py-0 justify-center">3</span>
					<span>Close Safari and open the new <span class="font-semibold">Annoy Me</span> icon on your Home Screen. That's the app now — full screen, no browser bars.</span>
				</li>
			</ol>
		</section>

		<section class="card mt-4 p-4" aria-labelledby="ios-notifs">
			<h2 id="ios-notifs" class="font-display text-[20px]">Notifications on iPhone</h2>
			<ul class="mt-3 space-y-2 text-[15px] leading-relaxed">
				<li class="flex gap-2.5"><Icon name="bell" size={18} class="mt-1 shrink-0 text-[var(--coral)]" /> <span>Both of you can get notifications. On iPhone they only work in the Home Screen app (iOS 16.4+): open the installed app, then tap <span class="font-semibold">Turn on notifications</span> on Home or in Settings → Notifications → Allow.</span></li>
				<li class="flex gap-2.5"><Icon name="info" size={18} class="mt-1 shrink-0 text-[var(--ink-soft)]" /> <span>If the phone doesn't buzz, check Settings → Notifications → Annoy Me after installing, and send a test from the app's Settings.</span></li>
				<li class="flex gap-2.5"><Icon name="alert" size={18} class="mt-1 shrink-0 text-[var(--ink-soft)]" /> <span>Deleting the Home Screen icon clears this app's data on your phone and signs you out. To come back, use a device link (from another signed-in device, or from the server admin) — your messages and history stay on the server.</span></li>
			</ul>
		</section>
	{:else if tab === 'android'}
		<section class="card mt-4 p-4" aria-labelledby="android-install">
			<h2 id="android-install" class="font-display text-[20px]">Install the app</h2>
			<ol class="mt-3 space-y-2.5 text-[15px] leading-relaxed">
				<li class="flex gap-3">
					<span class="pill pill-sky h-7 w-7 shrink-0 !px-0 !py-0 justify-center">1</span>
					<span>Open your invite link in <span class="font-semibold">Chrome</span> and tap Join (or Add this device for a device link).</span>
				</li>
				<li class="flex gap-3">
					<span class="pill pill-sky h-7 w-7 shrink-0 !px-0 !py-0 !justify-center">2</span>
					<span>Tap the <span class="font-semibold">⋮ menu</span> → <span class="font-semibold">Install app</span> (or tap "Install app" in the app's banner) → Install.</span>
				</li>
				<li class="flex gap-3">
					<span class="pill pill-sky h-7 w-7 shrink-0 !px-0 !py-0 justify-center">3</span>
					<span>Open <span class="font-semibold">Annoy Me</span> from your Home Screen and tap <span class="font-semibold">Turn on notifications</span> → Allow.</span>
				</li>
			</ol>
		</section>

		<section class="card mt-4 p-4" aria-labelledby="android-notifs">
			<h2 id="android-notifs" class="font-display text-[20px]">Notifications on Android</h2>
			<ul class="mt-3 space-y-2 text-[15px] leading-relaxed">
				<li class="flex gap-2.5"><Icon name="bell" size={18} class="mt-1 shrink-0 text-[var(--sky)]" /> <span>Tap <span class="font-semibold">Turn on notifications</span> in the app, then send a test from Settings → Notifications (or Devices &amp; notifications).</span></li>
				<li class="flex gap-2.5"><Icon name="info" size={18} class="mt-1 shrink-0 text-[var(--ink-soft)]" /> <span>If you denied the prompt: tap the lock/settings icon next to the address → Permissions → Notifications → Allow.</span></li>
				<li class="flex gap-2.5"><Icon name="clock" size={18} class="mt-1 shrink-0 text-[var(--ink-soft)]" /> <span>Delayed notifications? Settings → Apps → Chrome (or Annoy Me) → Battery → <span class="font-semibold">Unrestricted</span>. Some phone brands pause background apps aggressively.</span></li>
				<li class="flex gap-2.5"><Icon name="info" size={18} class="mt-1 shrink-0 text-[var(--ink-soft)]" /> <span>Location updates only while the app is open on screen and sharing is on. Close it or lock the phone and sampling pauses.</span></li>
			</ul>
		</section>
	{:else}
		<section class="card mt-4 p-4" aria-labelledby="desktop-install">
			<h2 id="desktop-install" class="font-display text-[20px]">On a computer</h2>
			<p class="mt-2 text-[15px] leading-relaxed text-[var(--ink-soft)]">
				Open your invite link and join. In Chrome or Edge you can click the install icon in the address bar to add Annoy Me
				as a desktop app; Safari and Firefox work fine in a normal tab too. Notifications work best in Chrome or Edge.
			</p>
		</section>
	{/if}

	<section class="card mt-4 p-4" aria-labelledby="offline-help">
		<h2 id="offline-help" class="font-display text-[20px]">Offline &amp; saved data</h2>
		<dl class="mt-3 space-y-3 text-[15px] leading-relaxed">
			<div>
				<dt class="font-semibold">The app opens without internet</dt>
				<dd class="text-[var(--ink-soft)]">The app opens straight from saved data (your session and Home snapshot) and checks the connection in the background, so startup never waits for the network and offline labels only appear after a short grace period. Home shows the last messages, countdown, saved status and last media; Chat history, stickers and the newest History memories stay readable. History renders its cached window immediately, then merges new items in as the server answers. Trips, live map tiles and fresh status need a connection.</dd>
			</div>
			<div>
				<dt class="font-semibold">Last images saved on this device</dt>
				<dd class="text-[var(--ink-soft)]">The newest N sent photos/drawings are kept locally, where N is your "Images loaded at once" setting (Settings → History, 10–200). Videos are streamed originals and are not downloaded offline; the latest video keeps its poster for Home. Changing N takes effect on the next sync.</dd>
			</div>
			<div>
				<dt class="font-semibold">Chat and Send both queue offline</dt>
				<dd class="text-[var(--ink-soft)]">Chat messages, voice notes, photos, videos and stickers you send offline are saved as queued and go out in order when you reconnect. Notify, Picture, Draw and Voice are prepared on this device too: the text, compressed photo or video with its poster, drawing or voice clip (and location, if enabled) waits in the Send queue. The Send tab lists everything queued with its status and a Cancel/Dismiss button; items already being sent can't be cancelled. Read marks made offline sync too. Chat edits and deletes queue as well: editing a still-queued message changes what will be sent, while an offline edit or delete on a sent message shows “offline - edit queued” or “offline - delete queued” on that bubble until it syncs. Chat reactions still need a connection.</dd>
			</div>
		</dl>
	</section>

	<section class="card mt-4 p-4" aria-labelledby="trouble">
		<h2 id="trouble" class="font-display text-[20px]">Little emergencies</h2>
		<dl class="mt-3 space-y-3 text-[15px] leading-relaxed">
			<div>
				<dt class="font-semibold">The invite says it's used or expired</dt>
				<dd class="text-[var(--ink-soft)]">Links are single-use and last 24 hours. A first-time invite can only ever be used once — after that, a device link adds a device to your account (Settings → Add a device, or the server admin can make one).</dd>
			</div>
			<div>
				<dt class="font-semibold">I got signed out</dt>
				<dd class="text-[var(--ink-soft)]">Usually that means the Home Screen icon was deleted on iPhone or browser data was cleared. Paste a device link on the join screen (create one from another signed-in device, or ask the server admin).</dd>
			</div>
			<div>
				<dt class="font-semibold">No buzz on a phone</dt>
				<dd class="text-[var(--ink-soft)]">Open the installed app → Settings → Notifications (or Devices &amp; notifications) → check it says "Notifications are on" → Send test. Quiet notes never buzz by design.</dd>
			</div>
			<div>
				<dt class="font-semibold">The status card says "Sharing is paused"</dt>
				<dd class="text-[var(--ink-soft)]">That person turned their location sharing off, or their app hasn't sent a spot yet. It fills in again when their app is open and sharing is on.</dd>
			</div>
			<div>
				<dt class="font-semibold">Location isn't showing up for me</dt>
				<dd class="text-[var(--ink-soft)]">Open the app from an https:// link (or localhost), allow location for the site, and check Settings → Sharing → Location sharing is on. Location is only sampled while the app is open on screen — both of you share with each other the same way.</dd>
			</div>
			<div>
				<dt class="font-semibold">The picture or video won't upload</dt>
				<dd class="text-[var(--ink-soft)]">Photos are shrunk on your phone to keep them quick (max ~2560 px). Send photos are additionally compressed on your phone to 1080p and about 512 KB by default (switch "Compress photo for sending" off to send the full size); trip photos are never compressed. Videos are always compressed on your phone and rescaled to fit 1080p/FHD before upload (source up to 90 MB, MP4, MOV or WebM) — Chat/Spicy videos are kept at or below 60 MB after compression. If one still fails, try a screenshot, a smaller image or a shorter video.</dd>
			</div>
		</dl>
	</section>

	<div class="mt-6 flex flex-col items-center">
		<a class="btn btn-primary" href="/"><Icon name="heart" size={18} /> Take me to the app</a>
	</div>
</main>
