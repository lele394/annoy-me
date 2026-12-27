#!/usr/bin/env node
// One-command update for an existing Annoy Me install, run after `git pull`:
//   find the installed service → stop it → npm ci if the lockfile changed → npm run build →
//   hand runtime files back to the service user (sudo runs) → start the service → health check.
// Run through ./update.sh (which finds Node via nvm first) or: node scripts/update.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENV_FILE, ROOT, dataDirFromEnv, loadEnv, readEnvFile } from './_lib.mjs';
import { getBuildInfo } from './build-info.mjs';
import { MIN_NODE_MAJOR, upsertEnvValue } from './install-lib.mjs';
import { UPDATE_HELP, localProbeHost, parseUpdateArgs, resolveService } from './update-lib.mjs';

function step(message) {
	console.log(`  • ${message}`);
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

/** True when node_modules was installed from the current package-lock.json. */
function dependenciesReady() {
	const marker = path.join(ROOT, 'node_modules', '.package-lock.json');
	const lock = path.join(ROOT, 'package-lock.json');
	if (!fs.existsSync(marker) || !fs.existsSync(lock)) return false;
	return fs.statSync(marker).mtimeMs >= fs.statSync(lock).mtimeMs;
}

// ---------------------------------------------------------------------------------------------
// sudo / ownership (same handoff as scripts/install.mjs)
// ---------------------------------------------------------------------------------------------

function passwdEntry(username) {
	try {
		for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
			const parts = line.split(':');
			if (parts[0] === username && parts.length > 5) {
				return { uid: Number(parts[2]), gid: Number(parts[3]), home: parts[5] };
			}
		}
	} catch {
		// ignore
	}
	return null;
}

/** uid/gid/home of $SUDO_USER when running as root through sudo, else null. */
function sudoIds() {
	const sudoUser = process.env.SUDO_USER;
	if (!sudoUser || sudoUser === 'root' || process.platform === 'win32') return null;
	if (process.getuid?.() !== 0) return null;
	const entry = passwdEntry(sudoUser);
	if (!entry || !Number.isInteger(entry.uid) || !Number.isInteger(entry.gid)) return null;
	return { name: sudoUser, uid: entry.uid, gid: entry.gid, home: entry.home };
}

/**
 * `sudo ./update.sh` runs npm ci / build as root while the service runs as the invoking user.
 * Hand build/, node_modules/, .svelte-kit/, .env, data/ and backups/ back to that user so the
 * service can read and write them (root-owned build/ or data/ would make it exit with EACCES).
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
	run('chown', ['-Rh', `${ids.uid}:${ids.gid}`, ...targets]);
	return ids.name;
}

// ---------------------------------------------------------------------------------------------
// Service control
// ---------------------------------------------------------------------------------------------

function describeService(service, name) {
	if (service.kind === 'systemd' || service.kind === 'systemd-user') {
		const user = service.kind === 'systemd-user';
		return {
			label: user ? 'systemd (user service)' : 'systemd (system service)',
			status: `${user ? 'systemctl --user' : 'systemctl'} status ${service.unit}`,
			logs: `${user ? 'journalctl --user' : 'journalctl'} -u ${service.unit} -f`,
			manualStart: `${user ? 'systemctl --user' : 'sudo systemctl'} start ${service.unit}`
		};
	}
	if (service.kind === 'launchd') {
		return {
			label: service.domain === 'system' ? 'launchd (LaunchDaemon)' : 'launchd (LaunchAgent)',
			status: `launchctl print ${service.domain}/${service.label}`,
			logs: `tail -f ${path.join(ROOT, 'logs', `${name}.err.log`)}`,
			manualStart: `launchctl kickstart -k ${service.domain}/${service.label}`
		};
	}
	return { label: 'none', status: '', logs: '', manualStart: 'npm start' };
}

function systemdActive(unit, userScope) {
	return capture('systemctl', [...(userScope ? ['--user'] : []), 'is-active', '--quiet', unit]).status === 0;
}

function waitForSystemdActive(unit, userScope, attempts = 30) {
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		if (systemdActive(unit, userScope)) return true;
		sleepSync(300);
	}
	return false;
}

function showJournal(unit, userScope) {
	const logs = capture('journalctl', [...(userScope ? ['--user'] : []), '-u', unit, '-n', '20', '--no-pager']);
	const text = `${logs.stdout}${logs.stderr}`.trim();
	if (text) console.error(`\n${text}\n`);
}

/** Stop the installed service. Returns 'stopped' when it was running, 'already-stopped' otherwise. */
function stopService(service) {
	if (service.kind === 'systemd' || service.kind === 'systemd-user') {
		const userScope = service.kind === 'systemd-user';
		const scope = userScope ? ['--user'] : [];
		const wasActive = systemdActive(service.unit, userScope);
		run('systemctl', [...scope, 'stop', service.unit]);
		for (let attempt = 0; attempt < 40 && systemdActive(service.unit, userScope); attempt += 1) sleepSync(250);
		if (systemdActive(service.unit, userScope)) {
			const stopCmd = `${userScope ? 'systemctl --user' : 'sudo systemctl'} stop ${service.unit}`;
			fail(`systemctl could not stop ${service.unit}. Stop it yourself (${stopCmd}) and run ./update.sh again.`);
		}
		return wasActive ? 'stopped' : 'already-stopped';
	}
	if (service.kind === 'launchd') {
		const target = `${service.domain}/${service.label}`;
		const wasRunning = capture('launchctl', ['print', target]).status === 0;
		run('launchctl', ['bootout', target], { allowFail: true, stdio: 'pipe' });
		sleepSync(600);
		if (capture('launchctl', ['print', target]).status === 0) {
			fail(`launchctl could not stop ${target}. Stop it yourself and run ./update.sh again.`);
		}
		return wasRunning ? 'stopped' : 'already-stopped';
	}
	return 'none';
}

