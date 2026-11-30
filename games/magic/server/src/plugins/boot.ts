/**
 * The first two steps: the state directory, then the fleet read. The kernel checks the bundle
 * between them; the boot clock keeps cardtable's names (`imports`, `bundle`).
 */
import { mkdirSync } from 'node:fs';
import { jsonLogger } from '@hadoku/service-kernel/log';
import { CONFIG } from '@hadoku/game-server/config';
import { fleetCli, primeFleet } from '@hadoku/game-server/play/placement/index';
import { reportingAlerts } from '@hadoku/game-server/telemetry';
import { MAGIC_CONFIG } from '../config.js';
import type { CardtablePlugin } from './state.js';

export const stateDirPlugin: CardtablePlugin = {
	name: 'state-dir',
	phase: 'config',
	setup(ctx) {
		mkdirSync(CONFIG.logDir, { recursive: true });
		ctx.bootPhase('imports');
	},
};

export const fleetPlugin: CardtablePlugin = {
	name: 'fleet',
	phase: 'bundle',
	setup(ctx) {
		ctx.bootPhase('bundle');
		// The claws' fleet read, started now so it runs beside the rest of the boot: a seat back after a
		// restart waits for its match to be adopted, and adopting waits on this read (`primeFleet`).
		ctx.state.placementLog = jsonLogger('cardtable-placement');
		ctx.state.primedFleet = MAGIC_CONFIG.playHosts === 'claws' ? primeFleet(fleetCli({ log: reportingAlerts(ctx.state.placementLog) })) : undefined;
	},
};
