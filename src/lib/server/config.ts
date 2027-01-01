import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { DEFAULT_BODY_SIZE_LIMIT, parseByteSizeLimit } from '#lib/shared/upload-limits.ts';

let envFileLoaded = false;

/** Load `.env` from the working directory without overriding variables already present in the environment. */
export function loadDotEnv(): void {
	if (envFileLoaded) return;
	envFileLoaded = true;
	const file = path.resolve(process.cwd(), '.env');
	if (!fs.existsSync(file)) return;
	try {
		const text = fs.readFileSync(file, 'utf8');
		for (const rawLine of text.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith('#')) continue;
			const eq = line.indexOf('=');
			if (eq === -1) continue;
			const key = line.slice(0, eq).trim();
			if (!key) continue;
			let value = line.slice(eq + 1).trim();
			if (
				value.length >= 2 &&
				((value.startsWith('"') && value.endsWith('"')) ||
					(value.startsWith("'") && value.endsWith("'")))
			) {
				value = value.slice(1, -1);
			}
			if (process.env[key] === undefined) process.env[key] = value;
		}
	} catch (err) {
		console.warn('[config] could not read .env:', (err as Error).message);
	}
}

const EnvSchema = z.object({
	// Vite dev sets NODE_ENV=development, tests set NODE_ENV=test, `node build` leaves it
	// unset — so "unset" means production (secure cookies, HSTS). Safer default.
	NODE_ENV: z.string().default('production'),
	PORT: z.coerce.number().int().min(1).max(65535).default(3000),
	HOST: z.string().default('127.0.0.1'),
	ORIGIN: z.string().optional(),
	// adapter-node's own request body cap (e.g. 100M, 13M, 512K). Exposed to clients via /me so the
	// app can preflight oversized media instead of letting the server reject the request body.
	BODY_SIZE_LIMIT: z.string().optional(),
	DATA_DIR: z.string().optional(),
	// Where `npm run backup` and the in-app "Reset install" put backup sets (default ./backups).
	BACKUP_DIR: z.string().optional(),
	LOCATION_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
	// Interaction log retention: keep only the newest N text interactions (quiet notes + notifications).
	// Pictures and drawings (saved images) are never pruned. 0 = keep every interaction.
	MESSAGE_RETENTION_COUNT: z.coerce.number().int().min(0).max(100_000).default(200),
	PUSH_ENABLED: z.string().optional(),
	VAPID_PUBLIC_KEY: z.string().optional(),
	VAPID_PRIVATE_KEY: z.string().optional(),
	VAPID_SUBJECT: z.string().optional(),
	// Media serving: pictures are stored as JPEG and served to the app as WebP derivatives built
	// on the fly (long edge ≤ this) and cached on disk once an image is hit more than N times a day.
	MEDIA_DERIVATIVE_MAX_EDGE: z.coerce.number().int().min(200).max(2560).default(1200),
	MEDIA_CACHE_HITS_PER_DAY: z.coerce.number().int().min(0).max(1000).default(2),
	MEDIA_CACHE_TTL_DAYS: z.coerce.number().min(0).max(3650).default(5),
	// Flight tracker: free no-key public APIs by default (adsbdb.com routes + adsb.lol live ADS-B).
	FLIGHT_ROUTE_API_BASE: z.string().url().optional(),
	FLIGHT_LIVE_API_BASE: z.string().url().optional(),
	FLIGHT_POLL_INTERVAL_MS: z.coerce.number().int().min(30_000).max(3_600_000).default(180_000),
	// Optional adsb.lol API key (header x-api-key) raises the anonymous 500 req/day quota.
	ADSB_LOL_API_KEY: z.string().optional(),
	LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info')
});

export interface AppConfig {
	isProd: boolean;
	isTest: boolean;
	port: number;
	host: string;
	origin: string;
	/**
	 * The per-request body cap adapter-node enforces (`BODY_SIZE_LIMIT`, default 512 KB in
	 * production), parsed to bytes. `null` in dev/test when unset (vite dev / tests do not apply
	 * adapter-node's limit), so the client skips the preflight warning there.
	 */
	bodySizeLimitBytes: number | null;
	dataDir: string;
	/** Regular uploads (Chat / Send / drawings / voice): `<DATA_DIR>/uploads`. */
	uploadsDir: string;
	/** Trip-scoped uploads, one folder per trip: `<DATA_DIR>/trips/<tripId>/…`. */
	tripsDir: string;
	/** On-disk derivative cache (`<DATA_DIR>/cache/media`) — never counted as uploads. */
	cacheDir: string;
	/** Opaque ciphertext blobs for the Spicy section (`<DATA_DIR>/spicy`) — never plaintext. */
	spicyDir: string;
	/** Temporary opaque encrypted Chat relay blobs (`<DATA_DIR>/chat`) — never plaintext, short-lived. */
	chatDir: string;
	/** Per-person sticker images (`<DATA_DIR>/stickers/<role>/<id>.webp`). */
	stickersDir: string;
	backupDir: string;
	locationRetentionDays: number;
	messageRetentionCount: number;
	mediaDerivativeMaxEdge: number;
	mediaCacheHitsPerDay: number;
	mediaCacheTtlDays: number;
	pushEnabled: boolean;
	vapidPublicKey: string | null;
	vapidPrivateKey: string | null;
	vapidSubject: string;
	flightRouteApiBase: string;
	flightLiveApiBase: string;
	flightPollIntervalMs: number;
	adsbLolApiKey: string | null;
	logLevel: 'debug' | 'info' | 'warn' | 'error';
}