/** Start the installed service and wait until it is up. */
function startService(service, name) {
	if (service.kind === 'systemd' || service.kind === 'systemd-user') {
		const userScope = service.kind === 'systemd-user';
		const scope = userScope ? ['--user'] : [];
		run('systemctl', [...scope, 'start', service.unit]);
		if (!waitForSystemdActive(service.unit, userScope)) {
			showJournal(service.unit, userScope);
			fail(`${service.unit} did not become active — check the logs above (${describeService(service, name).logs}).`);
		}
		return;
	}
	if (service.kind === 'launchd') {
		const target = `${service.domain}/${service.label}`;
		const boot = run('launchctl', ['bootstrap', service.domain, service.plistPath], { allowFail: true, stdio: 'pipe' });
		if (boot.status !== 0) {
			const load = run('launchctl', ['load', '-w', service.plistPath], { allowFail: true, stdio: 'pipe' });
			if (load.status !== 0) {
				fail(`launchctl could not start ${target}: ${(boot.stderr || load.stderr || '').trim()}`);
			}
		}
		sleepSync(800);
		if (capture('launchctl', ['print', target]).status !== 0) {
			fail(`launchd service ${target} is not running — see ${path.join(ROOT, 'logs', `${name}.err.log`)}`);
		}
	}
}

