/**
 * What a reloaded screen is sent about the other seat's board after a Restart turn: the server keeps
 * each seat's last arrangement, placements and offered cards for whoever joins next, and a restored
 * game is a new epoch of the same match. A joiner after the restore must be sent the board as it now
 * stands, never a card the restore took back.
 *
 * Two real browsers, real Forge, the `rt-restart-turn` scenario. Turn 3, Alice's: she plays her
 * Mountain on the left of her Forest, so her battlefield's order crosses to Bob's screen; then she
 * asks to restart the turn and Bob allows it, which puts the Mountain back in her hand. Bob reloads.
 * His screen draws Alice's battlefield in her own order, and nothing his page is sent as it joins
 * names a card that is not on her battlefield: the restore numbers the cards afresh, so an echo kept
 * from before it names cards that are no longer there.
 *
 * `[w143c-echo]` lines are the evidence: both screens' orders and every echo Bob's page was sent.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

import { clickHandCard, dragHandCard, makeTitled, nextPhaseLive, offeredCard, resizeWindow } from './play/board.ts';
import { messages } from './play/browser.ts';
import { railAt } from './play/combat.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const restart = (page: Page): Locator => page.getByTestId('live-restart-turn');

/** The ids of one side's battlefield, in the order the screen draws them. */
async function fieldOrder(page: Page, side: 'you' | 'them'): Promise<number[]> {
  const seat = side === 'you' ? '.seat[data-viewer]' : '.seat:not([data-viewer])';
  return page.locator(`${seat} [data-zone="battlefield"] li.board-card[data-card-id]`).evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-card-id'))));
}

/** Pass both screens on until `turn` is `owner`'s own main phase, pressing by state only. */
async function passTo(owner: Page, other: Page, turn: number): Promise<void> {
  const pressed = new Set<string>();
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const at = await railAt(owner);
    if (at !== null && at.turn === turn && at.whose === 'yours' && at.phase === 'MAIN1') return;
    for (const page of [owner, other]) {
      const now = await railAt(page);
      if (now === null || now.whose !== 'yours' || now.turn >= turn) continue;
      const key = `${now.turn}:${now.phase}`;
      if (pressed.has(key)) continue;
      const end = page.getByTestId('live-button-end-turn');
      if (now.phase !== 'END_OF_TURN' && (await end.isEnabled())) {
        pressed.add(key);
        await end.click({ timeout: 2_000 }).catch(() => pressed.delete(key));
      } else if (now.live) {
        pressed.add(key);
        await nextPhaseLive(page).click({ timeout: 2_000 }).catch(() => pressed.delete(key));
      }
    }
    await owner.waitForTimeout(50);
  }
  throw new Error(`turn ${turn} never reached its own main phase: ${JSON.stringify(await railAt(owner))}`);
}

/** The battlefield card ids an echo of another seat's board names. */
function idsNamed(event: string, msg: unknown): number[] {
  const m = msg as { rows?: Record<string, number[][]>; card?: number; cards?: number[] };
  if (event === 'forge:arrangement') return Object.values(m.rows ?? {}).flat(2);
  if (event === 'forge:placement') return m.card === undefined ? [] : [m.card];
  if (event === 'forge:offered') return m.cards ?? [];
  return [];
}

const ECHOES = new Set(['forge:arrangement', 'forge:placement', 'forge:offered']);

