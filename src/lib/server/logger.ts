import { config } from './config';

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Minimal structured JSON logger.
 * Callers must never pass secrets, tokens, cookies, message bodies, coordinates or push endpoints.
 */
function emit(level: Level, msg: string, fields?: Record<string, unknown>): void {
	if (ORDER[level] < ORDER[config.logLevel]) return;
	const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...(fields ?? {}) });
	if (level === 'error' || level === 'warn') console.error(line);
	else console.log(line);
}

export const logger = {
	debug: (msg: string, fields?: Record<string, unknown>) => emit('debug', msg, fields),
	info: (msg: string, fields?: Record<string, unknown>) => emit('info', msg, fields),
	warn: (msg: string, fields?: Record<string, unknown>) => emit('warn', msg, fields),
	error: (msg: string, fields?: Record<string, unknown>) => emit('error', msg, fields)
};
