// Pure upload-budget helpers for Chat attachments (photos / videos / stickers / voice). Extracted
// from ChatPanel so the encrypted-size estimate, compression budget and the "still too large"
// message are unit-testable.
import type { ChatLocalMedia } from '#lib/shared/chat.ts';
import {
	budgetForEncryptedBlob,
	budgetForEncryptedLarge,
	encryptedBlobBytes,
	encryptedLargeBytes,
	formatLimitBytes,
	multipartRequestBytes
} from '#lib/shared/upload-limits.ts';
import { formatBytes } from './format.ts';

export interface ChatUploadEstimate {
	/** Human label ("photo", "video", "voice message", "sticker"). */
	label: string;
	/** Whether the attachment can be re-compressed on this device to fit a smaller budget. */
	canCompress: boolean;
	/** Estimated single-request multipart size after encryption. */
	sizeBytes: number;
}

/** Human label for one Chat attachment kind. */
export function chatMediaLabel(kind: ChatLocalMedia['kind']): string {
	if (kind === 'video') return 'video';
	if (kind === 'voice') return 'voice message';
	if (kind === 'sticker') return 'sticker';
	return 'photo';
}

/**
 * Estimated single-request upload size + label + compressibility for one Chat attachment.
 * Videos upload the encrypted full blob as its own request (the poster is a tiny second one);
 * every other kind (and a video without a poster) uploads a single encrypted blob.
 */
export function chatUploadEstimate(
	media: Pick<ChatLocalMedia, 'kind'>,
	sizes: { fullBytes: number; hasPoster: boolean }
): ChatUploadEstimate {
	const label = chatMediaLabel(media.kind);
	const canCompress = media.kind === 'video' || media.kind === 'image';
	const sizeBytes =
		media.kind === 'video' && sizes.hasPoster
			? multipartRequestBytes(encryptedLargeBytes(sizes.fullBytes))
			: multipartRequestBytes(encryptedBlobBytes(sizes.fullBytes));
	return { label, canCompress, sizeBytes };
}

/**
 * Plaintext byte budget for re-compressing an attachment so its encrypted, multipart-wrapped
 * request fits `limitBytes` (5 % safety margin, with a small floor).
 */
export function chatCompressionBudget(
	media: Pick<ChatLocalMedia, 'kind'>,
	limitBytes: number
): number {
	return media.kind === 'video'
		? Math.max(64 * 1024, Math.floor(budgetForEncryptedLarge(limitBytes) * 0.95))
		: Math.max(32 * 1024, Math.floor(budgetForEncryptedBlob(limitBytes) * 0.95));
}

/** Error line shown when an attachment is still over the server's per-request limit after compression. */
export function chatStillTooLargeMessage(sizeBytes: number, limitBytes: number): string {
	return `Still about ${formatBytes(sizeBytes)} after compression — the server allows ${formatLimitBytes(limitBytes)} per request. Try a shorter clip.`;
}