/** Poll the app's own health endpoint through the local listener (not through the tunnel). */
async function waitForHealth(host, port, timeoutMs = 15_000) {
	const url = `http://${localProbeHost(host)}:${port}/api/v1/health`;
	const deadline = Date.now() + timeoutMs;
	let last = 'no response';
	for (;;) {
		try {
			const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
			if (res.ok) {
				let info = {};
				try {
					info = (await res.json()) ?? {};
				} catch {
					// non-JSON 200 — still alive
				}
				return { ok: true, url, info };
			}
			last = `HTTP ${res.status}`;
		} catch (err) {
			const code = err?.cause?.code ?? err?.name ?? '';
			last = `${err instanceof Error ? err.message : String(err)}${code ? ` (${code})` : ''}`;
		}
		if (Date.now() >= deadline) return { ok: false, url, error: last, info: null };
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
}

// ---------------------------------------------------------------------------------------------
// Update flow (deps are injectable so tests can drive the exact order of side effects)
// ---------------------------------------------------------------------------------------------

export async function runUpdate(opts, deps = {}) {
	const stepFn = deps.step ?? step;
	const log = deps.log ?? ((message) => console.log(message));
	const warn = deps.warn ?? ((message) => console.error(message));

	const h = {
		readEnv:
			deps.readEnv ??
			(() => {
				loadEnv();
				const hasEnvFile = fs.existsSync(ENV_FILE);
				const fileLimit = hasEnvFile ? readEnvFile(ENV_FILE).BODY_SIZE_LIMIT?.trim() : undefined;
				return {
					host: process.env.HOST || '127.0.0.1',
					port: Number(process.env.PORT || 3000),
					hasEnvFile,
					// Videos (up to 90 MB) need a bigger adapter-node body limit than the old 13M default.
					needsBodyLimitBump: hasEnvFile && (!fileLimit || fileLimit === '13M')
				};
			}),
		bumpBodyLimit:
			deps.bumpBodyLimit ??
			(() => {
				const text = fs.readFileSync(ENV_FILE, 'utf8');
				fs.writeFileSync(ENV_FILE, upsertEnvValue(text, 'BODY_SIZE_LIMIT', '100M'), { encoding: 'utf8', mode: 0o600 });
				try {
					fs.chmodSync(ENV_FILE, 0o600);
				} catch {
					// Windows has no POSIX mode bits
				}
			}),
		resolveService:
			deps.resolveService ??
			((o) => {
				const ids = sudoIds();
				return resolveService(o, {
					platform: process.platform,
					uid: process.getuid?.() ?? 0,
					homeDir: os.homedir(),
					sudoUser: process.env.SUDO_USER || null,
					sudoHome: ids?.home ?? null,
					exists: (p) => fs.existsSync(p)
				});
			}),
		stopService: deps.stopService ?? stopService,
		startService: deps.startService ?? startService,
		installDeps:
			deps.installDeps ??
			(() => {
				if (dependenciesReady()) return false;
				stepFn('Installing dependencies (npm ci)…');
				runNpm(['ci', '--include=dev', '--no-audit', '--no-fund']);
				return true;
			}),
		build:
			deps.build ??
			(() => {
				stepFn('Building the app (npm run build)…');
				runNpm(['run', 'build']);
				if (!fs.existsSync(path.join(ROOT, 'build', 'index.js'))) {
					fail('npm run build finished but build/index.js is missing');
				}
			}),
		handFiles:
			deps.handFiles ??
			(() => {
				const backupDir = path.resolve(ROOT, process.env.BACKUP_DIR || 'backups');
				return handRuntimeFilesToServiceUser([dataDirFromEnv(), backupDir]);
			}),
		healthCheck: deps.healthCheck ?? ((env) => waitForHealth(env.host, env.port)),
		buildInfo: deps.buildInfo ?? (() => getBuildInfo()),
		serviceInfo: deps.serviceInfo ?? ((service) => describeService(service, opts.name)),
		logsForFailure:
			deps.logsForFailure ??
			((service) => {
				if (service.kind === 'systemd' || service.kind === 'systemd-user') {
					showJournal(service.unit, service.kind === 'systemd-user');
				}
			})
	};

	log('Annoy Me updater');
	log(`  App folder: ${ROOT}`);

	const env = h.readEnv();
	if (!env.hasEnvFile) stepFn('.env not found — using default listener 127.0.0.1:3000 (run ./install.sh once if this is a new install)');
	if (env.needsBodyLimitBump) {
		await h.bumpBodyLimit();
		stepFn('.env updated: BODY_SIZE_LIMIT=100M (room for trip videos up to 90 MB)');
	}

	const checkout = h.buildInfo();
	stepFn(
		`Checkout: v${checkout.version}${checkout.commit ? ` · ${checkout.commit}` : ''}${checkout.commitSubject ? ` — ${checkout.commitSubject}` : ''}`
	);

	const service = h.resolveService(opts);
	const isService = service.kind !== 'none';
	if (isService) {
		stepFn(`Service: ${h.serviceInfo(service).label} (${service.unit ?? service.label})`);
	} else {
		stepFn('Service: none found for this checkout — rebuilding only (stop and start the app yourself)');
	}

	let stopped = false;
	let started = false;
	if (isService) {
		const result = await h.stopService(service, opts);
		stopped = result === 'stopped' || result === 'already-stopped';
		stepFn(result === 'stopped' ? 'Service stopped' : 'Service was not running — continuing');
	}

	try {
		if (opts.skipInstall) {
			stepFn('Dependencies: skipped (--skip-install)');
		} else if (await h.installDeps()) {
			stepFn('Dependencies installed');
		} else {
			stepFn('Dependencies already installed (node_modules up to date)');
		}

		await h.build();
		const built = h.buildInfo();
		stepFn(
			`Build ready (build/) — v${built.version}${built.commit ? ` · ${built.commit}` : ''}${built.dirty ? ' (uncommitted changes)' : ''}`
		);

		const handed = await h.handFiles();
		if (handed) stepFn(`Runtime files handed to ${handed} (the service user) — .env, data/, build/, node_modules/`);

		if (isService) {
			await h.startService(service, opts.name);
			started = true;
			stepFn(`Service started: ${service.unit ?? service.label}`);
		}

		let health = null;
		if (isService) {
			health = await h.healthCheck(env, service);
			if (health.ok) {
				const info = health.info ?? {};
				const running = info.commit ? `v${info.version ?? '?'} · ${info.commit}` : `v${info.version ?? '?'}`;
				stepFn(`Health check: ${health.url} answered 200 — running ${running}`);
				if (built.commit && info.commit && !(info.commit.startsWith(built.commit) || built.commit.startsWith(info.commit))) {
					warn(
						`  • Note: the server reports commit ${info.commit} but the checkout is at ${built.commit} — the running build may be stale.`
					);
				}
				if (!info.commit) warn('  • Note: the running build reports no commit (built without git info).');
			} else {
				await h.logsForFailure(service, opts.name);
				fail(
					`The service started, but the app did not answer on ${health.url} (${health.error}).\n  Check the logs: ${h.serviceInfo(service).logs}`
				);
			}
		}

		return { service, health, built, checkout, env, started };
	} catch (err) {
		if (stopped && !started && isService) {
			const info = h.serviceInfo(service);
			const message = err instanceof Error ? err.message : String(err);
			throw new Error(
				`${message}\n  The service was stopped before the rebuild and is still stopped. Fix the problem and run ./update.sh again (or start it with: ${info.manualStart}).`
			);
		}
		throw err;
	}
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

async function main() {
	const opts = parseUpdateArgs(process.argv.slice(2));
	if (opts.help) {
		console.log(UPDATE_HELP);
		return;
	}
	const nodeVersion = process.versions.node;
	const nodeMajor = Number(nodeVersion.split('.')[0]);
	if (!Number.isFinite(nodeMajor) || nodeMajor < MIN_NODE_MAJOR) {
		fail(`Node.js ${MIN_NODE_MAJOR}+ is required, but this is v${nodeVersion} (${process.execPath}).`);
	}

	const result = await runUpdate(opts);
	const info = describeService(result.service, opts.name);

	console.log('\nDone');
	step(`Built: v${result.built.version}${result.built.commit ? ` · ${result.built.commit}` : ''}${result.built.dirty ? ' (uncommitted changes)' : ''}`);
	if (result.service.kind !== 'none') {
		const running = result.health?.info ?? {};
		if (running.version) {
			step(`Running: v${running.version}${running.commit ? ` · ${running.commit}` : ''}${running.buildId ? ` (build ${running.buildId})` : ''}`);
		}
		step(`Service: ${info.label} — ${result.service.unit ?? result.service.label} — restarted and answering`);
		step(`Check it: ${info.status}`);
		step(`Logs: ${info.logs}`);
		step('Phones pick up the new build within a minute ("A new version is ready" → Reload), or Settings → Version → Reload to update.');
	} else {
		step('Service: not managed — start the app yourself with "npm start" (or pass --service systemd|systemd-user|launchd)');
		step('Phones pick up the new build on their next reload, or via Settings → Version → Reload to update.');
	}
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
	main().catch((err) => {
		console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	});
}
