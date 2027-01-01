import { beforeEach, describe, expect, it } from 'vitest';
import {
	answerConfirm,
	confirmAction,
	currentConfirm,
	resetConfirm,
	subscribeConfirm
} from '../src/lib/client/confirm.ts';

beforeEach(() => {
	resetConfirm();
});

describe('in-app confirm dialog (confirm.ts)', () => {
	it('shows one request at a time and resolves true only for the matching confirm answer', async () => {
		const promise = confirmAction({
			title: 'Delete note?',
			message: 'This cannot be undone.',
			confirmLabel: 'Delete',
			tone: 'danger'
		});
		const pending = currentConfirm();
		expect(pending).toMatchObject({
			title: 'Delete note?',
			message: 'This cannot be undone.',
			confirmLabel: 'Delete',
			tone: 'danger'
		});

		// An answer for a stale/unknown id is ignored and leaves the request open.
		answerConfirm((pending?.id ?? 0) + 999, true);
		expect(currentConfirm()).not.toBeNull();

		answerConfirm(pending!.id, true);
		await expect(promise).resolves.toBe(true);
		expect(currentConfirm()).toBeNull();
		// Answering twice is a harmless no-op (the promise settled only once).
		answerConfirm(pending!.id, false);
	});

	it('resolves false when cancelled', async () => {
		const promise = confirmAction({ message: 'Remove this?' });
		answerConfirm(currentConfirm()!.id, false);
		await expect(promise).resolves.toBe(false);
		expect(currentConfirm()).toBeNull();
	});

	it('a newer request cancels the previous one (resolved false) and replaces it', async () => {
		const first = confirmAction({ message: 'First?' });
		const firstId = currentConfirm()!.id;
		const second = confirmAction({ message: 'Second?' });
		const secondId = currentConfirm()!.id;

		await expect(first).resolves.toBe(false);
		expect(secondId).not.toBe(firstId);
		expect(currentConfirm()?.message).toBe('Second?');

		// The stale answer for the replaced request must not close the new one.
		answerConfirm(firstId, true);
		expect(currentConfirm()?.message).toBe('Second?');
		answerConfirm(secondId, true);
		await expect(second).resolves.toBe(true);
	});

	it('notifies subscribers immediately and on every change, and stops after unsubscribe', async () => {
		const seen: Array<string | null> = [];
		const unsubscribe = subscribeConfirm((request) => seen.push(request?.message ?? null));
		expect(seen).toEqual([null]);

		const promise = confirmAction({ message: 'Proceed?' });
		expect(seen).toEqual([null, 'Proceed?']);
		answerConfirm(currentConfirm()!.id, true);
		await promise;
		expect(seen).toEqual([null, 'Proceed?', null]);

		unsubscribe();
		const second = confirmAction({ message: 'Ignored by unsubscribed listener?' });
		expect(seen).toEqual([null, 'Proceed?', null]);
		resetConfirm();
		await expect(second).resolves.toBe(false);
	});

	it('resetConfirm cancels any pending request', async () => {
		const promise = confirmAction({ message: 'Left open?' });
		resetConfirm();
		await expect(promise).resolves.toBe(false);
		expect(currentConfirm()).toBeNull();
		resetConfirm(); // idempotent
	});
});
