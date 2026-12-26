import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createMessage, listMessages } from '#lib/server/services/messages.ts';
import { MessageCreateSchema, MessagesQuerySchema } from '#lib/shared/schemas.ts';

export const GET = api(async (event) => {
	const auth = requireAuth(event);
	const raw: Record<string, string> = {};
	for (const key of ['after', 'before', 'limit']) {
		const value = event.url.searchParams.get(key);
		if (value !== null && value !== '') raw[key] = value;
	}
	const parsed = MessagesQuerySchema.safeParse(raw);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return json(
			{
				error: {
					code: 'validation_error',
					message: `${issue?.path.join('.') ?? 'query'}: ${issue?.message ?? 'invalid'}`
				}
			},
			400
		);
	}
	return json(listMessages(auth, parsed.data));
});

export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`messages:${auth.user.id}`, 60, 60 * 1000);
	const input = await parseJson(event.request, MessageCreateSchema);
	const result = createMessage(auth, input);
	return json({ message: result.message }, result.replayed ? 200 : 201);
});
