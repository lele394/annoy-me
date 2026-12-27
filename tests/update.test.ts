import { describe, expect, it } from 'vitest';
import { detectInstalledService, parseUpdateArgs, resolveService } from '../scripts/update-lib.mjs';
import { runUpdate } from '../scripts/update.mjs';

const SYSTEM_UNIT = '/etc/systemd/system/annoy-me.service';
const userUnit = (home: string) => `${home}/.config/systemd/user/annoy-me.service`;
const agentPlist = (home: string) => `${home}/Library/LaunchAgents/com.annoyme.annoy-me.plist`;
const daemonPlist = '/Library/LaunchDaemons/com.annoyme.annoy-me.plist';

function existsIn(...paths: string[]) {
	const set = new Set(paths);
	return (p: string) => set.has(p);
}

describe('updater CLI arguments', () => {
	it('defaults to auto-detected service, annoy-me name, install + build enabled', () => {
		expect(parseUpdateArgs([])).toEqual({ name: 'annoy-me', service: null, skipInstall: false, help: false });
	});

	it('parses flags in both "--flag value" and "--flag=value" form', () => {
		const opts = parseUpdateArgs([
			'--name',
			'annoy-prod',
			'--service=systemd-user',
			'--skip-install'
		]);
		expect(opts).toEqual({ name: 'annoy-prod', service: 'systemd-user', skipInstall: true, help: false });
		expect(parseUpdateArgs(['--no-service']).service).toBe('none');
		expect(parseUpdateArgs(['--service', 'auto']).service).toBeNull();
		expect(parseUpdateArgs(['--service', 'none']).service).toBe('none');
		expect(parseUpdateArgs(['-h']).help).toBe(true);
		expect(parseUpdateArgs(['--help']).help).toBe(true);
	});

	it('rejects unknown options and bad values with readable messages', () => {
		expect(() => parseUpdateArgs(['--bogus'])).toThrow(/Unknown option: --bogus/);
		expect(() => parseUpdateArgs(['update'])).toThrow(/Unexpected argument/);
		expect(() => parseUpdateArgs(['--name'])).toThrow(/--name needs a value/);
		expect(() => parseUpdateArgs(['--service', 'docker'])).toThrow(/--service must be one of/);
		expect(() => parseUpdateArgs(['--name', 'bad name!'])).toThrow(/--name may contain/);
	});
});

