// Pure helpers for the installer (no side effects, unit-tested in tests/install-script.test.ts):
// argument parsing, origin normalisation, .env line editing and the service file templates.

export const MIN_NODE_MAJOR = 26;

export const SERVICE_KINDS = ['systemd', 'systemd-user', 'launchd', 'none'];

export const INSTALL_HELP = `Annoy Me installer

Usage:
  ./install.sh [options]            (Linux / macOS — checks Node first)
  node scripts/install.mjs [options]

What it does:
  1. checks Node.js >= ${MIN_NODE_MAJOR}
  2. installs dependencies (npm ci; skipped when node_modules is already up to date)
  3. creates .env from .env.example (VAPID keys, ORIGIN, PORT, HOST, BODY_SIZE_LIMIT=100M);
     an existing .env is kept and only the keys you pass are updated
  4. creates the SQLite database + the two empty accounts (existing data is never touched)
  5. builds the app (npm run build)
  6. registers and starts the app as a service:
       Linux  -> systemd (system unit with sudo, or a user unit without root)
       macOS  -> launchd LaunchAgent
       Windows -> no automatic service (run "npm start")

Options:
  --origin <url>       Public https origin people open, e.g. https://annoy.example.com
                       (your Cloudflare Tunnel hostname). Saved as ORIGIN in .env.
  --port <number>      Local port the app listens on (default 3000, or existing PORT in .env)
  --host <address>     Local bind address (default 127.0.0.1 — keep it loopback behind the tunnel)
  --name <name>        Service name (default annoy-me)
  --service <kind>     systemd | systemd-user | launchd | none   (default: auto for this OS/user)
  --no-service         Same as --service none (just install, build and seed)
  --skip-install       Do not run npm ci
  --skip-build         Do not run npm run build
  -h, --help           Show this help
`;

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Validate and normalise a public origin to scheme://host[:port] (no trailing slash, no path). */
export function normalizeOrigin(raw) {
	const value = String(raw ?? '').trim();
	let url;
	try {
		url = new URL(value);
	} catch {
		throw new Error(`--origin must be a full URL like https://annoy.example.com (got "${value}")`);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new Error('--origin must start with https:// (or http:// only for local testing)');
	}
	if (url.username || url.password) {
		throw new Error('--origin must not contain a username or password');
	}
	if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
		throw new Error('--origin must be only the scheme, host and optional port (no path, query or #)');
	}
	if (url.hostname === '0.0.0.0' || url.hostname === '[::]' || url.hostname === '::') {
		throw new Error('--origin must be the public URL people open, not a listen address like 0.0.0.0');
	}
	return url.origin;
}

/**
 * Parse installer CLI arguments. Unknown options and bad values throw with a readable message.
 * Returns { origin, port, host, name, service, skipInstall, skipBuild, help }.
 */
export function parseInstallArgs(argv) {
	const opts = {
		origin: null,
		port: null,
		host: null,
		name: 'annoy-me',
		service: null,
		skipInstall: false,
		skipBuild: false,
		help: false
	};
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
			case '--origin':
				opts.origin = normalizeOrigin(take());
				break;
			case '--port': {
				const raw = take();
				const port = Number(raw);
				if (!Number.isInteger(port) || port < 1 || port > 65535) {
					throw new Error(`--port must be a whole number from 1 to 65535 (got "${raw}")`);
				}
				opts.port = port;
				break;
			}
			case '--host': {
				const host = take().trim();
				if (!host || /\s/.test(host)) throw new Error(`--host must be an address like 127.0.0.1 (got "${host}")`);
				opts.host = host;
				break;
			}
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
				if (!SERVICE_KINDS.includes(kind)) {
					throw new Error(`--service must be one of: ${SERVICE_KINDS.join(', ')} (got "${kind}")`);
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
			case '--skip-build':
				opts.skipBuild = true;
				break;
			default:
				throw new Error(`Unknown option: ${flag} (see --help)`);
		}
	}
	return opts;
}

