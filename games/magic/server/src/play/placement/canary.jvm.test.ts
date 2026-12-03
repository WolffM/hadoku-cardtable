/**
 * The quarantine canary (`coordinator.ts`'s `frameCanary`) on a real bridge: the one match that lets a
 * failed claw take matches again, so a canary that cannot pass keeps every failed claw out for good.
 */

import { afterEach, expect, it } from 'vitest';

import { type JvmHostFactory } from '@hadoku/game-server/play/host';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
import { frameCanary } from '@hadoku/game-server/play/placement/coordinator';
import { forgeDescribe, forgeJvmHostFactory } from '../scenario.js';

forgeDescribe('the quarantine canary on a real bridge', (config) => {
	let pool: JvmHostFactory<BridgeLine, BridgeCommand> | null = null;
	afterEach(() => {
		pool?.close();
		pool = null;
	});

	it('passes on a healthy JVM: its match reaches a first frame', async () => {
		pool = forgeJvmHostFactory(config, { warm: true });
		const why = await frameCanary(90_000)('local', pool);
		expect(why).toBeNull();
	}, 120_000);
});
