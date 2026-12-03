/**
 * A person in a draft pod, on their own page: the pack their seat was sent, read off the draft socket;
 * their picks, by colour, as a person drafts; and what their page offers once the tournament's games
 * start (`look`). `tourney-blb.spec.ts` and the manual fire drill (`scripts/stress/tournament/`) are
 * both made of these players; each adds its own fields to {@link Player}.
 */
import { expect, type Browser, type Page, type WebSocket } from '@playwright/test';

import type { DraftCard } from '../../packages/shared/src/index.ts';

import { pickFromPack, UI_TIMEOUT } from '../draftActions.ts';
import { openFriend, type Friend } from './browser.ts';
import type { Hands } from './hands.ts';

type Rarity = 'common' | 'uncommon' | 'rare' | 'mythic' | 'special' | 'basic';
export type WireCard = Pick<DraftCard, 'cardId' | 'name' | 'colors' | 'typeLine' | 'manaValue'> & { rarity?: Rarity };

export interface Player {
  f: Friend;
  name: string;
  id: string;
  /** The last pack the draft socket sent this seat. */
  pack: () => readonly WireCard[] | null;
  picks: WireCard[];
  errors: string[];
  hands: Hands | null;
  handsFor: string;
  /** This page's draft socket, frame by frame (`draftLine`), for a refused pick's evidence. */
  wire: string[];
}

