/**
 * A Classic tournament of three: every entrant picks their own deck, whatever the room's 1v1 table holds.
 *
 * A tournament's entrants are its pod's seats, and the lock reads each one's deck off the entrant
 * (`room/lobby.ts`'s `#lockTournament`). The room's 1v1 table seats two, and nothing in a tournament
 * plays on it. Its being full once two entrants had picked used to leave the third drawn as a
 * spectator: an empty deck chooser, and a deck write the server refused because that table already had
 * two players. Carol arrives by the room's link, the way a Discord invite brings everyone in, after
 * Alice and Bob have picked. Dana arrives the same way and watches: she is no entrant, and is offered no
 * deck.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why. Serves the prebuilt `apps/ui/dist`.
 */
import { expect, test } from '@playwright/test';

import type { PodView } from '../packages/shared/src/pod.ts';

import { PREFIX } from './identities.ts';
import { makeTitled } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { enableTournament, openRoomWithLeader, pickDeck, ready, routeRealIdentity, sit } from './play/tournament.ts';
import { spectate } from './podSeats.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;

forgeTest(titled('a Classic tournament of three: the third entrant, in by the link, picks a deck and the field locks with all three'), async ({ browser, stack }) => {
  test.setTimeout(5 * 60_000);

  const { roomId, roomUrl, alice, bob } = await openRoomWithLeader(browser, stack.origin, `e2e three entrants ${Date.now()}`);
  await enableTournament(alice, bob, 'locked');

  await sit(alice, 0);
  await sit(bob, 1);

  const carol = await openFriend(browser, 'carol');
  const dana = await openFriend(browser, 'dana');
  for (const p of [carol, dana]) {
    await p.page.goto(roomUrl);
    await expect(p.page.getByTestId('tournament-lobby'), `${p.name}: in by the link`).toBeVisible({ timeout: UI_TIMEOUT });
    await routeRealIdentity(p, roomId);
    // Entering seats a newcomer at the first open seat (`#autoSeat`): settled, seated or watching.
    await expect(p.page.locator('[data-testid^="pod-seat-"][data-mine], [data-testid="room-spectator"][data-mine]'), `${p.name}: settled`).toHaveCount(1, { timeout: UI_TIMEOUT });
  }
  await sit(carol, 2);
  if ((await dana.page.getByTestId('seat-stand').count()) > 0) await spectate(dana.page);

  // Two entrants hold a deck first: the room's 1v1 table is as full as it gets.
  await pickDeck(alice);
  await pickDeck(bob);

  // The third entrant is offered their decks, and the deck they choose is theirs.
  const loaded = carol.page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith(`/api/tables/rooms/${roomId}/deck`), { timeout: UI_TIMEOUT });
  await pickDeck(carol);
  const put = await loaded;
  expect(put.status(), `carol: the deck write — ${await put.text()}`).toBe(200);
  await expect(carol.page.getByTestId('table-error'), 'carol: nothing refused').toHaveCount(0);

  // A spectator is no entrant: no deck to pick.
  await expect(dana.page.locator('[data-testid="room-spectator"][data-mine]'), 'dana: still watching').toBeVisible();
  await expect(dana.page.getByTestId('deck-mine'), 'dana: no deck chooser').toHaveCount(0);

  // Every entrant holds a legal deck, so the first Ready locks the field: three entrants, one table and a bye.
  await ready(alice);
  await expect(async () => {
    const res = await alice.context.request.get(`${stack.origin}${PREFIX}/api/rooms/${roomId}`);
    const pod = ((await res.json()) as { game: { pod: PodView } }).game.pod;
    expect(pod.phase).toBe('rounds');
    expect(pod.pairings, 'round 1: one table').toHaveLength(1);
    expect(pod.bye, 'round 1: one bye').not.toBeNull();
  }, 'the field locked with all three').toPass({ timeout: UI_TIMEOUT });
});
