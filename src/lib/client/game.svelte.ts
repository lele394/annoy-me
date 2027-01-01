// Client-side store for the pair's single active mini-game (plus the latest finished one so an
// open game sheet can show the result) and any open switch vote. All reads/actions go through the
// server, which validates every move with the shared game module and redacts hidden information.
import { api } from './api.ts';
import { online } from './online.svelte.ts';
import type { GameId } from '#lib/shared/games/types.ts';
import type { GameStateResponse, GameVote, MiniGameSnapshot } from '#lib/shared/games/index.ts';

class GameStore {
	/** Latest snapshot from the server: active game if there is one, else the newest finished game. */
	current = $state<MiniGameSnapshot | null>(null);
	/** Open vote to stop the active game and start another one (null when none). */
	vote = $state<GameVote | null>(null);
	loading = $state(false);
	/** The currently playable game (status === 'active'), or null. */
	active = $derived(this.current?.status === 'active' ? this.current : null);
	private refreshing = false;
	/** Bumped by every local mutation so an older in-flight refresh can't overwrite it. */
	private version = 0;

	private apply(res: GameStateResponse): void {
		this.version += 1;
		this.current = res.game;
		this.vote = res.vote ?? null;
	}

	/** Refresh from GET /games/current; keeps the last snapshot on failure (offline-tolerant). */
	async refresh(): Promise<GameStateResponse | null> {
		if (online.offline || this.refreshing) {
			return this.current || this.vote ? { game: this.current, vote: this.vote } : null;
		}
		this.refreshing = true;
		this.loading = true;
		const startedAtVersion = this.version;
		try {
			const res = await api.get<GameStateResponse>('/api/v1/games/current');
			// Ignore a response that started before a newer local action (start/move/vote/resign).
			if (startedAtVersion === this.version) {
				this.current = res.game;
				this.vote = res.vote ?? null;
			}
		} catch {
			// keep what we had; the next live hint / poll retries
		} finally {
			this.refreshing = false;
			this.loading = false;
		}
		return { game: this.current, vote: this.vote };
	}

	async start(gameId: GameId): Promise<GameStateResponse> {
		const res = await api.post<GameStateResponse>('/api/v1/games', { gameId });
		this.apply(res);
		return res;
	}

	async move(id: string, move: unknown): Promise<GameStateResponse> {
		const res = await api.post<GameStateResponse>(`/api/v1/games/${id}/move`, { move });
		this.apply(res);
		return res;
	}

	async resign(id: string): Promise<GameStateResponse> {
		const res = await api.post<GameStateResponse>(`/api/v1/games/${id}/resign`, {});
		this.apply(res);
		return res;
	}

	/** Offer to stop the active game and start `targetGameId` (the other person must accept). */
	async startVote(id: string, targetGameId: GameId): Promise<GameStateResponse> {
		const res = await api.post<GameStateResponse>(`/api/v1/games/${id}/vote`, {
			gameId: targetGameId
		});
		this.apply(res);
		return res;
	}

	async acceptVote(id: string): Promise<GameStateResponse> {
		const res = await api.post<GameStateResponse>(`/api/v1/games/${id}/vote/accept`, {});
		this.apply(res);
		return res;
	}

	/** Decline the other person's offer, or cancel your own open offer. */
	async declineVote(id: string): Promise<GameStateResponse> {
		const res = await api.post<GameStateResponse>(`/api/v1/games/${id}/vote/decline`, {});
		this.apply(res);
		return res;
	}

	reset(): void {
		this.version += 1;
		this.current = null;
		this.vote = null;
	}
}

export const gameStore = new GameStore();
