import { describe, expect, it } from 'vitest';
import {
	normalizeOrigin,
	parseInstallArgs,
	renderLaunchdPlist,
	renderSystemdUnit,
	upsertEnvValue
} from '../scripts/install-lib.mjs';

describe('installer CLI arguments', () => {
	it('defaults to no origin/service override and the annoy-me service name', () => {
		const opts = parseInstallArgs([]);
		expect(opts).toEqual({
			origin: null,
			port: null,
			host: null,
			name: 'annoy-me',
			service: null,
			skipInstall: false,
			skipBuild: false,
			help: false
		});
	});

	it('parses flags in both "--flag value" and "--flag=value" form', () => {
		const opts = parseInstallArgs([
			'--origin=https://annoy.example.com/',
			'--port',
			'4100',
			'--host=127.0.0.1',
			'--name',
			'annoy-prod',
			'--service',
			'systemd',
			'--skip-install',
			'--skip-build'
		]);
		expect(opts.origin).toBe('https://annoy.example.com');
		expect(opts.port).toBe(4100);
		expect(opts.host).toBe('127.0.0.1');
		expect(opts.name).toBe('annoy-prod');
		expect(opts.service).toBe('systemd');
		expect(opts.skipInstall).toBe(true);
		expect(opts.skipBuild).toBe(true);
		expect(parseInstallArgs(['--no-service']).service).toBe('none');
		expect(parseInstallArgs(['--help']).help).toBe(true);
	});

	it('rejects unknown options and bad values with readable messages', () => {
		expect(() => parseInstallArgs(['--bogus'])).toThrow(/Unknown option: --bogus/);
		expect(() => parseInstallArgs(['origin'])).toThrow(/Unexpected argument/);
		expect(() => parseInstallArgs(['--origin'])).toThrow(/--origin needs a value/);
		expect(() => parseInstallArgs(['--port', '99999'])).toThrow(/--port must be/);
		expect(() => parseInstallArgs(['--port', 'abc'])).toThrow(/--port must be/);
		expect(() => parseInstallArgs(['--service', 'docker'])).toThrow(/--service must be one of/);
		expect(() => parseInstallArgs(['--name', 'bad name!'])).toThrow(/--name may contain/);
		expect(() => parseInstallArgs(['--host', 'two words'])).toThrow(/--host must be/);
	});
});

describe('origin normalisation', () => {
	it('accepts https origins and strips trailing slashes / default ports', () => {
		expect(normalizeOrigin('https://annoy.example.com/')).toBe('https://annoy.example.com');
		expect(normalizeOrigin('  https://Annoy.Example.com:443/  ')).toBe('https://annoy.example.com');
		expect(normalizeOrigin('http://localhost:3000')).toBe('http://localhost:3000');
		expect(normalizeOrigin('https://annoy.example.com:8443')).toBe('https://annoy.example.com:8443');
	});

	it('rejects paths, credentials, other schemes and listen addresses', () => {
		expect(() => normalizeOrigin('annoy.example.com')).toThrow(/full URL/);
		expect(() => normalizeOrigin('https://annoy.example.com/app')).toThrow(/scheme, host/);
		expect(() => normalizeOrigin('https://annoy.example.com/?x=1')).toThrow(/scheme, host/);
		expect(() => normalizeOrigin('https://user:pw@annoy.example.com')).toThrow(/username or password/);
		expect(() => normalizeOrigin('ftp://annoy.example.com')).toThrow(/must start with https/);
		expect(() => normalizeOrigin('http://0.0.0.0:3000')).toThrow(/listen address/);
	});
});

describe('.env editing', () => {
	const sample = [
		'# sample file',
		'ORIGIN=http://localhost:5173',
		'DATA_DIR=./data',
		'# adapter-node body limit',
		'# BODY_SIZE_LIMIT=13M',
		'VAPID_PUBLIC_KEY=',
		''
	].join('\n');

	it('replaces an active value in place and keeps everything else', () => {
		const out = upsertEnvValue(sample, 'ORIGIN', 'https://annoy.example.com');
		expect(out).toContain('ORIGIN=https://annoy.example.com\n');
		expect(out).not.toContain('ORIGIN=http://localhost:5173');
		expect(out).toContain('# sample file\n');
		expect(out).toContain('DATA_DIR=./data\n');
		expect(out.endsWith('\n')).toBe(true);
	});

	it('uncomments the first example line for a key that is not active yet', () => {
		const out = upsertEnvValue(sample, 'BODY_SIZE_LIMIT', '13M');
		expect(out).toContain('\nBODY_SIZE_LIMIT=13M\n');
		expect(out).not.toContain('# BODY_SIZE_LIMIT');
		expect(out).toContain('# adapter-node body limit\n');
	});

	it('fills an empty key and appends unknown keys at the end', () => {
		const filled = upsertEnvValue(sample, 'VAPID_PUBLIC_KEY', 'abc123');
		expect(filled).toContain('\nVAPID_PUBLIC_KEY=abc123\n');
		const added = upsertEnvValue(sample, 'PORT', '3000');
		expect(added.endsWith('PORT=3000\n')).toBe(true);
		expect(added).toContain('VAPID_PUBLIC_KEY=\n');
		// Applying a second time updates the appended line instead of duplicating it.
		const again = upsertEnvValue(added, 'PORT', '4100');
		expect(again.match(/^PORT=/gm)).toHaveLength(1);
		expect(again.endsWith('PORT=4100\n')).toBe(true);
	});
});

