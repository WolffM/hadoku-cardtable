/**
 * Placement across hosts (`CARDTABLE_PLAY_HOSTS=claws`): which claw runs each match, failover when
 * one fails, and the alerts.
 *
 *   coordinator.ts  the factory: hosts, placement, failover, planned moves, restart grace
 *   rules.ts        eligibility, ranking and the backstop, pure
 *   fleet.ts        fleet-manager's status, read through its CLI
 *   alerts.ts       Discord, one message per incident
 *   restore.ts      `MatchRegistry.restore` behind the `Restorer` seam
 */

import type { JvmHostConfig } from '../local-jvm.js';
import { hostPressureFile, readHostPressure } from '@hadoku/service-kernel/capacity';

import { report } from '../../telemetry.js';
import { LinkGroup } from '../remote/client.js';
import { connectRemoteHost } from '../remote/index.js';
import { Alerts, discordSink } from './alerts.js';
import { placement, type Placement, type PlacementOptions } from './coordinator.js';
import { fleetCli, type FleetSource } from './fleet.js';

export { fleetCli, primeFleet } from './fleet.js';

export { registryRestorer } from './restore.js';
export type { HostsView, Placement } from './coordinator.js';

export interface ClawPlacementOptions {
	webhook: string;
	forceFile: string;
	restartGraceMs: number;
	log: (entry: Record<string, unknown>) => void;
	/** The fleet to read; default fleet-manager's CLI. `index.ts` passes one primed at boot (`primeFleet`). */
	fleet?: FleetSource;
	/** The draft bot service on the claws (`PlacementOptions.draftbots`). Inert for L/C: never mentions either. */
	draftbots: PlacementOptions<{ t: string }, { t: string }>['draftbots'];
}

/** The production wiring: fleet-manager's CLI, the agents on the claws, Discord. */
export function clawPlacement<L extends { t: string }, C extends { t: string }>(config: JvmHostConfig, opts: ClawPlacementOptions): Placement<L, C> {
	// One group for every claw's link: a silence they all share is this host's (`LinkGroup`). Each
	// stall is named once, quietly, with what fleet-manager says of the host's pressure.
	const pressureFile = hostPressureFile();
	const links = new LinkGroup((stall) => {
		const hostPressure = readHostPressure(pressureFile, Date.now());
		opts.log({ evt: 'host-stall', ...stall, hostPressure });
		report('host-stall', { ...stall, hostPressure: { ...hostPressure } }, 'info');
	});
	return placement<L, C>({
		config,
		fleet: opts.fleet ?? fleetCli({ log: opts.log }),
		connect: (node, port) => connectRemoteHost(node, config, process.env, { group: links, ...(port === null ? {} : { port }) }),
		alerts: new Alerts({ sink: opts.webhook === '' ? null : discordSink(opts.webhook), log: opts.log }),
		forceFile: opts.forceFile,
		restartGraceMs: opts.restartGraceMs,
		log: opts.log,
		draftbots: opts.draftbots,
	});
}