export function hash32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** One draft socket frame, short: when, which way, its kind, and the seat's pack as it stood. */
function draftLine(dir: string, payload: string): string | null {
  if (!payload.startsWith('42') || !payload.includes('"draft:')) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(payload.slice(payload.indexOf('[')));
  } catch {
    return null;
  }
  const body = (decoded as [string, Record<string, unknown>])[1] ?? {};
  const view = body.view as { seq?: number; viewer?: { kind?: string; pack?: { cardId: string }[]; packNumber?: number; pickNumber?: number } } | undefined;
  const pack = view?.viewer?.pack;
  const packText = Array.isArray(pack) ? `pack ${pack.length} [${pack.slice(0, 3).map((c) => c.cardId).join(' ')}${pack.length > 3 ? ' …' : ''}]` : '';
  const rest = Object.entries(body)
    .filter(([k]) => k !== 'view')
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v).slice(0, 60) : String(v)}`)
    .join(' ');
  return `${new Date().toISOString().slice(11, 23)} ${dir} ${rest} ${view?.seq === undefined ? '' : `seq ${view.seq}`} ${packText}`.trim();
}

/** The draft socket's own pack for this seat, newest frame wins, and every frame into `wire` when given. Attached before the page opens a socket. */
export function capturePack(page: Page, wire?: string[]): () => readonly WireCard[] | null {
  let latest: readonly WireCard[] | null = null;
  page.on('websocket', (ws: WebSocket) => {
    if (wire !== undefined)
      ws.on('framesent', (frame) => {
        const line = typeof frame.payload === 'string' ? draftLine('→', frame.payload) : null;
        if (line !== null) wire.push(line);
      });
    ws.on('framereceived', (frame) => {
      if (wire !== undefined) {
        const line = typeof frame.payload === 'string' ? draftLine('←', frame.payload) : null;
        if (line !== null) wire.push(line);
      }
      if (typeof frame.payload !== 'string' || !frame.payload.startsWith('42') || !frame.payload.includes('"draft:s2c"')) return;
      let decoded: unknown;
      try {
        decoded = JSON.parse(frame.payload.slice(frame.payload.indexOf('[')));
      } catch {
        return; // a torn frame: the next one carries the same state again
      }
      const viewer = (decoded as [string, { view?: { viewer?: { kind?: string; pack?: WireCard[] } } }])[1].view?.viewer;
      if (viewer?.kind === 'seat' && Array.isArray(viewer.pack)) latest = viewer.pack;
    });
  });
  return () => latest;
}

/** `page` becomes `p`'s: its pack read off the wire, its errors kept, and the bounds a loaded host needs. */
export function attachPage(p: Player, page: Page): void {
  // Up to fifteen pages on one host: a load past a hundred can hold a page's first load past the config's twenty seconds.
  page.setDefaultNavigationTimeout(90_000);
  // And a press: nine pages opening the draft at once on a claw another job was loading (load 15 on 8 cores) found
  // no element for twenty seconds on seven of them, the Pack layout button they had just seen drawn among them.
  page.setDefaultTimeout(90_000);
  p.pack = capturePack(page, p.wire);
  page.on('pageerror', (err) => p.errors.push(`pageerror ${String(err).slice(0, 300)}`));
}

/** A person's own browser, as {@link Player} plus the fields `own` gives it. */
export async function openPlayer<T extends object>(browser: Browser, name: string, own: T): Promise<Player & T> {
  const f = await openFriend(browser, name);
  const p: Player & T = { f, name, id: '', pack: () => null, picks: [], errors: [], hands: null, handsFor: '', wire: [], ...own };
  attachPage(p, f.page);
  return p;
}

/* ── the draft: a person's picks, by colour ─────────────────────────── */

const RARITY_SCORE: Record<string, number> = { mythic: 4, rare: 3, uncommon: 2, common: 1 };
const COLOURS = ['W', 'U', 'B', 'R', 'G'] as const;

export function topColours(cards: readonly WireCard[]): string[] {
  const counts = new Map<string, number>(COLOURS.map((c) => [c, 0]));
  for (const card of cards) if (!/\bLand\b/.test(card.typeLine)) for (const c of card.colors) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c]) => c);
}

/** A drafter's pick: the best card early, then the best card in their two colours; `lean` (0–1) weighs creatures up a little more. */
export function choosePick(p: Player, pack: readonly WireCard[], lean = 0): WireCard {
  const pair = topColours(p.picks);
  const committed = p.picks.length >= 5;
  const score = (card: WireCard): number => {
    let s = RARITY_SCORE[card.rarity ?? 'common'] ?? 1;
    if (/\bCreature\b/.test(card.typeLine)) s += 1 + lean;
    if (/\bLand\b/.test(card.typeLine)) s -= 2;
    if (committed) s += card.colors.length === 0 ? 0.5 : card.colors.every((c) => pair.includes(c)) ? 4 : -3;
    // A stable tiebreak per player and card, so two players at one table differ.
    return s + (hash32(`${p.name}:${card.cardId}`) % 1000) / 1000;
  };
  return [...pack].sort((a, b) => score(b) - score(a))[0]!;
}

/**
 * Picks until the draft is done, `upTo` picks (a leaver's), or until `stop()` says so before a pick (the
 * person who walks away from their pack). Returns whether the draft is done.
 */
export async function draft(p: Player, { upTo = Number.POSITIVE_INFINITY, stop = () => false, lean = 0 }: { upTo?: number; stop?: () => boolean; lean?: number } = {}): Promise<boolean> {
  const { page } = p.f;
  const grid = page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'grid' });
  await expect(grid, `${p.name}: the draft is up`).toBeVisible({ timeout: UI_TIMEOUT });
  if ((await grid.getAttribute('aria-pressed')) !== 'true') await grid.click();
  const enabled = '[data-testid="pack"] button[data-testid="card"]:not([disabled])';
  for (let picked = 0; picked < upTo; picked++) {
    const next = await page.waitForFunction(
      // Done: the builder, or the draft screen gone (a field that ends at the draft stays in the room).
      (sel) => (window.location.hash.startsWith('#/deck/') || document.querySelector('[role="group"][aria-label="Pack layout"]') === null ? 'done' : document.querySelector(sel) !== null ? 'pick' : null),
      enabled,
      // A seat downstream of one that has stopped picking waits on it until the operator moves it.
      { timeout: 5 * 60_000, polling: 100 },
    );
    if ((await next.jsonValue()) === 'done') return true;
    if (stop()) return false;
    const onPage = await page.locator(enabled).evaluateAll((els) => els.map((e) => e.getAttribute('data-card-id') ?? ''));
    const pack = (p.pack() ?? []).filter((c) => onPage.includes(c.cardId));
    const chosen = pack.length > 0 ? choosePick(p, pack, lean) : null;
    const target = chosen === null ? page.locator(enabled).first() : page.locator(`[data-testid="pack"] button[data-testid="card"][data-card-id="${chosen.cardId}"]`);
    const clicked = await pickFromPack(page, target, { timeout: 5_000 }).then(
      () => true,
      () => false,
    );
    if (clicked && chosen !== null) p.picks.push(chosen);
    // Under the server's pick rate limit (15 burst, then one per 250 ms).
    await page.waitForTimeout(450);
  }
  return false;
}

/* ── the tournament: what a person's page offers ─────────────────────── */

export interface Look {
  hash: string;
  /** On the room page itself: its path, with no table in the hash. */
  onRoom: boolean;
  board: boolean;
  result: string | null;
  /** The result screen's own words on how the game ended. */
  ending: string;
  enter: boolean;
  next: boolean;
  room: boolean;
  sideboardReady: boolean;
  /** The sideboard step is up: Ready pressed, it waits for the other seat. */
  sideboardStep: boolean;
  concede: boolean;
  tablePage: boolean;
  door: string | null;
  lit: boolean;
  says: string;
}

export async function look(page: Page): Promise<Look | null> {
  try {
    return await page.evaluate((): Look => {
      const q = (sel: string): Element | null => document.querySelector(sel);
      const usable = (sel: string): boolean => {
        const el = q(sel) as HTMLButtonElement | null;
        return el !== null && !el.disabled && el.getClientRects().length > 0;
      };
      return {
        hash: window.location.hash,
        // A room is its PATH, `room/<id>` (`packages/game-ui/src/screens/route.ts`); its tables are the hash.
        onRoom: /\/room\/[^/]+\/?$/.test(window.location.pathname) && window.location.hash.length <= 2,
        board: q('[aria-label="Game board"]') !== null,
        result: q('[data-testid="game-result"]')?.getAttribute('data-result') ?? (q('[data-testid="game-result"]') !== null ? '?' : null),
        ending: (q('[data-testid="game-result"] .live__result-ending')?.textContent ?? q('[data-testid="game-result"] h2')?.textContent ?? '').trim(),
        enter: usable('[data-testid="game-result-enter"]'),
        next: usable('[data-testid="game-result-next"]'),
        room: usable('[data-testid="game-result-room"]'),
        sideboardReady: usable('[data-testid="sideboard-ready"]'),
        sideboardStep: q('[data-testid="sideboard-step"]') !== null,
        concede: usable('[data-testid="live-concede"]'),
        tablePage: q('[data-testid="table-page"]') !== null,
        door: q('a[data-door]')?.getAttribute('data-door') ?? null,
        lit: q('[data-testid="pod-tables-row"][data-call] [data-testid="pod-tables-play"]') !== null,
        says: q('[data-testid="live-says"]')?.textContent ?? '',
      };
    });
  } catch {
    return null; // mid-navigation
  }
}

export async function stopHands(p: Player): Promise<void> {
  if (p.hands === null) return;
  await p.hands.close();
  p.hands = null;
}
