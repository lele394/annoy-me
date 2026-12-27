#!/usr/bin/env node
// One-command production install for Annoy Me:
//   check Node → install dependencies → create/update .env → create the database → build →
//   register + start the app as a service (systemd on Linux, launchd on macOS).
// Run through ./install.sh (which checks for Node first) or: node scripts/install.mjs --origin https://…
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import {
	ENV_FILE,
	ROOT,
	dataDirFromEnv,
	loadEnv,
	openAppDb,
	readEnvFile,
	seedInstall
} from './_lib.mjs';
import {
	INSTALL_HELP,
	MIN_NODE_MAJOR,
	normalizeOrigin,
	parseInstallArgs,
	renderLaunchdPlist,
	renderSystemdUnit,
	upsertEnvValue
} from './install-lib.mjs';

const PROD_DEFAULT_PORT = 3000;
/** adapter-node request body cap: 90 MB trip videos + poster + multipart overhead (was 13M). */
const BODY_LIMIT = '100M';
const OLD_BODY_LIMIT = '13M';

function step(message) {
	console.log(`  • ${message}`);
}

function heading(message) {
	console.log(`\n${message}`);
}

function fail(message) {
	throw new Error(message);
}

function sleepSync(ms) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function run(cmd, args, { allowFail = false, stdio = 'inherit', extraEnv } = {}) {
	const result = spawnSync(cmd, args, {
		cwd: ROOT,
		stdio,
		encoding: 'utf8',
		env: extraEnv ? { ...process.env, ...extraEnv } : process.env
	});
	if (result.error) {
		if (allowFail) return { status: 1, stdout: '', stderr: result.error.message };
		fail(`Could not run ${cmd}: ${result.error.message}`);
	}
	const status = result.status ?? 1;
	if (status !== 0 && !allowFail) fail(`${cmd} ${args.join(' ')} failed (exit ${status})`);
	return { status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function capture(cmd, args, extraEnv) {
	return run(cmd, args, { allowFail: true, stdio: 'pipe', extraEnv });
}

/** Run npm without needing a shell (uses npm-cli.js next to node.exe on Windows when present). */
function runNpm(args) {
	if (process.platform !== 'win32') return run('npm', args);
	const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
	if (fs.existsSync(cli)) return run(process.execPath, [cli, ...args]);
	return run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `npm ${args.join(' ')}`]);
}

function dependenciesReady() {
	const marker = path.join(ROOT, 'node_modules', '.package-lock.json');
	const lock = path.join(ROOT, 'package-lock.json');
	if (!fs.existsSync(marker) || !fs.existsSync(lock)) return false;
	return fs.statSync(marker).mtimeMs >= fs.statSync(lock).mtimeMs;
}

