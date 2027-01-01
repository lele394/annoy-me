import { describe, expect, it } from 'vitest';
import {
	SPICY_PUSH_BODY,
	buildChatHint,
	buildGameChallengeHint,
	buildGameVoteHint,
	buildLocationRequestHint,
	buildMessageHint,
	buildSpicyHint,
	testHint
} from '../src/lib/server/services/push.ts';
import { CHAT_NOTIFY_TAG } from '../src/lib/shared/chat.ts';

describe('buildMessageHint', () => {
	it('uses the message text for a notify message with preview on', () => {
		const hint = buildMessageHint(
			{ seq: 42, kind: 'notify', body: 'thinking of you', preview: true },
			'Sam'
		);
		expect(hint).toEqual({
			v: 1,
			type: 'message',
			seq: 42,
			kind: 'notify',
			title: 'Sam',
			body: 'thinking of you',
			tag: 'msg-42',
			url: '/?m=42'
		});
	});

	it('falls back to generic copy when preview is off', () => {
		const hint = buildMessageHint(
			{ seq: 7, kind: 'notify', body: 'secret', preview: false },
			'Sam'
		);
		expect(hint.body).toBe('Sent you something 🙃');
		expect(hint.title).toBe('Sam');
		expect(hint.tag).toBe('msg-7');
	});

	it('uses generic copy when body is missing even if preview is on', () => {
		expect(
			buildMessageHint({ seq: 1, kind: 'notify', body: null, preview: true }, 'Sam').body
		).toBe('Sent you something 🙃');
	});

	it('handles pictures with and without captions', () => {
		expect(
			buildMessageHint({ seq: 2, kind: 'picture', body: 'a dog!', preview: true }, 'Sam').body
		).toBe('a dog!');
		expect(
			buildMessageHint({ seq: 2, kind: 'picture', body: null, preview: true }, 'Sam').body
		).toBe('📷 Sent you a picture');
		expect(
			buildMessageHint({ seq: 2, kind: 'picture', body: 'a dog!', preview: false }, 'Sam').body
		).toBe('📷 Sent you a picture');
	});

	it('handles video picture messages like photos (caption when previewed, video fallback otherwise)', () => {
		expect(
			buildMessageHint(
				{ seq: 5, kind: 'picture', body: 'a little clip', preview: true, mediaMime: 'video/mp4' },
				'Sam'
			).body
		).toBe('a little clip');
		expect(
			buildMessageHint(
				{ seq: 5, kind: 'picture', body: null, preview: true, mediaMime: 'video/mp4' },
				'Sam'
			)
		).toEqual({
			v: 1,
			type: 'message',
			seq: 5,
			kind: 'picture',
			title: 'Sam',
			body: '🎥 Sent you a video',
			tag: 'msg-5',
			url: '/?m=5'
		});
		expect(
			buildMessageHint(
				{ seq: 5, kind: 'picture', body: 'a little clip', preview: false, mediaMime: 'video/webm' },
				'Sam'
			).body
		).toBe('🎥 Sent you a video');
	});

	it('handles drawings', () => {
		expect(
			buildMessageHint({ seq: 3, kind: 'drawing', body: null, preview: true }, 'Sam').body
		).toBe('✏️ Sent you a drawing');
		expect(
			buildMessageHint({ seq: 3, kind: 'drawing', body: 'my masterpiece', preview: true }, 'Sam')
				.body
		).toBe('my masterpiece');
	});

	it('handles voice messages', () => {
		expect(
			buildMessageHint({ seq: 4, kind: 'voice', body: null, preview: true }, 'Sam').body
		).toBe('🎤 Sent you a voice message');
		expect(
			buildMessageHint({ seq: 4, kind: 'voice', body: null, preview: false }, 'Sam')
		).toMatchObject({ kind: 'voice', title: 'Sam', tag: 'msg-4', url: '/?m=4' });
	});

	it('clips long text to at most 180 characters', () => {
		const long = 'a'.repeat(500);
		const hint = buildMessageHint({ seq: 9, kind: 'notify', body: long, preview: true }, 'Sam');
		expect(hint.body!.length).toBeLessThanOrEqual(180);
		expect(hint.body!.endsWith('…')).toBe(true);
	});

	it('builds the test hint', () => {
		expect(testHint()).toEqual({ v: 1, type: 'test' });
	});
});

