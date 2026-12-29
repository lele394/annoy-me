import { beforeEach, describe, expect, it } from 'vitest';
import { LIMITS, USER_IDS } from '../src/lib/shared/constants.ts';
import { buildChatTypingPayload, parseChatTypingPayload } from '../src/lib/shared/chat.ts';
import { ChatTypingSendSchema } from '../src/lib/shared/schemas.ts';
import * as chatTyping from '../src/lib/server/services/chat-typing.ts';

describe('chat typing payload', () => {
	it('builds and strictly parses the ephemeral encrypted typing payload', () => {
		expect(buildChatTypingPayload(1_700_000_000_000)).toEqual({
			v: 1,
			type: 'typing',
			createdAt: 1_700_000_000_000
		});
		expect(parseChatTypingPayload({ v: 1, type: 'typing', createdAt: 1234, extra: 'ignored' })).toEqual({
			v: 1,
			type: 'typing',
			createdAt: 1234
		});
		expect(parseChatTypingPayload(null)).toBeNull();
		expect(parseChatTypingPayload({ v: 2, type: 'typing', createdAt: 1 })).toBeNull();
		expect(parseChatTypingPayload({ v: 1, type: 'message', createdAt: 1 })).toBeNull();
		expect(parseChatTypingPayload({ v: 1, type: 'typing' })).toBeNull();
		expect(parseChatTypingPayload({ v: 1, type: 'typing', createdAt: 0 })).toBeNull();
		expect(parseChatTypingPayload({ v: 1, type: 'typing', createdAt: 'now' })).toBeNull();
	});

	it('validates the typing POST ciphertext size/base64 schema', () => {
		const ciphertext = Buffer.alloc(96, 9).toString('base64');
		expect(ChatTypingSendSchema.safeParse({ ciphertext }).success).toBe(true);
		expect(ChatTypingSendSchema.safeParse({ ciphertext: '' }).success).toBe(false);
		expect(ChatTypingSendSchema.safeParse({ ciphertext: 'short' }).success).toBe(false);
		expect(ChatTypingSendSchema.safeParse({ ciphertext: 'not base64 at all!!!!'.repeat(4) }).success).toBe(false);
		expect(
			ChatTypingSendSchema.safeParse({
				ciphertext: Buffer.alloc(LIMITS.chatTypingMaxCipherBytes + 1, 1).toString('base64')
			}).success
		).toBe(false);
		expect(ChatTypingSendSchema.safeParse({}).success).toBe(false);
	});
});

describe('chat typing relay service', () => {
	beforeEach(() => {
		chatTyping.clearChatTyping();
	});

	it("forwards only to the other person's subscribers and replays fresh entries only within the TTL", () => {
		const ownerInbox: Array<{ version: number; ciphertext: string }> = [];
		const partnerInbox: Array<{ version: number; ciphertext: string }> = [];
		const unsubOwner = chatTyping.subscribeChatTyping(USER_IDS.owner, (event) => ownerInbox.push(event));
		const unsubPartner = chatTyping.subscribeChatTyping(USER_IDS.partner, (event) => partnerInbox.push(event));

		// Partner types → owner's live devices receive it; partner's own devices never get an echo.
		const first = chatTyping.publishChatTyping(USER_IDS.partner, 'cipher-a', 10_000);
		expect(first).toEqual({ version: 1, delivered: 1 });
		expect(ownerInbox).toEqual([{ version: 1, ciphertext: 'cipher-a', receivedAt: 10_000 }]);
		expect(partnerInbox).toEqual([]);
		expect(chatTyping.chatTypingSubscriberCount()).toBe(2);
		expect(chatTyping.chatTypingSubscriberCount(USER_IDS.owner)).toBe(1);
		expect(chatTyping.getCurrentChatTyping(USER_IDS.owner, 10_400)).toMatchObject({
			version: 1,
			ciphertext: 'cipher-a'
		});
		expect(chatTyping.getCurrentChatTyping(USER_IDS.partner, 10_400)).toBeNull();

		// Reconnect replay stays valid through the short server TTL, then expires.
		expect(chatTyping.getCurrentChatTyping(USER_IDS.owner, 10_000 + LIMITS.chatTypingTtlMs)).not.toBeNull();
		expect(chatTyping.getCurrentChatTyping(USER_IDS.owner, 10_000 + LIMITS.chatTypingTtlMs + 1)).toBeNull();

		// Owner types → partner's devices only; versions increase monotonically.
		const second = chatTyping.publishChatTyping(USER_IDS.owner, 'cipher-b', 20_000);
		expect(second).toEqual({ version: 2, delivered: 1 });
		expect(partnerInbox).toEqual([{ version: 2, ciphertext: 'cipher-b', receivedAt: 20_000 }]);
		expect(ownerInbox).toHaveLength(1);
		expect(chatTyping.getCurrentChatTyping(USER_IDS.partner, 20_100)).toMatchObject({
			version: 2,
			ciphertext: 'cipher-b'
		});

		unsubOwner();
		unsubPartner();
		expect(chatTyping.chatTypingSubscriberCount()).toBe(0);
		const third = chatTyping.publishChatTyping(USER_IDS.partner, 'cipher-c', 30_000);
		expect(third).toEqual({ version: 3, delivered: 0 });
		expect(ownerInbox).toHaveLength(1);
		expect(partnerInbox).toHaveLength(1);
	});

	it('isolates a throwing subscriber, keeps unsubscribe idempotent and validates the pair accounts', () => {
		const received: Array<{ version: number; ciphertext: string }> = [];
		const unsubBroken = chatTyping.subscribeChatTyping(USER_IDS.owner, () => {
			throw new Error('broken pipe');
		});
		const unsubHealthy = chatTyping.subscribeChatTyping(USER_IDS.owner, (event) => received.push(event));
		expect(chatTyping.publishChatTyping(USER_IDS.partner, 'cipher', 1_000)).toEqual({
			version: 1,
			delivered: 1
		});
		expect(received).toHaveLength(1);

		unsubBroken();
		unsubBroken(); // idempotent
		unsubHealthy();
		unsubHealthy();
		expect(chatTyping.chatTypingSubscriberCount()).toBe(0);
		expect(chatTyping.publishChatTyping(USER_IDS.partner, 'cipher-2', 2_000).delivered).toBe(0);

		expect(chatTyping.chatPartnerId(USER_IDS.owner)).toBe(USER_IDS.partner);
		expect(chatTyping.chatPartnerId(USER_IDS.partner)).toBe(USER_IDS.owner);
		expect(chatTyping.chatPartnerId('usr_someone_else')).toBeNull();
		expect(() => chatTyping.publishChatTyping('usr_someone_else', 'x', 3_000)).toThrow();
	});

	it('replaces the latest entry on every burst signal, keeping the newest version/ciphertext', () => {
		chatTyping.publishChatTyping(USER_IDS.partner, 'old-cipher', 5_000);
		chatTyping.publishChatTyping(USER_IDS.partner, 'new-cipher', 5_450);
		expect(chatTyping.getCurrentChatTyping(USER_IDS.owner, 5_500)).toMatchObject({
			version: 2,
			ciphertext: 'new-cipher'
		});
		// The latest update time is what the TTL is measured from.
		expect(chatTyping.getCurrentChatTyping(USER_IDS.owner, 5_450 + LIMITS.chatTypingTtlMs)).not.toBeNull();
		expect(chatTyping.getCurrentChatTyping(USER_IDS.owner, 5_450 + LIMITS.chatTypingTtlMs + 1)).toBeNull();
	});
});
