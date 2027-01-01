// Pure helpers for the updater (no side effects, unit-tested in tests/update.test.ts):
// argument parsing, finding the installed service for this checkout and the local probe URL.

export const UPDATE_SERVICE_KINDS = ['systemd', 'systemd-user', 'launchd', 'none'];

export const UPDATE_HELP = `Annoy Me updater

Usage:
  ./update.sh [options]             (Linux / macOS — finds Node via nvm if needed)
  sudo ./update.sh [options]        (when the app runs as a system-wide service)
  node scripts/update.mjs [options]

What it does (run it after "git pull"):
  1. finds the installed service for this checkout (systemd system/user unit or launchd)
  2. stops it, so build/ is not being read while it is replaced
  3. runs npm ci when package-lock.json changed since the last install
  4. rebuilds the app (npm run build)
  5. hands build/, node_modules/, .svelte-kit/, .env, data/ and backups/ back to the service
     user when run through sudo (so the service can read and write them)
  6. starts the service again, waits for /api/v1/health and prints the version + commit the
     running server reports

Options:
  --name <name>        Service name (default annoy-me)
  --service <kind>     auto | systemd | systemd-user | launchd | none
                       (default: auto — detect the installed service)
  --no-service         Same as --service none (rebuild only; stop/start the app yourself)
  --skip-install       Do not run npm ci (rebuild with the existing node_modules)
  -h, --help           Show this help
`;

/**
 * Parse updater CLI arguments. Unknown options and bad values throw with a readable message.
 * Returns { name, service, skipInstall, help }; `service: null` means auto-detect.
 */