/**
 * Set KEY=value in a .env text while keeping comments and everything else intact. Replaces the
 * first active `KEY=...` line; otherwise uncomments the first `# KEY=...` example line; otherwise
 * appends at the end. Always returns text ending in a single newline.
 */
export function upsertEnvValue(text, key, value) {
	const lines = String(text ?? '').split(/\r?\n/);
	const active = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=`);
	const commented = new RegExp(`^\\s*#\\s*${escapeRegExp(key)}\\s*=`);
	let activeIndex = -1;
	let commentedIndex = -1;
	for (let i = 0; i < lines.length; i += 1) {
		if (active.test(lines[i])) {
			activeIndex = i;
			break;
		}
		if (commentedIndex === -1 && commented.test(lines[i])) commentedIndex = i;
	}
	const replacement = `${key}=${value}`;
	if (activeIndex !== -1) lines[activeIndex] = replacement;
	else if (commentedIndex !== -1) lines[commentedIndex] = replacement;
	else {
		while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
		lines.push(replacement);
	}
	let out = lines.join('\n');
	if (!out.endsWith('\n')) out += '\n';
	return out;
}

/** Quote one ExecStart/WorkingDirectory value for a systemd unit (spaces, quotes, % and $). */
function systemdValue(value) {
	const escaped = String(value)
		.replace(/%/g, '%%')
		.replace(/\$/g, '$$$$');
	if (!/[\s"'\\]/.test(escaped)) return escaped;
	return `"${escaped.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Render a systemd unit for the app. `system: true` → /etc/systemd/system unit running as
 * `user` (WantedBy=multi-user.target); `system: false` → per-user unit (WantedBy=default.target,
 * no User= line). `.env` is loaded by Node itself (`--env-file-if-exists=.env`) so adapter-node
 * sees BODY_SIZE_LIMIT / PORT / HOST before it starts.
 */
export function renderSystemdUnit({
	nodePath,
	appDir,
	description = 'Annoy Me (private PWA for two)',
	user = null,
	group = null,
	system = true
}) {
	const exec = [nodePath, '--env-file-if-exists=.env', 'build'].map(systemdValue).join(' ');
	const lines = [
		'[Unit]',
		`Description=${description}`,
		'After=network-online.target',
		'Wants=network-online.target',
		'',
		'[Service]',
		'Type=simple'
	];
	if (system && user) lines.push(`User=${user}`);
	if (system && group) lines.push(`Group=${group}`);
	lines.push(
		`WorkingDirectory=${systemdValue(appDir)}`,
		'Environment=NODE_ENV=production',
		`ExecStart=${exec}`,
		'Restart=always',
		'RestartSec=3',
		'TimeoutStopSec=20',
		'NoNewPrivileges=true',
		'PrivateTmp=true',
		'ProtectSystem=full',
		'ProtectKernelTunables=true',
		'ProtectKernelModules=true',
		'ProtectControlGroups=true',
		'RestrictSUIDSGID=true',
		'LockPersonality=true',
		'',
		'[Install]',
		`WantedBy=${system ? 'multi-user.target' : 'default.target'}`,
		''
	);
	return lines.join('\n');
}

function xmlEscape(value) {
	return String(value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

/**
 * Render a launchd plist (LaunchAgent for a user, or LaunchDaemon when installed as root).
 * `.env` is loaded by Node itself (`--env-file-if-exists=.env`).
 */
export function renderLaunchdPlist({ label, nodePath, appDir, stdoutPath, stderrPath }) {
	const args = [nodePath, '--env-file-if-exists=.env', 'build'];
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${xmlEscape(label)}</string>
	<key>ProgramArguments</key>
	<array>
${args.map((arg) => `\t\t<string>${xmlEscape(arg)}</string>`).join('\n')}
	</array>
	<key>WorkingDirectory</key>
	<string>${xmlEscape(appDir)}</string>
	<key>EnvironmentVariables</key>
	<dict>
		<key>NODE_ENV</key>
		<string>production</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>StandardOutPath</key>
	<string>${xmlEscape(stdoutPath)}</string>
	<key>StandardErrorPath</key>
	<string>${xmlEscape(stderrPath)}</string>
</dict>
</plist>
`;
}
