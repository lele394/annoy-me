<script lang="ts">
	// Home "Mini-game" section: quick access to the pair's single active game, a game-library
	// button (gamepad icon) opening the library sheet, and the game sheet with the board.
	import { onMount } from 'svelte';
	import { errorMessage } from '#lib/client/api.ts';
	import { gameStore } from '#lib/client/game.svelte.ts';
	import { readLiveEvent } from '#lib/client/live-events.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { waitForSheetHistory } from '#lib/client/sheet-history.ts';
	import { LIVE_EVENT_NAME } from '#lib/shared/live-events.ts';
	import {
		GAME_LIST,
		getGameModule,
		type GameId,
		type GameMove,
		type LastMoveDisplay,
		type MiniGameSnapshot
	} from '#lib/shared/games/index.ts';
	import type { Role } from '#lib/shared/types.ts';
	import HomeWidget from '../home/HomeWidget.svelte';
	import Sheet from '../Sheet.svelte';
	import Icon from '../Icon.svelte';
	import GameSheet from './GameSheet.svelte';

	interface Props {
		myRole: Role;
		otherName: string;
		myColor: string;
		otherColor: string;
		offline?: boolean;
	}

	let { myRole, otherName, myColor, otherColor, offline = false }: Props = $props();

	let expanded = $state(false);
	let libraryOpen = $state(false);
	let sheetOpen = $state(false);
	let sheetGame = $state<MiniGameSnapshot | null>(null);
	let busy = $state(false);
	let actionError = $state<string | null>(null);
	let confirming = $state<GameId | null>(null);
	let libraryBusy = $state(false);
	let libraryError = $state<string | null>(null);

	let colors = $derived<Record<Role, string>>({
		owner: myRole === 'owner' ? myColor : otherColor,
		partner: myRole === 'partner' ? myColor : otherColor
	});
	let names = $derived<Record<Role, string>>({
		owner: myRole === 'owner' ? 'You' : otherName,
		partner: myRole === 'partner' ? 'You' : otherName
	});
	let activeGame = $derived(gameStore.active);
	let activeModule = $derived(activeGame ? getGameModule(activeGame.gameId) : null);
	let sheetModule = $derived(sheetGame ? getGameModule(sheetGame.gameId) : null);

	let activeSummary = $derived.by(() => {
		if (gameStore.loading && !gameStore.current) return '…';
		const active = gameStore.active;
		if (!active) return 'No game';
		const module = getGameModule(active.gameId);
		if (!module) return '';
		let short: string;
		const state = active.state as { phase?: string; fleets?: Record<Role, { placed: boolean }> };
		if (active.gameId === 'battleship' && state.phase === 'placing' && state.fleets) {
			short = !state.fleets[myRole].placed ? 'Place fleet' : 'Waiting…';
		} else if (module.acceptsMove(active.state as never, myRole)) {
			short = 'Your turn';
		} else {
			short = `${otherName}’s turn`;
		}
		return `${module.title} · ${short}`;
	});

	let activeStatusLine = $derived.by(() => {
		if (!activeGame || !activeModule) return '';
		if (activeModule.statusText) {
			return activeModule.statusText(activeGame.state as never, myRole, names);
		}
		const turn = activeModule.turn(activeGame.state as never);
		return turn === myRole ? 'Your turn' : `${otherName}’s turn`;
	});

	let activeLastMove = $derived<LastMoveDisplay | null>(
		activeGame && activeModule ? activeModule.display_last_move(activeGame.state as never) : null
	);

	let lastFinishedText = $derived.by(() => {
		const current = gameStore.current;
		if (!current || current.status !== 'finished') return null;
		const module = getGameModule(current.gameId);
		if (!module) return null;
		const result =
			current.winner === null ? 'a draw' : current.winner === myRole ? 'you won' : `${otherName} won`;
		return `${module.title} — ${result}`;
	});

	/** Keep the open sheet in sync with refreshed snapshots (never downgrade to an older one). */
	function syncSheet(): void {
		if (!sheetOpen || !sheetGame) return;
		const current = gameStore.current;
		if (sheetGame.status === 'active') {
			if (!current) {
				sheetOpen = false;
				sheetGame = null;
				return;
			}
			if (current.id !== sheetGame.id) {
				sheetGame = current;
				actionError = null;
			} else if (current.updatedAt >= sheetGame.updatedAt) {
				sheetGame = current;
			}
			return;
		}
		// Showing a finished result: only refresh the same game's record.
		if (current && current.id === sheetGame.id && current.updatedAt >= sheetGame.updatedAt) {
			sheetGame = current;
		}
	}

	async function refresh(): Promise<void> {
		if (offline) return;
		await gameStore.refresh();
		syncSheet();
	}

	function openGame(game: MiniGameSnapshot | null): void {
		if (!game) return;
		actionError = null;
		libraryOpen = false;
		confirming = null;
		sheetGame = game;
		sheetOpen = true;
		void refresh();
	}

	function openLibrary(): void {
		libraryError = null;
		confirming = null;
		libraryOpen = true;
		void refresh();
	}

	function closeLibrary(): void {
		if (libraryBusy) return;
		libraryOpen = false;
		confirming = null;
		libraryError = null;
	}

	function closeGameSheet(): void {
		sheetOpen = false;
		sheetGame = null;
		actionError = null;
		confirming = null;
	}

	function openLibraryFromSheet(): void {
		sheetOpen = false;
		sheetGame = null;
		actionError = null;
		confirming = null;
		libraryError = null;
		// Wait for the game sheet's history entry to pop before the library pushes its own.
		void (async () => {
			await waitForSheetHistory();
			libraryOpen = true;
			void refresh();
		})();
	}

	/** Close the library sheet, let its history entry settle, then open the game sheet. */
	function openGameFromLibrary(game: MiniGameSnapshot): void {
		actionError = null;
		confirming = null;
		libraryOpen = false;
		void (async () => {
			await waitForSheetHistory();
			sheetGame = game;
			sheetOpen = true;
		})();
	}

	async function startGame(gameId: GameId): Promise<void> {
		if (libraryBusy || offline) return;
		libraryBusy = true;
		libraryError = null;
		try {
			const snap = await gameStore.start(gameId);
			confirming = null;
			libraryOpen = false;
			libraryError = null;
			actionError = null;
			// Let the library's history entry pop before the game sheet pushes its own.
			await waitForSheetHistory();
			if (!sheetOpen || !sheetGame) {
				sheetGame = snap;
				sheetOpen = true;
			}
		} catch (err) {
			libraryError = errorMessage(err, 'Couldn’t start that game.');
		} finally {
			libraryBusy = false;
		}
	}

	function chooseLibrary(gameId: GameId): void {
		if (libraryBusy) return;
		libraryError = null;
		const active = gameStore.active;
		if (active && active.gameId === gameId) {
			confirming = null;
			openGameFromLibrary(active);
			return;
		}
		if (active) {
			// One game at a time: switching replaces the active game, so ask inline first.
			if (confirming !== gameId) {
				confirming = gameId;
				return;
			}
			void startGame(gameId);
			return;
		}
		void startGame(gameId);
	}

	async function handleMove(move: GameMove): Promise<void> {
		const game = sheetGame;
		if (!game || game.status !== 'active' || busy || offline) return;
		busy = true;
		actionError = null;
		try {
			const snap = await gameStore.move(game.id, move);
			if (!sheetGame || sheetGame.id === snap.id) sheetGame = snap;
		} catch (err) {
			actionError = errorMessage(err, 'Couldn’t make that move.');
			void refresh();
		} finally {
			busy = false;
		}
	}

	async function handleResign(): Promise<void> {
		const game = sheetGame;
		if (!game || game.status !== 'active' || busy || offline) return;
		busy = true;
		actionError = null;
		try {
			const snap = await gameStore.resign(game.id);
			sheetGame = snap;
		} catch (err) {
			actionError = errorMessage(err, 'Couldn’t end that game.');
		} finally {
			busy = false;
		}
	}

	function onLive(event: Event): void {
		if (readLiveEvent(event)?.type === 'game') void refresh();
	}

	function onResume(): void {
		void refresh();
	}

	function onVisibility(): void {
		if (document.visibilityState === 'visible') void refresh();
	}

	onMount(() => {
		void refresh();
		window.addEventListener(LIVE_EVENT_NAME, onLive);
		window.addEventListener('am:resumed', onResume);
		window.addEventListener('online', onResume);
		document.addEventListener('visibilitychange', onVisibility);
		const poller = createVisiblePoller(() => void refresh(), 30_000);
		poller.start();
		return () => {
			poller.stop();
			window.removeEventListener(LIVE_EVENT_NAME, onLive);
			window.removeEventListener('am:resumed', onResume);
			window.removeEventListener('online', onResume);
			document.removeEventListener('visibilitychange', onVisibility);
		};
	});