export function parseUpdateArgs(argv) {
	const opts = { name: 'annoy-me', service: null, skipInstall: false, help: false };
	const readValue = (flag, inline, next) => {
		const value = inline !== undefined ? inline : next;
		if (value === undefined || value === '' || (inline === undefined && value.startsWith('--'))) {
			throw new Error(`${flag} needs a value (see --help)`);
		}
		return value;
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '-h' || arg === '--help') {
			opts.help = true;
			continue;
		}
		if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg} (see --help)`);
		const eq = arg.indexOf('=');
		const flag = eq === -1 ? arg : arg.slice(0, eq);
		const inline = eq === -1 ? undefined : arg.slice(eq + 1);
		const take = () => {
			if (inline !== undefined) return readValue(flag, inline);
			i += 1;
			return readValue(flag, undefined, argv[i]);
		};
		switch (flag) {
			case '--name': {
				const name = take();
				if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,40}$/.test(name)) {
					throw new Error('--name may contain only letters, digits, ".", "_" and "-" (max 41 chars)');
				}
				opts.name = name;
				break;
			}
			case '--service': {
				const kind = take();
				if (kind === 'auto') {
					opts.service = null;
					break;
				}
				if (!UPDATE_SERVICE_KINDS.includes(kind)) {
					throw new Error(`--service must be one of: auto, ${UPDATE_SERVICE_KINDS.join(', ')} (got "${kind}")`);
				}
				opts.service = kind;
				break;
			}
			case '--no-service':
				opts.service = 'none';
				break;
			case '--skip-install':
				opts.skipInstall = true;
				break;
			default:
				throw new Error(`Unknown option: ${flag} (see --help)`);
		}
	}
	return opts;
}

/** Host to probe for the local health check (loopback for wildcard binds, brackets for IPv6). */
export function localProbeHost(host) {
	if (!host || host === '0.0.0.0' || host === '::' || host === '[::]') return '127.0.0.1';
	if (host.includes(':') && !host.startsWith('[')) return `[${host}]`;
	return host;
}

/**
 * Find the service installed for this checkout, from the unit/plist files on disk.
 * Returns null when nothing is installed, or one of:
 *   { kind: 'systemd', unit, unitPath, needsRoot: true }
 *   { kind: 'systemd-user', unit, unitPath, needsRoot: false }
 *   { kind: 'systemd-other-user', user, unit, unitPath }      (root via sudo; unit lives in SUDO_USER's home)
 *   { kind: 'launchd', label, plistPath, domain, needsRoot }
 *   { kind: 'launchd-other-user', user, label, plistPath }
 */
export function detectInstalledService({
	platform,
	name,
	uid = 0,
	homeDir = '',
	sudoUser = null,
	sudoHome = null,
	exists = () => false
}) {
	const isRoot = uid === 0;
	if (platform === 'linux') {
		const unit = `${name}.service`;
		const systemPath = `/etc/systemd/system/${unit}`;
		if (exists(systemPath)) return { kind: 'systemd', unit, unitPath: systemPath, needsRoot: true };
		const userUnitPath = (home) => `${home}/.config/systemd/user/${unit}`;
		if (!isRoot) {
			const userPath = userUnitPath(homeDir);
			if (exists(userPath)) return { kind: 'systemd-user', unit, unitPath: userPath, needsRoot: false };
		} else if (sudoUser && sudoHome) {
			const other = userUnitPath(sudoHome);
			if (exists(other)) return { kind: 'systemd-other-user', user: sudoUser, unit, unitPath: other };
		}
		return null;
	}
	if (platform === 'darwin') {
		const label = `com.annoyme.${name}`;
		const daemonPath = `/Library/LaunchDaemons/${label}.plist`;
		if (exists(daemonPath)) return { kind: 'launchd', label, plistPath: daemonPath, domain: 'system', needsRoot: true };
		const agentPath = (home) => `${home}/Library/LaunchAgents/${label}.plist`;
		if (!isRoot) {
			const path = agentPath(homeDir);
			if (exists(path)) return { kind: 'launchd', label, plistPath: path, domain: `gui/${uid}`, needsRoot: false };
		} else if (sudoUser && sudoHome) {
			const other = agentPath(sudoHome);
			if (exists(other)) return { kind: 'launchd-other-user', user: sudoUser, label, plistPath: other };
		}
		return null;
	}
	return null;
}

/**
 * Resolve which service the updater should stop/start. With an explicit `--service` the unit/plist
 * must exist; with auto-detection the installed one is used and wrong-privilege situations throw
 * a message telling the user exactly how to run the updater. Returns { kind: 'none' } when this
 * checkout has no service (e.g. Windows or a manual `npm start` install).
 */
export function resolveService(
	opts,
	{ platform, uid = 0, homeDir = '', sudoUser = null, sudoHome = null, exists = () => false }
) {
	const requested = opts.service;
	if (requested === 'none') return { kind: 'none' };
	if (requested === 'systemd') {
		if (platform !== 'linux') throw new Error('--service systemd is only available on Linux');
		const unit = `${opts.name}.service`;
		const unitPath = `/etc/systemd/system/${unit}`;
		if (!exists(unitPath)) {
			throw new Error(`No system-wide systemd unit at ${unitPath}. Install it first with: sudo ./install.sh --origin https://…`);
		}
		if (uid !== 0) throw new Error(`This is a system-wide systemd service (${unitPath}) — run: sudo ./update.sh`);
		return { kind: 'systemd', unit, unitPath };
	}
	if (requested === 'systemd-user') {
		if (platform !== 'linux') throw new Error('--service systemd-user is only available on Linux');
		if (uid === 0) throw new Error('--service systemd-user is a per-user service — run ./update.sh without sudo');
		const unit = `${opts.name}.service`;
		const unitPath = `${homeDir}/.config/systemd/user/${unit}`;
		if (!exists(unitPath)) {
			throw new Error(`No per-user systemd unit at ${unitPath}. Install it first with: ./install.sh --origin https://…`);
		}
		return { kind: 'systemd-user', unit, unitPath };
	}
	if (requested === 'launchd') {
		if (platform !== 'darwin') throw new Error('--service launchd is only available on macOS');
		const label = `com.annoyme.${opts.name}`;
		const isRoot = uid === 0;
		const plistPath = isRoot
			? `/Library/LaunchDaemons/${label}.plist`
			: `${homeDir}/Library/LaunchAgents/${label}.plist`;
		if (!exists(plistPath)) {
			throw new Error(`No launchd plist at ${plistPath}. Install it first with: ./install.sh --origin https://…`);
		}
		return { kind: 'launchd', label, plistPath, domain: isRoot ? 'system' : `gui/${uid}` };
	}

	const detected = detectInstalledService({ platform, name: opts.name, uid, homeDir, sudoUser, sudoHome, exists });
	if (!detected) return { kind: 'none' };
	if (detected.kind === 'systemd') {
		if (uid !== 0) throw new Error(`This install runs as a system-wide service (${detected.unitPath}) — run: sudo ./update.sh`);
		return { kind: 'systemd', unit: detected.unit, unitPath: detected.unitPath };
	}
	if (detected.kind === 'systemd-user') {
		return { kind: 'systemd-user', unit: detected.unit, unitPath: detected.unitPath };
	}
	if (detected.kind === 'systemd-other-user') {
		throw new Error(
			`This install uses a per-user service for ${detected.user} (${detected.unitPath}). Run ./update.sh as ${detected.user} (without sudo), or switch to a system-wide service with: sudo ./install.sh --origin https://…`
		);
	}
	if (detected.kind === 'launchd') {
		if (detected.needsRoot && uid !== 0) {
			throw new Error(`This install runs as a system LaunchDaemon (${detected.plistPath}) — run: sudo ./update.sh`);
		}
		return { kind: 'launchd', label: detected.label, plistPath: detected.plistPath, domain: detected.domain };
	}
	if (detected.kind === 'launchd-other-user') {
		throw new Error(
			`This install uses a per-user LaunchAgent for ${detected.user} (${detected.plistPath}). Run ./update.sh as ${detected.user} (without sudo).`
		);
	}
	return { kind: 'none' };
}
