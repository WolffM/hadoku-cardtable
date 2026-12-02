/**
 * A deploy mid-draft, as two drafters feel it. Alice and Bob sit a pod with six AI, each takes a card and
 * has the next pack in front of them, and the server restarts as a deploy restarts it (the edge stand-in
 * stays up). The server says it is restarting before its sockets close, so while it is away both screens
 * say the draft is updating, on the banner and on the pod's dot, and the pack's cards wait for it. Once
 * the next server answers, the cards are back, a pick lands, and the banner goes.
 *
 * What each screen showed is recorded in the page as it changes (a restart on a fast claw can be over
 * before a poll looks), and asserted after. `[draft-restart]` lines are the evidence.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`) for the play stack; without one the
 * test SKIPS and its title says why. Serves the prebuilt `apps/ui/dist`: rebuild before running.
 */
import { expect, test, type Page } from '@playwright/test';

import { packCards, pickFromPack } from './draftActions.ts';
import { PREFIX } from './identities.ts';
import { makeTitled, resizeWindow, roomIdFromAddress } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';
import { arrangePod, fillWithAi, readyPod } from './podSeats.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
/** A bot seat's pick is on a clock, and a pack can reach a person through several of them. */
const PACK_TIMEOUT = 90_000;

/** One look at the screen: the banner's phase, the pod's dot, and how many of the pack's cards respond. */
interface Seen {
  phase: string | null;
  dot: string | null;
  cards: number;
  enabled: number;
}

/** Records every change in what the banner, the dot and the pack show, from now on. */
async function watchScreen(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __restartSeen: Seen[] };
    w.__restartSeen = [];
    const look = (): void => {
      const cards = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="pack"] button[data-testid="card"]')];
      const seen: Seen = {
        phase: document.querySelector('[data-testid="connection"]')?.getAttribute('data-phase') ?? null,
        dot: document.querySelector('[data-testid="pod-conn"]')?.getAttribute('data-state') ?? null,
        cards: cards.length,
        enabled: cards.filter((c) => !c.disabled).length,
      };
      const last = w.__restartSeen.at(-1);
      if (last === undefined || last.phase !== seen.phase || last.dot !== seen.dot || last.cards !== seen.cards || last.enabled !== seen.enabled) w.__restartSeen.push(seen);
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true });
    look();
  });
}

const seenOn = (page: Page): Promise<Seen[]> => page.evaluate(() => (window as unknown as { __restartSeen: Seen[] }).__restartSeen);

const poolCount = async (page: Page): Promise<number> => Number((await page.getByTestId('pool-count').textContent()) ?? '0');

test(titled('a restart mid-draft: both drafters see the draft updating, their cards wait for it, and a pick lands once it is back'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);
  const stack = await startPlayStack(forge);
  const players: Friend[] = [];
  try {
    for (const name of ['alice', 'bob']) players.push(await openFriend(browser, name));
    const [alice] = players as [Friend];

    /* ── alice makes the pod, bob comes in, both sit, the AI fill the rest ── */
    await alice.page.goto(`${stack.origin}${PREFIX}/`);
    await submitCreateRoom(alice.page, { name: `e2e draft restart ${Date.now()}`, gameType: 'draft' });
    const roomId = await roomIdFromAddress(alice.page);
    await players[1]!.page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
    for (const p of players) await expect(p.page.getByTestId('draft-lobby'), `${p.name}: joined the room`).toBeVisible({ timeout: UI_TIMEOUT });
    // "Which seat is mine" reads `/session/whoami`, which this edge does not serve: each page is told its member id.
    const readRoom = async () =>
      (await alice.context.request.get(`${stack.origin}${PREFIX}/api/rooms/${roomId}`).then((r) => r.json())) as { members: { id: string; name: string }[] };
    await expect
      .poll(async () => (await readRoom()).members.filter((m) => players.some((p) => m.name === `e2e-${p.name}`)).length, {
        timeout: UI_TIMEOUT,
        message: 'both drafters are the room’s members',
      })
      .toBe(players.length);
    const members = (await readRoom()).members;
    for (const p of players) {
      const me = members.find((m) => m.name === `e2e-${p.name}`)!;
      await p.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: `e2e-${p.name}` } }));
      await p.page.reload();
      await resizeWindow(p.page, { width: 1280, height: 800 });
    }
    await arrangePod(players.map((p, seat) => [p.page, seat] as [Page, number]));
    for (const p of players) await readyPod(p.page);
    await fillWithAi(alice.page, UI_TIMEOUT);
    for (const p of players) {
      await expect(p.page.getByTestId('pod'), `${p.name}: the pod is dealt`).toBeVisible({ timeout: UI_TIMEOUT });
      const grid = p.page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'grid' });
      if ((await grid.getAttribute('aria-pressed')) !== 'true') await grid.click();
    }

    /* ── each takes a card and has the next pack in front of them ── */
    for (const p of players) {
      await pickFromPack(p.page, packCards(p.page).first(), { timeout: UI_TIMEOUT });
      await expect(p.page.getByTestId('pool-count'), `${p.name}: the first pick landed`).toHaveText('1', { timeout: UI_TIMEOUT });
    }
    for (const p of players) {
      await expect(packCards(p.page).first(), `${p.name}: on the next pick`).toBeVisible({ timeout: PACK_TIMEOUT });
      await expect(p.page.getByTestId('connection'), `${p.name}: a healthy draft says nothing`).toHaveCount(0);
      await expect(p.page.getByTestId('pod-conn')).toHaveAttribute('data-state', 'connected');
      await watchScreen(p.page);
    }

    /* ── the deploy ── */
    await stack.restart();
    for (const p of players) {
      await expect(packCards(p.page).first(), `${p.name}: the cards respond again`).toBeVisible({ timeout: 60_000 });
    }
    for (const p of players) {
      const seen = await seenOn(p.page);
      console.log(`[draft-restart] ${p.name}: ${seen.map((s) => `${s.phase ?? 'none'}/${s.dot}/${s.enabled}of${s.cards}`).join(' → ')}`);
      const updating = seen.filter((s) => s.phase === 'updating');
      expect(updating.length, `${p.name}: the banner said updating while the server was away`).toBeGreaterThan(0);
      for (const s of updating) {
        expect(s.dot, `${p.name}: the pod's dot said updating too`).toBe('updating');
        expect(s.cards, `${p.name}: the pack stayed on screen`).toBeGreaterThan(0);
        expect(s.enabled, `${p.name}: the pack's cards are disabled while updating`).toBe(0);
      }
    }

    /* ── back: a pick lands, and the banner goes ── */
    for (const p of players) {
      const before = await poolCount(p.page);
      await pickFromPack(p.page, packCards(p.page).first(), { timeout: UI_TIMEOUT });
      await expect(p.page.getByTestId('pool-count'), `${p.name}: the pick after the restart landed`).toHaveText(String(before + 1), { timeout: UI_TIMEOUT });
      await expect(p.page.getByTestId('connection'), `${p.name}: the banner is gone`).toHaveCount(0, { timeout: UI_TIMEOUT });
      await expect(p.page.getByTestId('pod-conn')).toHaveAttribute('data-state', 'connected');
    }
  } finally {
    // Closing a context writes its video when the run records them.
    for (const p of players) await p.context.close();
    await stack.stop();
  }
});
