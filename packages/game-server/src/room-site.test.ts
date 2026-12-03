/**
 * The room-site kit's two seams: a game type's contract is `room/room-type.ts`'s, not the lobby
 * class's file's, and the site's own plugins take the platform's `SiteState` (`room-site.ts`), never
 * a game's state (what they may read of it, tsc checks).
 */
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import * as lobbyModule from './room/lobby.ts';
import * as roomTypeModule from './room/room-type.ts';

const SITE_PLUGINS = fileURLToPath(new URL('../../../apps/server/src/plugins/', import.meta.url));

describe('the room-site kit', () => {
	it("a game type's contract is exported by room-type.ts, and the lobby's file exports none of it", () => {
		for (const name of ['plainRoomType', 'hostedRoomType', 'MATCH_LIVE'] as const) {
			expect(roomTypeModule[name], name).toBeDefined();
			expect(Object.keys(lobbyModule), name).not.toContain(name);
		}
	});

	it("the site's own plugins import nothing of Magic's", async () => {
		const files = (await readdir(SITE_PLUGINS)).filter((f) => f.endsWith('.ts') && !f.includes('.test.') && f !== 'index.ts');
		expect(files.length).toBeGreaterThanOrEqual(3);
		const magic: string[] = [];
		for (const file of files) if (/from '@hadoku\/magic-server\//.test(await readFile(`${SITE_PLUGINS}${file}`, 'utf8'))) magic.push(file);
		expect(magic).toEqual([]);
	});
});