describe('finding the installed service', () => {
	it('finds a per-user systemd unit for a normal user', () => {
		const detected = detectInstalledService({
			platform: 'linux',
			name: 'annoy-me',
			uid: 1000,
			homeDir: '/home/leo',
			exists: existsIn(userUnit('/home/leo'))
		});
		expect(detected).toEqual({
			kind: 'systemd-user',
			unit: 'annoy-me.service',
			unitPath: '/home/leo/.config/systemd/user/annoy-me.service',
			needsRoot: false
		});
		expect(
			resolveService(
				{ name: 'annoy-me', service: null },
				{ platform: 'linux', uid: 1000, homeDir: '/home/leo', exists: existsIn(userUnit('/home/leo')) }
			)
		).toEqual({ kind: 'systemd-user', unit: 'annoy-me.service', unitPath: '/home/leo/.config/systemd/user/annoy-me.service' });
	});

	it('finds a system-wide systemd unit and requires sudo for it', () => {
		const env = { platform: 'linux', uid: 1000, homeDir: '/home/leo', exists: existsIn(SYSTEM_UNIT) };
		expect(detectInstalledService({ name: 'annoy-me', ...env })).toMatchObject({ kind: 'systemd', needsRoot: true, unitPath: SYSTEM_UNIT });
		expect(() => resolveService({ name: 'annoy-me', service: null }, env)).toThrow(/run: sudo \.\/update\.sh/);
		expect(resolveService({ name: 'annoy-me', service: null }, { ...env, uid: 0, homeDir: '/root' })).toEqual({
			kind: 'systemd',
			unit: 'annoy-me.service',
			unitPath: SYSTEM_UNIT
		});
	});

	it('prefers the system unit when both exist', () => {
		const detected = detectInstalledService({
			platform: 'linux',
			name: 'annoy-me',
			uid: 1000,
			homeDir: '/home/leo',
			exists: existsIn(SYSTEM_UNIT, userUnit('/home/leo'))
		});
		expect(detected?.kind).toBe('systemd');
	});

	it('tells a sudo run to use the per-user service as its owner', () => {
		const env = {
			platform: 'linux',
			uid: 0,
			homeDir: '/root',
			sudoUser: 'leo',
			sudoHome: '/home/leo',
			exists: existsIn(userUnit('/home/leo'))
		};
		expect(detectInstalledService({ name: 'annoy-me', ...env })).toMatchObject({ kind: 'systemd-other-user', user: 'leo' });
		expect(() => resolveService({ name: 'annoy-me', service: null }, env)).toThrow(/Run \.\/update\.sh as leo \(without sudo\)/);
	});

	it('returns none when nothing is installed (or on Windows)', () => {
		expect(resolveService({ name: 'annoy-me', service: null }, { platform: 'linux', uid: 1000, exists: () => false })).toEqual({
			kind: 'none'
		});
		expect(resolveService({ name: 'annoy-me', service: null }, { platform: 'win32', uid: 0, exists: existsIn(SYSTEM_UNIT) })).toEqual({
			kind: 'none'
		});
	});

	it('finds launchd agents and daemons on macOS', () => {
		const agent = detectInstalledService({
			platform: 'darwin',
			name: 'annoy-me',
			uid: 501,
			homeDir: '/Users/leo',
			exists: existsIn(agentPlist('/Users/leo'))
		});
		expect(agent).toEqual({
			kind: 'launchd',
			label: 'com.annoyme.annoy-me',
			plistPath: '/Users/leo/Library/LaunchAgents/com.annoyme.annoy-me.plist',
			domain: 'gui/501',
			needsRoot: false
		});
		expect(resolveService({ name: 'annoy-me', service: null }, { platform: 'darwin', uid: 501, homeDir: '/Users/leo', exists: existsIn(agentPlist('/Users/leo')) })).toEqual({
			kind: 'launchd',
			label: 'com.annoyme.annoy-me',
			plistPath: '/Users/leo/Library/LaunchAgents/com.annoyme.annoy-me.plist',
			domain: 'gui/501'
		});
		const daemonEnv = { platform: 'darwin', uid: 501, homeDir: '/Users/leo', exists: existsIn(daemonPlist) };
		expect(() => resolveService({ name: 'annoy-me', service: null }, daemonEnv)).toThrow(/run: sudo \.\/update\.sh/);
		expect(resolveService({ name: 'annoy-me', service: null }, { ...daemonEnv, uid: 0, homeDir: '/var/root' })).toMatchObject({
			kind: 'launchd',
			domain: 'system'
		});
	});

	it('validates explicit --service choices against platform, privileges and unit files', () => {
		const linuxUser = { platform: 'linux', uid: 1000, homeDir: '/home/leo', exists: existsIn(userUnit('/home/leo')) };
		expect(() => resolveService({ name: 'annoy-me', service: 'systemd' }, linuxUser)).toThrow(/No system-wide systemd unit/);
		expect(() =>
			resolveService({ name: 'annoy-me', service: 'systemd' }, { platform: 'linux', uid: 1000, exists: existsIn(SYSTEM_UNIT) })
		).toThrow(/run: sudo \.\/update\.sh/);
		expect(() =>
			resolveService({ name: 'annoy-me', service: 'systemd-user' }, { platform: 'linux', uid: 0, exists: existsIn(userUnit('/root')) })
		).toThrow(/without sudo/);
		expect(() =>
			resolveService({ name: 'annoy-me', service: 'systemd-user' }, { platform: 'linux', uid: 1000, homeDir: '/home/leo', exists: () => false })
		).toThrow(/No per-user systemd unit/);
		expect(() => resolveService({ name: 'annoy-me', service: 'systemd' }, { platform: 'win32', uid: 0, exists: () => true })).toThrow(/only available on Linux/);
		expect(() => resolveService({ name: 'annoy-me', service: 'launchd' }, { platform: 'linux', uid: 0, exists: () => true })).toThrow(/only available on macOS/);
		expect(resolveService({ name: 'annoy-me', service: 'none' }, { platform: 'linux', uid: 0, exists: () => true })).toEqual({ kind: 'none' });
	});
});

// ---------------------------------------------------------------------------------------------
// Flow: stop → deps → build → handoff → start → health
// ---------------------------------------------------------------------------------------------

const SERVICE = { kind: 'systemd', unit: 'annoy-me.service', unitPath: SYSTEM_UNIT };
const BUILD = {
	version: '0.1.2',
	commit: 'abc1234',
	commitSubject: 'chore(release): bump',
	commitDate: '',
	builtAt: '',
	buildId: 'b1',
	dirty: false
};
const SERVICE_INFO = {
	label: 'systemd (system service)',
	status: 'systemctl status annoy-me.service',
	logs: 'journalctl -u annoy-me.service -f',
	manualStart: 'sudo systemctl start annoy-me.service'
};

