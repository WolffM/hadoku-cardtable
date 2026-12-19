/**
 * Every seat is told how its game ended with who lost and why, against real Forge.
 *
 * The bridge's `gameover` line carries that, and Forge's own `finishGame` call to a seat carries nothing.
 * The server keeps the first ending a seat is told (`ForgeSession.finishSeat`), so the line has to be
 * written before the call. Two threads can learn of one end at once, the watch thread and the seat's
 * client: the second once passed a line the first had claimed and not yet written, and its bare call
 * was all that seat was ever told (`forced-draw`, twice in three nightly runs).
 *
 * `-Dcardtable.fault=slow-gameover` holds the claimed line 1 s, so the two meet on every run.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=~/.cache/… \
 *   pnpm exec vitest run games/magic/server/src/play/end-told-whole.jvm.test.ts
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, startScenario, waitUntil, type Scenario } from './scenario.js';

const toldEnd = (s: Scenario) => s.sent.filter((x) => x.seat === 0 && x.envelope.frame.method === 'finishGame').map((x) => x.envelope.frame);
const isLine = (l: Scenario['lines'][number]): boolean => l.t === 'gameover';
const isCall = (l: Scenario['lines'][number]): boolean => l.t === 'frame' && l.seat === 0 && (l.frame as { method?: string }).method === 'finishGame';

forgeDescribe('a seat is told who lost and why, whichever thread learns of the end first, against real Forge', (base) => {
	it.each([
		['a concede', 'Conceded', (s: Scenario): void => void s.match.session.fromClient(0, { kind: 'act', method: 'concede' })],
		['a forced draw', 'IntentionalDraw', (s: Scenario): void => void s.match.forceDraw('time-limit')],
	] as const)(
		'%s against the AI',
		async (_what, reason, end) => {
			const config = { ...base, jvmOpts: [...base.jvmOpts, '-Dcardtable.fault=slow-gameover'] };
			const s = await startScenario(config, { seed: 84, decks: [deck('Mountains', ['40 Mountain']), deck('Forests', ['40 Forest'])], aiOpponent: true });
			try {
				await waitUntil(
					() => {
						s.keepHands(/keep your hand|play or draw/i);
						s.answerAsks();
						return s.turn(0) !== null;
					},
					'the game under way',
					90_000,
					s,
				);
				end(s);
				await waitUntil(() => s.lines.some(isLine) && s.lines.some(isCall), 'the gameover line and Forge’s own finishGame', 30_000, s);
				console.log(`[end-told] ${reason}: line at ${s.lines.findIndex(isLine)}, call at ${s.lines.findIndex(isCall)}; told ${JSON.stringify(toldEnd(s))}`);
				expect(s.lines.findIndex(isLine), 'the line is written before the call').toBeLessThan(s.lines.findIndex(isCall));
				expect(toldEnd(s), 'told once, with who lost and why').toEqual([expect.objectContaining({ lost: expect.arrayContaining([expect.objectContaining({ reason })]) })]);
			} finally {
				await s.stop();
			}
		},
		180_000,
	);
});
