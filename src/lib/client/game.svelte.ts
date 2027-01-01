// Client-side store for the pair's single active mini-game (plus the latest finished one so an
// open game sheet can show the result). All reads/actions go through the server, which validates
// every move with the shared game module and redacts hidden information per viewer.
import { api } from './api.ts';
import { online } from './online.svelte.ts';
import type { GameId } from '#lib/shared/games/types.ts';
import type { CurrentGameResponse, MiniGameSnapshot } from '#lib/shared/games/index.ts';

class GameStore {
	/** Latest snapshot from the server: active game if there is one, else the newest finished game. */
	current = $state<MiniGameSnapshot | null>(null);
	loading = $state(false);
	/** The currently playable game (status === 'active'), or null. */
	active = $derived(this.current?.status === 'active' ? this.current : null);
	private refreshing = false;
	/** Bumped by every local mutation so an older in-flight refresh can't overwrite it. */
	private version = 0;

	/** Refresh from GET /games/current; keeps the last snapshot on failure (offline-tolerant). */
	async refresh(): Promise<MiniGameSnapshot | null> {
		if (online.offline || this.refreshing) return this.current;
		this.refreshing = true;
		this.loading = true;
		const startedAtVersion = this.version;
		try {
			const res = await api.get<CurrentGameResponse>('/api/v1/games/current');
			// Ignore a response that started before a newer local action (start/move/resign).
			if (startedAtVersion === this.version) this.current = res.game;
		} catch {
			// keep what we had; the next live hint / poll retries
		} finally {
			this.refreshing = false;
			this.loading = false;
		}
		return this.current;
	}

	async start(gameId: GameId): Promise<MiniGameSnapshot> {
		const res = await api.post<{ game: MiniGameSnapshot }>('/api/v1/games', { gameId });
		this.version += 1;
		this.current = res.game;
		return res.game;
	}

	async move(id: string, move: unknown): Promise<MiniGameSnapshot> {
		const res = await api.post<{ game: MiniGameSnapshot }>(`/api/v1/games/${id}/move`, { move });
		this.version += 1;
		this.current = res.game;
		return res.game;
	}

	async resign(id: string): Promise<MiniGameSnapshot> {
		const res = await api.post<{ game: MiniGameSnapshot }>(`/api/v1/games/${id}/resign`, {});
		this.version += 1;
		this.current = res.game;
		return res.game;
	}

	reset(): void {
		this.current = null;
	}
}

export const gameStore = new GameStore();