function isTty() {
	return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

// ---------------------------------------------------------------------------------------------
// .env
// ---------------------------------------------------------------------------------------------

async function ensureEnv(opts) {
	const existed = fs.existsSync(ENV_FILE);
	const current = readEnvFile(ENV_FILE);
	let text = existed
		? fs.readFileSync(ENV_FILE, 'utf8')
		: fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
	const updates = [];

	// ORIGIN: flag > existing .env > ask (TTY) > http://localhost:<port>
	let origin = opts.origin ?? (current.ORIGIN ? normalizeOrigin(current.ORIGIN) : null);
	let originSource = opts.origin ? 'flag' : 'existing';
	if (!origin) {
		const fallback = `http://localhost:${opts.port ?? PROD_DEFAULT_PORT}`;
		if (isTty()) {
			const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
			const answer = (await rl.question(`\n  Public origin (e.g. https://annoy.example.com) [${fallback}]: `)).trim();
			rl.close();
			origin = answer ? normalizeOrigin(answer) : fallback;
			originSource = answer ? 'prompt' : 'default';
		} else {
			origin = fallback;
			originSource = 'default';
		}
	}
	if (current.ORIGIN !== origin) updates.push(['ORIGIN', origin]);

	// PORT / HOST (the app reads them from .env thanks to `node --env-file-if-exists=.env build`)
	const port = opts.port ?? (current.PORT ? Number(current.PORT) : PROD_DEFAULT_PORT);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		fail(`PORT in .env is not a valid port (${current.PORT}); fix it or pass --port`);
	}
	if (opts.port !== null || !current.PORT) updates.push(['PORT', String(port)]);
	const host = opts.host ?? current.HOST ?? '127.0.0.1';
	if (opts.host !== null || !current.HOST) updates.push(['HOST', host]);

	// VAPID keys (only generated when missing/empty — existing keys are never rotated here)
	let generatedKeys = false;
	if (!current.VAPID_PUBLIC_KEY || !current.VAPID_PRIVATE_KEY) {
		const { generateVAPIDKeys } = await import('web-push');
		const keys = generateVAPIDKeys();
		updates.push(['VAPID_PUBLIC_KEY', keys.publicKey]);
		updates.push(['VAPID_PRIVATE_KEY', keys.privateKey]);
		generatedKeys = true;
	}

	// adapter-node reads BODY_SIZE_LIMIT before our config loader runs; 100M covers the 12 MB image
	// upload and 90 MB trip videos. Installs still on the old 13M default are raised.
	if (!current.BODY_SIZE_LIMIT || current.BODY_SIZE_LIMIT === OLD_BODY_LIMIT) {
		updates.push(['BODY_SIZE_LIMIT', BODY_LIMIT]);
	}

	for (const [key, value] of updates) text = upsertEnvValue(text, key, value);
	if (!existed || updates.length > 0) {
		fs.writeFileSync(ENV_FILE, text, { encoding: 'utf8', mode: 0o600 });
		try {
			fs.chmodSync(ENV_FILE, 0o600);
		} catch {
			// Windows has no POSIX mode bits — fine
		}
	}

	process.env.ORIGIN = origin;
	process.env.PORT = String(port);
	process.env.HOST = host;

	if (!existed) step(`.env created from .env.example (VAPID keys generated, BODY_SIZE_LIMIT=${BODY_LIMIT})`);
	else if (updates.length > 0) step(`.env updated (${updates.map(([key]) => key).join(', ')}); existing settings kept`);
	else step('.env already up to date');

	if (originSource === 'default') {
		step(`ORIGIN defaults to ${origin} — re-run with --origin https://your-domain for the public HTTPS address`);
	}
	return { origin, port, host, existed, generatedKeys };
}

// ---------------------------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------------------------

function prepareDatabase() {
	const dataDir = dataDirFromEnv();
	const dbExisted = fs.existsSync(path.join(dataDir, 'app.db'));
	const database = openAppDb(dataDir);
	seedInstall(database, {
		ownerName: process.env.OWNER_NAME?.trim() || 'Me',
		partnerName: process.env.PARTNER_NAME?.trim() || 'Partner'
	});
	const accounts = database
		.prepare('SELECT role, display_name, claimed_at FROM users ORDER BY role')
		.all()
		.map((row) => ({ role: row.role, displayName: row.display_name, joined: row.claimed_at !== null }));
	database.close();
	const nobodyJoined = accounts.every((account) => !account.joined);
	const relativeData = path.relative(ROOT, dataDir) || '.';
	if (dbExisted) {
		step(`Database ready at ${relativeData}/app.db (existing data kept${nobodyJoined ? '; nobody has joined yet' : ''})`);
	} else {
		step(`Database created at ${relativeData}/app.db (2 accounts, nobody joined yet)`);
	}
	return { dataDir, accounts, nobodyJoined };
}

// ---------------------------------------------------------------------------------------------
// Service registration
// ---------------------------------------------------------------------------------------------

function defaultServiceKind() {
	if (process.platform === 'linux') return process.getuid?.() === 0 ? 'systemd' : 'systemd-user';
	if (process.platform === 'darwin') return 'launchd';
	return 'none';
}

function usernameForUid(uid) {
	try {
		for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
			const parts = line.split(':');
			if (parts.length > 2 && Number(parts[2]) === uid) return parts[0];
		}
	} catch {
		// ignore
	}
	return null;
}

function homeForUser(username) {
	try {
		for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
			const parts = line.split(':');
			if (parts[0] === username && parts.length > 5) return parts[5];
		}
	} catch {
		// ignore
	}
	return null;
}

/** uid/gid of $SUDO_USER when the installer runs as root through sudo, else null. */
function sudoIds() {
	const sudoUser = process.env.SUDO_USER;
	if (!sudoUser || sudoUser === 'root' || process.platform === 'win32') return null;
	if (process.getuid?.() !== 0) return null;
	try {
		for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
			const parts = line.split(':');
			if (parts[0] === sudoUser && parts.length > 3) {
				const uid = Number(parts[2]);
				const gid = Number(parts[3]);
				if (Number.isInteger(uid) && Number.isInteger(gid)) return { name: sudoUser, uid, gid };
			}
		}
	} catch {
		// ignore
	}
	return null;
}