function buildConfig(): AppConfig {
	loadDotEnv();
	const parsed = EnvSchema.safeParse(process.env);
	if (!parsed.success) {
		const issues = parsed.error.issues
			.map((i) => `${i.path.join('.')}: ${i.message}`)
			.join('; ');
		throw new Error(`Invalid environment configuration: ${issues}`);
	}
	const env = parsed.data;
	const isProd = env.NODE_ENV === 'production';
	const isTest = env.NODE_ENV === 'test';
	const bodyLimitRaw = env.BODY_SIZE_LIMIT?.trim();
	const bodySizeLimitBytes = bodyLimitRaw
		? parseByteSizeLimit(bodyLimitRaw, DEFAULT_BODY_SIZE_LIMIT)
		: isProd
			? DEFAULT_BODY_SIZE_LIMIT
			: null;
	let origin = (env.ORIGIN ?? (isProd ? '' : 'http://localhost:5173')).replace(/\/+$/, '');
	if (!origin) throw new Error('ORIGIN must be set in production (e.g. https://annoy.example.com)');
	if (isProd && /^https?:\/\/(0\.0\.0\.0|\[::\])(:|\/|$)/i.test(origin)) {
		throw new Error('ORIGIN must be the public URL people open (not 0.0.0.0)');
	}
	if (!isProd) {
		// `http://0.0.0.0:5173` is a listen address, not something a browser can open.
		// In development treat it as localhost; LAN callers are accepted by the same-host rule.
		try {
			const parsed = new URL(origin);
			if (parsed.hostname === '0.0.0.0' || parsed.hostname === '[::]') {
				parsed.hostname = 'localhost';
				origin = parsed.origin;
			}
		} catch {
			// keep the raw value; URL usage will surface the problem
		}
	}
	const dataDir = path.resolve(env.DATA_DIR ?? path.join(process.cwd(), 'data'));
	const backupDir = path.resolve(env.BACKUP_DIR || path.join(process.cwd(), 'backups'));
	const hasKeys = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
	const pushFlag = (env.PUSH_ENABLED ?? 'auto').toLowerCase();
	if (pushFlag === 'true' && !hasKeys) {
		throw new Error('PUSH_ENABLED=true requires VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY');
	}
	const pushEnabled = pushFlag === 'false' ? false : hasKeys;
	return {
		isProd,
		isTest,
		port: env.PORT,
		host: env.HOST,
		origin,
		bodySizeLimitBytes,
		dataDir,
		uploadsDir: path.join(dataDir, 'uploads'),
		tripsDir: path.join(dataDir, 'trips'),
		cacheDir: path.join(dataDir, 'cache', 'media'),
		spicyDir: path.join(dataDir, 'spicy'),
		chatDir: path.join(dataDir, 'chat'),
		stickersDir: path.join(dataDir, 'stickers'),
		backupDir,
		locationRetentionDays: env.LOCATION_RETENTION_DAYS,
		messageRetentionCount: env.MESSAGE_RETENTION_COUNT,
		mediaDerivativeMaxEdge: env.MEDIA_DERIVATIVE_MAX_EDGE,
		mediaCacheHitsPerDay: env.MEDIA_CACHE_HITS_PER_DAY,
		mediaCacheTtlDays: env.MEDIA_CACHE_TTL_DAYS,
		pushEnabled,
		vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null,
		vapidPrivateKey: env.VAPID_PRIVATE_KEY ?? null,
		vapidSubject: env.VAPID_SUBJECT ?? 'mailto:admin@example.com',
		flightRouteApiBase: (env.FLIGHT_ROUTE_API_BASE ?? 'https://api.adsbdb.com/v0').replace(
			/\/+$/,
			''
		),
		flightLiveApiBase: (env.FLIGHT_LIVE_API_BASE ?? 'https://api.adsb.lol/v2').replace(/\/+$/, ''),
		flightPollIntervalMs: env.FLIGHT_POLL_INTERVAL_MS,
		adsbLolApiKey: env.ADSB_LOL_API_KEY?.trim() || null,
		logLevel: env.LOG_LEVEL
	};
}

export const config: AppConfig = buildConfig();
