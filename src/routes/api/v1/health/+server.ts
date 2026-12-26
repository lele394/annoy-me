import { json } from '#lib/server/http.ts';

export const GET = () =>
	json({
		status: 'ok',
		time: new Date().toISOString(),
		version: '0.1.0'
	});
