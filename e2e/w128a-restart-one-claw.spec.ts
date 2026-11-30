/**
 * Restart turn on a claw that runs one JVM, on two real screens against real Forge. A restored match
 * keeps its id, so its new game is placed the moment its old copy is told to stop, while that copy
 * still runs in the claw's one JVM. That JVM routes by id, so the restore waits there for the old
 * copy's `stopped` and starts in its place (`host.ts`, `held`); before, it was refused as "every Forge
 * JVM is full (1 of 1, 25 matches each)" with 24 slots free, and the table sat dead until an operator
 * restored it.
 *
 * One scratch claw (`play/claws.ts`) whose slice fits one 2 GB JVM and not two, as prod's claws, so
 * the coordinator has nowhere else to put the restore: no second claw, hokon not promoted while the
 * claw has room, and no second JVM on it. Turn 2, Bob's: he plays a land and asks; he presses Restart
 * turn again while his ask is open, and the ask stands. Alice allows; the turn starts again. He plays
 * the land again, asks again, and Alice allows again: both restores are placed behind their old copy
 * on that JVM, both come back (the land gone from both screens), and the turn plays on.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`) and a claw: the scratch agent
 * never runs on hokon. Without either the test SKIPS and its title or skip reason says why.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';

import { expect, test, type Locator, type Page } from '@playwright/test';

import { clickHandCard, handCardNamed, makeTitled, nextPhaseLive, offeredCard } from './play/board.ts';
import { startClaws, type Claws } from './play/claws.ts';
import { railAt } from './play/combat.ts';
import { rows, until } from './play/failover.ts';
import { forgeAvailability, startPlayStack, type PlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const restart = (page: Page): Locator => page.getByTestId('live-restart-turn');
const lands = (page: Page, whose: 'mine' | 'theirs'): Locator =>
  page.locator(`.seat${whose === 'mine' ? '[data-viewer]' : ':not([data-viewer])'} [data-zone="battlefield"] [data-board-card]`);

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

/** Play the hand's land of this name and wait for it on both screens. */
async function playLand(page: Page, other: Page, name: string): Promise<void> {
  const id = await offeredCard(page, name, { zone: 'hand', message: `the hand's ${name} is offered` });
  await clickHandCard(page, id);
  await expect(lands(page, 'mine'), `${name} on its owner's battlefield`).toHaveCount(1, { timeout: 15_000 });
  await expect(lands(other, 'theirs'), `${name} on the other screen`).toHaveCount(1, { timeout: 15_000 });
}

test(titled('Restart turn twice in a row on a claw with one JVM: each restore waits for its old copy there and comes back; a second press keeps the ask'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.skip(hostname() === 'hokon', 'a scratch claw agent never runs on hokon, which is production: run this on a claw');
  test.setTimeout(6 * 60_000);
  let claws: Claws | null = null;
  let stack: PlayStack | null = null;
  try {
    claws = await startClaws({ count: 1 });
    // fleet-manager's view of the slice: 4500 MB holds one 2 GB JVM beside the draft bot (4084 MB), never two (4996 MB).
    const stateFile = claws.env.FAKE_FLEET_STATE!;
    const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { nodes: { memoryMb: number }[] };
    for (const n of state.nodes) n.memoryMb = 4500;
    writeFileSync(stateFile, JSON.stringify(state));
    const claw = claws.agents[0]!.node;
    stack = await startPlayStack(forge, { env: claws.env });
    const s = stack;

    const { alice, bob, matchId } = await startScenarioMatch(browser, s, 'rt-restart-turn');
    const ofMatch = (evt: string, from = 0) => rows(s).slice(from).filter((r) => r.evt === evt && r.matchId === matchId);
    expect(ofMatch('match-host').map((r) => r.host), 'on the claw').toEqual([claw]);

    await passTo(bob.page, alice.page, 2);
    await playLand(bob.page, alice.page, 'Mountain');
    await expect(restart(bob.page)).toBeEnabled({ timeout: 15_000 });
    await restart(bob.page).click();
    await expect(restart(bob.page), 'his own ask is pressed').toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
    const sheet = alice.page.getByTestId('live-restart-sheet');
    await expect(sheet).toContainText('asks to restart turn 2.', { timeout: 10_000 });

    // Pressed again to be sure: the ask stands.
    await restart(bob.page).click();
    await bob.page.waitForTimeout(1_500);
    await expect(sheet, 'his second press did not take his ask back').toBeVisible();
    await expect(restart(bob.page)).toHaveAttribute('aria-pressed', 'true');
    expect(rows(s).filter((r) => r.evt === 'restart-cancelled'), 'nothing was cancelled').toEqual([]);

    for (const round of [1, 2]) {
      if (round === 2) {
        // The land again first: its going is what says the next restore reached the screens, since the
        // board it restores to is the one they show now.
        await playLand(bob.page, alice.page, 'Mountain');
        await expect(restart(bob.page), 'the restored turn can be asked again').toBeEnabled({ timeout: 30_000 });
        await restart(bob.page).click();
        await expect(sheet).toContainText('asks to restart turn 2.', { timeout: 10_000 });
      }
      const from = rows(s).length;
      const t0 = Date.now();
      await alice.page.getByTestId('live-restart-allow').click();
      await until(`restore ${round}: match-restored`, 30_000, () => ofMatch('match-restored', from)[0]);
      const placed = await until(`restore ${round}: match-placed`, 30_000, () => ofMatch('match-placed', from)[0]);
      expect(placed.behind, `restore ${round}: placed on the JVM still holding its old copy`).toBe('its old copy, being stopped');
      const released = await until(`restore ${round}: started once the old copy stopped`, 60_000, () => ofMatch('match-start-released', from)[0]);
      console.log(`[w128a] restore ${round}: placed on ${String(placed.hostId)}, waited ${String(released.waitedMs)} ms for its old copy`);
      expect(ofMatch('match-failed', from), `restore ${round}: nothing failed`).toEqual([]);
      expect(ofMatch('match-host', from).map((r) => r.host), `restore ${round}: on the same claw`).toEqual([claw]);

      // Back: the land played this turn is undone on both screens, the Mountain in hand, still turn 2.
      await expect(lands(bob.page, 'mine'), `restore ${round}: the land is undone`).toHaveCount(0, { timeout: 60_000 });
      await expect(lands(alice.page, 'theirs'), `restore ${round}: on the other screen too`).toHaveCount(0, { timeout: 30_000 });
      await expect.poll(async () => (await railAt(bob.page))?.turn, { timeout: 30_000, message: `restore ${round}: still turn 2` }).toBe(2);
      await expect.poll(async () => (await handCardNamed(bob.page, 'Mountain')) !== undefined, { timeout: 30_000, message: `restore ${round}: the Mountain is back in hand` }).toBe(true);
      console.log(`[w128a] restore ${round}: back on both screens ${Date.now() - t0} ms after Allow`);
    }

    // And the turn plays on, on the twice-restored game.
    await passTo(bob.page, alice.page, 2);
    await playLand(bob.page, alice.page, 'Mountain');
    expect(rows(s).filter((r) => r.evt === 'jvm-launched' && r.host === claw), 'one JVM on the claw throughout').toHaveLength(1);
  } finally {
    await stack?.stop();
    await claws?.stop();
  }
});
