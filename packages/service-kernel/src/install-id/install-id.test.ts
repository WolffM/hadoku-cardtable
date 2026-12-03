import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { monitoringSink } from '../telemetry/telemetry.ts';
import { installHeaders, resetInstallHeaders } from './index.ts';

const ID = '0123456789abcdef0123456789abcdef';
let dir: string;

/** A config home whose `hadoku/install-id` holds `content`, or no file at all. */
function configHome(content: string | null): string {
	const home = join(dir, 'config');
	mkdirSync(join(home, 'hadoku'), { recursive: true });
	if (content !== null) writeFileSync(join(home, 'hadoku', 'install-id'), content);
	return home;
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'kernel-install-id-'));
	resetInstallHeaders();
});

afterEach(() => {
	vi.unstubAllEnvs();
	resetInstallHeaders();
	rmSync(dir, { recursive: true, force: true });
});

describe('installHeaders', () => {
	it('reads the id under XDG_CONFIG_HOME, trimmed', () => {
		vi.stubEnv('XDG_CONFIG_HOME', configHome(`${ID}\n`));
		expect(installHeaders()).toEqual({ 'X-Hadoku-Install': ID });
	});

	it('defaults to ~/.config when XDG_CONFIG_HOME is unset', () => {
		vi.stubEnv('XDG_CONFIG_HOME', '');
		vi.stubEnv('HOME', dir);
		mkdirSync(join(dir, '.config', 'hadoku'), { recursive: true });
		writeFileSync(join(dir, '.config', 'hadoku', 'install-id'), ID);
		expect(installHeaders()).toEqual({ 'X-Hadoku-Install': ID });
	});

	it('sends nothing when there is no file', () => {
		vi.stubEnv('XDG_CONFIG_HOME', configHome(null));
		expect(installHeaders()).toEqual({});
	});

	it.each([
		['too short', ID.slice(1)],
		['uppercase', ID.toUpperCase()],
		['not hex', `${ID.slice(1)}g`],
		['two ids', `${ID}\n${ID}`],
		['empty', ''],
	])('sends nothing for a malformed id (%s)', (_, content) => {
		vi.stubEnv('XDG_CONFIG_HOME', configHome(content));
		expect(installHeaders()).toEqual({});
	});

	it('reads the file once per process', () => {
		const home = configHome(ID);
		vi.stubEnv('XDG_CONFIG_HOME', home);
		expect(installHeaders()).toEqual({ 'X-Hadoku-Install': ID });
		rmSync(join(home, 'hadoku', 'install-id'));
		expect(installHeaders()).toEqual({ 'X-Hadoku-Install': ID });
		resetInstallHeaders();
		expect(installHeaders()).toEqual({});
	});

	it('rides beside the key on a real request the telemetry sink makes', async () => {
		vi.stubEnv('XDG_CONFIG_HOME', configHome(ID));
		const got: IncomingHttpHeaders[] = [];
		const server = createServer((req, res) => {
			got.push(req.headers);
			res.writeHead(204).end();
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		try {
			const sink = monitoringSink({
				baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
				serviceKey: 'svc-key',
				serviceKeyEnvVar: 'GAME_SERVICE_KEY',
				service: 'game',
				site: 'prod',
				log: () => {},
			});
			sink('caller-first-seen', { userId: 'u1' });
			await vi.waitFor(() => expect(got).toHaveLength(1));
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
		expect(got[0]).toMatchObject({ 'x-user-key': 'svc-key', 'x-hadoku-install': ID });
	});
});
