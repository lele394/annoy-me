<script lang="ts">
	// Home "Mini-game" section: quick access to the pair's single active game (with a dot when it
	// is your turn), a game-library button (gamepad icon) that also works while a game is running,
	// the switch-vote card, and the game sheet with the board.
	import { onMount } from 'svelte';
	import { errorMessage } from '#lib/client/api.ts';
	import { queueGameChatNotice } from '#lib/client/chat-game.ts';
	import { gameStore } from '#lib/client/game.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { waitForSheetHistory } from '#lib/client/sheet-history.ts';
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
	import GameVoteCard from './GameVoteCard.svelte';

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
	let libraryBusy = $state(false);
	let libraryError = $state<string | null>(null);
	let sendMoveBusy = $state(false);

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
	let vote = $derived(gameStore.vote);
	let myTurn = $derived(
		Boolean(activeGame && activeModule && activeModule.acceptsMove(activeGame.state as never, myRole))
	);

	let activeSummary = $derived.by(() => {
		if (gameStore.loading && !gameStore.current) return '…';
		const pendingVote = gameStore.vote;
		if (pendingVote) {
			return pendingVote.proposer === myRole
				? `Waiting · ${pendingVote.targetTitle}`
				: `Vote · ${pendingVote.targetTitle}`;
		}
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

	/** Latest move of the running game — the public data a "Send to Chat" reminder resends. */
	let resendableMove = $derived.by(() => {
		const last = activeGame?.last_move;
		if (!activeGame || !last || !last.description.trim()) return null;
		return {
			gameId: activeGame.gameId,
			kind: last.kind,
			summary: last.description,
			role: last.role
		};
	});

	let sendMoveLabel = $derived(
		resendableMove ? 'Send last move to Chat' : 'Send last move to Chat (no move yet)'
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

	/** Keep the open game sheet in sync with refreshed snapshots (never downgrade to an older one). */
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

	// The layout keeps gameStore fresh app-wide (boot, SSE `game` hints, foreground, poll); react
	// to those updates here so an open sheet follows opponent moves / accepted votes.
	$effect(() => {
		gameStore.current;
		gameStore.vote;
		syncSheet();
	});

	async function refresh(): Promise<void> {
		if (offline) return;
		await gameStore.refresh();
		syncSheet();
	}

	function openGame(game: MiniGameSnapshot | null): void {
		if (!game) return;
		actionError = null;
		libraryOpen = false;
		sheetGame = game;
		sheetOpen = true;
		void refresh();
	}

	function openLibrary(): void {
		libraryError = null;
		libraryOpen = true;
		void refresh();
	}

	function closeLibrary(): void {
		if (libraryBusy) return;
		libraryOpen = false;
		libraryError = null;
	}

	function closeGameSheet(): void {
		sheetOpen = false;
		sheetGame = null;
		actionError = null;
	}

	function openLibraryFromSheet(): void {
		sheetOpen = false;
		sheetGame = null;
		actionError = null;
		libraryError = null;
		// Wait for the game sheet's history entry to pop before the library pushes its own.
		void (async () => {
			await waitForSheetHistory();
			libraryOpen = true;
			void refresh();
		})();
	}

	/** Close the library sheet, let its history entry settle, then open the game sheet. */
	function openGameFromLibrary(game: MiniGameSnapshot | null): void {
		if (!game) return;
		actionError = null;
		libraryOpen = false;
		void (async () => {
			await waitForSheetHistory();
			sheetGame = game;
			sheetOpen = true;
		})();
	}

	/** Show a newly started game: replace the open game sheet, or close the library then open it. */
	async function showNewGame(game: MiniGameSnapshot): Promise<void> {
		actionError = null;
		libraryError = null;
		if (libraryOpen) {
			libraryOpen = false;
			await waitForSheetHistory();
			sheetGame = game;
			sheetOpen = true;
			return;
		}
		sheetGame = game;
		sheetOpen = true;
	}

	/** No active game: start directly (challenge push goes to the other person). */
	async function startGame(gameId: GameId): Promise<void> {
		if (libraryBusy || busy || offline) return;
		libraryBusy = true;
		libraryError = null;
		try {
			const res = await gameStore.start(gameId);
			if (res.game) {
				// Also drop an encrypted link card into Chat (titles only — no board state in Chat).
				void queueGameChatNotice({ sender: myRole, action: 'challenge', gameType: res.game.gameId });
				await showNewGame(res.game);
			}
		} catch (err) {
			libraryError = errorMessage(err, 'Couldn’t start that game.');
			void refresh();
		} finally {
			libraryBusy = false;
		}
	}

	/** A game is running: clicking Play starts (or replaces) a switch vote for the other person. */
	async function offerSwitch(targetGameId: GameId): Promise<void> {
		const active = gameStore.active;
		if (!active || libraryBusy || busy || offline) return;
		libraryBusy = true;
		libraryError = null;
		const previousVoteId = gameStore.vote?.id ?? null;
		try {
			const res = await gameStore.startVote(active.id, targetGameId);
			if (res.vote && res.vote.id !== previousVoteId) {
				// Also drop an encrypted link card into Chat (titles only — no board state in Chat).
				void queueGameChatNotice({
					sender: myRole,
					action: 'vote',
					gameType: active.gameId,
					targetGameType: targetGameId
				});
			}
		} catch (err) {
			libraryError = errorMessage(err, 'Couldn’t start that vote.');
			void refresh();
		} finally {
			libraryBusy = false;
		}
	}

	async function acceptVote(): Promise<void> {
		const pending = gameStore.vote;
		if (!pending || busy || libraryBusy || offline) return;
		busy = true;
		actionError = null;
		libraryError = null;
		try {
			const res = await gameStore.acceptVote(pending.gameId);
			if (res.game) {
				// Accepting starts the new game: send the challenge link card into Chat too.
				void queueGameChatNotice({ sender: myRole, action: 'challenge', gameType: res.game.gameId });
				await showNewGame(res.game);
			}
		} catch (err) {
			const message = errorMessage(err, 'Couldn’t accept the switch.');
			if (libraryOpen) libraryError = message;
			else actionError = message;
			void refresh();
		} finally {
			busy = false;
		}
	}

	/** Decline the other person's offer, or cancel your own (server picks by proposer). */
	async function declineVote(): Promise<void> {
		const pending = gameStore.vote;
		if (!pending || busy || libraryBusy || offline) return;
		busy = true;
		actionError = null;
		libraryError = null;
		try {
			const res = await gameStore.declineVote(pending.gameId);
			if (sheetGame && sheetGame.status === 'active' && res.game && res.game.id === sheetGame.id) {
				sheetGame = res.game;
			}
		} catch (err) {
			const message = errorMessage(err, 'Couldn’t update that vote.');
			if (libraryOpen) libraryError = message;
			else actionError = message;
			void refresh();
		} finally {
			busy = false;
		}
	}

	function chooseLibrary(gameId: GameId): void {
		if (libraryBusy || busy) return;
		libraryError = null;
		const active = gameStore.active;
		if (!active) {
			void startGame(gameId);
			return;
		}
		const pending = gameStore.vote;
		if (pending && pending.targetGameId === gameId && pending.proposer !== myRole) {
			void acceptVote();
			return;
		}
		if (pending && pending.proposer === myRole && pending.targetGameId === gameId) return;
		void offerSwitch(gameId);
	}

	/** Explicit restart of the running game (active card secondary action): also a vote. */
	function restartRunningGame(): void {
		const active = gameStore.active;
		if (!active) return;
		const pending = gameStore.vote;
		if (pending && pending.targetGameId === active.gameId && pending.proposer !== myRole) {
			void acceptVote();
			return;
		}
		if (pending && pending.proposer === myRole && pending.targetGameId === active.gameId) return;
		void offerSwitch(active.gameId);
	}

	async function handleMove(move: GameMove): Promise<void> {
		const game = sheetGame;
		if (!game || game.status !== 'active' || busy || offline) return;
		busy = true;
		actionError = null;
		try {
			const res = await gameStore.move(game.id, move);
			if (res.game && (!sheetGame || sheetGame.id === res.game.id)) sheetGame = res.game;
			// Drop a Chat move notice ("A played B2", "A fired at D4 — hit!", "A placed their fleet").
			// Only the public last-move description travels; the board stays server-redacted per viewer.
			const lastMove = res.game?.last_move;
			if (res.game && lastMove) {
				void queueGameChatNotice({
					sender: myRole,
					action: 'move',
					gameType: res.game.gameId,
					moveKind: lastMove.kind,
					moveSummary: lastMove.description,
					moveRole: lastMove.role
				});
			}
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
			const res = await gameStore.resign(game.id);
			if (res.game) sheetGame = res.game;
		} catch (err) {
			actionError = errorMessage(err, 'Couldn’t end that game.');
		} finally {
			busy = false;
		}
	}

	/** Resend the latest move into Chat as a reminder card (same public data as the move notice). */
	async function sendLastMoveToChat(): Promise<void> {
		const move = resendableMove;
		if (!move || offline || sendMoveBusy) return;
		sendMoveBusy = true;
		try {
			const ok = await queueGameChatNotice({
				sender: myRole,
				action: 'move',
				gameType: move.gameId,
				moveKind: move.kind,
				moveSummary: move.summary,
				moveRole: move.role
			});
			toasts.show(
				ok ? 'Last move sent to Chat' : 'Chat isn’t ready — unlock it to send a reminder.',
				ok ? 'success' : 'error'
			);
		} finally {
			sendMoveBusy = false;
		}
	}

	function onGameOpenRequest(): void {
		expanded = true;
		void (async () => {
			await refresh();
			if (!gameStore.vote && gameStore.active) openGame(gameStore.active);
		})();
	}

	onMount(() => {
		void refresh();
		window.addEventListener('am:game-open', onGameOpenRequest);
		return () => window.removeEventListener('am:game-open', onGameOpenRequest);
	});
</script>

{#snippet voteCard(extraClass: string)}
	{#if vote}
		<div class={extraClass}>
			<GameVoteCard
				{vote}
				activeGame={activeGame}
				{myRole}
				{otherName}
				busy={busy || libraryBusy}
				{offline}
				onaccept={acceptVote}
				ondecline={declineVote}
				oncancel={declineVote}
			/>
		</div>
	{/if}
{/snippet}

<HomeWidget
	id="mini-game"
	label="Mini-game"
	icon="gamepad"
	tone="bg-[var(--mint)] text-[var(--on-accent)]"
	bind:expanded
>
	{#snippet summary()}
		<span class="mini-game-summary">
			{#if myTurn}
				<span class="mini-game-turn-dot" data-mini-game-turn-dot aria-label="Your turn" title="Your turn"></span>
			{/if}
			<span class="mini-game-summary-text">{activeSummary}</span>
		</span>
	{/snippet}
	{#snippet actions()}
		<button
			type="button"
			class="icon-btn !h-9 !w-9 disabled:cursor-default disabled:opacity-40"
			aria-label={sendMoveLabel}
			title={resendableMove ? 'Send last move to Chat' : 'No move to send yet'}
			data-mini-game-send-move
			disabled={!resendableMove || offline || sendMoveBusy}
			onclick={() => void sendLastMoveToChat()}
		>
			<Icon name="send" size={17} />
		</button>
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

	{@render voteCard('mb-3')}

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

<!-- Game library (always reachable, also while a game is running) -->
<Sheet open={libraryOpen} title="Game library" onclose={closeLibrary}>
	<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
		One game at a time — pick what you two play next.
		{#if activeGame && activeModule}
			Running: <span class="font-semibold text-[var(--ink)]">{activeModule.title}</span>. Starting
			another game sends {otherName} a vote to accept first.
		{:else}
			No game is running — pick one to start.
		{/if}
	</p>
	{@render voteCard('mt-3')}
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
			{const pendingForMe = $derived(
				Boolean(vote && vote.targetGameId === game.id && vote.proposer !== myRole)
			)}
			{const pendingByMe = $derived(
				Boolean(vote && vote.targetGameId === game.id && vote.proposer === myRole)
			)}
			<article
				class="game-library-card{isActive ? ' is-active' : ''}"
				data-library-game={game.id}
			>
				<div class="flex items-start gap-3">
					<span class="mini-game-chip {game.tone}" aria-hidden="true">
						<Icon name={game.icon} size={20} />
					</span>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-2">
							<h3 class="font-display text-[17px] leading-tight">{game.title}</h3>
							{#if isActive}
								<span class="game-active-pill" data-library-playing>Running</span>
							{/if}
							{#if pendingByMe || pendingForMe}
								<span class="game-vote-pill" data-library-vote-pill>{pendingByMe ? 'Vote sent' : 'Vote'}</span>
							{/if}
						</div>
						<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">{game.tagline}</p>
					</div>
					<div class="flex shrink-0 flex-col items-stretch gap-2">
						{#if isActive}
							<button
								type="button"
								class="btn btn-sm btn-primary"
								data-library-resume={game.id}
								disabled={offline || libraryBusy}
								onclick={() => openGameFromLibrary(activeGame)}
							>
								<Icon name="play" size={14} /> Resume
							</button>
							<button
								type="button"
								class="btn btn-sm"
								data-library-restart={game.id}
								disabled={offline || libraryBusy || busy || pendingByMe}
								onclick={restartRunningGame}
							>
								{pendingForMe ? 'Accept' : pendingByMe ? 'Waiting…' : 'New game'}
							</button>
						{:else}
							<button
								type="button"
								class="btn btn-sm {pendingForMe ? 'btn-primary' : ''}"
								data-library-play={game.id}
								disabled={offline || libraryBusy || busy || pendingByMe}
								onclick={() => chooseLibrary(game.id)}
							>
								{#if pendingForMe}
									<Icon name="check" size={14} /> Accept
								{:else if pendingByMe}
									Waiting…
								{:else}
									<Icon name="play" size={14} /> Play
								{/if}
							</button>
						{/if}
					</div>
				</div>
			</article>
		{/each}
	</div>
	{#if offline}
		<p class="mt-3 text-xs text-[var(--ink-soft)]">Starting games and voting need a connection.</p>
	{/if}
	<p class="mt-3 text-[11px] leading-snug text-[var(--ink-soft)]">
		While a game is running, {otherName} gets a notification that you offered to switch and must
		accept the vote before the new game starts. The last move is always highlighted so you can pick
		up where you left off.
	</p>
</Sheet>

<!-- Active / just-finished game (plus any open switch vote on top) -->
<Sheet open={sheetOpen && sheetGame !== null} title={sheetModule?.title ?? 'Mini-game'} onclose={closeGameSheet}>
	{@render voteCard('mb-3')}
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
	.mini-game-summary {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		max-width: 100%;
	}

	.mini-game-summary-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.mini-game-turn-dot {
		flex: 0 0 auto;
		width: 9px;
		height: 9px;
		border-radius: 999px;
		border: 2px solid var(--pop-border);
		background: var(--coral);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--coral) 28%, transparent);
	}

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

	.game-vote-pill {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border: 2px solid var(--pop-border);
		border-radius: 999px;
		background: var(--butter);
		color: var(--on-accent);
		font-family: var(--font-display);
		font-size: 10px;
		font-weight: 700;
		line-height: 1.2;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}
</style>
