/**
 * A creature that loses a keyword stops being drawn with it, against a real Forge jar. The operator, 2026-12-10, of
 * Draft Major #1: *"when a flying creatures loses flying it should also lose the flying animation"*, and
 * *"same with any other animations we have on cards related to keywords"*.
 *
 * Every keyword the board animates (`CardOnBoard.tsx`: flying's float, vigilance's untapped attack, hexproof's
 * shimmer) is read off the card's `keywords`, so this reads them through the product adapter on both seats after
 * the operator's own case (Starforged Sword equipped to a tapped Dragonhawk) and each of the four other ways Forge
 * takes a keyword away: a Debuff (Canopy Claws), a one-shot that removes all abilities
 * (Turn to Frog), an aura's static that does (Kenrith's Transformation), and a global static that removes one
 * keyword (Gravity Sphere). Scenario: `kw-lost`.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/ui/src/play/live/kw-lost.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import { DEFAULT_STOP_POLICY } from '../../../../server/src/play/stop-policy.ts';
import { deck, finishMulligan, forgeDescribe, inOwnMain, scenarioText, stackEmpty, startScenario, waitUntil, type Scenario } from '../../../../server/src/play/scenario.ts';
import { toBoardView } from '../adapter.ts';

const DECKS: [string, string] = [deck('Any A', ['40 Island']), deck('Any B', ['40 Island'])];

/** Seat 0's card `id` as `seat`'s board draws it: its keywords, lower case and without parameters. */
function keywordsSeen(s: Scenario, seat: number, id: number): string[] | undefined {
  const view = toBoardView(s.state(seat) as never, 1, { viewerPlayerId: s.match.seats[seat]?.playerId ?? -1 });
  const owner = view.players.find((p) => p.id === s.match.seats[0]?.playerId);
  return owner?.battlefield.find((c) => c.id === id)?.keywords?.map((k) => (k.split(':')[0] ?? '').trim().toLowerCase());
}

/**
 * Play seat 0's `name` at `target` (a card id, or none): cast from the hand, or activated on the battlefield (an
 * Equip). Pays, then runs the stack dry: done once it has left the hand, or Forge has announced the ability ("<name> -
 * …": both seats can pass over it before a prompt shows it on the stack), and seat 0 is back in its empty main phase.
 */
async function play(s: Scenario, zone: 'Hand' | 'Battlefield', name: string, target: number | null): Promise<void> {
  const card = s.card(0, zone, name);
  const from = s.sent.length;
  const played = (): boolean =>
    zone === 'Hand'
      ? s.zone(0, 'Hand').every((c) => c.id !== card.id)
      : s.sent.slice(from).some((x) => x.envelope.frame.method === 'message' && String((x.envelope.frame as { message?: unknown }).message).startsWith(`${name} - `));
  s.select(0, card.id);
  let targeted = target === null;
  const pressed = new Map<number, string>();
  const press = (seat: number, said: string): void => {
    if (pressed.get(seat) === said || s.buttons(seat)?.enable1 !== true) return;
    pressed.set(seat, said);
    s.ok(seat);
  };
  await waitUntil(
    () => {
      s.answerAsks();
      const said = s.prompt(0);
      if (!targeted && /Select target|attach/i.test(said)) {
        targeted = true;
        s.select(0, target!);
        return false;
      }
      if (/Pay Mana Cost/.test(said)) {
        press(0, said);
        return false;
      }
      for (const seat of [0, 1]) {
        const p = s.prompt(seat);
        if (p.startsWith('Priority:') && !stackEmpty(p)) press(seat, p);
      }
      return played() && inOwnMain(s, 0, 3);
    },
    `${name} to resolve`,
    60_000,
    s,
  );
}

/** Both seats draw seat 0's card `id` with `has` and without `lost`. */
async function bothSee(s: Scenario, id: number, has: readonly string[], lost: readonly string[], label: string): Promise<void> {
  for (const seat of [0, 1]) {
    let seen: string[] | undefined;
    try {
      await waitUntil(() => {
        seen = keywordsSeen(s, seat, id);
        return seen !== undefined && has.every((k) => seen!.includes(k)) && lost.every((k) => !seen!.includes(k));
      }, `seat ${seat}: ${label}`, 10_000);
    } finally {
      console.log(`[kw-lost] seat ${seat} ${label}: ${JSON.stringify(seen)}`);
    }
    expect(seen, `seat ${seat}: ${label}`).toBeDefined();
  }
}

forgeDescribe('a creature that loses a keyword is drawn without it, against real Forge', (config) => {
  it(
    'Starforged Sword, Canopy Claws, Turn to Frog, Kenrith’s Transformation and Gravity Sphere each take the keyword off both seats’ boards',
    async () => {
      const s: Scenario = await startScenario(config, { seed: 1210, decks: DECKS, scenario: scenarioText('kw-lost'), policy: DEFAULT_STOP_POLICY });
      try {
        await finishMulligan(s);
        await waitUntil(() => (s.answerAsks(), inOwnMain(s, 0, 3)), 'seat 0’s main 1', 90_000, s);
        const [clawed, grounded] = s.zone(0, 'Battlefield').filter((c) => c.name === 'Wind Drake');
        const angel = s.card(0, 'Battlefield', 'Serra Angel');
        const walker = s.card(0, 'Battlefield', 'Silhana Ledgewalker');
        const dragonhawk = s.card(0, 'Battlefield', "Dragonhawk, Fate's Tempest");
        await bothSee(s, clawed!.id, ['flying'], [], 'a Wind Drake flies');
        await bothSee(s, angel.id, ['flying', 'vigilance'], [], 'Serra Angel flies and is vigilant');
        await bothSee(s, walker.id, ['hexproof'], [], 'Silhana has hexproof');
        await bothSee(s, dragonhawk.id, ['flying'], [], 'the tapped Dragonhawk flies');

        // The operator's own game: Starforged Sword equipped to a tapped Dragonhawk. Before Gravity Sphere grounds everything.
        await play(s, 'Battlefield', 'Starforged Sword', dragonhawk.id);
        await bothSee(s, dragonhawk.id, [], ['flying'], 'Starforged Sword: the Dragonhawk lost flying');

        await play(s, 'Hand', 'Canopy Claws', clawed!.id);
        await bothSee(s, clawed!.id, [], ['flying'], 'Canopy Claws: the Wind Drake lost flying');
        await bothSee(s, grounded!.id, ['flying'], [], 'Canopy Claws: the other Wind Drake still flies');

        await play(s, 'Hand', 'Turn to Frog', angel.id);
        await bothSee(s, angel.id, [], ['flying', 'vigilance'], 'Turn to Frog: Serra Angel lost flying and vigilance');

        await play(s, 'Hand', "Kenrith's Transformation", walker.id);
        await bothSee(s, walker.id, [], ['hexproof'], 'Kenrith’s Transformation: Silhana lost hexproof');

        await play(s, 'Hand', 'Gravity Sphere', null);
        await bothSee(s, grounded!.id, [], ['flying'], 'Gravity Sphere: the other Wind Drake lost flying');
      } finally {
        await s.stop();
      }
    },
    300_000,
  );
});