describe('systemd unit', () => {
	it('renders a system unit that loads .env through Node and runs as the given user', () => {
		const unit = renderSystemdUnit({
			nodePath: '/usr/bin/node',
			appDir: '/opt/annoy',
			user: 'annoy',
			group: 'annoy',
			system: true
		});
		expect(unit).toContain('Description=Annoy Me (private PWA for two)');
		expect(unit).toContain('After=network-online.target');
		expect(unit).toContain('User=annoy');
		expect(unit).toContain('Group=annoy');
		expect(unit).toContain('WorkingDirectory=/opt/annoy');
		expect(unit).toContain('Environment=NODE_ENV=production');
		expect(unit).toContain('ExecStart=/usr/bin/node --env-file-if-exists=.env build');
		expect(unit).toContain('Restart=always');
		expect(unit).toContain('NoNewPrivileges=true');
		expect(unit).toContain('ProtectSystem=full');
		expect(unit).not.toContain('ReadWritePaths');
		expect(unit).toContain('[Install]\nWantedBy=multi-user.target\n');
	});

	it('renders a per-user unit without User/Group and with default.target', () => {
		const unit = renderSystemdUnit({ nodePath: '/home/leo/.nvm/node', appDir: '/home/leo/annoy', system: false });
		expect(unit).not.toContain('User=');
		expect(unit).not.toContain('Group=');
		expect(unit).toContain('WantedBy=default.target');
		expect(unit).toContain('ExecStart=/home/leo/.nvm/node --env-file-if-exists=.env build');
	});

	it('quotes paths with spaces and escapes % and $ for systemd', () => {
		const unit = renderSystemdUnit({
			nodePath: '/opt/My Node/bin/node',
			appDir: '/srv/annoy 100%/app',
			user: 'annoy',
			system: true
		});
		expect(unit).not.toContain('\\x20');
		expect(unit).toContain('WorkingDirectory="/srv/annoy 100%%/app"');
		expect(unit).toContain('ExecStart="/opt/My Node/bin/node" --env-file-if-exists=.env build');
		const dollar = renderSystemdUnit({ nodePath: '/usr/bin/node', appDir: '/srv/$app', user: 'annoy', system: true });
		expect(dollar).toContain('WorkingDirectory=/srv/$$app');
	});
});

describe('launchd plist', () => {
	it('renders a LaunchAgent that runs the built app and keeps it alive', () => {
		const plist = renderLaunchdPlist({
			label: 'com.annoyme.annoy-me',
			nodePath: '/usr/local/bin/node',
			appDir: '/Users/leo/annoy',
			stdoutPath: '/Users/leo/annoy/logs/annoy-me.out.log',
			stderrPath: '/Users/leo/annoy/logs/annoy-me.err.log'
		});
		expect(plist.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
		expect(plist).toContain('<key>Label</key>\n\t<string>com.annoyme.annoy-me</string>');
		expect(plist).toContain(
			'<key>ProgramArguments</key>\n\t<array>\n\t\t<string>/usr/local/bin/node</string>\n\t\t<string>--env-file-if-exists=.env</string>\n\t\t<string>build</string>\n\t</array>'
		);
		expect(plist).toContain('<key>WorkingDirectory</key>\n\t<string>/Users/leo/annoy</string>');
		expect(plist).toContain('<key>RunAtLoad</key>\n\t<true/>');
		expect(plist).toContain('<key>KeepAlive</key>\n\t<true/>');
		expect(plist).toContain('<string>/Users/leo/annoy/logs/annoy-me.out.log</string>');
	});

	it('escapes XML special characters in paths', () => {
		const plist = renderLaunchdPlist({
			label: 'com.annoyme.test',
			nodePath: '/opt/a&b/node',
			appDir: '/Users/leo/<annoy>',
			stdoutPath: '/tmp/out.log',
			stderrPath: '/tmp/err.log'
		});
		expect(plist).toContain('<string>/opt/a&amp;b/node</string>');
		expect(plist).toContain('<string>/Users/leo/&lt;annoy&gt;</string>');
	});
});