/**
 * `sudo ./install.sh` runs npm ci / build / DB creation as root, while the service runs as the
 * invoking user. Root-owned `data/`, `.env` (mode 0600) or `build/` would make the service exit
 * immediately with EACCES — hand those runtime files to the service user before starting it.
 */
function handRuntimeFilesToServiceUser(extraPaths = []) {
	const ids = sudoIds();
	if (!ids) return null;
	const targets = [
		ENV_FILE,
		path.join(ROOT, 'node_modules'),
		path.join(ROOT, 'build'),
		path.join(ROOT, '.svelte-kit'),
		...extraPaths
	].filter((target) => fs.existsSync(target));
	if (targets.length === 0) return null;
	// -R recursive, -h changes the symlinks themselves (e.g. node_modules/.bin) without following them.
	run('chown', ['-Rh', `${ids.uid}:${ids.gid}`, ...targets]);
	return ids.name;
}

function groupForUser(username) {
	try {
		let gid = null;
		for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
			const parts = line.split(':');
			if (parts[0] === username && parts.length > 3) {
				gid = Number(parts[3]);
				break;
			}
		}
		if (gid !== null) {
			for (const line of fs.readFileSync('/etc/group', 'utf8').split('\n')) {
				const parts = line.split(':');
				if (parts.length > 2 && Number(parts[2]) === gid) return parts[0];
			}
		}
	} catch {
		// ignore
	}
	return null;
}

/** Which user should a system-level unit run as? sudo caller > owner of the checkout > root. */
function resolveServiceUser() {
	if (process.env.SUDO_USER) return process.env.SUDO_USER;
	if (process.getuid?.() !== 0) return os.userInfo().username;
	let ownerUid = 0;
	try {
		ownerUid = fs.statSync(ROOT).uid;
	} catch {
		// ignore
	}
	return (ownerUid !== 0 ? usernameForUid(ownerUid) : null) ?? 'root';
}

function systemdContext(unit, unitPath, user) {
	return {
		kind: user ? 'systemd-user' : 'systemd',
		label: user ? 'systemd (user service)' : 'systemd (system service)',
		unit,
		unitPath,
		userScope: user,
		status: user ? `systemctl --user status ${unit}` : `systemctl status ${unit}`,
		logs: user ? `journalctl --user -u ${unit} -f` : `journalctl -u ${unit} -f`,
		restart: user ? `systemctl --user restart ${unit}` : `sudo systemctl restart ${unit}`
	};
}

function localProbeHost(host) {
	if (!host || host === '0.0.0.0' || host === '::' || host === '[::]') return '127.0.0.1';
	if (host.includes(':') && !host.startsWith('[')) return `[${host}]`;
	return host;
}

