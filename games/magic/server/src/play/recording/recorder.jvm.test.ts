/**
 * §C, "Done when" (`docs/planning/wave77-2026-10-27.md`): a real match, through
 * the wrapped host factory and the registry's own `emit`, against actual
 * Forge — never the engine's own behaviour.
 * This proves only the plumbing: every act Forge applied (its `applied` echo) and every
 * answer sent to an ask comes back out of the action log as one `cmd` line, and every envelope the
 * registry emits for `WATCHER_SEAT` comes back out of the public stream as
 * one `env` line, byte for byte. A handful of real commands is enough to show
 * that — the test does not play, or need, a finished game.
 *
 * A match the server hands over on its way down (a deploy) is recorded whole by the next one: its
 * recorder wraps `attach` too, and the replay that rebuilds the match feeds the recording from the
 * game's first line.
 */

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { ClientFrameSchema } from '@hadoku/forge-wire';
import type { ServerEnvelope } from '@hadoku/shared';

import { jvmHostFactory as jvmHostFactoryGeneric } from '@hadoku/game-server/play/host';
import { jvmHostConfig, liveJvmCount } from '@hadoku/game-server/play/local-jvm';
import type { ForgeMatchSpec } from '../forge-spec.js';
import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
const jvmHostFactory = (config: Parameters<typeof jvmHostFactoryGeneric>[0], options?: Parameters<typeof jvmHostFactoryGeneric>[1]) => jvmHostFactoryGeneric<BridgeLine, BridgeCommand>(config, options);
import { createMatchRegistry } from '../match.js';
import { WATCHER_SEAT } from '../match/forge-session.js';
import { bridgeDigest, createRecorder, forgePin, serverVersion } from './recorder.js';
import { ACTIONS_SUFFIX, PUBLIC_SUFFIX } from '@hadoku/game-server/play/recording/retention';
import { BRIDGE_SOURCE } from '../../root.js';
import { deck, waitUntil } from '../scenario.js';

const available = jvmHostConfig(BRIDGE_SOURCE);
const title = available.ok
	? 'records a real match through the wrapped host factory'
	: `records a real match through the wrapped host factory — SKIPPED: ${available.reason}`;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function precon(name: string): string {
	if (!available.ok) throw new Error('unreachable');
	return readFileSync(join(available.config.res, 'quest', 'precons', `${name}.dck`), 'utf8');
}

function linesOf(path: string): { t: string; [k: string]: unknown }[] {
	return gunzipSync(readFileSync(path))
		.toString('utf8')
		.split('\n')
		.filter((l) => l !== '')
		.map((l) => JSON.parse(l) as { t: string; [k: string]: unknown });
}

