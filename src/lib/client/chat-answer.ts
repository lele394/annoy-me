// "Answer in chat" from a sent item card (Home / History timeline) or a trip photo/video: build a
// normal encrypted Chat message whose rich reply snapshot carries the original note/media and a
// back-reference so the quote renders inline and its card opens right inside Chat.
// It goes through the same local Chat store + durable outbox as a message typed in Chat, so it
// works offline (queued) and encrypts/relays with the normal Chat pipeline.

import {
	buildSentChatReplyRef,
	buildTripChatReplyRef,
	type ChatLocalMessage,
	type ChatMessageStatus
} from '#lib/shared/chat.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import type { Message, Role, TripImage, TripSummary } from '#lib/shared/types.ts';
import { queueChatMessage } from './chat-outbox.ts';
import { chatLatestMessages } from './idb.ts';

/** Where an "Answer in chat" reply points: a sent message or a photo/video inside a trip. */
export type ChatAnswerSource =
	| { source: 'message'; message: Message }
	| { source: 'trip'; trip: Pick<TripSummary, 'id' | 'title' | 'kind'>; image: TripImage };

export interface ChatAnswerInput {
	source: ChatAnswerSource;
	text: string;
	sender: Role;
}

export interface ChatAnswerResult {
	id: string;
	status: ChatMessageStatus;
}

/**
 * Queue a text answer in Chat linked to a sent message or trip item. Caller must ensure Chat is
 * ready/unlocked; `queueChatMessage` stores it locally and flushes now (online) or on reconnect.
 */
export async function queueChatAnswer(input: ChatAnswerInput): Promise<ChatAnswerResult> {
	const text = input.text.trim();
	if (!text) throw new Error('Write an answer first.');
	if (text.length > LIMITS.chatMaxTextLength) {
		throw new Error(`Messages can be up to ${LIMITS.chatMaxTextLength} characters.`);
	}
	// Keep the new answer after the newest local Chat message even if the device clock is behind.
	const latest = await chatLatestMessages(1);
	const lastCreatedAt =
		latest.messages.length > 0 ? latest.messages[latest.messages.length - 1].createdAt : 0;
	const createdAt = Math.max(Date.now(), lastCreatedAt + 1);
	const id = crypto.randomUUID();
	const replyTo =
		input.source.source === 'message'
			? buildSentChatReplyRef(input.source.message)
			: buildTripChatReplyRef(input.source.trip, input.source.image);
	const optimistic: ChatLocalMessage = {
		id,
		createdAt,
		sender: input.sender,
		text,
		media: null,
		reactions: { owner: null, partner: null },
		replyTo
	};
	const status = await queueChatMessage(optimistic);
	return { id, status };
}
