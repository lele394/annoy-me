// Sends a mini-game challenge / switch-vote / move notice into Chat, similar to "Answer in chat":
// a normal E2E-encrypted message queued through the durable outbox with an optional `game` link
// card. The card carries ONLY the action, game titles and (for moves) the public last-move
// description — never board cells, fleets, hidden state or snapshots — so each person sees only
// their own server-redacted board when they open the game from Chat. Best effort: if Chat is not
// set up or locked on this device, the game action still succeeds (the push notification still goes
// out).
import {
	buildChatGameLink,
	type ChatGameLinkAction,
	type ChatLocalMessage
} from '#lib/shared/chat.ts';
import type { GameId, GameLastMoveKind } from '#lib/shared/games/types.ts';
import type { Role } from '#lib/shared/types.ts';
import { queueChatMessage } from './chat-outbox.ts';
import { chatLatestMessages } from './idb.ts';
import { spicy } from './spicy.svelte.ts';

export interface GameChatNoticeInput {
	sender: Role;
	action: ChatGameLinkAction;
	gameType: GameId;
	targetGameType?: GameId;
	moveKind?: GameLastMoveKind;
	moveSummary?: string;
	moveRole?: Role;
}

/**
 * Serialize notices so rapid back-to-back moves (e.g. a multi-jump) read the previous notice's
 * `createdAt` and keep their Chat order instead of racing.
 */
let noticeChain: Promise<unknown> = Promise.resolve();

async function enqueueGameChatNotice(input: GameChatNoticeInput): Promise<boolean> {
	try {
		if (!spicy.chatReady) await spicy.loadMeta(false).catch(() => {});
		if (!spicy.chatReady) return false;
		const built = buildChatGameLink({
			action: input.action,
			gameType: input.gameType,
			...(input.targetGameType ? { targetGameType: input.targetGameType } : {}),
			...(input.moveKind ? { moveKind: input.moveKind } : {}),
			...(input.moveSummary ? { moveSummary: input.moveSummary } : {}),
			...(input.moveRole ? { moveRole: input.moveRole } : {})
		});
		if (!built) return false;
		// Keep the notice after the newest local Chat message even if the device clock is behind.
		const latest = await chatLatestMessages(1);
		const lastCreatedAt =
			latest.messages.length > 0 ? latest.messages[latest.messages.length - 1].createdAt : 0;
		const createdAt = Math.max(Date.now(), lastCreatedAt + 1);
		const message: ChatLocalMessage = {
			id: crypto.randomUUID(),
			createdAt,
			sender: input.sender,
			text: built.text,
			media: null,
			reactions: { owner: null, partner: null },
			game: built.game
		};
		await queueChatMessage(message);
		return true;
	} catch {
		// Never let a Chat link failure block starting a game, voting or playing.
		return false;
	}
}

/** Queue an encrypted Chat message with a game link card; returns true when it was queued. */
export function queueGameChatNotice(input: GameChatNoticeInput): Promise<boolean> {
	const run = noticeChain.then(() => enqueueGameChatNotice(input));
	noticeChain = run.catch(() => false);
	return run.catch(() => false);
}
