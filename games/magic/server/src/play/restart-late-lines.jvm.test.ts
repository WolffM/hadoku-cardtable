/**
 * A stopped copy of a match says nothing after its `stopped`, against real Forge.
 *
 * Restart turn restores a match under its own id (`MatchRegistry.restore`). On a JVM with no other
 * room the restore waits there behind its old copy and starts the moment that copy says `stopped`
 * (`host.ts`'s `behindOldCopy` and `startHeld`), and the JVM's lines are routed by id alone. So a line
 * the old copy says after its `stopped` reaches the restored game. Its seat's own `finishGame` did on a
 * claw: Forge's client hands it on after the bridge has let the match go, and the restored game opened
 * as over, every prompt to that seat dropped as `input-after-game-over`.
 *
 * Whether Forge calls it at all is a race: the seat's client may close before its game's end reaches it.
 * `-Dcardtable.fault=late-finish` tells every seat of a stopped match `finishGame` 1 s after its `stopped`,
 * so the old copy says it on every run. The restarted turn must play on, and the bridge must say on
 * stderr that it kept a line back.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=~/.cache/… \
 *   pnpm exec vitest run games/magic/server/src/play/restart-late-lines.jvm.test.ts
 */

import { expect, it } from 'vitest';

import { deck, forgeDescribe, inOwnMain, passUntil, startScenario, waitUntil } from './scenario.js';

forgeDescribe('a stopped copy is quiet, against real Forge', (base) => {
	it(
		"a restart placed behind its old copy plays on when the old copy's finishGame comes after its stop",
		async () => {
			// A config of its own, so a JVM of its own and only one: the restore finds no other room and waits
			// behind its old copy there.
			const config = { ...base, jvmOpts: [...base.jvmOpts, '-Dcardtable.fault=late-finish'] };
			const scenario = [
				'turn=3',
				'activeplayer=ai',
				'activephase=MAIN1',
				'humanlife=20',
				'ailife=20',
				'humanbattlefield=Forest',
				'humanlibrary=' + Array.from({ length: 20 }, () => 'Forest').join(';'),
				'aibattlefield=Mountain',
				'ailibrary=' + Array.from({ length: 20 }, () => 'Mountain').join(';'),
			].join('\n');
			const s = await startScenario(config, { seed: 3, decks: [deck('Late A', ['40 Forest']), deck('Late B', ['40 Mountain'])], scenario, skipOpening: true });
			try {
				await passUntil(s, () => s.lines.some((l) => l.t === 'snapshot' && l.turn === 4) && inOwnMain(s, 0, 4), 'turn 4, its first main', 120_000);

				const logs = s.logs.length;
				expect(s.match.restartAct(0, 'ask')).toEqual({ ok: true });
				expect(s.match.restartAct(1, 'allow')).toEqual({ ok: true });
				await waitUntil(() => s.logs.slice(logs).some((l) => l.evt === 'match-start-released'), 'the restore to start behind its old copy', 30_000, s);
				expect(s.logs.slice(logs).find((l) => l.evt === 'match-placed')).toMatchObject({ behind: 'its old copy, being stopped' });

				await passUntil(s, () => inOwnMain(s, 0, 4), 'the restarted turn 4, its first main', 120_000);
				// The old copy's finishGame comes 1 s after its stop: the next turn is played once it has come.
				const late = /cardtable\.fault=late-finish: match \S+'s seats told finishGame after its stop/;
				await waitUntil(() => late.test(s.stderr()), "the old copy's late finishGame", 30_000, s);
				await passUntil(s, () => inOwnMain(s, 1, 5), 'turn 5, its first main', 120_000);
				expect(s.logs.slice(logs).filter((l) => l.evt === 'input-after-game-over' || l.evt === 'game-over')).toEqual([]);
				expect(s.stderr()).toMatch(/line\(s\) after its stop, not sent/);
			} finally {
				await s.stop();
			}
		},
		300_000,
	);
});