function harness(overrides: Record<string, unknown> = {}) {
	const calls: string[] = [];
	const deps = {
		log: () => {},
		step: () => {},
		warn: () => {},
		readEnv: () => ({ host: '127.0.0.1', port: 3000, hasEnvFile: true }),
		resolveService: () => SERVICE,
		stopService: () => {
			calls.push('stop');
			return 'stopped';
		},
		installDeps: () => {
			calls.push('install');
			return true;
		},
		build: () => {
			calls.push('build');
		},
		handFiles: () => {
			calls.push('handoff');
			return 'leo';
		},
		startService: () => {
			calls.push('start');
		},
		healthCheck: async () => {
			calls.push('health');
			return {
				ok: true,
				url: 'http://127.0.0.1:3000/api/v1/health',
				info: { status: 'ok', version: '0.1.2', commit: 'abc1234', buildId: 'b1' }
			};
		},
		buildInfo: () => BUILD,
		serviceInfo: () => SERVICE_INFO,
		logsForFailure: () => {
			calls.push('logs');
		},
		...overrides
	};
	return { calls, deps };
}

const OPTS = { name: 'annoy-me', service: null, skipInstall: false, help: false };

describe('updater flow', () => {
	it('stops the service, installs, builds, hands files over, starts it and health-checks in order', async () => {
		const { calls, deps } = harness();
		const result = await runUpdate(OPTS, deps);
		expect(calls).toEqual(['stop', 'install', 'build', 'handoff', 'start', 'health']);
		expect(result.started).toBe(true);
		expect(result.health?.info).toMatchObject({ version: '0.1.2', commit: 'abc1234' });
	});

	it('skips npm ci when dependencies are current, and with --skip-install', async () => {
		const calls: string[] = [];
		const current = harness({
			installDeps: () => {
				calls.push('install');
				return false;
			}
		});
		await runUpdate(OPTS, current.deps);
		expect(calls).toEqual(['install']);
		expect(current.calls).toEqual(['stop', 'build', 'handoff', 'start', 'health']);

		const skipped = harness();
		await runUpdate({ ...OPTS, skipInstall: true }, skipped.deps);
		expect(skipped.calls).toEqual(['stop', 'build', 'handoff', 'start', 'health']);
	});

	it('rebuilds only (no stop/start/health) when no service is installed', async () => {
		const { calls, deps } = harness({ resolveService: () => ({ kind: 'none' }) });
		const result = await runUpdate({ ...OPTS, service: 'none' }, deps);
		expect(calls).toEqual(['install', 'build', 'handoff']);
		expect(result.started).toBe(false);
		expect(result.health).toBeNull();
	});

	it('leaves the service stopped and explains how to recover when the build fails', async () => {
		const { calls, deps } = harness({
			build: () => {
				calls.push('build');
				throw new Error('vite build failed');
			}
		});
		await expect(runUpdate(OPTS, deps)).rejects.toThrow(/still stopped[\s\S]*sudo systemctl start annoy-me\.service/);
		expect(calls).toEqual(['stop', 'install', 'build']);
	});

	it('reports the logs (without the still-stopped hint) when the app does not answer after starting', async () => {
		const { calls, deps } = harness({
			healthCheck: async () => {
				calls.push('health');
				return { ok: false, url: 'http://127.0.0.1:3000/api/v1/health', error: 'fetch failed (ECONNREFUSED)', info: null };
			}
		});
		const error = await runUpdate(OPTS, deps).catch((err: Error) => err);
		expect(error).toBeInstanceOf(Error);
		expect(error.message).toMatch(/did not answer on http:\/\/127\.0\.0\.1:3000\/api\/v1\/health/);
		expect(error.message).toContain('journalctl -u annoy-me.service -f');
		expect(error.message).not.toContain('still stopped');
		expect(calls).toEqual(['stop', 'install', 'build', 'handoff', 'start', 'health', 'logs']);
	});

	it('raises an old BODY_SIZE_LIMIT (13M) to 100M before building, for videos', async () => {
		const calls: string[] = [];
		const { calls: order, deps } = harness({
			readEnv: () => ({ host: '127.0.0.1', port: 3000, hasEnvFile: true, needsBodyLimitBump: true }),
			bumpBodyLimit: () => {
				calls.push('bump');
			}
		});
		await runUpdate(OPTS, deps);
		expect(calls).toEqual(['bump']);
		expect(order).toEqual(['stop', 'install', 'build', 'handoff', 'start', 'health']);

		// A current .env needs no body-limit change.
		let bumped = false;
		const current = harness({
			readEnv: () => ({ host: '127.0.0.1', port: 3000, hasEnvFile: true, needsBodyLimitBump: false }),
			bumpBodyLimit: () => {
				bumped = true;
			}
		});
		await runUpdate(OPTS, current.deps);
		expect(bumped).toBe(false);
	});

	it('starts a service that was not running before the update', async () => {
		const { calls, deps } = harness({
			stopService: () => {
				calls.push('stop');
				return 'already-stopped';
			}
		});
		await runUpdate(OPTS, deps);
		expect(calls).toEqual(['stop', 'install', 'build', 'handoff', 'start', 'health']);
	});
});
