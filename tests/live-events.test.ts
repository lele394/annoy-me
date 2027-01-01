import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { USER_IDS } from '../src/lib/shared/constants.ts';
import { parseLiveEvent } from '../src/lib/shared/live-events.ts';
import * as live from '../src/lib/server/services/live-events.ts';
import { CHAT_TYPING_EVENT_NAME, readChatTypingEvent } from '../src/lib/client/live-events.ts';
import * as chat from '../src/lib/server/services/chat.ts';
import * as messages from '../src/lib/server/services/messages.ts';
import * as spicy from '../src/lib/server/services/spicy.ts';
import { authFor, makeClientId, seedPair } from './helpers.ts';

describe('live event payload', () => {
	it('strictly parses the content-free doorbell hints and drops anything else', () => {
		expect(parseLiveEvent({ v: 1, type: 'message', seq: 12 })).toEqual({
			v: 1,
			type: 'message',
			seq: 12
		});
		expect(parseLiveEvent({ v: 1, type: 'chat' })).toEqual({ v: 1, type: 'chat' });
		expect(parseLiveEvent({ v: 1, type: 'spicy', extra: 'ignored' })).toEqual({
			v: 1,
			type: 'spicy'
		});
		expect(parseLiveEvent({ v: 1, type: 'game' })).toEqual({ v: 1, type: 'game' });
		expect(parseLiveEvent({ v: 1, type: 'flight' })).toEqual({ v: 1, type: 'flight' });

		// Bad versions/types are rejected; a bad seq is simply dropped (never leaks other fields).
		expect(parseLiveEvent(null)).toBeNull();
		expect(parseLiveEvent('chat')).toBeNull();
		expect(parseLiveEvent({ v: 2, type: 'chat' })).toBeNull();
		expect(parseLiveEvent({ v: 1, type: 'typing' })).toBeNull();
		expect(parseLiveEvent({ v: 1 })).toBeNull();
		expect(parseLiveEvent({ v: 1, type: 'message', seq: '12' })).toEqual({ v: 1, type: 'message' });
		expect(parseLiveEvent({ v: 1, type: 'message', seq: 0 })).toEqual({ v: 1, type: 'message' });
		expect(parseLiveEvent({ v: 1, type: 'message', seq: 1.5 })).toEqual({
			v: 1,
			type: 'message'
		});
		expect(parseLiveEvent({ v: 1, type: 'chat', text: 'secret' })).toEqual({ v: 1, type: 'chat' });
	});
});

describe('live event pub/sub', () => {
	beforeEach(() => {
		live.clearLiveEvents();
	});

	it('notifies every other connected device of both people but never the source device', () => {
		const ownerA: unknown[] = [];
		const ownerB: unknown[] = [];
		const partnerA: unknown[] = [];
		const offOwnerA = live.subscribeLiveEvents(USER_IDS.owner, 'dev_owner_a', (e) => ownerA.push(e));
		const offOwnerB = live.subscribeLiveEvents(USER_IDS.owner, 'dev_owner_b', (e) => ownerB.push(e));
		const offPartnerA = live.subscribeLiveEvents(USER_IDS.partner, 'dev_partner_a', (e) =>
			partnerA.push(e)
		);

		const delivered = live.publishLiveEvent(
			{ v: 1, type: 'message', seq: 7 },
			{ sourceDeviceId: 'dev_owner_a' }
		);
		expect(delivered).toBe(2);
		expect(ownerA).toEqual([]);
		expect(ownerB).toEqual([{ v: 1, type: 'message', seq: 7 }]);
		expect(partnerA).toEqual([{ v: 1, type: 'message', seq: 7 }]);

		// Without a source device every listener receives the chat hint.
		expect(live.publishLiveEvent({ v: 1, type: 'chat' })).toBe(3);
		expect(ownerA).toEqual([{ v: 1, type: 'chat' }]);
		expect(partnerA).toHaveLength(2);

		// Invalid events are dropped, never delivered.
		expect(live.publishLiveEvent({ v: 2, type: 'chat' } as never)).toBe(0);

		offOwnerA();
		offOwnerA(); // idempotent
		offOwnerB();
		offPartnerA();
		expect(live.liveEventSubscriberCount()).toBe(0);
		expect(live.publishLiveEvent({ v: 1, type: 'spicy' })).toBe(0);
	});

	it('caps simultaneous streams per user and evicts the oldest stream first', () => {
		const evicted: number[] = [];
		const offs: Array<() => void> = [];
		for (let i = 0; i < live.MAX_LIVE_STREAMS_PER_USER; i += 1) {
			offs.push(
				live.subscribeLiveEvents(USER_IDS.owner, `dev_${i}`, () => {}, () => evicted.push(i))
			);
		}
		expect(evicted).toEqual([]);
		expect(live.liveEventSubscriberCount(USER_IDS.owner)).toBe(live.MAX_LIVE_STREAMS_PER_USER);

		const received: unknown[] = [];
		const offNew = live.subscribeLiveEvents(
			USER_IDS.owner,
			'dev_new',
			(event) => received.push(event),
			() => evicted.push(999)
		);
		// The oldest stream was evicted to make room; the newest is registered.
		expect(evicted).toEqual([0]);
		expect(live.liveEventSubscriberCount(USER_IDS.owner)).toBe(live.MAX_LIVE_STREAMS_PER_USER);
		expect(live.publishLiveEvent({ v: 1, type: 'message', seq: 1 })).toBe(
			live.MAX_LIVE_STREAMS_PER_USER
		);
		expect(received).toEqual([{ v: 1, type: 'message', seq: 1 }]);

		// Unsubscribing the already-evicted stream is harmless; the rest clean up normally.
		offs[0]!();
		expect(live.liveEventSubscriberCount(USER_IDS.owner)).toBe(live.MAX_LIVE_STREAMS_PER_USER);
		offNew();
		for (const off of offs.slice(1)) off();
		expect(live.liveEventSubscriberCount(USER_IDS.owner)).toBe(0);
	});

	it('isolates a throwing listener so healthy devices still get the hint', () => {
		const received: unknown[] = [];
		const offBroken = live.subscribeLiveEvents(USER_IDS.partner, 'dev_broken', () => {
			throw new Error('broken pipe');
		});
		const offHealthy = live.subscribeLiveEvents(USER_IDS.partner, 'dev_healthy', (e) =>
			received.push(e)
		);
		expect(live.publishLiveEvent({ v: 1, type: 'spicy' }, { sourceDeviceId: 'dev_other' })).toBe(1);
		expect(received).toEqual([{ v: 1, type: 'spicy' }]);
		offBroken();
		offHealthy();
		expect(live.liveEventSubscriberCount(USER_IDS.partner)).toBe(0);
	});
});