test(titled('after a Restart turn, a reloaded screen draws the other battlefield as it stands and is sent no echo of a card the restore took back'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(6 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice, bob } = await startScenarioMatch(browser, stack, 'rt-restart-turn');
    for (const p of [alice.page, bob.page]) await resizeWindow(p, { width: 1280, height: 800 });

    /* ── turn 1, Alice's: her Forest ─────────────────────────────────── */
    const forest = await offeredCard(alice.page, 'Forest', { zone: 'hand', message: 'the hand’s Forest is offered' });
    await clickHandCard(alice.page, forest);
    await expect.poll(() => fieldOrder(bob.page, 'them'), { timeout: 15_000, message: 'her Forest on bob’s screen' }).toEqual([forest]);

    /* ── turn 3, Alice's: the Mountain on the left of the Forest ─────── */
    await passTo(bob.page, alice.page, 2);
    await passTo(alice.page, bob.page, 3);
    await expect(restart(alice.page), 'turn 3 has a start to go back to').toBeEnabled({ timeout: 15_000 });
    const mountain = await offeredCard(alice.page, 'Mountain', { zone: 'hand', message: 'the hand’s Mountain is offered' });
    const forestBox = (await alice.page.locator(`.seat[data-viewer] [data-zone="battlefield"] li.board-card[data-card-id="${forest}"]`).boundingBox())!;
    expect(await dragHandCard(alice.page, mountain, { x: forestBox.x + 4, y: forestBox.y + forestBox.height / 2 }), 'the press lifted the Mountain').toBe(true);
    await expect.poll(() => fieldOrder(alice.page, 'you'), { timeout: 20_000, message: 'the Mountain on her battlefield, left of the Forest' }).toEqual([mountain, forest]);
    await expect.poll(() => fieldOrder(bob.page, 'them'), { timeout: 10_000, message: 'bob sees her order' }).toEqual([mountain, forest]);

    /* ── Restart turn, asked and allowed ─────────────────────────────── */
    await restart(alice.page).click();
    await expect(bob.page.getByTestId('live-restart-sheet')).toContainText('asks to restart turn 3.', { timeout: 10_000 });
    await bob.page.getByTestId('live-restart-allow').click();
    // A restored game is a new epoch: Forge numbers its cards afresh, so the Forest is the one card left, by count.
    await expect.poll(() => fieldOrder(alice.page, 'you'), { timeout: 60_000, message: 'the restore takes the Mountain back' }).toHaveLength(1);
    await expect.poll(() => fieldOrder(bob.page, 'them'), { timeout: 30_000, message: 'on bob’s screen too' }).toHaveLength(1);

    /* ── Bob reloads ─────────────────────────────────────────────────── */
    const reloadedAt = Date.now();
    await bob.page.reload();
    await expect(bob.page.locator('[aria-label="Game board"]'), 'bob’s board after the reload').toBeVisible({ timeout: 60_000 });
    await expect.poll(() => fieldOrder(bob.page, 'them'), { timeout: 30_000, message: 'her battlefield drawn on bob’s reloaded screen' }).toHaveLength(1);
    // Whatever the server keeps for a joiner is sent as it joins; a moment more for anything behind it.
    await bob.page.waitForTimeout(3_000);
    const aliceField = await fieldOrder(alice.page, 'you');
    const bobField = await fieldOrder(bob.page, 'them');
    console.log(`[w143c-echo] alice draws her battlefield ${JSON.stringify(aliceField)}; bob, reloaded, draws it ${JSON.stringify(bobField)}`);
    expect(bobField, 'bob draws her battlefield in her own order').toEqual(aliceField);

    const echoes = messages(bob).filter((m) => m.dir === 'in' && m.t >= reloadedAt && ECHOES.has(m.event) && (m.msg as { seat?: number }).seat === 0);
    for (const e of echoes) console.log(`[w143c-echo] bob was sent ${e.event} ${e.raw.slice(0, 300)}`);
    const onField = new Set(aliceField);
    const stale = echoes.filter((e) => idsNamed(e.event, e.msg).some((id) => !onField.has(id)));
    expect(
      stale.map((e) => `${e.event} ${JSON.stringify(idsNamed(e.event, e.msg))}`),
      `no echo bob's page was sent names a card off her battlefield (before the restore: Mountain ${mountain}, Forest ${forest})`,
    ).toEqual([]);
  } finally {
    await stack.stop();
  }
});