describe.skipIf(!available.ok)(title, () => {
	afterAll(async () => {
		await waitUntil(() => liveJvmCount() === 0, 'every JVM to exit', 20_000);
	});

	it(
		"the action log holds one cmd per applied act and per answer, and the public stream holds exactly the watcher channel's envelopes",
		async () => {
			if (!available.ok) return;
			const dir = mkdtempSync(join(tmpdir(), 'cardtable-recorder-jvm-'));
			try {
				const recorder = createRecorder({
					dir,
					identity: { pin: forgePin(available.config.jar), bridge: bridgeDigest(available.config.bridgeSource), server: serverVersion(process.cwd()) },
					roomOf: () => 'r-jvm-test',
					deckCosts: () => ({}),
					log: () => {},
				});
				const jvm = jvmHostFactory(available.config, { warm: false, log: () => {} });
				const hosted = recorder.host(jvm);

				let sentCommands = 0;
				let applied = 0;
				let answers = 0;
				const watcherEnvelopes: ServerEnvelope[] = [];
				const notes = [0, 1].map(() => ({ prompt: '', ok: false }));
				const registry = createMatchRegistry({
					host: (id, s, events) => {
						const host = hosted(id, s, {
							...events,
							line: (l) => {
								if (l.t === 'applied') applied += 1;
								events.line(l);
							},
						});
						return {
							...host,
							send(command: BridgeCommand) {
								sentCommands += 1;
								if (command.t === 'reply' || command.t === 'abort') answers += 1;
								host.send(command);
							},
						};
					},
					log: () => {},
					overGraceMs: 60_000,
					emit: (match, seat, envelope) => {
						recorder.onEnvelope(match.id, seat, envelope);
						if (seat === WATCHER_SEAT) watcherEnvelopes.push(envelope);
						const f = envelope.frame as { method?: string; message?: string; enable1?: boolean };
						if (seat === 0 || seat === 1) {
							if (f.method === 'showPromptMessage' && typeof f.message === 'string') notes[seat]!.prompt = f.message;
							else if (f.method === 'updateButtons') notes[seat]!.ok = f.enable1 === true;
						}
					},
				});

				const spec: ForgeMatchSpec = {
					seed: 20261027,
					seats: [
						{ name: 'A', ai: false, deck: precon('Spirit Flames') },
						{ name: 'B', ai: false, deck: precon('Decay') },
					],
				};
				const match = registry.create(spec);
				expect(await match.whenRunning(120_000)).toEqual({ ok: true });

				// A few seconds of the simplest possible navigation — OK whatever is
				// offered, Cancel if stuck — is enough real traffic to prove the
				// plumbing; this is not a driver of good play (see `scenario.ts`'s own
				// disclaimer) and the match is never carried to a finished game.
				const deadline = Date.now() + 10_000;
				let stuckSince = Date.now();
				let lastPrompts = ['', ''];
				while (Date.now() < deadline && match.status === 'running') {
					for (const seat of [0, 1]) {
						const n = notes[seat]!;
						if (n.ok) match.session.fromClient(seat, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
						else if (n.prompt !== '' && Date.now() - stuckSince > 1000) match.session.fromClient(seat, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonCancel' }));
					}
					if (notes.map((n) => n.prompt).join('|') !== lastPrompts.join('|')) {
						lastPrompts = notes.map((n) => n.prompt);
						stuckSince = Date.now();
					}
					await sleep(100);
				}
				match.stop();
				await waitUntil(() => liveJvmCount() === 0, 'the match JVM to exit', 20_000);
				jvm.close();

				const actionsPath = join(dir, `${match.id}${ACTIONS_SUFFIX}`);
				const publicPath = join(dir, `${match.id}${PUBLIC_SUFFIX}`);
				await waitUntil(() => existsSync(actionsPath) && existsSync(publicPath), 'the recording to flush to disk', 10_000);

				expect(sentCommands).toBeGreaterThan(0);
				expect(applied, 'Forge applied at least one act').toBeGreaterThan(0);

				const actionsLines = linesOf(actionsPath);
				expect(actionsLines[0]).toMatchObject({ t: 'header', v: 2, matchId: match.id, roomId: 'r-jvm-test' });
				expect(actionsLines.at(-1)).toMatchObject({ t: 'end' });
				const cmdLines = actionsLines.filter((l) => l.t === 'cmd');
				expect(cmdLines.length).toBe(applied + answers);

				const publicLines = linesOf(publicPath);
				expect(publicLines[0]).toMatchObject({ t: 'header', v: 2, matchId: match.id, roomId: 'r-jvm-test' });
				expect(publicLines.at(-1)).toMatchObject({ t: 'end' });
				const envLines = publicLines.filter((l) => l.t === 'env');
				expect(envLines.length).toBe(watcherEnvelopes.length);
				expect(envLines.map((l) => l.env)).toEqual(watcherEnvelopes);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
		120_000,
	);

	it(
		'a match handed over at turn 2 and adopted by the next server is one recording, from its first envelope and every act before the hand-over',
		async () => {
			if (!available.ok) return;
			const dir = mkdtempSync(join(tmpdir(), 'cardtable-recorder-jvm-'));
			const recorderOf = () =>
				createRecorder({
					dir,
					identity: { pin: forgePin(available.config.jar), bridge: bridgeDigest(available.config.bridgeSource), server: serverVersion(process.cwd()) },
					roomOf: () => 'r-jvm-test',
					deckCosts: () => ({}),
					log: () => {},
				});
			const first = recorderOf();
			const firstPool = jvmHostFactory(available.config, { warm: false, log: () => {} });
			const firstHosted = first.host(firstPool);
			let applied = 0;
			let answers = 0;
			const watcherBefore: ServerEnvelope[] = [];
			const notes = [0, 1].map(() => ({ ok: false }));
			const registry = createMatchRegistry({
				host: (id, s, events) => {
					const host = firstHosted(id, s, {
						...events,
						line: (l) => {
							if (l.t === 'applied') applied += 1;
							events.line(l);
						},
					});
					return {
						stop: () => host.stop(),
						...(host.remember === undefined ? {} : { remember: (state: Parameters<NonNullable<typeof host.remember>>[0]) => host.remember?.(state) }),
						...(host.handOver === undefined ? {} : { handOver: () => host.handOver?.() ?? false }),
						send(command: BridgeCommand) {
							if (command.t === 'reply' || command.t === 'abort') answers += 1;
							host.send(command);
						},
					};
				},
				log: () => {},
				overGraceMs: 60_000,
				emit: (match, seat, envelope) => {
					first.onEnvelope(match.id, seat, envelope);
					if (seat === WATCHER_SEAT) watcherBefore.push(envelope);
					const f = envelope.frame as { method?: string; enable1?: boolean };
					if ((seat === 0 || seat === 1) && f.method === 'updateButtons') notes[seat]!.ok = f.enable1 === true;
				},
			});
			const match = registry.create({
				seed: 20261202,
				seats: [
					{ name: 'A', ai: false, deck: deck('Handed A', ['40 Forest']) },
					{ name: 'B', ai: false, deck: deck('Handed B', ['40 Mountain']) },
				],
			});
			let secondPool: ReturnType<typeof jvmHostFactory> | null = null;
			let adopted: ReturnType<typeof registry.adopt> = null;
			try {
				expect(await match.whenRunning(120_000)).toEqual({ ok: true });
				// OK on whatever either seat is offered, until the game is in its second turn.
				const deadline = Date.now() + 60_000;
				while (Date.now() < deadline && (match.session.live()?.turn ?? 0) < 2) {
					for (const seat of [0, 1]) if (notes[seat]!.ok) match.session.fromClient(seat, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
					await sleep(100);
				}
				expect(match.session.live()?.turn, 'the game reached its second turn').toBeGreaterThanOrEqual(2);
				const actsBefore = applied + answers;
				const envsBefore = watcherBefore.length;

				// The server goes down, its JVM left playing; the next process's recorder wraps the next pool.
				expect(match.handOver(), 'the match is handed over').toBe(true);
				firstPool.handOverAll();
				// Only now: a pool takes over every JVM it finds in its work directory when it is made.
				secondPool = jvmHostFactory(available.config, { warm: false, log: () => {} });
				const second = recorderOf();
				const secondHosted = second.host(secondPool);
				const record = (await secondHosted.orphans!()).find((r) => r.matchId === match.id);
				expect(record, 'the match is left for the next server').toBeDefined();
				const next = createMatchRegistry({
					host: secondHosted,
					attach: (r, events) => secondHosted.attach!(r, events),
					log: () => {},
					overGraceMs: 60_000,
					emit: (m, seat, envelope) => second.onEnvelope(m.id, seat, envelope),
					onGameOver: (m) => second.onGameOver(m),
				});
				adopted = next.adopt(record!);
				expect(adopted, 'the next server adopts it').not.toBeNull();
				await waitUntil(() => adopted!.status === 'running', 'the adopted match to run', 20_000);
				expect(adopted!.concedeFor(0), 'seat 0 concedes').toBe(true);

				const publicPath = join(dir, `${match.id}${PUBLIC_SUFFIX}`);
				const actionsPath = join(dir, `${match.id}${ACTIONS_SUFFIX}`);
				await waitUntil(() => existsSync(publicPath) && existsSync(actionsPath), "the adopted match's recording to land", 30_000);
				await second.idle();

				expect(readdirSync(dir).filter((name) => name.endsWith(PUBLIC_SUFFIX)), 'one public stream').toEqual([`${match.id}${PUBLIC_SUFFIX}`]);
				const envLines = linesOf(publicPath).filter((l) => l.t === 'env');
				const envs = envLines.map((l) => l.env as ServerEnvelope);
				console.log(`[recorder] adopted: ${JSON.stringify({ envsBefore, envs: envs.length, actsBefore, cmds: linesOf(actionsPath).filter((l) => l.t === 'cmd').length })}`);
				expect(envs[0]?.cursor.seq, 'it starts at the first envelope').toBe(1);
				expect(envs[0], "and that is the turn-1 board the watcher was sent before the hand-over").toEqual(watcherBefore[0]);
				expect(envs.length, 'it holds every envelope from before the hand-over, and the ones after').toBeGreaterThan(envsBefore);
				expect(linesOf(publicPath).at(-1), 'it ends on the concede').toMatchObject({ t: 'end', winner: 1 });
				const cmdLines = linesOf(actionsPath).filter((l) => l.t === 'cmd');
				expect(cmdLines.length, 'the action log holds every act and answer from before the hand-over').toBeGreaterThanOrEqual(actsBefore);
			} finally {
				// The first server's match only while it was never handed over: after that, its JVM is the next server's.
				if (adopted === null) match.stop();
				else adopted.stop();
				secondPool?.reapOnExit();
				firstPool.reapOnExit();
				await waitUntil(() => liveJvmCount() === 0, 'every JVM to exit', 30_000);
				rmSync(dir, { recursive: true, force: true });
			}
		},
		180_000,
	);
});
