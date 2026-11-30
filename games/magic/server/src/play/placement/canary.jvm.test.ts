/**
 * The quarantine canary (`coordinator.ts`'s `frameCanary`) on a real bridge: the one match that lets a
 * failed claw take matches again, so a canary that cannot pass keeps every failed claw out for good.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { jvmHostFactory as jvmHostFactoryGeneric, type JvmHostFactory } from '@hadoku/game-server/play/host';
import { jvmHostConfig } from '@hadoku/game-server/play/local-jvm';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
const jvmHostFactory = (config: Parameters<typeof jvmHostFactoryGeneric>[0], options?: Parameters<typeof jvmHostFactoryGeneric>[1]) => jvmHostFactoryGeneric<BridgeLine, BridgeCommand>(config, options);
import { frameCanary } from '@hadoku/game-server/play/placement/coordinator';
import { BRIDGE_SOURCE } from '../../root.js';

const available = jvmHostConfig(BRIDGE_SOURCE, { ...process.env, CARDTABLE_PLAY_WARM_JVM: '0' });
const title = available.ok ? 'the quarantine canary on a real bridge' : `the quarantine canary on a real bridge — SKIPPED: ${available.reason}`;

describe.skipIf(!available.ok)(title, () => {
	let pool: JvmHostFactory<BridgeLine, BridgeCommand> | null = null;
	afterEach(() => {
		pool?.close();
		pool = null;
	});

	it('passes on a healthy JVM: its match reaches a first frame', async () => {
		if (!available.ok) return;
		pool = jvmHostFactory(available.config, { warm: true });
		const why = await frameCanary(90_000)('local', pool);
		expect(why).toBeNull();
	}, 120_000);
});
