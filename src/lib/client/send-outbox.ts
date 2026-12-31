// Send's outbox handler + queue helpers. Notify, Picture, Draw and Voice items are prepared on the
// device first (text, compressed/prepared image or video + poster, exported drawing PNG, recorded
// voice clip, location) and stored as one durable outbox record. While offline they stay queued;
// the Send tab renders them with status + cancel. When online the handler uploads the stored bytes
// (unless a retry already has a mediaId) and posts the message with the same clientId as the
// outbox id, so retries are idempotent and never duplicate a message.

import { api, ApiError, errorMessage } from './api.ts';
import { serverUploadLimit } from './upload-guard.svelte.ts';
import { formatLimitBytes, multipartRequestBytes } from '#lib/shared/upload-limits.ts';
import { outbox, type OutboxOutcome } from './outbox.svelte.ts';
import { session } from './session.svelte.ts';
import {
	duplicateUploaderNames,
	duplicateUploaderSentence,
	parseDuplicateDetails
} from '#lib/shared/duplicates.ts';
import { isQueueableSendStatus } from '#lib/shared/offline.ts';
import type { PhotoLocation } from '#lib/shared/types.ts';
import type { OutboxRecord } from './idb.ts';

export type SendQueueKind = 'notify' | 'silent' | 'picture' | 'drawing' | 'voice';
export const SEND_QUEUE_KINDS: readonly SendQueueKind[] = [
	'notify',
	'silent',
	'picture',
	'drawing',
	'voice'
];

/**
 * Everything needed to send one prepared Send item later. Blobs are structured-cloned into
 * IndexedDB; after a media upload succeeds a retry stores `mediaId` and no longer needs the bytes.
 */
export interface SendQueuePayload {
	kind: SendQueueKind;
	/** Display title, e.g. "Photo", "Video", "Drawing", "Voice message", "Notify". */
	title: string;
	/** Short one-line preview of the content (caption/body or a fallback label). */
	summary: string;
	/** Extra detail line (e.g. "1440×1080 · 414 KB", "0:12", "Doodle"). */
	detail?: string;
	body?: string;
	preview?: boolean;
	location?: PhotoLocation | null;
	// Media items (picture/drawing/voice): prepared upload bytes + form metadata.
	isVideo?: boolean;
	file?: Blob;
	fileName?: string;
	fileType?: string;
	poster?: Blob | null;
	posterName?: string;
	durationMs?: number;
	sizeBytes?: number;
	preset?: 'compact' | null;
	/** Set after the media upload succeeded (persisted on retry so the bytes aren't uploaded twice). */
	mediaId?: string;
}

export interface SendQueueDisplay {
	kind: SendQueueKind;
	title: string;
	summary: string;
	detail: string;
}

export function isSendQueueKind(kind: string): kind is SendQueueKind {
	return (SEND_QUEUE_KINDS as readonly string[]).includes(kind);
}

/** True for failures worth retrying later (offline/transport, throttle, server temporarily down). */
export function isQueueableSendError(err: unknown): boolean {
	return err instanceof ApiError && isQueueableSendStatus(err.status);
}

function toRecordPayload(payload: SendQueuePayload): Record<string, unknown> {
	return payload as unknown as Record<string, unknown>;
}

/** Put one prepared Send item into the durable outbox (replaces an existing record with that id). */
export async function queueSend(
	id: string,
	payload: SendQueuePayload,
	options: { flush?: boolean } = {}
): Promise<void> {
	await outbox.enqueue(
		{ id, kind: payload.kind, createdAt: Date.now(), payload: toRecordPayload(payload) },
		{ flush: options.flush }
	);
}

const DEFAULT_TITLES: Record<SendQueueKind, string> = {
	notify: 'Notify',
	silent: 'Quiet note',
	picture: 'Photo',
	drawing: 'Drawing',
	voice: 'Voice message'
};

/** Display data for the Send tab queue list (null for non-Send outbox items such as Chat). */
export function describeSendQueueItem(item: Pick<OutboxRecord, 'kind' | 'payload'>): SendQueueDisplay | null {
	if (!isSendQueueKind(item.kind)) return null;
	const raw = (item.payload ?? {}) as Partial<SendQueuePayload>;
	const title =
		typeof raw.title === 'string' && raw.title.trim()
			? raw.title
			: raw.kind === 'picture' && raw.isVideo
				? 'Video'
				: DEFAULT_TITLES[item.kind];
	const body = typeof raw.body === 'string' ? raw.body.trim() : '';
	const summary =
		typeof raw.summary === 'string' && raw.summary.trim()
			? raw.summary
			: body || title;
	return {
		kind: item.kind,
		title,
		summary,
		detail: typeof raw.detail === 'string' ? raw.detail : ''
	};
}