describe('chat typing carried on the same live stream', () => {
	it('reads only a plausible opaque typing ciphertext from the window event', () => {
		const event = (detail: unknown) => ({ detail }) as unknown as Event;
		const cipher = 'A'.repeat(60);
		expect(readChatTypingEvent(event(cipher))).toBe(cipher);
		expect(readChatTypingEvent(event('too-short'))).toBeNull();
		expect(readChatTypingEvent(event('A'.repeat(4097)))).toBeNull();
		expect(readChatTypingEvent(event(123))).toBeNull();
		expect(readChatTypingEvent(event(null))).toBeNull();
		expect(readChatTypingEvent(event(undefined))).toBeNull();
		expect(CHAT_TYPING_EVENT_NAME).toBe('am:chat-typing');
	});
});

describe('live events are published when content is committed', () => {
	beforeEach(() => {
		live.clearLiveEvents();
		seedPair('Alex', 'Sam');
	});

	it('publishes message, chat and spicy hints to the other devices only', async () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const ownerOtherDevice: unknown[] = [];
		const partnerInbox: unknown[] = [];
		const offOwnerOther = live.subscribeLiveEvents(USER_IDS.owner, 'dev_owner_other', (e) =>
			ownerOtherDevice.push(e)
		);
		const offPartner = live.subscribeLiveEvents(USER_IDS.partner, partner.device.id, (e) =>
			partnerInbox.push(e)
		);
		// The sending device itself is connected too: it must not get an echo.
		const ownerSelf: unknown[] = [];
		const offOwnerSelf = live.subscribeLiveEvents(USER_IDS.owner, owner.device.id, (e) =>
			ownerSelf.push(e)
		);

		// Send message (Home/History)
		const message = messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'notify',
			body: 'live hello'
		}).message;
		expect(partnerInbox).toContainEqual({ v: 1, type: 'message', seq: message.seq });
		expect(ownerOtherDevice).toContainEqual({ v: 1, type: 'message', seq: message.seq });
		expect(ownerSelf).toEqual([]);

		// Chat envelope (encrypted relay)
		const preview = crypto.randomBytes(140).toString('base64');
		await chat.createChatEnvelope(owner, {
			id: `env_${crypto.randomUUID()}`,
			ciphertext: crypto.randomBytes(96),
			preview
		});
		expect(partnerInbox).toContainEqual({ v: 1, type: 'chat' });
		expect(ownerOtherDevice).toContainEqual({ v: 1, type: 'chat' });
		expect(ownerSelf).toEqual([]);

		// Spicy note (content-free Spicy hint)
		spicy.createSpicyNote(owner, crypto.randomBytes(64).toString('base64'));
		expect(partnerInbox).toContainEqual({ v: 1, type: 'spicy' });
		expect(ownerOtherDevice).toContainEqual({ v: 1, type: 'spicy' });
		expect(ownerSelf).toEqual([]);

		// Hints never carry content, ids or names.
		for (const event of [...partnerInbox, ...ownerOtherDevice]) {
			expect(Object.keys(event as object).sort()).toEqual(
				(event as { seq?: number }).seq === undefined ? ['type', 'v'] : ['seq', 'type', 'v']
			);
		}

		offOwnerOther();
		offPartner();
		offOwnerSelf();
	});
});
