// "Answer in chat" from a sent item card (Home / History): build a normal encrypted Chat message
// whose reply snapshot links back to the original note / photo / video / drawing / voice message.
// It goes through the same local Chat store + durable outbox as a message typed in Chat, so it
// works offline (queued) and encrypts/relays with the normal Chat pipeline.

import { buildSentChatReplyRef, type ChatLocalMessage, type ChatMessageStatus } from '#lib/shared/chat.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import type { Message, Role } from '#lib/shared/types.ts';
import { queueChatMessage } from './chat-outbox.ts';
import { chatLatestMessages } from './idb.ts';

export interface ChatAnswerInput {
	message: Message;
	text: string;
	sender: Role;
}

export interface ChatAnswerResult {
	id: string;
	status: ChatMessageStatus;
}

/**
 * Queue a text answer in Chat linked to `message`. Caller must ensure Chat is ready/unlocked;
 * `queueChatMessage` stores it locally and flushes now (online) or on reconnect (offline).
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
	const optimistic: ChatLocalMessage = {
		id,
		createdAt,
		sender: input.sender,
		text,
		media: null,
		reactions: { owner: null, partner: null },
		replyTo: buildSentChatReplyRef(input.message)
	};
	const status = await queueChatMessage(optimistic);
	return { id, status };
}