describe('buildSpicyHint', () => {
	it('is a content-free "Something spicy happened 🔥" doorbell that opens Spicy', () => {
		expect(SPICY_PUSH_BODY).toBe('Something spicy happened 🔥');
		expect(buildSpicyHint('Sam')).toEqual({
			v: 1,
			type: 'spicy',
			title: 'Sam',
			body: 'Something spicy happened 🔥',
			tag: 'spicy',
			url: '/spicy'
		});
		expect(buildSpicyHint('').title).toBe('Spicy');
	});
});

describe('buildChatHint', () => {
	it('reuses the shared chat tag and opens /chat with the encrypted preview(s)', () => {
		const first = 'cHJldmlldy0x';
		const second = 'cHJldmlldy0y';
		const hint = buildChatHint('Sam', [first, second]);
		expect(hint).toEqual({
			v: 1,
			type: 'chat',
			title: 'Sam',
			previews: [first, second],
			tag: CHAT_NOTIFY_TAG,
			url: '/chat'
		});
		expect(CHAT_NOTIFY_TAG).toBe('chat');
		// Copy the array so callers cannot mutate the hint afterwards.
		hint.previews!.push('later');
		expect(buildChatHint('Sam', [first]).previews).toEqual([first]);
	});

	it('falls back to a generic title and only carries the opaque preview strings', () => {
		const preview = 'ZW5jcnlwdGVk';
		const hint = buildChatHint('', [preview]);
		expect(hint.title).toBe('Chat');
		expect(Object.keys(hint).sort()).toEqual(['previews', 'tag', 'title', 'type', 'url', 'v']);
		expect(hint.body).toBeUndefined();
		expect(hint.previews).toEqual([preview]);
	});
});

describe('game push hints', () => {
	it('builds the challenge and switch-vote notifications with the requested wording', () => {
		expect(buildGameChallengeHint('Alex', 'Tic-Tac-Toe')).toEqual({
			v: 1,
			type: 'game',
			title: 'Alex',
			body: 'Alex has challenged you to a game of Tic-Tac-Toe',
			tag: 'game-challenge',
			url: '/'
		});
		expect(buildGameVoteHint('Alex', 'Power 4')).toEqual({
			v: 1,
			type: 'game',
			title: 'Alex',
			body: 'Alex has offered to switch game to Power 4',
			tag: 'game-vote',
			url: '/'
		});
		// Empty/blank sender names fall back to neutral copy instead of an empty title.
		expect(buildGameChallengeHint('  ', 'Checkers')).toMatchObject({
			title: 'Annoy Me',
			body: 'Someone has challenged you to a game of Checkers'
		});
		expect(buildGameVoteHint('', 'Battleship')).toMatchObject({
			title: 'Annoy Me',
			body: 'Someone has offered to switch game to Battleship'
		});
	});
});

describe('buildLocationRequestHint', () => {
	it('says who asked for a location update', () => {
		expect(buildLocationRequestHint('Alex')).toEqual({
			v: 1,
			type: 'location_request',
			title: 'Location request',
			body: 'Alex has requested a location update',
			tag: 'location-request',
			url: '/'
		});
	});

	it('refuses to send when push is not configured', async () => {
		const { sendLocationRequest } = await import('../src/lib/server/services/push.ts');
		await expect(
			sendLocationRequest({
				user: { id: 'usr_owner', role: 'owner', displayName: 'Alex' },
				device: { id: 'dev_x', name: 'X', platform: 'other' },
				sessionId: 's',
				token: 't'
			})
		).rejects.toMatchObject({ status: 400, code: 'push_disabled' });
	});
});
