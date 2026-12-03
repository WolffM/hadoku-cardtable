/**
 * This machine's installation id as the `X-Hadoku-Install` header, sent beside `X-User-Key` on
 * every keyed request to the edge (`https://hadoku.me/...`).
 *
 * The edge pages the operator when a key is used from a network it has not seen for that identity,
 * unless the request carries an installation id it already knows, and the production host's VPN
 * exit changes: a keyed call from it without the id re-paged on every change. dev-vault creates the id at
 * `$XDG_CONFIG_HOME/hadoku/install-id` (default `~/.config/hadoku/install-id`); this only reads
 * it, once per process. No file, or one that is not 32 lowercase hex characters, sends nothing.
 * Same contract as hadoku_site's `packages/logger/src/install-id.ts`.
 *
 * Never log the id, and never send it anywhere the key is not going.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const INSTALL_ID = /^[0-9a-f]{32}$/;

let cached: Readonly<Record<string, string>> | undefined;

export function installHeaders(): Readonly<Record<string, string>> {
	if (cached !== undefined) return cached;
	const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
	const path = join(base, 'hadoku', 'install-id');
	let id = '';
	try {
		id = readFileSync(path, 'utf8').trim();
	} catch (err) {
		// No file is the normal case off a dev machine; one that exists but cannot be read is worth saying.
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[install-id] cannot read ${path}: ${(err as Error).message}`);
	}
	cached = INSTALL_ID.test(id) ? { 'X-Hadoku-Install': id } : {};
	return cached;
}

/** Tests only: forget the id read so far. */
export function resetInstallHeaders(): void {
	cached = undefined;
}
