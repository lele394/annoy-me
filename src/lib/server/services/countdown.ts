import { db } from '../db';
import { ApiError } from '../http';
import { LIMITS } from '#lib/shared/constants.ts';
import type { Countdown, Role } from '#lib/shared/types.ts';
import type { AuthContext } from './auth';

interface CountdownRow {
	label: string;
	target_at: number;
	set_by_role: Role | null;
	created_at: number;
	updated_at: number;
}

const SELECT_COUNTDOWN = `SELECT c.label, c.target_at, u.role AS set_by_role, c.created_at, c.updated_at
	FROM countdown c LEFT JOIN users u ON u.id = c.set_by
	WHERE c.id = 1`;

function rowToCountdown(row: CountdownRow): Countdown {
	return {
		label: row.label,
		targetAt: new Date(row.target_at).toISOString(),
		setBy: row.set_by_role ?? null,
		createdAt: new Date(row.created_at).toISOString(),
		updatedAt: new Date(row.updated_at).toISOString()
	};
}

/** The pair's shared countdown, or null when none is set. */
export function getCountdown(): Countdown | null {
	const row = db().prepare(SELECT_COUNTDOWN).get() as CountdownRow | undefined;
	return row ? rowToCountdown(row) : null;
}

/**
 * Set or edit the shared countdown. Both people can do this; the target must be in the future and
 * within the allowed horizon. A new target replaces the old one, keeps created_at and records who
 * set it. `label` is optional ("Next visit"); omitted on an edit means no label (the form sends '').
 */
export function setCountdown(auth: AuthContext, input: { targetAt: string; label?: string }): Countdown {
	const targetMs = Date.parse(input.targetAt);
	if (!Number.isFinite(targetMs)) {
		throw new ApiError(400, 'validation_error', 'targetAt must be a valid date-time.');
	}
	const now = Date.now();
	if (targetMs <= now) {
		throw new ApiError(400, 'validation_error', 'Pick a time in the future.');
	}
	if (targetMs > now + LIMITS.countdownHorizonDays * 86_400_000) {
		throw new ApiError(
			400,
			'validation_error',
			`Pick a time within the next ${Math.round(LIMITS.countdownHorizonDays / 365)} years.`
		);
	}
	const label = (input.label ?? '').trim().slice(0, LIMITS.countdownLabelMax);
	db()
		.prepare(
			`INSERT INTO countdown (id, label, target_at, set_by, created_at, updated_at)
			 VALUES (1, ?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   label = excluded.label,
			   target_at = excluded.target_at,
			   set_by = excluded.set_by,
			   updated_at = excluded.updated_at`
		)
		.run(label, targetMs, auth.user.id, now, now);
	const saved = getCountdown();
	if (!saved) throw new ApiError(500, 'internal_error', 'Could not save the countdown.');
	return saved;
}

/** Remove the pair's countdown (either person can). Idempotent. */
export function clearCountdown(): void {
	db().prepare('DELETE FROM countdown WHERE id = 1').run();
}
