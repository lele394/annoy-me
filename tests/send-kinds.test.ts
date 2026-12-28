import { describe, expect, it } from 'vitest';
import {
	SEND_KINDS,
	availableSendKinds,
	sendKindAtPath,
	sendKindAvailable
} from '../src/lib/client/send-kinds.ts';

describe('send kinds (Send hub cards and per-kind pages)', () => {
	it('lists every kind in card order with its own real page URL', () => {
		expect(SEND_KINDS.map((kind) => kind.id)).toEqual([
			'notify',
			'picture',
			'drawing',
			'voice',
			'silent'
		]);
		expect(SEND_KINDS.map((kind) => kind.href)).toEqual([
			'/send/notify',
			'/send/picture',
			'/send/draw',
			'/send/voice',
			'/send/quiet'
		]);
		expect(new Set(SEND_KINDS.map((kind) => kind.href)).size).toBe(SEND_KINDS.length);
	});

	it('gates Draw behind drawingEnabled and Quiet behind silentEnabled', () => {
		expect(availableSendKinds({ drawingEnabled: true, silentEnabled: false }).map((kind) => kind.id)).toEqual([
			'notify',
			'picture',
			'drawing',
			'voice'
		]);
		expect(availableSendKinds({ drawingEnabled: false, silentEnabled: true }).map((kind) => kind.id)).toEqual([
			'notify',
			'picture',
			'voice',
			'silent'
		]);
		expect(sendKindAvailable('notify', { drawingEnabled: false, silentEnabled: false })).toBe(true);
		expect(sendKindAvailable('drawing', { drawingEnabled: false, silentEnabled: false })).toBe(false);
		expect(sendKindAvailable('silent', { drawingEnabled: true, silentEnabled: false })).toBe(false);
	});

	it('resolves the active kind from a pathname', () => {
		expect(sendKindAtPath('/send/draw')?.id).toBe('drawing');
		expect(sendKindAtPath('/send/draw/')?.id).toBe('drawing');
		expect(sendKindAtPath('/send/quiet')?.id).toBe('silent');
		expect(sendKindAtPath('/send/voice')?.id).toBe('voice');
		expect(sendKindAtPath('/send')).toBeUndefined();
		expect(sendKindAtPath('/send/nope')).toBeUndefined();
	});
});
