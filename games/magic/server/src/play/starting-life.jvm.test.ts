/**
 * A room ruleset's starting life, against a real Forge.
 *
 * `POST /api/play/matches`'s body carries `startingLife` (`StartMatchBodySchema`), `parseStartBody`
 * puts it on the spec, `bridgeConfig` spreads the spec onto the bridge's config, and
 * `PlayBridge.java`'s `MatchContext` reads it and sets it on every `RegisteredPlayer` before
 * Forge builds the game (`Game` reads `RegisteredPlayer.getStartingLife`). This file starts a
 * match from the body, exactly as the route parses it, and reads both seats' life from the first
 * state Forge sends; without the field the same deal starts at Forge's 20.
 *
 * SKIPS without a Forge build, like every `*.jvm.test.ts`. A skip is not a pass. To run it:
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/starting-life.jvm.test.ts \
 *     --pool=forks --poolOptions.forks.singleFork=true
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { jvmHostFactory as jvmHostFactoryGeneric } from '@hadoku/game-server/play/host';
import { jvmHostConfig, liveJvmCount } from '@hadoku/game-server/play/local-jvm';
import type { BridgeCommand, BridgeLine } from './bridge-protocol.js';
import { createMatchRegistry } from './match.js';
import { parseStartBody } from './socket.js';
import { BRIDGE_SOURCE } from '../root.js';

const jvmHostFactory = (config: Parameters<typeof jvmHostFactoryGeneric>[0], options?: Parameters<typeof jvmHostFactoryGeneric>[1]) =>
	jvmHostFactoryGeneric<BridgeLine, BridgeCommand>(config, options);

const available = jvmHostConfig(BRIDGE_SOURCE);
const title = available.ok ? 'starting life, against real Forge' : `starting life, against real Forge — SKIPPED: ${available.reason}`;

async function waitUntil(predicate: () => boolean, label: string, timeoutMs: number): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
		await new Promise((r) => setTimeout(r, 50));
	}
}

function precon(name: string): string {
	if (!available.ok) throw new Error('unreachable');
	return readFileSync(join(available.config.res, 'quest', 'precons', `${name}.dck`), 'utf8');
}

/** One cold match started from `body`, run to the first state that names both seats' life: those two totals. */
async function firstLife(body: Record<string, unknown>): Promise<[number | null, number | null]> {
	if (!available.ok) throw new Error('unreachable');
	const parsed = parseStartBody({ decks: [precon('Spirit Flames'), precon('Decay')], ...body });
	if (!parsed.ok) throw new Error(parsed.error);
	const jvm = jvmHostFactory(available.config, { warm: false, log: () => {} });
	try {
		const registry = createMatchRegistry({ host: (id, s, events) => jvm(id, s, events), log: () => {}, overGraceMs: 60_000, emit: () => {} });
		const match = registry.create({ ...parsed.spec, seed: 20261130 });
		expect(await match.whenRunning(120_000)).toEqual({ ok: true });
		await waitUntil(() => (match.live()?.life ?? [null, null]).every((n) => n !== null), 'both seats\' life', 60_000);
		const life = match.live()?.life ?? [null, null];
		match.stop();
		return life;
	} finally {
		jvm.reapOnExit();
		await waitUntil(() => liveJvmCount() === 0, 'the JVM to exit', 20_000);
	}
}

describe.skipIf(!available.ok)(title, () => {
	it('a body with startingLife 3 starts both seats at 3', async () => {
		await expect(firstLife({ startingLife: 3 })).resolves.toEqual([3, 3]);
	}, 180_000);

	it('the same deal without it starts both at Forge\'s 20', async () => {
		await expect(firstLife({})).resolves.toEqual([20, 20]);
	}, 180_000);
});