async function uploadPreparedMedia(
	kind: SendQueueKind,
	payload: SendQueuePayload,
	onProgress?: (percent: number) => void
): Promise<string> {
	const file = payload.file;
	if (!(file instanceof Blob)) {
		throw new SendQueueInputError(
			'The prepared file is missing on this device. Cancel this queued send and prepare it again.'
		);
	}
	// Queued/offline flushes bypass the composer's too-big dialog: fail with the same clear limit
	// message instead of sending a request the server's body limit will reject.
	const limit = serverUploadLimit();
	if (limit !== null) {
		const extraBytes = payload.isVideo && payload.poster instanceof Blob ? payload.poster.size : 0;
		const total = multipartRequestBytes(file.size, extraBytes);
		if (total > limit) {
			throw new ApiError(
				413,
				'request_too_large',
				`That file is too big for the server's upload limit (${formatLimitBytes(limit)} per request) — cancel it and send again with more compression.`,
				{ limitBytes: limit }
			);
		}
	}
	const form = new FormData();
	if (kind === 'voice') {
		form.append('kind', 'voice');
		form.append('durationMs', String(Math.max(1, Math.round(payload.durationMs ?? 0))));
		form.append('file', file, payload.fileName || 'voice.webm');
	} else if (kind === 'drawing') {
		form.append('file', file, payload.fileName || 'drawing.png');
	} else if (payload.isVideo) {
		form.append('file', file, payload.fileName || 'video.mp4');
		if (payload.poster instanceof Blob) {
			form.append('poster', payload.poster, payload.posterName || 'poster.jpg');
		}
	} else {
		form.append('file', file, payload.fileName || 'upload.jpg');
		if (payload.preset === 'compact') form.append('preset', 'compact');
	}
	const uploaded = await api.upload<{ media: { id: string } }>('/api/v1/media', form, {
		onProgress: onProgress ? ({ percent }) => onProgress(percent) : undefined
	});
	return uploaded.media.id;
}

class SendQueueInputError extends Error {}

async function executeSend(record: OutboxRecord): Promise<OutboxOutcome> {
	const kind = record.kind as SendQueueKind;
	const payload = (record.payload ?? {}) as unknown as SendQueuePayload;
	let mediaId = typeof payload.mediaId === 'string' && payload.mediaId ? payload.mediaId : null;
	const initialMediaId = mediaId;
	const updatedPayload = (): Record<string, unknown> | undefined =>
		mediaId && mediaId !== initialMediaId
			? toRecordPayload({ ...payload, mediaId })
			: undefined;

	try {
		if (kind === 'picture' || kind === 'drawing' || kind === 'voice') {
			if (!mediaId) {
				mediaId = await uploadPreparedMedia(kind, payload, (percent) =>
					outbox.setProgress(record.id, percent)
				);
			}
		}
		const body = typeof payload.body === 'string' ? payload.body.trim() : '';
		const preview = payload.preview !== false;
		if (kind === 'notify' || kind === 'silent') {
			await api.post('/api/v1/messages', {
				clientId: record.id,
				kind,
				body,
				preview: kind === 'silent' ? false : preview
			});
		} else if (kind === 'picture') {
			const message: Record<string, unknown> = {
				clientId: record.id,
				kind: 'picture',
				mediaId,
				preview
			};
			if (body) message.body = body;
			if (payload.location) message.location = payload.location;
			await api.post('/api/v1/messages', message);
		} else if (kind === 'drawing') {
			const message: Record<string, unknown> = {
				clientId: record.id,
				kind: 'drawing',
				mediaId,
				preview
			};
			if (body) message.body = body;
			await api.post('/api/v1/messages', message);
		} else {
			await api.post('/api/v1/messages', {
				clientId: record.id,
				kind: 'voice',
				mediaId
			});
		}
		return { status: 'done' };
	} catch (err) {
		const updated = updatedPayload();
		if (
			err instanceof ApiError &&
			err.code === 'duplicate_media' &&
			(kind === 'picture' || kind === 'drawing')
		) {
			const details = parseDuplicateDetails(err.details);
			const names = details
				? duplicateUploaderNames(details, session.me?.user.role ?? 'owner')
				: [];
			return {
				status: 'failed',
				error: `Duplicate image skipped — ${duplicateUploaderSentence(names)}`,
				...(updated ? { payload: updated } : {})
			};
		}
		if (isQueueableSendError(err)) {
			return {
				status: 'retry',
				error: errorMessage(err, "Can't reach the server — it will retry."),
				...(updated ? { payload: updated } : {})
			};
		}
		return {
			status: 'failed',
			error:
				err instanceof SendQueueInputError
					? err.message
					: errorMessage(err, "Couldn't send this queued item."),
			...(updated ? { payload: updated } : {})
		};
	}
}

let registered = false;

/** Register the handlers for every Send queue kind once (called from the root layout). */
export function registerSendOutbox(): void {
	if (registered) return;
	registered = true;
	for (const kind of SEND_QUEUE_KINDS) outbox.register(kind, executeSend);
}
