import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
	applyChatMutation,
	buildChatGameLink,
	parseChatGameLink,
	parseChatPayload,
	type ChatLocalMessage
} from '../src/lib/shared/chat.ts';

describe('Chat game link cards', () => {
	it('builds challenge and vote cards with titles only (no board state) and readable fallback text', () => {
		expect(buildChatGameLink({ action: 'challenge', gameType: 'battleship' })).toEqual({
			game: { action: 'challenge', gameType: 'battleship', gameTitle: 'Battleship' },
			text: '🎮 Game on: Battleship'
		});
		expect(
			buildChatGameLink({ action: 'vote', gameType: 'tic-tac-toe', targetGameType: 'power-4' })
		).toEqual({
			game: {
				action: 'vote',
				gameType: 'tic-tac-toe',
				gameTitle: 'Tic-Tac-Toe',
				targetGameType: 'power-4',
				targetTitle: 'Power 4'
			},
			text: '🎮 Switch game: Tic-Tac-Toe → Power 4'
		});
		expect(
			buildChatGameLink({ action: 'vote', gameType: 'checkers', targetGameType: 'checkers' })
		).toEqual({
			game: {
				action: 'vote',
				gameType: 'checkers',
				gameTitle: 'Checkers',
				targetGameType: 'checkers',
				targetTitle: 'Checkers'
			},
			text: '🎮 New game: Checkers'
		});
		expect(buildChatGameLink({ action: 'vote', gameType: 'tic-tac-toe' })).toBeNull();
		expect(buildChatGameLink({ action: 'challenge', gameType: 'chess' as never })).toBeNull();
		expect(
			buildChatGameLink({ action: 'vote', gameType: 'tic-tac-toe', targetGameType: 'chess' as never })
		).toBeNull();
		// The card is metadata only — no board / fleets / cells / state / game id.
		const built = buildChatGameLink({ action: 'challenge', gameType: 'battleship' })!;
		expect(Object.keys(built.game).sort()).toEqual(['action', 'gameTitle', 'gameType']);
	});

	it('round-trips game link cards through the encrypted message payload parser', () => {
		const link = buildChatGameLink({
			action: 'vote',
			gameType: 'tic-tac-toe',
			targetGameType: 'power-4'
		})!;
		const id = crypto.randomUUID();
		const createdAt = 1_800_000_000_000;
		const parsed = parseChatPayload({
			v: 1,
			type: 'message',
			id,
			createdAt,
			text: link.text,
			media: null,
			game: link.game
		});
		expect(parsed).toEqual({
			v: 1,
			type: 'message',
			id,
			createdAt,
			text: link.text,
			media: null,
			game: link.game
		});

		// A card-only message (empty text) is valid when a game link is present, but not otherwise.
		const cardOnly = parseChatPayload({
			v: 1,
			type: 'message',
			id: crypto.randomUUID(),
			createdAt,
			text: '',
			media: null,
			game: link.game
		});
		expect(cardOnly && cardOnly.type === 'message' ? cardOnly.game : null).toEqual(link.game);
		expect(
			parseChatPayload({
				v: 1,
				type: 'message',
				id: crypto.randomUUID(),
				createdAt,
				text: '',
				media: null
			})
		).toBeNull();

		// Normal messages without a game link keep parsing exactly as before.
		const plain = parseChatPayload({
			v: 1,
			type: 'message',
			id: crypto.randomUUID(),
			createdAt,
			text: 'hello',
			media: null
		});
		expect(plain).toMatchObject({ type: 'message', text: 'hello', media: null });
		expect(plain && plain.type === 'message' ? plain.game : 'missing').toBeUndefined();

		// Unknown extra fields inside the card are dropped by the strict parser.
		const stripped = parseChatGameLink({
			...link.game,
			board: ['secret'],
			fleets: [{ cells: [[0, 0]] }],
			cells: ['0,0']
		});
		expect(stripped).toEqual(link.game);
	});

	it('rejects malformed or unsafe game link cards and strips nothing into a valid card', () => {
		const id = crypto.randomUUID();
		const createdAt = 1_800_000_000_000;
		const base = { v: 1, type: 'message', id, createdAt, text: '🎮 Game on: Tic-Tac-Toe', media: null };
		const challenge = { action: 'challenge', gameType: 'tic-tac-toe', gameTitle: 'Tic-Tac-Toe' };
		const vote = {
			action: 'vote',
			gameType: 'tic-tac-toe',
			gameTitle: 'Tic-Tac-Toe',
			targetGameType: 'power-4',
			targetTitle: 'Power 4'
		};

		expect(parseChatGameLink(null)).toBeNull();
		expect(parseChatGameLink('challenge')).toBeNull();
		expect(parseChatGameLink({ ...challenge, action: 'hack' })).toBeNull();
		expect(parseChatGameLink({ ...challenge, gameType: 'chess' })).toBeNull();
		expect(parseChatGameLink({ ...challenge, gameTitle: '' })).toBeNull();
		expect(parseChatGameLink({ ...challenge, gameTitle: 'x'.repeat(81) })).toBeNull();
		expect(parseChatGameLink({ ...challenge, targetGameType: 'power-4' })).toBeNull();
		expect(parseChatGameLink({ ...vote, targetGameType: undefined })).toBeNull();
		expect(parseChatGameLink({ ...vote, targetTitle: undefined })).toBeNull();
		expect(parseChatGameLink({ ...vote, targetGameType: 'chess' })).toBeNull();
		expect(parseChatGameLink({ ...vote, targetTitle: 'y'.repeat(81) })).toBeNull();

		expect(parseChatPayload({ ...base, game: { ...challenge, action: 'hack' } })).toBeNull();
		expect(parseChatPayload({ ...base, game: { ...vote, targetTitle: '' } })).toBeNull();
	});

	it('clears a game link when the message is deleted (tombstone) and keeps it across edits', () => {
		const link = buildChatGameLink({ action: 'challenge', gameType: 'battleship' })!;
		const message: ChatLocalMessage = {
			id: crypto.randomUUID(),
			createdAt: 1_800_000_000_000,
			sender: 'owner',
			text: link.text,
			media: null,
			reactions: { owner: null, partner: null },
			game: link.game
		};
		const edited = applyChatMutation(
			message,
			{ v: 1, type: 'edit', targetId: message.id, text: 'Let’s play Battleship!', createdAt: message.createdAt + 1 },
			'edit-1'
		);
		expect(edited.changed).toBe(true);
		expect(edited.message.text).toBe('Let’s play Battleship!');
		expect(edited.message.game).toEqual(link.game);

		const deleted = applyChatMutation(
			edited.message,
			{ v: 1, type: 'delete', targetId: message.id, createdAt: message.createdAt + 2 },
			'delete-1'
		);
		expect(deleted.changed).toBe(true);
		expect(deleted.message.deletedAt).toBe(message.createdAt + 2);
		expect(deleted.message.text).toBe('');
		expect(deleted.message.game).toBeNull();
	});
});
