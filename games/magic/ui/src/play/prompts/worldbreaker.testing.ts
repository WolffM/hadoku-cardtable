/**
 * The cast both World Breaker suites open with (`worldbreaker.jvm.test.ts`, W16, and
 * `sanctum-worldbreaker.jvm.test.ts`, with Sanctum of Ugin on the table): seat 0 casts it from its
 * turn-1 main phase and the driver stops at the cast trigger's own target selection, never answering it.
 */
import { finishMulligan, inOwnMain, scenarioText, startScenario, waitUntil, type Scenario } from '../../../../server/src/play/scenario.ts';
import type { JvmHostConfig } from '@hadoku/game-server/play/local-jvm';

export interface OpenSelection {
  cards: number[];
  min: number;
  max: number;
}

/** Start `scenario`, cast World Breaker and drive to its own target selection: the last `setSelectables` seat 0 was sent. */
export async function castWorldBreakerToTarget(
  config: JvmHostConfig,
  seed: number,
  scenario: 'w42-worldbreaker' | 'w42-sanctum-worldbreaker',
  decks: [string, string],
): Promise<{ s: Scenario; selection: OpenSelection }> {
  const s = await startScenario(config, { seed, decks, scenario: scenarioText(scenario) });
  await finishMulligan(s);
  // A cast sent before Forge's priority input is live is dropped, and the
  // hand can show the card a frame before that input opens.
  await waitUntil(
    () => {
      s.answerAsks();
      return inOwnMain(s, 0, 1) && s.zone(0, 'Hand').some((c) => c.name === 'World Breaker');
    },
    "seat 0's hand to reflect the scripted World Breaker",
    20_000,
    s,
  );
  const card = s.zone(0, 'Hand').find((c) => c.name === 'World Breaker');
  if (card === undefined) throw new Error('no World Breaker in hand');
  s.select(0, card.id);

  let selection: OpenSelection | null = null;
  await waitUntil(
    () => {
      s.answerAsks(); // the cast confirm and the trigger's own "play this trigger?"
      const bar = s.buttons(0);
      if (bar?.label1 === 'Auto' && bar.enable1) s.ok(0); // pay {6}{G}
      const last = [...s.sent].reverse().find((x) => x.seat === 0 && x.envelope.frame.method === 'setSelectables');
      if (last !== undefined) {
        const f = last.envelope.frame as unknown as { cards: { id: number }[]; min: number; max: number };
        selection = { cards: f.cards.map((c) => c.id), min: f.min, max: f.max };
      }
      return selection !== null && /Select target/.test(s.prompt(0));
    },
    "World Breaker's own target selection",
    20_000,
    s,
  );
  if (selection === null) throw new Error('unreachable');
  return { s, selection };
}
