/**
 * The relay's client half, end to end, through the real UI and the real relay socket
 * (`packages/game-server/src/play/relay-socket.ts`, `packages/game-server/src/play/runtimes/relay-match.ts`),
 * on the same `e2e-toy-relay` game `external-game-room.spec.ts` plays (`EXTERNAL_GAMES`' e2e-only
 * entry, four seats), so one game type proves the relay. That spec covers making the room through
 * the create form, a seat dropping and returning, the leader's result and leaving; this one covers
 * what a full room adds.
 *
 * The bundle is a stub `GameBundleModule` (`fixtures/relay-bundle/relay-test-embed.fixture.js`),
 * served as the toy's embed by Playwright's own `context.route`.
 *
 * Alice makes the room (API: the create form's path is the other spec's), Bob, Carol and Erin join it
 * (seats 1 to 3), Dana joins fifth (a watcher: the room's four seats are full). Alice's message
 * reaches everyone else, never back to herself; Dana's own send is refused (nothing is relayed to
 * anyone); Bob's over is refused (only the leader or the round's host ends a match, and Alice is
 * both); Alice ends the match, and every screen shows the room's result. Then the same room plays a
 * second match: every screen rejoins the room's next match on its own, the bundle is mounted afresh,
 * the second match's messages are delivered, and the leader's result replaces the first's. Dana,
 * loading the room again after that end, sees its result too.
 *
 * `[relay-fixture]` lines are the evidence.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test, type BrowserContext } from '@playwright/test';

import { makeTitled, roomIdFromAddress, serverLog } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const PREFIX = '/cardtable';
const GAME_TYPE = 'e2e-toy-relay';

const FIXTURE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/relay-bundle/relay-test-embed.fixture.js');

/** Serve the stub relay bundle as the toy game's embed, same origin, any port. */
async function stubToyEmbed(context: BrowserContext): Promise<void> {
  await context.route('**/e2e/toy-relay-embed.js', (route) => route.fulfill({ path: FIXTURE_PATH, contentType: 'text/javascript' }));
}

/** A toy room made by API, as `createRoomByApi` (`play/rooms.ts`) does for a streamed room. Setting
 *  `window.location.hash` only starts the navigation: the app's router then normalizes it into the
 *  room's real path and clears the hash, so the id is read back with `roomIdFromAddress`. */
async function createToyRoom(friend: Friend, origin: string, name: string): Promise<string> {
  await friend.page.goto(`${origin}${PREFIX}/`);
  await friend.page.evaluate(async (body) => {
    const res = await fetch(`${window.location.pathname.replace(/\/?$/, '/')}api/rooms`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`POST /api/rooms answered ${String(res.status)}`);
    const made = (await res.json()) as { id: string };
    window.location.hash = `#/room/${made.id}`;
  }, { name, gameType: GAME_TYPE, clientMode: 'builtin' });
  return roomIdFromAddress(friend.page);
}

const panel = (f: Friend) => f.page.getByTestId('relay-fixture');
const messages = (f: Friend) => f.page.getByTestId('relay-fixture-received').getByTestId('relay-fixture-message');
const result = (f: Friend) => f.page.getByTestId('room-bundle-result');

