import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createInvite, listInvites } from '#lib/server/services/auth.ts';
import { InviteCreateSchema } from '#lib/shared/schemas.ts';

export const GET = api(async (event) => {
	const auth = requireAuth(event);
	return json({ invites: listInvites({ userId: auth.user.id, role: auth.user.role }) });
});

export const POST = api(async (event) => {
	// Both people can mint links: a device link for their own account, or — while the other
	// person has never joined — one person invite for them. See services/auth.ts.
	const auth = requireAuth(event);
	checkRateLimit(`invites:${auth.user.id}`, 10, 60 * 60 * 1000);
	const input = await parseJson(event.request, InviteCreateSchema);
	const invite = createInvite({
		role: input.role ?? auth.user.role,
		kind: input.kind,
		createdBy: auth.user.id,
		actorRole: auth.user.role,
		expiresInHours: input.expiresInHours
	});
	return json(invite, 201);
});