/** Poll the app's own health endpoint through the local listener (not through the tunnel). */
async function waitForHealth(host, port, timeoutMs = 10_000) {
	const url = `http://${localProbeHost(host)}:${port}/api/v1/health`;
	const deadline = Date.now() + timeoutMs;
	let last = 'no response';
	for (;;) {
		try {
			const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
			if (res.ok) return { ok: true, url };
			last = `HTTP ${res.status}`;
		} catch (err) {
			const code = err?.cause?.code ?? err?.name ?? '';
			last = `${err instanceof Error ? err.message : String(err)}${code ? ` (${code})` : ''}`;
		}
		if (Date.now() >= deadline) return { ok: false, url, error: last };
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
}

function showJournal(unit, userScope) {
	const logs = capture('journalctl', [...(userScope ? ['--user'] : []), '-u', unit, '-n', '20', '--no-pager']);
	const text = `${logs.stdout}${logs.stderr}`.trim();
	if (text) console.error(`\n${text}\n`);
}

function waitForSystemd(unit, userScope) {
	const scope = userScope ? ['--user'] : [];
	for (let attempt = 0; attempt < 20; attempt += 1) {
		if (capture('systemctl', [...scope, 'is-active', '--quiet', unit]).status === 0) return true;
		sleepSync(300);
	}
	return false;
}

function installSystemdSystem(name) {
	if (process.platform !== 'linux') fail('--service systemd is only available on Linux');
	if (process.getuid?.() !== 0) {
		fail(
			'Installing a system service needs root. Run "sudo ./install.sh …" or use the per-user service\n' +
				'  (run ./install.sh without sudo — the default on Linux), or --no-service.'
		);
	}
	if (capture('systemctl', ['--version']).status !== 0) {
		fail('systemd (systemctl) was not found on this machine — re-run with --no-service and start the app with "npm start"');
	}
	// `systemctl --version` works even without systemd as PID 1 (containers); talk to the manager.
	if (capture('systemctl', ['show-environment']).status !== 0) {
		fail(
			'systemd is not running as this machine\'s init system (PID 1), so a systemd service cannot be installed here.\n' +
				'  Re-run with --no-service and start the app with "npm start" (or run the app in a container that has systemd).'
		);
	}
	const unit = `${name}.service`;
	const unitPath = path.join('/etc/systemd/system', unit);
	const user = resolveServiceUser();
	const group = groupForUser(user);
	// A Node that lives in root's home (e.g. root's nvm) cannot be executed by the service user.
	const rootHome = homeForUser('root');
	const nodePath = process.execPath;
	if (user !== 'root' && rootHome && (nodePath === rootHome || nodePath.startsWith(`${rootHome}${path.sep}`))) {
		fail(
			`Node at ${nodePath} lives in root's home, which the service user "${user}" cannot run.\n` +
				`  Install Node 26 for ${user} (e.g. with nvm) or system-wide, or run ./install.sh without sudo for a per-user service.`
		);
	}
	const content = renderSystemdUnit({
		nodePath: process.execPath,
		appDir: ROOT,
		user,
		group,
		system: true
	});
	fs.writeFileSync(unitPath, content, { encoding: 'utf8', mode: 0o644 });
	try {
		fs.chmodSync(unitPath, 0o644);
	} catch {
		// ignore
	}
	run('systemctl', ['daemon-reload']);
	run('systemctl', ['enable', unit]);
	run('systemctl', ['restart', unit]);
	if (!waitForSystemd(unit, false)) {
		showJournal(unit, false);
		fail(`Service ${unit} did not become active. Check the logs above (journalctl -u ${unit} -f).`);
	}
	return systemdContext(unit, unitPath, false);
}

function installSystemdUser(name) {
	if (process.platform !== 'linux') fail('--service systemd-user is only available on Linux');
	if (process.getuid?.() === 0) {
		fail('--service systemd-user is a per-user service: run ./install.sh as your normal user (without sudo), or use sudo for a system service');
	}
	if (capture('systemctl', ['--user', '--version']).status !== 0) {
		fail('systemd user services (systemctl --user) are not available here — re-run with --no-service and use "npm start"');
	}
	// `--version` works without a bus; make sure this session can actually talk to the user manager.
	if (capture('systemctl', ['--user', 'show-environment']).status !== 0) {
		fail(
			'systemctl --user cannot reach the per-user systemd manager from this session (no user bus).\n' +
				'  For a system-wide service (in the normal "systemctl" list and started at boot) re-run with sudo:\n' +
				'    sudo ./install.sh   (with the same options)\n' +
				'  Or log in as this user over a normal SSH session and run ./install.sh again, or use --no-service.'
		);
	}
	const unit = `${name}.service`;
	const unitDir = path.join(os.homedir(), '.config', 'systemd', 'user');
	fs.mkdirSync(unitDir, { recursive: true });
	const unitPath = path.join(unitDir, unit);
	const content = renderSystemdUnit({
		nodePath: process.execPath,
		appDir: ROOT,
		system: false
	});
	fs.writeFileSync(unitPath, content, { encoding: 'utf8', mode: 0o644 });
	run('systemctl', ['--user', 'daemon-reload']);
	run('systemctl', ['--user', 'enable', unit]);
	run('systemctl', ['--user', 'restart', unit]);
	if (!waitForSystemd(unit, true)) {
		showJournal(unit, true);
		fail(`User service ${unit} did not become active. Check: journalctl --user -u ${unit} -f`);
	}
	// Lingering lets the user service start at boot without an interactive login. Without it,
	// the service is stopped as soon as this login session ends.
	const username = os.userInfo().username;
	const linger = capture('loginctl', ['enable-linger', username]);
	const lingerState = capture('loginctl', ['show-user', username, '-p', 'Linger']).stdout.trim();
	const lingerOn = linger.status === 0 && lingerState === 'Linger=yes';
	return {
		...systemdContext(unit, unitPath, true),
		username,
		linger: lingerOn,
		lingerHint: lingerOn
			? null
			: `Enable it once with:  sudo loginctl enable-linger ${username}   (or install a system-wide service:  sudo ./install.sh)`
	};
}

function installLaunchd(name) {
	if (process.platform !== 'darwin') fail('--service launchd is only available on macOS');
	const uid = process.getuid?.() ?? 0;
	const isRoot = uid === 0;
	const label = `com.annoyme.${name}`;
	const plistDir = isRoot ? '/Library/LaunchDaemons' : path.join(os.homedir(), 'Library', 'LaunchAgents');
	fs.mkdirSync(plistDir, { recursive: true });
	const logDir = path.join(ROOT, 'logs');
	fs.mkdirSync(logDir, { recursive: true });
	const plistPath = path.join(plistDir, `${label}.plist`);
	const content = renderLaunchdPlist({
		label,
		nodePath: process.execPath,
		appDir: ROOT,
		stdoutPath: path.join(logDir, `${name}.out.log`),
		stderrPath: path.join(logDir, `${name}.err.log`)
	});
	fs.writeFileSync(plistPath, content, { encoding: 'utf8', mode: 0o644 });
	const domain = isRoot ? 'system' : `gui/${uid}`;
	run('launchctl', ['bootout', `${domain}/${label}`], { allowFail: true, stdio: 'ignore' });
	const boot = run('launchctl', ['bootstrap', domain, plistPath], { allowFail: true, stdio: 'pipe' });
	if (boot.status !== 0) {
		const load = run('launchctl', ['load', '-w', plistPath], { allowFail: true, stdio: 'pipe' });
		if (load.status !== 0) fail(`launchctl could not load ${plistPath}: ${(boot.stderr || load.stderr || '').trim()}`);
	}
	if (!isRoot) run('launchctl', ['enable', `${domain}/${label}`], { allowFail: true, stdio: 'ignore' });
	sleepSync(800);
	if (capture('launchctl', ['print', `${domain}/${label}`]).status !== 0) {
		fail(`launchd service ${label} is not running — see ${path.join(logDir, `${name}.err.log`)}`);
	}
	return {
		kind: 'launchd',
		label: 'launchd (LaunchAgent)',
		unitPath: plistPath,
		status: `launchctl print ${domain}/${label}`,
		logs: `tail -f ${path.join(logDir, `${name}.out.log`)}`,
		restart: `launchctl kickstart -k ${domain}/${label}`
	};
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

async function main() {
	const opts = parseInstallArgs(process.argv.slice(2));
	if (opts.help) {
		console.log(INSTALL_HELP);
		return;
	}

	console.log('Annoy Me installer');
	console.log(`  App folder: ${ROOT}`);

	// 1. Node
	const nodeVersion = process.versions.node;
	const nodeMajor = Number(nodeVersion.split('.')[0]);
	if (!Number.isFinite(nodeMajor) || nodeMajor < MIN_NODE_MAJOR) {
		fail(`Node.js ${MIN_NODE_MAJOR}+ is required, but this is v${nodeVersion} (${process.execPath}).`);
	}
	step(`Node v${nodeVersion} (requires >= ${MIN_NODE_MAJOR})`);

	// Existing .env (if any) is visible to us exactly like it is to the app.
	loadEnv();

	// 2. Dependencies
	if (opts.skipInstall) {
		if (!fs.existsSync(path.join(ROOT, 'node_modules', 'web-push'))) {
			fail('node_modules is missing — run ./install.sh once without --skip-install');
		}
		step('Dependencies: skipped (--skip-install)');
	} else if (dependenciesReady()) {
		step('Dependencies already installed (node_modules up to date)');
	} else {
		step('Installing dependencies (npm ci)…');
		runNpm(['ci', '--include=dev', '--no-audit', '--no-fund']);
	}

	// 3. .env
	const env = await ensureEnv(opts);

	// 4. Database
	const database = prepareDatabase();

	// 5. Build
	if (opts.skipBuild) {
		if (!fs.existsSync(path.join(ROOT, 'build', 'index.js'))) {
			fail('build/ is missing — run ./install.sh without --skip-build first');
		}
		step('Build: skipped (--skip-build); using the existing build/');
	} else {
		step('Building the app (npm run build)…');
		runNpm(['run', 'build']);
		if (!fs.existsSync(path.join(ROOT, 'build', 'index.js'))) fail('npm run build finished but build/index.js is missing');
		step('Build ready (build/)');
	}

	// When run through sudo, hand everything the service user needs to that user (not root).
	const backupDir = path.resolve(ROOT, process.env.BACKUP_DIR || 'backups');
	const handedTo = handRuntimeFilesToServiceUser([database.dataDir, backupDir]);
	if (handedTo) {
		step(`Runtime files handed to ${handedTo} (the service user) — .env, data/, build/, node_modules/`);
	}

	// 6. Service
	const kind = opts.service ?? defaultServiceKind();
	let service = null;
	if (kind === 'none') {
		if (process.platform === 'win32' && !opts.service) {
			step('Service: automatic service registration is available on Linux (systemd) and macOS (launchd); on Windows run "npm start" (or Task Scheduler)');
		} else {
			step('Service: skipped — start the app yourself with "npm start"');
		}
	} else if (kind === 'systemd') {
		service = installSystemdSystem(opts.name);
		step(`Service registered and started: ${opts.name}.service (${service.label})`);
		step(`  unit: ${service.unitPath}`);
	} else if (kind === 'systemd-user') {
		service = installSystemdUser(opts.name);
		step(`Service registered and started: ${opts.name}.service (${service.label})`);
		step(`  unit: ${service.unitPath}`);
	} else if (kind === 'launchd') {
		service = installLaunchd(opts.name);
		step(`Service registered and started: ${service.label} (${service.unitPath})`);
	}

	// Confirm the running service actually answers on its local listener.
	if (service) {
		const health = await waitForHealth(env.host, env.port);
		if (health.ok) {
			step(`Health check: ${health.url} answered 200 — the app is up`);
		} else {
			if (service.kind === 'systemd' || service.kind === 'systemd-user') {
				showJournal(service.unit, service.userScope);
			}
			fail(
				`The service is registered, but the app did not answer on ${health.url} (${health.error}).\n` +
					`  Check the logs: ${service.logs}\n` +
					`  Common causes: port ${env.port} already in use, a bad .env value, or ORIGIN not matching.`
			);
		}
	}

	// 7. Summary
	const port = env.port;
	const localUrl = `http://${env.host === '0.0.0.0' ? '127.0.0.1' : env.host}:${port}`;
	const originUrl = new URL(env.origin);
	const isHttps = originUrl.protocol === 'https:';
	const isLocalOrigin = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(originUrl.hostname);

	console.log('\nDone');
	step(`Origin (ORIGIN in .env): ${env.origin}`);
	step(`Local listener: ${localUrl}  (point your Cloudflare Tunnel here)`);
	step(`Data: ${path.relative(ROOT, database.dataDir) || '.'}/  ·  Backups: ${(process.env.BACKUP_DIR || './backups').trim()}`);
	if (service) {
		step(`Service: ${service.label} — running and answering`);
		step(`Check it: ${service.status}`);
		step(`Logs: ${service.logs}`);
		step(`Restart after .env / code changes: ${service.restart}`);
	}

	if (service && service.kind === 'systemd-user') {
		console.log('\nNote');
		step(
			`"${opts.name}" is a per-user service: it appears in "${service.status}", not in the system-wide "systemctl" list.`
		);
		if (service.lingerHint) {
			step(
				`Linger is OFF for "${service.username}": this service stops when you log out and will not start at boot.`
			);
			step(service.lingerHint);
		}
	}

	if (!isHttps) {
		console.log('\nNote');
		step(
			isLocalOrigin
				? `${env.origin} is fine on this machine, but installing the app, push notifications and device location need an https:// address on phones.`
				: `${env.origin} is plain http — installing the app, push notifications and device location need an https:// origin.`
		);
		step(`When your tunnel is ready: ./install.sh --origin https://your-domain   (updates .env and restarts the service)`);
	}

	console.log('\nNext steps');
	console.log(`  1. Cloudflare Tunnel: route your hostname to ${localUrl}  (sample config: deploy/cloudflared-config.yml.example)`);
	console.log(`  2. Open ${env.origin} → "You're first. This is your account." → create your account`);
	console.log('     → copy the 24-hour invite link for your person from Home.');
	console.log('  3. Updating later: git pull && ./update.sh   (stops, rebuilds + restarts; .env, data/ and backups/ are kept)');
	if (!service) {
		console.log(`  ${process.platform === 'win32' ? '4' : '3'}. Start the app: npm start   (listens on ${localUrl})`);
	}
}

main().catch((err) => {
	console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = 1;
});