test(titled('a full relay room: four seats and a watcher talk over ctx.channel — the leader\'s message skips her own screen, the watcher cannot send, a seat that is neither leader nor host cannot end it, ending it shows on every screen, and the room plays a second match'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge, { env: { CARDTABLE_EXPERIMENTAL_GAMES: '1', CARDTABLE_E2E_TOY_GAMES: '1' } });
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    const carol = await openFriend(browser, 'carol');
    const erin = await openFriend(browser, 'erin');
    const dana = await openFriend(browser, 'dana');
    const everyone = [alice, bob, carol, erin, dana];
    const others = [bob, carol, erin, dana];
    for (const f of everyone) await stubToyEmbed(f.context);

    const roomId = await createToyRoom(alice, stack.origin, `e2e relay fixture ${Date.now()}`);
    await expect(panel(alice), "alice's own fixture mounts, seated").toHaveAttribute('data-room-key', roomId, { timeout: 15_000 });
    await expect(panel(alice)).toHaveAttribute('data-is-leader', 'true');
    await expect(panel(alice)).toHaveAttribute('data-my-seat', '0');
    // One at a time: whoever joins next takes the next seat, and the fifth finds them all taken.
    for (const [i, f] of [bob, carol, erin].entries()) {
      await f.page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
      await expect(panel(f), `${f.name}'s own fixture mounts, seated`).toHaveAttribute('data-room-key', roomId, { timeout: 15_000 });
      await expect(panel(f)).toHaveAttribute('data-my-seat', String(i + 1), { timeout: 15_000 });
    }
    await dana.page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
    await expect(panel(dana), "dana's own fixture mounts, a watcher").toHaveAttribute('data-room-key', roomId, { timeout: 15_000 });
    await expect(panel(dana)).toHaveAttribute('data-my-seat', '');

    for (const f of everyone) await expect(panel(f)).toHaveAttribute('data-has-channel', 'true');
    // A channel exists before its join is answered, and a message sent before a screen joined is
    // not kept for it (at most once): wait for the server to have joined all five.
    const relayLog = () => serverLog(stack).filter((r) => r.matchId === roomId && typeof r.evt === 'string' && r.evt.startsWith('relay-'));
    const joins = () => relayLog().filter((r) => r.evt === 'relay-joined').length;
    await expect.poll(joins, { timeout: 15_000 }).toBe(5);

    // Alice's message reaches every other screen, the watcher's too, never back to herself.
    await alice.page.getByTestId('relay-fixture-send').click();
    for (const f of others) await expect(messages(f), `${f.name} hears alice`).toHaveCount(1, { timeout: 15_000 });
    await expect(messages(alice), 'alice never hears her own send').toHaveCount(0);

    // Dana's own send is refused: nothing is relayed to anyone.
    await dana.page.getByTestId('relay-fixture-send').click();
    await alice.page.waitForTimeout(500);
    await expect(messages(bob), "bob hears nothing from dana's refused send").toHaveCount(1);
    await expect(messages(alice)).toHaveCount(0);

    // Only the leader or the round's host ends it (the host seat is whoever joined the round
    // first). In this first round alice is both, so bob's over is refused, relayed to nobody, and
    // the match goes on. (The second round's host is whichever screen rejoins first, so this is
    // the round that can prove a refusal.)
    await bob.page.getByTestId('relay-fixture-end').click();
    await expect.poll(() => relayLog().filter((r) => r.evt === 'relay-over-refused').map((r) => r.seat), { timeout: 15_000 }).toEqual([1]);
    expect(relayLog().find((r) => r.evt === 'relay-host-seat')?.seat, 'alice hosts the first round').toBe(0);
    await expect(messages(alice), "alice never hears bob's refused over").toHaveCount(0);
    await expect(messages(dana), 'dana hears alice, never the refused over').toHaveCount(1);
    await expect(result(alice)).toHaveCount(0);

    // The leader ends it; every screen shows the room's result (the fixture's End names its own seat).
    const joinsBefore = joins();
    await alice.page.getByTestId('relay-fixture-end').click();
    for (const f of everyone) await expect(result(f), `${f.name} sees the first match's result`).toHaveText('e2e-alice won', { timeout: 15_000 });

    // A second match in the same room: every screen rejoins the room's next match by itself, and
    // its bundle is mounted afresh for it.
    await expect.poll(joins, { timeout: 15_000 }).toBe(joinsBefore + 5);
    for (const f of everyone) {
      await expect.poll(() => f.page.evaluate(() => (window as unknown as { __relayFixture: { mounts: number } }).__relayFixture.mounts), { timeout: 15_000 }).toBe(2);
    }
    await alice.page.getByTestId('relay-fixture-send').click();
    for (const f of others) await expect(messages(f), `${f.name} hears alice in the second match`).toHaveCount(1, { timeout: 15_000 });
    await expect(messages(alice)).toHaveCount(0);
    await bob.page.getByTestId('relay-fixture-send').click();
    await expect(messages(alice), 'alice hears bob in the second match').toHaveCount(1, { timeout: 15_000 });
    // The second match is under way, so the first match's result is gone from every screen.
    for (const f of everyone) await expect(result(f), `${f.name}'s first result clears`).toHaveCount(0, { timeout: 15_000 });
    for (const f of [carol, erin, dana]) await expect(messages(f), `${f.name} hears alice and bob in the second match`).toHaveCount(2, { timeout: 15_000 });

    // The leader ends the second match with bob the winner: its result replaces the first's.
    await alice.page.evaluate(() => {
      (window as unknown as { __relayFixture: { overWinners: number[] } }).__relayFixture.overWinners = [1];
    });
    await alice.page.getByTestId('relay-fixture-end').click();
    for (const f of everyone) await expect(result(f), `${f.name} sees the second match's result`).toHaveText('e2e-bob won', { timeout: 15_000 });
    const endings = relayLog().filter((r) => r.evt === 'relay-ended');
    console.log(`[relay-fixture] room=${roomId} ended=${JSON.stringify(endings)} joins=${String(joins())}`);
    expect(endings.map((r) => r.winners)).toEqual([[0], [1]]);

    // A screen that loads the room after the end shows the result: its join is answered with it.
    await dana.page.reload();
    await expect(panel(dana), "dana's fixture mounts again, a watcher").toHaveAttribute('data-my-seat', '', { timeout: 15_000 });
    await expect(result(dana), 'dana, loading after the end, sees its result').toHaveText('e2e-bob won', { timeout: 15_000 });
  } finally {
    await stack.stop();
  }
});