</script>

<HomeWidget
	id="mini-game"
	label="Mini-game"
	icon="gamepad"
	tone="bg-[var(--mint)] text-[var(--on-accent)]"
	bind:expanded
>
	{#snippet summary()}
		{activeSummary}
	{/snippet}
	{#snippet actions()}
		<button
			type="button"
			class="icon-btn !h-9 !w-9"
			aria-label="Game library"
			title="Game library"
			data-game-library
			onclick={openLibrary}
		>
			<Icon name="gamepad" size={18} />
		</button>
	{/snippet}

	{#if activeGame && activeModule}
		<div class="flex items-start gap-3">
			<span class="mini-game-chip {activeModule.tone}" aria-hidden="true">
				<Icon name={activeModule.icon} size={20} />
			</span>
			<div class="min-w-0 flex-1">
				<p class="font-display text-[17px] leading-tight" data-mini-game-title>{activeModule.title}</p>
				<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]" data-mini-game-status>
					{activeStatusLine}
				</p>
				{#if activeLastMove?.hasMove}
					<p class="mt-2 flex items-center gap-1.5 text-xs text-[var(--ink-soft)]" data-mini-game-last-move>
						<span
							class="mini-game-last-dot"
							style="background: {colors[activeLastMove.role ?? myRole]};"
							aria-hidden="true"
						></span>
						<span class="truncate">
							Last move: {activeLastMove.role === myRole ? 'You' : otherName} · {activeLastMove.description}
						</span>
					</p>
				{:else}
					<p class="mt-2 text-xs text-[var(--ink-soft)]" data-mini-game-last-move>No moves yet</p>
				{/if}
			</div>
		</div>
		<div class="mt-3 flex flex-wrap gap-2">
			<button
				type="button"
				class="btn btn-primary btn-sm"
				data-mini-game-play
				onclick={() => openGame(activeGame)}
			>
				<Icon name="play" size={15} /> Play
			</button>
			<button type="button" class="btn btn-sm" data-mini-game-library onclick={openLibrary}>
				<Icon name="gamepad" size={15} /> Game library
			</button>
		</div>
	{:else}
		<div class="flex items-start gap-3">
			<span class="mini-game-chip bg-[var(--sunken)] text-[var(--ink)]" aria-hidden="true">
				<Icon name="gamepad" size={20} />
			</span>
			<div class="min-w-0 flex-1">
				<p class="font-display text-[17px] leading-tight">No game in progress</p>
				<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
					Pick a game for the two of you — one game at a time.
				</p>
				{#if lastFinishedText}
					<p class="mt-2 text-xs text-[var(--ink-soft)]" data-mini-game-last-result>
						Last game: {lastFinishedText}
					</p>
				{/if}
			</div>
		</div>
		<button
			type="button"
			class="btn btn-primary btn-sm mt-3"
			data-mini-game-library
			disabled={offline}
			onclick={openLibrary}
		>
			<Icon name="gamepad" size={15} /> Open game library
		</button>
	{/if}
	{#if offline}
		<p class="mt-2 text-xs text-[var(--ink-soft)]">Games need a connection.</p>
	{/if}
</HomeWidget>

<!-- Game library -->
<Sheet open={libraryOpen} title="Game library" onclose={closeLibrary}>
	<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
		One game at a time — pick what you two play next.
		{#if activeGame && activeModule}
			Currently playing <span class="font-semibold text-[var(--ink)]">{activeModule.title}</span>.
		{/if}
	</p>
	{#if libraryError}
		<p
			class="mt-3 rounded-[12px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-xs font-medium"
			role="alert"
			data-game-library-error
		>
			{libraryError}
		</p>
	{/if}
	<div class="mt-4 space-y-3" data-game-library-list>
		{#each GAME_LIST as game (game.id)}
			{const isActive = $derived(activeGame?.gameId === game.id)}
			{const isConfirming = $derived(confirming === game.id && Boolean(activeGame) && !isActive)}
			<article class="game-library-card{isActive ? ' is-active' : ''}" data-library-game={game.id}>
				<div class="flex items-start gap-3">
					<span class="mini-game-chip {game.tone}" aria-hidden="true">
						<Icon name={game.icon} size={20} />
					</span>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-2">
							<h3 class="font-display text-[17px] leading-tight">{game.title}</h3>
							{#if isActive}
								<span class="game-active-pill" data-library-playing>Playing</span>
							{/if}
						</div>
						<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">{game.tagline}</p>
					</div>
					<button
						type="button"
						class="btn btn-sm shrink-0 {isActive ? 'btn-primary' : ''}"
						data-library-play={game.id}
						disabled={offline || libraryBusy}
						onclick={() => chooseLibrary(game.id)}
					>
						{#if isActive}
							<Icon name="play" size={14} /> Resume
						{:else if activeGame}
							Switch
						{:else}
							<Icon name="play" size={14} /> Play
						{/if}
					</button>
				</div>
				{#if isConfirming && activeGame && activeModule}
					<div class="game-library-confirm" data-library-confirm={game.id}>
						<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
							Start <span class="font-semibold text-[var(--ink)]">{game.title}</span>? This ends your
							current <span class="font-semibold text-[var(--ink)]">{activeModule.title}</span> game.
						</p>
						<div class="mt-2 flex flex-wrap gap-2">
							<button
								type="button"
								class="btn btn-sm btn-coral"
								data-library-confirm-start={game.id}
								disabled={offline || libraryBusy}
								onclick={() => void startGame(game.id)}
							>
								{libraryBusy ? 'Starting…' : `Start ${game.title}`}
							</button>
							<button
								type="button"
								class="btn btn-sm btn-quiet"
								disabled={libraryBusy}
								onclick={() => (confirming = null)}
							>
								Cancel
							</button>
						</div>
					</div>
				{/if}
			</article>
		{/each}
	</div>
	{#if offline}
		<p class="mt-3 text-xs text-[var(--ink-soft)]">Starting or switching games needs a connection.</p>
	{/if}
	<p class="mt-3 text-[11px] leading-snug text-[var(--ink-soft)]">
		The last move is always highlighted on the board and shown above it, so you can pick up where you left
		off.
	</p>
</Sheet>

<!-- Active / just-finished game -->
<Sheet open={sheetOpen && sheetGame !== null} title={sheetModule?.title ?? 'Mini-game'} onclose={closeGameSheet}>
	{#if sheetGame}
		<GameSheet
			game={sheetGame}
			{myRole}
			{otherName}
			{colors}
			{offline}
			{busy}
			error={actionError}
			onmove={handleMove}
			onresign={handleResign}
			onopenlibrary={openLibraryFromSheet}
			onclose={closeGameSheet}
		/>
	{/if}
</Sheet>

<style>
	.mini-game-chip {
		display: inline-flex;
		flex: 0 0 auto;
		width: 40px;
		height: 40px;
		align-items: center;
		justify-content: center;
		border: 2px solid var(--pop-border);
		border-radius: 14px;
		box-shadow: 2px 2px 0 0 var(--pop-shadow);
	}

	.mini-game-last-dot {
		flex: 0 0 auto;
		width: 8px;
		height: 8px;
		border-radius: 999px;
		border: 2px solid var(--pop-border);
	}

	.game-library-card {
		padding: 13px;
		border: 2px solid var(--pop-border);
		border-radius: 18px;
		background: var(--card);
		box-shadow: 2px 2px 0 0 var(--pop-shadow);
	}

	.game-library-card.is-active {
		border-color: var(--coral);
		background: color-mix(in srgb, var(--coral) 7%, var(--card));
	}

	.game-active-pill {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border: 2px solid var(--pop-border);
		border-radius: 999px;
		background: var(--coral);
		color: var(--on-accent);
		font-family: var(--font-display);
		font-size: 10px;
		font-weight: 700;
		line-height: 1.2;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.game-library-confirm {
		margin-top: 11px;
		padding: 10px 11px;
		border: 2px dashed var(--hairline);
		border-radius: 14px;
		background: var(--sunken);
	}
</style>
