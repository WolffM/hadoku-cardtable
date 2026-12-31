// @vitest-environment jsdom
/**
 * The board renders a real game state — every number asserted here is read
 * off the committed fixture, a real Forge match's packet stream (see
 * `fixtures.ts` for its provenance). If the adapter mis-maps a zone, a count
 * below moves and this file fails.
 */

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, within } from '@testing-library/react';

import { cardStateKey, DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';
import type { DraftCard } from '@hadoku/shared';

import { NO_SHADOW, readSheet, readWith, styled, withoutComments } from '@hadoku/game-ui/css-source.testing.ts';

import { createProjector, type StateFrame } from '../../../server/src/play/visibility.ts';
import { cardImageUrl } from '../draft/cardImage.ts';
import { withServerArt } from './art.testing.ts';
import { toBoardView } from './adapter.ts';
import type { BoardCard, BoardEmblem, BoardView, StackEntry } from './board-view.ts';
import { Board } from './Board.tsx';
import { groupedStack } from './stack-view.tsx';
import { forgetArrangements } from './arrangement-store.ts';
import type { BoardInteraction } from './interaction.ts';
import { boardFromFixture, loadPackets } from './fixtures.ts';
import { foldPackets } from './fold.ts';
import { expectWirePackets, isAnnotationKey, type WireObject } from './wire.ts';
import { BOARD_CSS, CANVAS_CSS, CARD_CSS, FLIGHT_CSS, TEST_ART, TEST_IDS, dragCard, fixture, renderBoard, spyInteraction, turnOf, useBoardTest, viewWithArt } from './board.testing.ts';
import { putMarksBack } from '@hadoku/ui-shell/motion';

/**
 * The inspector is lane D's and is NOT stubbed — the real module mounts and the
 * real panel appears. The wrapper only counts: how many times the board booted
 * it, on what, and whether the mount effect's dispose actually ran.
 */
const inspector = vi.hoisted(() => ({ mounts: [] as { root: ParentNode; disposed: boolean }[] }));

vi.mock('./inspect/index.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./inspect/index.ts')>();
  return {
    ...real,
    mountInspector(root: ParentNode) {
      const entry = { root, disposed: false };
      inspector.mounts.push(entry);
      const dispose = real.mountInspector(root);
      return () => {
        entry.disposed = true;
        dispose();
      };
    },
  };
});

useBoardTest();

/**
 * Forge's own controls are the cards and the seats. `Regroup`, the one control
 * that was ours, was deleted in wave 31 §A.3, so every button NOT taken out of
 * the tab order is Forge's. R10 (wave 35) made every card face a real
 * `<button>` always (fixing a flicker a `button`/`div` element-type switch
 * caused — see `Board.tsx`'s comment above `CardOnBoard`'s face),
 * `tabIndex={-1}` when Forge has not offered it — NOT `disabled`, a second
 * R10 fix found live by lane E's e2e run: a real browser never dispatches a
 * pointer event to, or bubbles one past, a `disabled` element, so a disabled
 * card's arrange-drag could never start on a real mouse (jsdom does not
 * reproduce that suppression, which is why no unit test caught it the first
 * time). So "is a button" no longer distinguishes offered from not; "is a
 * button still in the tab order" does, and is what every test below now reads.
 */
// Wave 46 X3's stack carousel button (no Forge offer behind it, excluded on
// purpose) is gone with the row itself (§S) — nothing left to exclude.
const forgeButtons = (container: HTMLElement) => container.querySelectorAll('button:not([tabindex="-1"])');

/**
 * §A.4. The operator, 2026-09-27: *"i dont understand what 'turn bar' and 'seat 1
 * live' are relevant for so i think these should just be deleted."* So the bar is
 * GONE — not hidden, not emptied, not kept behind a `hidden` attribute to keep a
 * spec quiet. Turn and phase are the phase rail's now (`live/LiveBoard.tsx`,
 * §B.2, which is wide enough to be read), and `e2e/play.spec.ts`,
 * `e2e/table-fit.spec.ts` and `e2e/arrow.spec.ts` are re-pointed at `live-turn`
 * by §B.
 *
 * The `game over` banner it also carried (`.board__over`) is gone too, as of
 * wave 35 (R16): the operator's result screen (Rematch / Main menu) replaces
 * it, drawn by `LiveBoard` (lane L) over the board, not by `Board` itself. See
 * seam 4 in `docs/planning/wave35-2026-10-02.md`'s wave file.
 */
describe('the turn bar is deleted (§A.4)', () => {
  it('draws no bar, and leaves nothing of it behind under any name', () => {
    const { container, queryByTestId } = renderBoard();
    const board = container.querySelector<HTMLElement>('.board')!;
    expect(board.querySelector('.board__bar'), 'no bar element').toBeNull();
    expect(board.querySelector('header'), 'and no header of any class').toBeNull();
    for (const id of ['turn', 'turn-bar', 'phase', 'active-player']) {
      expect(queryByTestId(id), `no ${id}`).toBeNull();
    }
    // Nothing is hidden in its place either: the deletion is a deletion.
    expect(board.querySelectorAll('[hidden]'), 'nothing hidden stands in for it').toHaveLength(0);
    expect(board.textContent, 'and the turn number is not written anywhere').not.toContain('Turn 14');
  });

  it('draws no game-over banner of its own; the result screen is LiveBoard\'s', () => {
    const base = boardFromFixture(fixture);
    const { container } = renderBoard({ ...base, gameOver: true });
    expect(container.querySelector('.board__over'), 'Board draws no banner, even when the game is over').toBeNull();
    expect(container.textContent, 'and no "game over" text anywhere').not.toContain('game over');
  });
});

describe('the Command zone', () => {
  // 2026-10-22: *"for command zone i guess we need a place for that. maybe by default we use the bottom right of the board?"*
  it('draws each player’s Command zone as cards at the end of their hand row, and none for a player with nothing there', () => {
    const base = boardFromFixture(fixture);
    const piece = (id: number, name: string): BoardCard => ({ ...base.players[0]!.battlefield[0]!, id, attachedCardIds: [], card: { ...base.players[0]!.battlefield[0]!.card, name } });
    const view = { ...base, players: base.players.map((p) => (p.isViewer ? { ...p, command: [piece(9001, 'The Initiative'), piece(9002, 'Undercity')] } : p)) };
    const { seat, zone, container } = renderBoard(view);
    const mine = zone(0, 'command');
    expect(mine.getAttribute('aria-label')).toMatch(/Command zone$/);
    expect(mine.dataset.count).toBe('2');
    expect([...mine.querySelectorAll<HTMLElement>('.board-card')].map((c) => Number(c.dataset.cardId))).toEqual([9001, 9002]);
    // After the hand, in the seat: `board.css` puts it in the hand row's last column.
    expect(mine.previousElementSibling?.getAttribute('data-zone')).toBe('hand');
    expect(seat(1).querySelector('[data-zone="command"]'), 'the other player holds nothing there').toBeNull();
    expect(container.querySelectorAll('[data-zone="command"]')).toHaveLength(1);
  });

  // The operator, 2026-10-22: "what happens when there are lots of things in the command zone, ideally it is expandable just liky gy/exile".
  it('opens as a pile on a click, every card in it, as a graveyard does', () => {
    const base = boardFromFixture(fixture);
    const piece = (id: number, name: string): BoardCard => ({ ...base.players[0]!.battlefield[0]!, id, attachedCardIds: [], card: { ...base.players[0]!.battlefield[0]!.card, name } });
    const pieces = [piece(9001, 'The Initiative'), piece(9002, 'Undercity'), piece(9003, "Teferi's Effect"), piece(9004, 'The Monarch')];
    const view = { ...base, players: base.players.map((p) => (p.isViewer ? { ...p, command: pieces } : p)) };
    const { zone, container } = renderBoard(view);
    expect(container.querySelector('[data-testid="pile-view"]')).toBeNull();
    fireEvent.click(zone(0, 'command'));
    const pile = container.querySelector<HTMLElement>('[data-testid="pile-view"]');
    expect(pile?.dataset.zoneView).toBe('command');
    expect(pile?.getAttribute('aria-label')).toBe('Command zone');
    expect([...(pile?.querySelectorAll<HTMLElement>('.board-card') ?? [])].map((c) => Number(c.dataset.cardId)).sort()).toEqual([9001, 9002, 9003, 9004]);
  });
});

describe('players', () => {
  it('draws both players, the viewer last on screen, with their life totals', () => {
    const { getAllByTestId, seat } = renderBoard();
    const seats = getAllByTestId('player');
    expect(seats.map((s) => s.dataset.playerId)).toEqual(['1', '0']);
    expect(seat(0).dataset.viewer).toBe('true');
    expect(within(seat(0)).getByTestId('life').textContent).toBe('2');
    expect(within(seat(1)).getByTestId('life').textContent).toBe('16');
  });

  /*
   * §A.10: *"can we get symbols to display hand/deck size instead of words?"* So
   * the count IS the number, the word is the accessible name, and the mark beside
   * it is a drawn `<svg>` — both halves asserted, because a count that lost its
   * word entirely would be a symbol nobody can name. The hand's count is gone
   * (2026-10-17): a hand is drawn card by card, so it counts itself.
   */
  it('draws the library count as a symbol and a number, with the word in its accessible name, and no hand count', () => {
    const { seat } = renderBoard();
    const library = within(seat(0)).getByTestId('library-count');
    expect(library.textContent, 'the number, and no word').toBe('46');
    expect(library.getAttribute('aria-label')).toBe('library 46');
    expect(library.querySelector('svg.seat__count-art'), 'a drawn mark beside it').toBeTruthy();
    expect(within(seat(1)).getByTestId('library-count').textContent).toBe('47');
    expect(library.querySelectorAll('svg.seat__count-art :is(rect, path)'), 'three stacked cards, as the room list draws a deck').toHaveLength(3);
    expect(within(seat(0)).queryByTestId('hand-count')).toBeNull();
    expect(within(seat(1)).queryByTestId('hand-count')).toBeNull();
  });

  // 2026-10-17: *"Clicking on deck icon should let you open your deck list."* Your own only.
  it('makes the viewer’s own library count a button that opens their deck list, and nobody else’s', () => {
    const view = boardFromFixture(fixture);
    const opened: Element[] = [];
    const utils = render(createElement(Board, { view, boardLayout: 'type-separated', onOpenDeck: (from: Element) => opened.push(from) }));
    const seatEl = (id: number) => utils.container.querySelector<HTMLElement>(`[data-testid="player"][data-player-id="${id}"]`)!;
    const viewer = view.players.find((p) => p.isViewer)!;
    const other = view.players.find((p) => !p.isViewer)!;
    const mine = within(seatEl(viewer.id)).getByTestId('library-count');
    expect(mine.tagName).toBe('BUTTON');
    expect(mine.getAttribute('aria-label')).toBe(`library ${viewer.libraryCount}`);
    fireEvent.click(mine);
    expect(opened).toEqual([mine]);
    expect(within(seatEl(other.id)).getByTestId('library-count').tagName, 'the other seat’s list is hidden').toBe('SPAN');
  });

  it('draws the library count as no button when nothing opens a list (a watcher, a test board)', () => {
    const { seat } = renderBoard();
    expect(within(seat(0)).getByTestId('library-count').tagName).toBe('SPAN');
  });
});

/**
 * An emblem as the adapter reads it: Forge's effect card, `Emblem — <source>`, its own face carrying
 * no art of its own (`adapter.ts`'s `readEmblems`), and its source's art for the medallion.
 */
function emblemOf(id: number, source: string, text: string): BoardEmblem {
  const card: DraftCard = {
    cardId: `w${id}`,
    name: `Emblem — ${source}`,
    manaCost: [],
    manaValue: 0,
    colors: [],
    typeLine: 'Emblem',
    oracleText: '',
    setCode: 'LCC',
    collectorNumber: '',
    rarity: 'special',
  };
  return { id, source, text, card };
}

/*
 * The operator, 2026-10-14: *"i need a visual for emblems. let's make it so they go around the
 * player's avatar and hovering the players avatar shows all their emblems."* And 2026-10-21: *"we
 * already have the emblem card chip for the trigger, we can just use that. and when hovering over
 * the player, then we display the card chips. i do like the little circular icon around their
 * avatar, that's cute."*
 */
describe('emblems around the avatar', () => {
  const all = [
    emblemOf(1, 'Sorin, Lord of Innistrad', 'Creatures you control get +1/+0.'),
    emblemOf(2, 'Gideon, Ally of Zendikar', 'Creatures you control get +1/+1.'),
    emblemOf(3, 'Elspeth, Sun’s Champion', 'Creatures you control get +2/+2 and have flying.'),
    emblemOf(4, 'Narset Transcendent', "Your opponents can't cast noncreature spells."),
    emblemOf(5, 'Venser, the Sojourner', 'Whenever you cast a spell, exile target permanent.'),
  ];
  const withEmblems = (n: number, seats: 'them' | 'both' = 'them') => {
    const base = boardFromFixture(fixture);
    return { ...base, players: base.players.map((p) => (p.isViewer && seats === 'them' ? p : { ...p, emblems: all.slice(0, n) })) };
  };
  /** The chips a seat's avatar holds for the inspector (`inspect/`): the emblem trigger's own chip, one per emblem. */
  const chipsOf = (seat: HTMLElement) => Array.from(seat.querySelectorAll<HTMLElement>('[data-player-face] [data-emblem-chips] [data-ability-chip]'));

  it('draws one medallion per emblem around their owner’s avatar, and no text tip on the avatar or a medallion', () => {
    const { seat } = renderBoard(withEmblems(2));
    expect(seat(0).querySelectorAll('[data-emblem]'), 'none on the other seat').toHaveLength(0);
    expect(chipsOf(seat(0)), 'and no chips on the other seat').toHaveLength(0);
    const medallions = Array.from(seat(1).querySelectorAll<HTMLElement>('[data-emblem]'));
    expect(medallions.map((m) => m.dataset.slot)).toEqual(['0', '1']);
    expect(seat(1).querySelector('[data-player-face]')!.hasAttribute('data-tip'), 'the avatar’s hover is the inspector, not a tip').toBe(false);
    for (const m of medallions) expect(m.hasAttribute('data-tip'), 'nor a medallion’s').toBe(false);
  });

  it('the avatar holds each emblem as its trigger’s chip — the emblem’s name and Forge’s words — on either seat', () => {
    const { seat } = renderBoard(withEmblems(2, 'both'));
    for (const id of [0, 1]) {
      const chips = chipsOf(seat(id));
      expect(chips.map((c) => c.querySelector('.placed__chip-name')!.textContent), `seat ${id}`).toEqual([
        'Emblem — Sorin, Lord of Innistrad',
        'Emblem — Gideon, Ally of Zendikar',
      ]);
      expect(chips.map((c) => c.querySelector('.placed__chip-text')!.textContent)).toEqual(['Creatures you control get +1/+0.', 'Creatures you control get +1/+1.']);
      expect(seat(id).querySelector<HTMLElement>('[data-emblem-chips]')!.hidden, 'drawn for the inspector to enlarge, not on the table').toBe(true);
    }
  });

  it('an emblem has no printed art of its own: its chip draws no art and no illustrator or copyright line', () => {
    const { seat } = renderBoard(withEmblems(3));
    const chips = chipsOf(seat(1));
    expect(chips).toHaveLength(3);
    for (const c of chips) {
      expect(c.querySelector('img'), 'no art').toBeNull();
      expect(c.querySelector('.placed__chip-credit'), 'no credit line').toBeNull();
      expect(c.textContent).not.toMatch(/Illus\.|WotC/);
    }
    expect(seat(1).querySelector('.face__emblems')!.getAttribute('aria-label')).not.toMatch(/Illus\.|WotC/);
  });

  it('past four, three medallions and a fourth that counts the rest — and every emblem is still a chip', () => {
    const { seat } = renderBoard(withEmblems(5));
    expect(seat(1).querySelectorAll('[data-emblem]')).toHaveLength(3);
    const more = seat(1).querySelector<HTMLElement>('[data-emblem-more]')!;
    expect(more.textContent).toBe('+2');
    expect(more.dataset.slot).toBe('3');
    expect(chipsOf(seat(1))).toHaveLength(5);
  });
});

/*
 * The operator, 2026-10-19: *"let's make a special zone between their name and the deck symbol for
 * this type of information. by default that zone is empty, but when things like storm counters are
 * being tracked or extra turns, then it'd be good to show it there."*
 */
describe('the seat’s status zone', () => {
  const emblem = (id: number) => emblemOf(id, `Source ${id}`, `Text ${id}.`);
  const base = boardFromFixture(fixture);
  const withViewer = (extra: Partial<BoardView['players'][number]>, them: Partial<BoardView['players'][number]> = {}): BoardView => ({
    ...base,
    players: base.players.map((p) => (p.isViewer ? { ...p, ...extra } : { ...p, ...them })),
  });
  const status = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-player-bar] > [data-seat-status]')!;

  it('is in every seat’s bar, between the name and the library mark, and holds nothing while nothing is tracked', () => {
    const { seat } = renderBoard(base);
    for (const p of base.players) {
      const zone = status(seat(p.id));
      expect(zone, `seat ${p.id} has a status zone in its bar`).not.toBeNull();
      expect(zone.children, `seat ${p.id}'s is empty`).toHaveLength(0);
      expect(zone.dataset.items).toBe('0');
      const bar = [...seat(p.id).querySelector('[data-player-bar]')!.children];
      expect(bar.indexOf(zone), 'after the name').toBe(bar.findIndex((c) => c.classList.contains('seat__ident')) + 1);
    }
  });

  it('draws the storm count there, with its tip — not on the avatar', () => {
    const { seat } = renderBoard(withViewer({ storm: 4 }));
    const storm = within(status(seat(0))).getByTestId('storm-count');
    expect([storm.textContent, storm.dataset.storm, storm.dataset.tip, storm.getAttribute('aria-label')]).toEqual(['4', '4', 'Storm 4', 'Storm 4']);
    expect(seat(0).querySelector('[data-player-face] [data-testid="storm-count"], .face__emblems'), 'nothing on the face').toBeNull();
    expect(seat(1).querySelector('[data-testid="storm-count"]'), 'not on the other seat').toBeNull();
  });

  it('gives the avatar’s last slot back to emblems: four emblems are four medallions beside a storm count', () => {
    const { seat } = renderBoard(withViewer({ storm: 1, emblems: [1, 2, 3, 4].map(emblem) }));
    expect(Array.from(seat(0).querySelectorAll<HTMLElement>('[data-emblem]')).map((m) => m.dataset.slot)).toEqual(['0', '1', '2', '3']);
    expect(seat(0).querySelector('[data-emblem-more]')).toBeNull();
  });

  it('draws the extra turns to come on any seat, and the mark that this turn is one on the seat taking it', () => {
    const { seat } = renderBoard(withViewer({ extraTurn: true }, { extraTurns: 2 }));
    const coming = within(status(seat(1))).getByTestId('extra-turns');
    expect([coming.textContent, coming.dataset.extraTurns, coming.dataset.tip]).toEqual(['2', '2', '2 extra turns']);
    expect(coming.querySelector('svg'), 'a drawn mark').not.toBeNull();
    expect(seat(1).querySelector('[data-testid="extra-turn-now"]'), 'their turn is not an extra one').toBeNull();
    const now = within(status(seat(0))).getByTestId('extra-turn-now');
    expect([now.textContent, now.dataset.tip]).toEqual(['', 'Extra turn']);
    expect(seat(0).querySelector('[data-testid="extra-turns"]'), 'none to come on ours').toBeNull();
    expect(renderBoard(withViewer({ extraTurns: 1 })).seat(0).querySelector<HTMLElement>('[data-testid="extra-turns"]')!.dataset.tip).toBe('1 extra turn');
  });

  it('takes no room while empty, so the deck mark sits under the name; only the mana pool keeps its room', () => {
    // The operator, 2026-10-22: "can we squish the deck list / count button up to be below the name? … retain
    // space for the mana pool below that, but reclaim the other space if its not used".
    const css = styled(CANVAS_CSS);
    const { seat } = renderBoard(base);
    for (const id of [0, 1]) expect(css(status(seat(id)), 'display'), 'an empty status line is not drawn at all').toBe('none');
    const pool = (view: BoardView): string => {
      const { seat: s, unmount } = renderBoard(view);
      const height = css(s(0).querySelector<HTMLElement>('[data-mana-pool]')!, 'height');
      unmount();
      return height;
    };
    const emptyPool = pool(base);
    expect(emptyPool, 'the mana pool holds a height of its own').not.toBe('');
    expect(pool(withViewer({ manaPool: [{ color: 'R', count: 2 }] })), 'the same with mana as without').toBe(emptyPool);
    const bar = seat(0).querySelector<HTMLElement>('[data-player-bar]')!;
    expect(css(bar, 'display'), 'a column of what it draws, no fixed tracks').toBe('flex');
    const withChips = renderBoard(withViewer({ storm: 3, extraTurn: true, extraTurns: 1 }, { extraTurns: 1 }));
    expect(css(status(withChips.seat(0)), 'display'), 'a chip draws the line').not.toBe('none');
  });
});

describe('zones', () => {
  it('lays out each battlefield with the fixture’s permanents, grouped by what they are', () => {
    const { zone, cardNames } = renderBoard();
    expect(zone(0, 'battlefield').dataset.count).toBe('5');
    // The fixture's own order is two gates, an island, a gate, an island with
    // the creature third; grouped, the lands come first and the creature last.
    expect(cardNames(zone(0, 'battlefield'))).toEqual([
      'Izzet Guildgate',
      'Island',
      'Izzet Guildgate',
      'Island',
      'Fire Urchin',
    ]);
    expect(zone(1, 'battlefield').dataset.count).toBe('8');
    expect(cardNames(zone(1, 'battlefield'))).toContain('Vulshok War Boar');
    expect(cardNames(zone(1, 'battlefield')).filter((n) => n === 'Mountain')).toHaveLength(4);
  });

  /*
   * §A.15: a card's state is DRAWN, not written. The operator: *"all the
   * text you have written on the card looks ugly."* So `tapped` is the turn
   * `card.css` makes, and the WORD is gone from the card entirely — which is the
   * half a revert would put back, so it is the half asserted.
   */
  it('marks tapped permanents by turning them, and writes the word nowhere', () => {
    const { zone } = renderBoard();
    const field = zone(1, 'battlefield');
    const tapped = field.querySelectorAll('[data-tapped]');
    // Mountain 87, Mountain 78, Vulshok War Boar 99.
    expect(tapped).toHaveLength(3);
    expect(field.textContent, 'no card on the board says "tapped"').not.toContain('tapped');
    // And the turn is real: the cascade gives a tapped card a quarter turn, and an untapped one none.
    const css = styled(CANVAS_CSS);
    expect(turnOf(css, tapped[0]!)).toContain('90deg');
    expect(turnOf(css, field.querySelector('[data-board-card]:not([data-tapped])')!)).not.toContain('90deg');
  });

  it('reports summoning sickness only for creatures on the battlefield', () => {
    /*
     * Forge's raw `Sickness` is true on most cards in HAND and in a GRAVEYARD too
     * — which is exactly the reason the state layer is drawn on the battlefield
     * and nowhere else: nothing in a hand is sick, blocking or attacking in any
     * way a player can act on.
     *
     * The committed fixture's own board carries none of these states, so the sick
     * creature is put there by hand. Its ZONE is what is under test.
     */
    const base = boardFromFixture(fixture);
    const sicken = (p: (typeof base.players)[number]) =>
      !p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => ({ ...c, summoningSick: true })) };
    const { zone } = renderBoard({ ...base, players: base.players.map(sicken) });
    expect(zone(0, 'hand').querySelectorAll('.board-card__marks')).toHaveLength(0);
    expect(zone(0, 'graveyard').querySelectorAll('.board-card__marks')).toHaveLength(0);
    expect(
      zone(0, 'battlefield').querySelectorAll('.board-card__mark[data-mark="sick"]').length,
      'every creature on the battlefield wears the mark',
    ).toBe(base.players.find((p) => p.isViewer)!.battlefield.length);
  });

  it('fills graveyards and leaves exile empty, as the game did', () => {
    const { zone, cardNames } = renderBoard();
    expect(cardNames(zone(0, 'graveyard'))).toEqual(['Fire Urchin', 'Rubblebelt Boar', "Ral's Staticaster"]);
    expect(cardNames(zone(1, 'graveyard'))).toEqual(['Oxidda Golem', 'Gemini Engine', 'Pyrite Spellbomb']);
    expect(zone(0, 'exile').dataset.count).toBe('0');
    expect(zone(1, 'exile').dataset.count).toBe('0');
  });

  it('shows the viewer’s hand as cards', () => {
    const { zone, cardNames } = renderBoard();
    expect(zone(0, 'hand').dataset.count).toBe('5');
    expect(cardNames(zone(0, 'hand'))).toEqual([
      'Leapfrog',
      'Fearless Halberdier',
      "Ral's Dispersal",
      'Fearless Halberdier',
      'Hellkite Whelp',
    ]);
  });
});

/*
 * Wave 59 §S: the thumbnail row, the lone band's pulse on a source
 * (`LoneAbilityContext`), and every class and attribute either one drew
 * (`.stack__item`, `.stack__items`, `data-stack-source`) are deleted outright
 * — `live/placed.ts` draws every item on the stack as a card at a point, in
 * the overlay, for both seats; `placed.test.ts` is where that drawing itself
 * is tested. What is left here is the zone's own bookkeeping (`data-count`,
 * `data-carried`) and the proof that nothing of the old row survives,
 * whatever shape the stack is in — one spell, one ability, two, or several.
 */
describe('the stack with one thing on it (the stack redesign)', () => {
  const base = boardFromFixture(fixture);
  const spell = base.stack.find((item) => !item.isAbility)!;
  const ability = base.stack.find((item) => item.isAbility)!;

  it('a lone spell is a non-visual zone (data-count alone) — live/placed.ts draws the card', () => {
    const { container } = renderBoard({ ...base, stack: [spell] });
    const stack = container.querySelector<HTMLElement>('[data-zone="stack"]')!;
    expect(stack.dataset.count).toBe('1');
    expect(stack.children, 'the zone itself draws nothing — no row, no band').toHaveLength(0);
    expect(container.querySelector('.stack__item'), 'the old thumbnail class is gone, not merely empty').toBeNull();
  });

  it('a lone ability pulses nothing — the old LoneAbilityContext source mark is deleted with the band', () => {
    const { container } = renderBoard({ ...base, stack: [ability] });
    const stack = container.querySelector<HTMLElement>('[data-zone="stack"]')!;
    expect(stack.dataset.count, 'Forge still has one item').toBe('1');
    expect(container.querySelectorAll('[data-stack-source]'), 'the ephemeral card replaces the pulse — nothing on the battlefield marks itself any more').toHaveLength(0);
    const source = container.querySelector<HTMLElement>(`li.board-card[data-card-id="${ability.sourceCardId}"]`)!;
    expect(source.dataset.stackId, 'the permanent itself no longer carries the item’s id either').toBeUndefined();
  });

  it('two items: still no row, still no pulse, whatever Forge has on the stack', () => {
    const { container } = renderBoard({ ...base, stack: [ability, spell] });
    const stack = container.querySelector<HTMLElement>('[data-zone="stack"]')!;
    expect(stack.dataset.count).toBe('2');
    expect(stack.children).toHaveLength(0);
    expect(container.querySelector('[data-stack-source]')).toBeNull();
    expect(container.querySelector('li.board-card[data-stack-id]'), 'no board card carries a stack id').toBeNull();
  });

  it('an ability off a card the board does not draw: still nothing here — live/placed.ts has its own default-spot fallback', () => {
    const { container } = renderBoard({ ...base, stack: [{ ...ability, sourceCardId: 424242 }] });
    const stack = container.querySelector<HTMLElement>('[data-zone="stack"]')!;
    expect(stack.dataset.count).toBe('1');
    expect(stack.children).toHaveLength(0);
    expect(container.querySelector('[data-stack-source]')).toBeNull();
  });
});

describe('groupedStack (Settled 2: "identical items group into one row with ×N")', () => {
  const base = boardFromFixture(fixture);
  const ability = base.stack.find((item) => item.isAbility)!;
  const spell = base.stack.find((item) => !item.isAbility)!;

  it('ten untargeted triggers off the same source, with the same stack text, are one row ×10', () => {
    const triggers = Array.from({ length: 10 }, (_, i) => ({ ...ability, id: ability.id + i }));
    const groups = groupedStack(triggers);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.count).toBe(10);
    expect(groups[0]!.label).toBe(ability.sourceName);
  });

  it('different sources, or a different stack description, are different rows — never merged', () => {
    const differentSource = { ...ability, id: ability.id + 100, sourceCardId: (ability.sourceCardId ?? 0) + 1 };
    const differentText = { ...ability, id: ability.id + 200, description: `${ability.description} (Targeting: something)` };
    const groups = groupedStack([ability, differentSource, differentText]);
    expect(groups.map((g) => g.count)).toEqual([1, 1, 1]);
  });

  it('a spell and an ability never merge even sharing a source id, since they are different kinds of item', () => {
    const groups = groupedStack([ability, { ...spell, sourceCardId: ability.sourceCardId, description: ability.description }]);
    expect(groups).toHaveLength(2);
  });

  it('keeps top-of-stack-first order: the FIRST occurrence of a group decides its row position', () => {
    const a = { ...ability, id: 1, description: 'first' };
    const b = { ...spell, id: 2, description: 'second' };
    const aAgain = { ...ability, id: 3, description: 'first' };
    const groups = groupedStack([a, b, aAgain]);
    expect(groups.map((g) => g.label)).toEqual([a.sourceName, b.sourceName]);
    expect(groups[0]!.count).toBe(2);
  });

  it('an empty stack groups to nothing', () => {
    expect(groupedStack([])).toEqual([]);
  });
});

describe('the portrait stack chip counts what the board draws on the stack (Settled 2)', () => {
  /*
   * promo-valakut in real portrait: at the first Valakut target question the board draws ten trigger
   * chips (`live/placed.ts` draws `view.stack` and `view.pendingTriggers` alike), but Forge has put
   * none of them on the stack yet, so a chip that counted `view.stack` alone did not exist at all.
   */
  it('ten triggers waiting for their targets: the chip reads 10, and its list is one row ×10', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const base = boardFromFixture(fixture);
    const ability = base.stack.find((item) => item.isAbility)!;
    const waiting = Array.from({ length: 10 }, (_, i) => ({ ...ability, id: -(100 + i), pending: true as const }));
    const { container } = renderBoard({ ...base, stack: [], pendingTriggers: waiting }, undefined, 'single');

    const chip = container.querySelector<HTMLButtonElement>('[data-testid="stack-chip"]');
    expect(chip?.textContent, 'the chip counts the ten waiting triggers').toBe('10');
    fireEvent.click(chip!);
    const rows = container.querySelectorAll('[data-testid="stack-sheet-row"]');
    expect(rows, 'ten of one trigger are one row').toHaveLength(1);
    expect(rows[0]!.textContent).toContain('×10');
  });
});

describe('the stack', () => {
  it('data-carried tracks a played card standing in for its own spell, whatever placed.ts draws for it', () => {
    const base = boardFromFixture(fixture);
    const { container } = renderBoard(base);
    const stack = container.querySelector<HTMLElement>('[data-zone="stack"]')!;
    expect(stack.dataset.count, 'the real fixture’s own two items').toBe('2');
    expect(stack.dataset.carried, 'nothing is carried off-screen without carryCastOffStack').toBeUndefined();
  });

  it('is the one zone every reader still finds its item through — live/placed.ts’s own [data-placed-spell], never the old row', () => {
    const base = boardFromFixture(fixture);
    const { container } = renderBoard(base);
    for (const item of base.stack) {
      expect(container.querySelector(`[data-placed-spell="${item.id}"]`), `item ${item.id} is drawn`).not.toBeNull();
      expect(container.querySelector(`.stack__item[data-stack-id="${item.id}"]`), 'never the deleted row').toBeNull();
    }
  });
});

describe('art (D15: a lookup, not a URL)', () => {
  it('draws both battlefields and the viewer’s hand as art, through the resolver', () => {
    const { zone } = renderBoard(viewWithArt());
    for (const [seatId, name, count] of [
      [0, 'battlefield', 5],
      [1, 'battlefield', 8],
      [0, 'hand', 5],
    ] as const) {
      const cards = [...zone(seatId, name).querySelectorAll<HTMLElement>('[data-board-card]')];
      expect(cards, `${name} of ${seatId}`).toHaveLength(count);
      for (const card of cards) {
        const cardName = card.querySelector('.card__name')!.textContent!;
        const img = card.querySelector('img');
        expect(img, `${cardName} has art`).not.toBeNull();
        // The exact URL the draft's CardTile builds for that id — no host of our own.
        expect(img!.getAttribute('src')).toBe(cardImageUrl(TEST_IDS.get(cardName)));
      }
    }
  });

  it('builds no image for a face the server sent no art id', () => {
    const view = toBoardView(foldPackets(loadPackets(fixture)).state, 27, { viewerPlayerId: 0 });
    const { container } = renderBoard(view);
    expect(container.querySelectorAll('[data-testid="card"]').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(container.innerHTML).not.toMatch(/url\(/);
  });
});

/* ── hidden information ───────────────────────────────────────────────── */

/** Seat 1's hand in the raw stream: the cards the viewer must never see. */
function opponentHandNames(): string[] {
  const { state } = foldPackets(loadPackets(fixture));
  const hand = state.get(deltaKey(DELTA_TYPE.player, 1))?.Hand as { v: { v: number }[] };
  return hand.v.map((x) => {
    const face = state.get(cardStateKey(x.v, 0))!;
    return (face.Name as { v: string }).v;
  });
}

/** The fixture as the SERVER sends it to seat 0: every packet through the seat projector. */
function projectedForViewer(): BoardView {
  const projector = createProjector(fixture.viewerPlayerId, TEST_ART);
  const projected = loadPackets(fixture).map((p) => {
    const strip = (m: Record<string, WireObject>) =>
      Object.fromEntries(Object.entries(m).filter(([k]) => !isAnnotationKey(k)));
    const frame = {
      kind: 'notify',
      method: 'applyDelta',
      payload: { packet: { ...p, newObjects: strip(p.newObjects), objectDeltas: strip(p.objectDeltas) } },
    } as unknown as StateFrame;
    const out = projector.project(frame);
    if (out.method !== 'applyDelta') throw new Error(`projector turned applyDelta into ${out.method}`);
    return out.payload.packet;
  });
  const { state, seq } = foldPackets(expectWirePackets(projected, 'projected fixture'));
  return toBoardView(state, seq, { viewerPlayerId: fixture.viewerPlayerId });
}

describe('hidden information', () => {
  const secrets = opponentHandNames();

  it('knows what it is guarding: the opponent’s hand is two named cards on the raw wire', () => {
    expect(secrets).toEqual(['Talon of Pain', 'Electrostatic Bolt']);
    const wire = JSON.stringify(fixture.raw);
    for (const name of secrets) expect(wire).toContain(`"${name}"`);
  });

  for (const [source, make] of [
    ['a frame projected for the viewer’s seat', projectedForViewer],
    ['the raw stream (the renderer is the last line)', () => viewWithArt()],
  ] as const) {
    it(`from ${source}: the opponent’s hand is backs and a count — no face, no name, no art`, () => {
      const { zone, container } = renderBoard(make());
      const hand = zone(1, 'hand');
      expect(hand.dataset.count).toBe('2');
      /*
       * The count is `data-count` and nothing else now: §A.3 dropped every zone
       * caption, so the strip holds backs and not one word — neither the old
       * "2 cards, hidden" sentence nor the "Hand 2" head that replaced it.
       */
      expect(hand.textContent).toBe('');
      expect(hand.querySelector('.zone__head'), 'and no caption either').toBeNull();
      const them = make().players.find((pl) => !pl.isViewer)!;
      expect(hand.getAttribute('aria-label'), 'the zone is still named, to a reader').toBe(`${them.name} Hand`);
      expect(hand.querySelectorAll('[data-card-back]')).toHaveLength(2);
      expect(hand.querySelectorAll('[data-board-card], [data-testid="card"], img')).toHaveLength(0);

      for (const name of secrets) {
        expect(container.textContent).not.toContain(name);
        expect(container.innerHTML).not.toContain(TEST_IDS.get(name)!);
      }
      // The same render does show what the viewer may see, with art: the
      // check above is not passing because nothing rendered at all.
      const mine = zone(0, 'hand');
      expect(mine.querySelectorAll('[data-board-card]')).toHaveLength(5);
      expect(mine.querySelectorAll('img')).toHaveLength(5);
    });
  }
});

describe('BoardInteraction', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const them = view.players.find((p) => !p.isViewer)!;
  // One of each zone the viewer can see: my land, my hand, their creature, my graveyard.
  const picks = [me.battlefield[1]!.id, me.hand![2]!.id, them.battlefield.at(-1)!.id, me.graveyard[0]!.id];

  it('with no interaction, nothing Forge offers on the board is a button', () => {
    const { container } = renderBoard(view);
    expect(forgeButtons(container)).toHaveLength(0);
    expect(container.querySelectorAll('[data-selectable]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-arrange-reset]'), 'Regroup is gone (§A.3)').toHaveLength(0);
  });

  it('makes exactly the selectable cards buttons, and a click reports the id', () => {
    const { interaction, onSelectCard, onSelectPlayer } = spyInteraction(picks);
    const { container } = renderBoard(view, interaction);

    const marked = [...container.querySelectorAll<HTMLElement>('[data-board-card][data-selectable]')];
    expect(marked.map((el) => Number(el.dataset.boardCard)).sort()).toEqual([...picks].sort());
    expect(forgeButtons(container)).toHaveLength(picks.length);

    for (const id of picks) {
      const face = container.querySelector<HTMLElement>(`[data-board-card="${id}"] > .board-card__face`)!;
      // A real button: in the tab order, and Enter/Space are the browser's.
      expect(face.tagName).toBe('BUTTON');
      expect(face.tabIndex).toBe(0);
      fireEvent.click(face);
    }
    expect(onSelectCard.mock.calls.map(([id]) => id)).toEqual(picks);
    expect(onSelectPlayer).not.toHaveBeenCalled();
  });

  /**
   * The operator: *"hard to tell when i have a card selected because the
   * background for all cards is green."* `highlighted` is a SUBSET of
   * `selectable` (Forge's own fold, `live/match.ts`) — a card may be picked
   * only once it is also offered — so a picked card must carry both
   * attributes and an offered-only card must carry `data-selectable` alone.
   */
  it('a picked card carries data-picked and data-selectable; an offered-only card carries data-selectable alone', () => {
    const [pickedId, ...restOffered] = picks;
    const { interaction } = spyInteraction(picks, [], false, [], undefined, [pickedId!]);
    const { container } = renderBoard(view, interaction);

    const pickedCard = container.querySelector<HTMLElement>(`[data-board-card="${pickedId}"]`)!;
    expect(pickedCard.hasAttribute('data-selectable')).toBe(true);
    expect(pickedCard.hasAttribute('data-picked')).toBe(true);
    // The same fact the drawing says, for anything that cannot see the mark.
    expect(pickedCard.querySelector('.board-card__face')!.getAttribute('aria-pressed')).toBe('true');

    for (const id of restOffered) {
      const offeredOnly = container.querySelector<HTMLElement>(`[data-board-card="${id}"]`)!;
      expect(offeredOnly.hasAttribute('data-selectable'), 'still offered').toBe(true);
      expect(offeredOnly.hasAttribute('data-picked'), 'but not picked').toBe(false);
      expect(offeredOnly.querySelector('.board-card__face')!.getAttribute('aria-pressed')).toBe('false');
    }
  });

  /**
   * R10 (wave 35): an inert card's face is still a `<button>` — see the
   * comment above `CardOnBoard`'s face in `Board.tsx` for why the element type
   * no longer switches — but it is `tabIndex={-1}`, NOT `disabled` (a second
   * R10 fix, found live: a real browser suppresses pointer events on a
   * `disabled` element, which breaks the arrange-drag's own press; jsdom does
   * not reproduce that, so no unit test caught it the first time). `tabIndex`
   * alone keeps every behaviour this test pins: out of the tab order, and
   * never selected. Its click is reported as refused, so the
   * match log keeps it and a summoning-sick creature can say so.
   */
  it('an inert card is a button taken OUT of the tab order, and a click on it is refused, never selected', () => {
    const { interaction, onSelectCard } = spyInteraction(picks);
    const onRefusedCard = vi.fn<(id: number) => void>();
    const { container } = renderBoard(view, { ...interaction, onRefusedCard });
    const inert = [...container.querySelectorAll<HTMLElement>('[data-board-card]:not([data-selectable])')];
    // 5 + 8 battlefield, 3 + 3 graveyard, 5 in hand: 24 cards, 4 of them picked.
    expect(inert).toHaveLength(24 - picks.length);
    for (const card of inert) {
      const face = card.querySelector<HTMLButtonElement>('button.board-card__face')!;
      expect(face, 'still a button').not.toBeNull();
      expect(face.tabIndex, 'out of the tab order, not disabled').toBe(-1);
      // Never `disabled`: a real browser suppresses a pointer event on a
      // disabled element entirely (jsdom does not, which is why this needs
      // its own assertion rather than relying on the real-browser repro).
      expect(face.hasAttribute('disabled'), 'disabled would break the arrange-drag in a real browser').toBe(false);
      fireEvent.click(card.querySelector('.board-card__face')!);
      fireEvent.click(card.querySelector('[data-testid="card"]')!);
    }
    expect(onSelectCard).not.toHaveBeenCalled();
    expect(new Set(onRefusedCard.mock.calls.map(([id]) => id)), 'every inert card, each of its two clicks').toEqual(new Set(inert.map((c) => Number(c.dataset.boardCard))));
    expect(onRefusedCard).toHaveBeenCalledTimes(inert.length * 2);
  });

  it('a selectable player’s seat is a button that reports the player id; the other is inert', () => {
    const { interaction, onSelectCard, onSelectPlayer } = spyInteraction([], [them.id]);
    const { seat } = renderBoard(view, interaction);
    expect(seat(them.id).dataset.selectable).toBe('true');
    expect(seat(me.id).dataset.selectable).toBeUndefined();
    // Wave 31 §A.3 deleted `Regroup`, the one button of ours in the bar, so a seat
    // that is not selectable holds no button at all.
    expect(seat(me.id).querySelector('[data-player-bar] button')).toBeNull();
    fireEvent.click(seat(me.id).querySelector('.seat__name')!);
    // Their bar holds two ways to choose them — the name and the face. This is
    // the name.
    fireEvent.click(seat(them.id).querySelector<HTMLElement>('.seat__select')!);
    expect(onSelectPlayer.mock.calls).toEqual([[them.id]]);
    expect(onSelectCard).not.toHaveBeenCalled();
  });

  it('a spell on the stack is selectable by its card id', () => {
    const spell = view.stack.find((s) => !s.isAbility)!;
    expect(spell.sourceCardId).not.toBeNull();
    const { interaction, onSelectCard } = spyInteraction([spell.sourceCardId!]);
    const { container } = renderBoard(view, interaction);
    // §S: `live/placed.ts` owns the drawing now — `Board` only wires `interaction`
    // through (`installPlaced`'s own `notify`, `PlacedInteraction`); the click
    // itself is `placed.test.ts`'s own "Q18" test. This is the end-to-end wiring.
    const item = container.querySelector<HTMLElement>(`[data-placed-spell="${spell.id}"]`)!;
    expect(item.dataset.selectable).toBe('');
    fireEvent.click(item);
    expect(onSelectCard.mock.calls).toEqual([[spell.sourceCardId]]);
  });

  /*
   * Q18 (wave 33 §B.1), reported while w32 ran: Glint Hawk Idol's own trigger
   * drew as clickable on the stack. Its `sourceCardId` is the permanent on
   * the battlefield, which Forge offers for its own (re-)activation, so the
   * stack entry became a second button for the SAME action — a click on it
   * called `onSelectCard(sourceId)`, exactly what clicking the permanent
   * does. Only a SPELL's card may ever be selectable by id this way (above);
   * an ability's never is, however Forge's `selectable` set reads at the
   * moment.
   */
  it('Q18: an ABILITY entry on the stack is never selectable by its card id, even while Forge offers that permanent', () => {
    const permanent = me.battlefield[0]!;
    const abilityEntry: StackEntry = {
      id: 999001,
      description: 'Deals 2 damage to any target.',
      sourceCardId: permanent.id,
      sourceName: permanent.card.name,
      sourceCard: permanent.card,
      controllerName: me.name,
      isAbility: true,
    };
    // Beside a spell: alone, an ability is drawn on its source, not in the row (the stack redesign; its own test below).
    const withAbilityOnStack: BoardView = { ...view, stack: [abilityEntry, view.stack[1]!] };
    // Forge really is offering this card id — for the permanent's own activation.
    const { interaction, onSelectCard } = spyInteraction([permanent.id]);
    const { container } = renderBoard(withAbilityOnStack, interaction);

    const item = container.querySelector<HTMLElement>(`[data-placed-spell="${abilityEntry.id}"]`)!;
    expect(item.dataset.selectable, 'inert, unlike a spell entry above').toBeUndefined();
    fireEvent.click(item);
    expect(onSelectCard).not.toHaveBeenCalled();

    // The permanent itself is still exactly as clickable as Forge said.
    const cardFace = container.querySelector<HTMLElement>(`[data-board-card="${permanent.id}"] > .board-card__face`)!;
    expect(cardFace.tagName).toBe('BUTTON');
    fireEvent.click(cardFace);
    expect(onSelectCard.mock.calls).toEqual([[permanent.id]]);
  });

  it('an id Forge names that is not on the board makes nothing clickable', () => {
    const { interaction } = spyInteraction([987654]);
    const { container } = renderBoard(view, interaction);
    expect(forgeButtons(container)).toHaveLength(0);
  });

  /**
   * R10 (wave 35), diagnosed: a creature taps to attack and, for one frame,
   * "Creature" and its rules text flicker over the art. Root cause — `live/combat.ts`'s
   * `declaredAttackers` only re-adds a just-declared attacker to `selectable` once
   * Forge's `buttons` show "Call Back", a signal separate from the view's own
   * `Attacking` flag, so there is a real window where `selectable` goes
   * true → false → true for the same card across consecutive renders. Before this
   * fix, `CardOnBoard` drew `.board-card__face` as a `<button>` when selectable and
   * a `<div>` otherwise — an element-TYPE change, which React can only satisfy by
   * unmounting the old node and mounting a new one. That tore down `CardTile`'s
   * `<img>` each time, and for the frame before the fresh one painted, the text
   * underneath (normally hidden behind the art) showed through.
   *
   * This proves the fix structurally rather than by screenshot timing: the face
   * node's IDENTITY survives a selectable → inert → selectable round trip. Mutate
   * `CardOnBoard` back to the old `button`/`div` ternary and this fails (counts in
   * the lane report).
   */
  it("R10: a card's face never remounts when Forge toggles whether it may be chosen", () => {
    const id = me.battlefield[0]!.id;
    const { interaction: offered } = spyInteraction([id]);
    const { interaction: inert } = spyInteraction([]);
    const { container, rerender } = renderBoard(view, offered);
    const faceOf = () => container.querySelector<HTMLElement>(`[data-board-card="${id}"] > .board-card__face`)!;
    const first = faceOf();
    expect(first.tagName, 'offered: a real button').toBe('BUTTON');
    rerender(createElement(Board, { view, interaction: inert, boardLayout: 'type-separated' }));
    const second = faceOf();
    expect(second, 'the SAME node, not a new one, once Forge withdraws the offer').toBe(first);
    expect(second.tagName, 'still a button, now out of the tab order').toBe('BUTTON');
    expect(second.tabIndex).toBe(-1);
    rerender(createElement(Board, { view, interaction: offered, boardLayout: 'type-separated' }));
    const third = faceOf();
    expect(third, 'and still the same node once Forge re-offers it').toBe(first);
    expect(third.tabIndex).toBe(0);
  });

  it('a second refusal of the same card writes `data-refused` again, so its shake plays again', () => {
    const id = me.hand![0]!.id;
    const { interaction } = spyInteraction([]);
    const refusal = (seq: number) => createElement(Board, { view, interaction: { ...interaction, refused: { card: id, seq } }, boardLayout: 'type-separated' });
    const { container, rerender } = render(refusal(1));
    const card = container.querySelector<HTMLElement>(`[data-board-card="${id}"]`)!;
    putMarksBack();
    expect(card.hasAttribute('data-refused'), 'the refused card is marked').toBe(true);
    const seen = new MutationObserver(() => undefined);
    seen.observe(card, { attributeFilter: ['data-refused'] });
    for (const seq of [2, 3]) {
      rerender(refusal(seq));
      putMarksBack();
      expect(seen.takeRecords().length, `refusal ${seq} writes the mark again`).toBeGreaterThan(0);
      expect(container.querySelector(`[data-board-card="${id}"]`), 'on the same card').toBe(card);
      expect(card.hasAttribute('data-refused'), 'and the card stays marked').toBe(true);
    }
    seen.disconnect();
  });
});

/**
 * Item 16 — the operator: *"things like morbid should be visible when they
 * are active. the 'orange glow' from hearthstone."* `data-can-act` is the
 * buildable half (`BoardInteraction.actionable`'s own note); see
 * `docs/planning/wave29-evidence/A-morbid.md` for the other half.
 */
describe('item 16 — a card that could do something glows (data-can-act)', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const glowing = me.battlefield[0]!;
  const plain = me.battlefield[1]!;

  it('a card in `actionable` carries data-can-act; one outside it does not', () => {
    const { interaction } = spyInteraction([], [], false, [glowing.id]);
    const { container } = renderBoard(view, interaction);
    expect(container.querySelector(`[data-board-card="${glowing.id}"]`)!.getAttribute('data-can-act')).toBe('true');
    expect(container.querySelector(`[data-board-card="${plain.id}"]`)!.hasAttribute('data-can-act')).toBe(false);
  });

  it('with no interaction at all, nothing glows — the safe default every fixture renders in', () => {
    const { container } = renderBoard(view);
    expect(container.querySelectorAll('[data-can-act]')).toHaveLength(0);
  });
});

/*
 * A hand offering a card for the open pick says so itself (`data-offers`, `zones.tsx`): portrait's raised hand reads it
 * (`portrait.css`), never a `:has()` over the hand's cards, which Chromium tests again on every change to any of them.
 */
describe('a hand holding an offered card says so (data-offers)', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const inHand = me.hand![0]!;
  const onField = me.battlefield[0]!;
  const hand = (container: HTMLElement) => container.querySelector('.seat[data-viewer] .zone--hand')!;

  it('offered in the hand: the hand carries it; offered elsewhere, or nothing offered: it does not', () => {
    expect(hand(renderBoard(view, spyInteraction([inHand.id]).interaction).container).hasAttribute('data-offers')).toBe(true);
    cleanup();
    expect(hand(renderBoard(view, spyInteraction([onField.id]).interaction).container).hasAttribute('data-offers')).toBe(false);
    cleanup();
    expect(hand(renderBoard(view).container).hasAttribute('data-offers')).toBe(false);
  });
});

/**
 * Item 17.2 — the operator: *"when playing a card, it should get put in the
 * 'decision area' and the arrow should draw from there."*
 */
describe('item 17.2 — a card being played is staged, and leaves its hand slot', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const staged = me.hand![0]!;

  it('the staged card is drawn once, inside .staging, and its own hand no longer holds it', () => {
    const { interaction } = spyInteraction([], [], true, [], staged.id);
    const { container } = renderBoard(view, interaction);

    const inStaging = container.querySelector(`.staging [data-board-card="${staged.id}"]`);
    expect(inStaging, 'the staging area draws it').not.toBeNull();
    // Exactly one element on the whole board carries this id — the invariant
    // `Board.tsx`'s own header states (`data-card-id` is unique across the
    // board), which two copies of the staged card would have broken.
    expect(container.querySelectorAll(`[data-board-card="${staged.id}"]`)).toHaveLength(1);

    const hand = container.querySelector('[data-zone="hand"][data-owner="you"]')!;
    expect(hand.querySelector(`[data-board-card="${staged.id}"]`), 'gone from the hand it was drawn from').toBeNull();
    // Every OTHER hand card is unaffected.
    expect(hand.querySelectorAll('[data-board-card]')).toHaveLength(me.hand!.length - 1);
  });

  it('with no stagedCardId, .staging is not on the page and the hand draws every card — the safe default', () => {
    const { interaction } = spyInteraction([]);
    const { container } = renderBoard(view, interaction);
    expect(container.querySelector('.staging')).toBeNull();
    const hand = container.querySelector('[data-zone="hand"][data-owner="you"]')!;
    expect(hand.querySelectorAll('[data-board-card]')).toHaveLength(me.hand!.length);
  });
});

/** Comments out, so a grep for a rule cannot be satisfied by prose about it: both files discuss `writing-mode` and `rotate` at length. */
const BOARD_RULES = withoutComments(BOARD_CSS);

/** The fixture's own spell on the stack, repeated, so the only thing that varies is how many (a lone ABILITY draws on its source instead). */
function withStack(base: BoardView, n: number): BoardView {
  const seed = base.stack.find((item) => !item.isAbility) ?? base.stack[0]!;
  return { ...base, stack: Array.from({ length: n }, (_, i) => ({ ...seed, id: 9000 + i })) };
}

describe('the canvas is static', () => {
  const base = boardFromFixture(fixture);
  const counts = [0, 1, 5] as const;

  it('draws every other slot identically with 0, 1 and 5 items on the stack — the zone itself never grows a child', () => {
    const shots = counts.map((n) => {
      const { container } = renderBoard(withStack(base, n));
      const board = container.querySelector<HTMLElement>('.board')!;
      const stack = board.querySelector<HTMLElement>('[data-zone="stack"]')!;
      const overlay = board.querySelector<HTMLElement>('[data-board-overlay]')!;
      const shot = {
        // Everything outside the stack's own zone AND the overlay, byte for byte.
        // The overlay is `live/placed.ts`'s to vary — out of flow, so a track
        // never moves for it (the same exemption the inspector's panel and the
        // floating numbers already had).
        // Less each tile's faces key, a count of the tiles drawn so far.
        rest: board.outerHTML.replace(stack.outerHTML, '<!--stack-->').replace(overlay.outerHTML, '<!--overlay-->').replace(/ data-faces="[^"]*"/g, ''),
        // The viewer's battlefield on its own, because that is the box the
        // operator watched move.
        battlefield: board.querySelector<HTMLElement>('.seat[data-viewer] > [data-zone="battlefield"]')!.outerHTML.replace(/ data-faces="[^"]*"/g, ''),
        // The zone itself: always empty (§S — a non-visual anchor, never a row).
        slot: [...stack.children],
        // Every item really is drawn — just in the overlay, as a card at a point, not in this zone.
        items: overlay.querySelectorAll('[data-placed-spell]').length,
      };
      cleanup();
      return shot;
    });

    expect(shots.map((s) => s.items), 'the stack really did hold 0, 1 and 5').toEqual([0, 1, 5]);
    for (const i of [1, 2]) {
      expect(shots[i]!.rest, `everything but the stack and the overlay, with ${counts[i]} items`).toBe(shots[0]!.rest);
      expect(shots[i]!.battlefield, `the battlefield, with ${counts[i]} items`).toBe(shots[0]!.battlefield);
      expect(shots[i]!.slot, `the stack zone's own slot, with ${counts[i]} items`).toEqual(shots[0]!.slot);
    }
    // §S: the zone itself is a non-visual anchor now — no row, no label, no
    // children at all, at any count.
    expect(shots[0]!.slot).toEqual([]);
  });

  it('gives every zone its slot whether or not anything is in it', () => {
    const drained: BoardView = {
      ...base,
      stack: [],
      players: base.players.map((p) => ({
        ...p,
        battlefield: [],
        graveyard: [],
        exile: [],
        hand: p.hand === null ? null : [],
        handCount: 0,
      })),
    };
    const { container } = renderBoard(drained);
    const board = container.querySelector<HTMLElement>('.board')!;
    const zones = [...board.querySelectorAll<HTMLElement>('[data-zone]')];
    // 4 zones a seat, both seats, and the stack.
    expect(zones.map((z) => `${z.dataset.owner}/${z.dataset.zone}`)).toEqual([
      // Both piles are in `.seat__piles`, the REST of the seat's one left column
      // (wave 32 Q9) — so a seat's markup reads graveyard, exile, battlefield,
      // hand. The set is the same nine zones it has always been.
      'them/graveyard',
      'them/exile',
      'them/battlefield',
      'them/hand',
      'table/stack',
      'you/graveyard',
      'you/exile',
      'you/battlefield',
      'you/hand',
    ]);
    for (const z of zones) {
      // §S: the stack is a non-visual anchor now — no list, ever (`live/placed.ts` draws
      // every item elsewhere). Every other zone's list is its two tiers, under `.zone__tiers`,
      // for a default battlefield.
      if (z.dataset.zone !== 'stack') {
        expect(
          z.querySelector(':scope > ul, :scope > ol, :scope > .zone__tiers > ul'),
          `${z.dataset.owner} ${z.dataset.zone} still has its list`,
        ).not.toBeNull();
      }
      expect(z.dataset.count).toBe('0');
    }
  });

  it('draws everything that comes and goes mid-game out of flow, so no track moves for it', () => {
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard({ ...base, missingCardIds: [4242] });
    for (const selector of ['.board__mid', '.board__warn', '.board__overlay']) {
      expect(css(container.querySelector(selector)!, 'position'), selector).toBe('absolute');
    }
  });
});

/* ── the table, blocked as the operator drew it (wave 26 §A) ─────────── */

/**
 * `docs/planning/board-layout-2026-09-27.md` is a spec the operator MADE, by
 * dragging the real regions on a 1280×800 canvas, and it is the thing this wave
 * builds to. jsdom does no layout, so what is checkable here is the markup and
 * the tracks; `e2e/table-fit.spec.ts` measures the boxes in a browser.
 */
describe('the table as the operator blocked it (§A)', () => {
  const view = boardFromFixture(fixture);

  /**
   * §A.1, and the only structural claim of the five that jsdom can settle: the
   * rows, top to bottom, with the HANDS OUTERMOST — read off the areas the
   * cascade gives the rendered board and seats, so the test says the order the
   * operator said and not the strings that produce it.
   */
  it('stacks four rows with each hand furthest from the middle', () => {
    const css = styled(CANVAS_CSS);
    const { container, seat } = renderBoard(view);
    const rowsOf = (el: Element): string[] =>
      css(el, 'grid-template-areas')
        .split(/["']/)
        .filter((part) => part.trim() !== '')
        .map((part) => part.trim());
    expect(rowsOf(container.querySelector('.board')!), 'the board: their seat, then ours').toEqual(['them', 'you']);
    // Which of the two CARD areas each row line holds, by name rather than by position.
    const cardRows = (el: Element): string[] =>
      rowsOf(el).map((line) => ['field', 'hand'].find((a) => line.split(/\s+/).includes(a)) ?? '?');
    expect([...cardRows(seat(1)).map((r) => `them/${r}`), ...cardRows(seat(0)).map((r) => `you/${r}`)]).toEqual([
      'them/hand',
      'them/field',
      'you/field',
      'you/hand',
    ]);
  });

  /**
   * §A.3. The operator, asked directly on 2026-09-27: *"yes drop the zone labels
   * too"*, and the panel chrome went with them.
   *
   * Two halves, because either alone would pass a board that still reads as a
   * stack of form fields: no zone on the TABLE may draw a head, and every zone
   * must still be findable — by its accessible name, by `data-zone` and by
   * `data-count`, which are what three e2e specs locate every card through.
   */
  it('draws no zone panel and no zone caption, and keeps every zone findable', () => {
    const { container, seat } = renderBoard(view);
    const board = container.querySelector<HTMLElement>('.board')!;
    const tableZones = [...board.querySelectorAll<HTMLElement>('[data-zone]')].filter((z) => z.closest('.seat') !== null);
    expect(tableZones, 'four zones a seat, both seats').toHaveLength(8);
    for (const z of tableZones) {
      expect(z.querySelector('.zone__head'), `${z.dataset.owner}/${z.dataset.zone} draws no head`).toBeNull();
      expect(z.querySelector('.zone__gutter'), `${z.dataset.owner}/${z.dataset.zone} has no label column`).toBeNull();
      // Still named, still addressable: the identity moved out of the caption and
      // into the attributes and the accessibility tree.
      expect(z.getAttribute('aria-label'), `${z.dataset.zone} is named to a reader`).toMatch(
        /^.+ (Battlefield|Hand|Graveyard|Exile)$/,
      );
      expect(z.dataset.owner, `${z.dataset.zone} says whose it is`).toMatch(/^(you|them)$/);
      expect(z.dataset.count, `${z.dataset.zone} says how many`).toMatch(/^\d+$/);
    }
    // Nowhere in a seat, not one — and wave 46 X3 dropped the stack's own
    // `.zone__head` too (the approved demo and the "no explanatory text"
    // rule both go without it; `aria-label="Stack"` on the section carries
    // the accessible name that used to be the `<h3>`'s text).
    expect(seat(0).querySelectorAll('.zone__head')).toHaveLength(0);
    expect(seat(1).querySelectorAll('.zone__head')).toHaveLength(0);
    expect(board.querySelectorAll('.zone__head')).toHaveLength(0);
    expect(board.querySelector('[data-zone="stack"]')!.getAttribute('aria-label')).toBe('Stack');
    // And the four zone names are gone from the page's words entirely.
    for (const word of ['Battlefield', 'Graveyard', 'Exile']) {
      expect(board.textContent, `${word} is not written on the table`).not.toContain(word);
    }
  });

  /**
   * §A.5. The rail, the controls and the log button are PERMANENT overlays over
   * the right end of the board (`live/live.css`, lane B's), so a card may never
   * come to rest under them. `.board__bar { padding-right: 11rem }` was this trick
   * for the status line; the bar is deleted, so the reservation is on the rows.
   *
   * All four card rows, because a card can come to rest in any of them, and all
   * four the SAME, because four hand-written paddings is how three end up wrong.
   * How much is `e2e/table-fit.spec.ts`'s to measure against the real overlays.
   */
  it('reserves the same right end of every row for the permanent overlays, and none under the stack', () => {
    const css = styled(CANVAS_CSS);
    const { zone, container } = renderBoard(view);
    const reserved = [zone(0, 'battlefield'), zone(0, 'hand'), zone(1, 'battlefield'), zone(1, 'hand')].map((z) => css(z, 'padding-right'));
    expect(reserved[0], 'a row reserves something').not.toBe('');
    expect(new Set(reserved), 'and every row the same').toEqual(new Set([reserved[0]]));
    // A transient overlay reserves nothing: the stack and the question panel come
    // and go, so they cover what is under them (the operator, 2026-09-27).
    expect(css(container.querySelector('.board__mid')!, 'padding-right'), 'the stack reserves none of it').not.toBe(reserved[0]);
  });

  /**
   * §A.6. Nothing in this UI drew the mana pool at all before wave 26, which is
   * the defect behind the operator's report — Forge applies the pool to a cost
   * before it asks for the rest, so the mana worked and was simply invisible.
   *
   * Driven from the WIRE rather than a hand-typed view, because the mapping is
   * where this can go wrong: `PlayerView.updateMana` walks `ManaAtom.MANATYPES`,
   * whose colourless is 32 — `MagicColor.COLORLESS` is 0 and never appears — and
   * the committed capture's own keys are `{16, 32, 1, 2, 4, 8}`, all zero.
   */
  const withMana = (playerId: number, pool: [number, number][]): BoardView => {
    const state = new Map(foldPackets(loadPackets(fixture)).state);
    const key = deltaKey(DELTA_TYPE.player, playerId);
    const player = state.get(key)!;
    state.set(key, {
      ...player,
      Mana: { t: 'map', v: pool.map(([b, n]) => [{ t: 'byte', v: b }, { t: 'int', v: n }]) },
    } as WireObject);
    return toBoardView(state, 27, { viewerPlayerId: fixture.viewerPlayerId });
  };

  it('in portrait, the floating mana is on that seat’s chip while there is any, and absent while there is none', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const viewerId = fixture.viewerPlayerId;
    const { container, unmount } = renderBoard(withMana(viewerId, [[8, 2]]), undefined, 'single');
    const pool = container.querySelector<HTMLElement>('[data-testid="seat-chip-me"] [data-mana-pool]');
    expect(pool, 'the pool rides the viewer’s chip').not.toBeNull();
    expect(pool!.dataset.manaTotal).toBe('2');
    unmount();
    const empty = renderBoard(withMana(viewerId, []), undefined, 'single');
    expect(empty.container.querySelector('[data-testid="seat-chip-me"] [data-mana-pool]'), 'nothing floats, nothing drawn').toBeNull();
  });

  it('in portrait, a seat’s Command zone is a button on its chip, after the library, that opens it as a pile', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const base = withMana(fixture.viewerPlayerId, []);
    const commanded = (names: (name: string) => string) => ({
      ...base,
      players: base.players.map((p) => (p.isViewer ? { ...p, command: p.graveyard.slice(0, 1).map((c) => ({ ...c, card: { ...c.card, name: names(c.card.name) } })) } : p)),
    });
    const { container, unmount } = renderBoard(commanded((name) => name), undefined, 'single');
    const zones = [...container.querySelectorAll<HTMLElement>('[data-testid="seat-chip-me"] .seat-chip__zone')].map((el) => el.dataset.count);
    expect(zones, 'graveyard, exile, library, then the Command zone').toEqual(['graveyard', 'exile', 'library', 'command']);
    expect(container.querySelector('[data-testid="seat-chip-opp"] [data-count="command"]'), 'a seat with nothing there draws no button').toBeNull();
    expect(container.querySelector('.seat > .zone--command'), 'and no seat draws the zone itself').toBeNull();
    const button = container.querySelector<HTMLButtonElement>('[data-testid="seat-chip-me"] [data-count="command"]')!;
    expect(button.getAttribute('aria-label')).toBe('command 1');
    fireEvent.click(button);
    const pile = container.querySelector<HTMLElement>('[data-testid="pile-view"]');
    expect(pile?.dataset.zoneView, 'it opens the Command zone').toBe('command');
    unmount();
    // The monarch is a mark on the chip already: its card alone is no reason for a button.
    const crowned = renderBoard(commanded(() => 'The Monarch'), undefined, 'single');
    expect(crowned.container.querySelector('[data-testid="seat-chip-me"] [data-designation="monarch"]')).not.toBeNull();
    expect(crowned.container.querySelector('[data-testid="seat-chip-me"] [data-count="command"]'), 'the monarch alone draws no button').toBeNull();
  });

  // The operator, 2026-12-30: "show the tax on the phone's command zone button too".
  it('in portrait, a commander’s tax is a badge on the Command zone’s button, partners’ both, and none before a cast', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const base = withMana(fixture.viewerPlayerId, []);
    const card = base.players[0]!.battlefield[0]!;
    const command = [9001, 9002].map((id): BoardCard => ({ ...card, id, attachedCardIds: [], counters: [] }));
    const casting = (casts: { cardId: number; casts: number }[]) => ({
      ...base,
      players: base.players.map((p) => (p.isViewer ? { ...p, command, commanderCasts: casts.map((c) => ({ ...c, name: card.card.name })) } : p)),
    });
    const button = (root: Element) => root.querySelector<HTMLButtonElement>('[data-testid="seat-chip-me"] [data-count="command"]')!;
    const fresh = renderBoard(casting([]), undefined, 'single');
    expect(button(fresh.container).querySelector('[data-counter="commander-tax"]'), 'nothing cast yet, no badge').toBeNull();
    expect(button(fresh.container).getAttribute('aria-label')).toBe('command 2');
    fresh.unmount();
    const one = renderBoard(casting([{ cardId: 9001, casts: 1 }]), undefined, 'single');
    expect(button(one.container).querySelector('[data-counter="commander-tax"]')?.textContent).toBe('+2');
    expect(button(one.container).getAttribute('aria-label')).toBe('command 2, costs 2 more');
    one.unmount();
    const both = renderBoard(casting([{ cardId: 9001, casts: 2 }, { cardId: 9002, casts: 1 }]), undefined, 'single');
    expect(button(both.container).querySelector('[data-counter="commander-tax"]')?.textContent).toBe('+2/+4');
  });

  it('draws the floating mana a wire state carries, beside that seat’s own portrait', () => {
    // Two red, one white and one colourless, in ManaAtom's bytes and out of order.
    const { seat } = renderBoard(withMana(0, [[8, 2], [32, 1], [1, 1], [2, 0]]));
    const bar = seat(0).querySelector<HTMLElement>('[data-player-bar]')!;
    const pool = bar.querySelector<HTMLElement>('[data-mana-pool]')!;
    expect(pool, 'the pool is in the seat’s own bar').not.toBeNull();
    expect(pool.dataset.manaTotal).toBe('4');
    // WUBRG then colourless, ours and not the HashMap's; the zero is not a colour.
    expect([...pool.querySelectorAll<HTMLElement>('[data-mana]')].map((m) => [m.dataset.mana, m.dataset.manaCount])).toEqual([
      ['W', '1'],
      ['R', '2'],
      ['C', '1'],
    ]);
    expect(pool.textContent, 'the counts are drawn, not only coloured').toBe('121');
    // Each colour is the Mana font's own symbol, never its letter (operator, 2026-10-06).
    expect([...pool.querySelectorAll<HTMLElement>('[data-mana] i.ms')].map((i) => i.className)).toEqual([
      'ms ms-w ms-cost',
      'ms ms-r ms-cost',
      'ms ms-c ms-cost',
    ]);
    // Colour is never the only signal: the whole pool is in words to a reader.
    const mine = view.players.find((p) => p.isViewer)!.name;
    expect(pool.getAttribute('aria-label')).toBe(`${mine} mana pool: 1 white, 2 red, 1 colourless`);
    // It is against the portrait — one is the other's sibling in the bar — and it
    // is NOT a zone, so the set of zones on the board is untouched by it.
    expect(pool.parentElement!.querySelector(':scope > .seat__ident')).not.toBeNull();
    expect(pool.dataset.zone).toBeUndefined();
    // And the other seat, whose pool this state left empty, draws the same box
    // holding nothing: a pool arriving mid-turn may not move a track.
    const theirs = seat(1).querySelector<HTMLElement>('[data-mana-pool]')!;
    expect(theirs, 'every seat has the box').not.toBeNull();
    expect(theirs.dataset.manaTotal).toBe('0');
    expect(theirs.children).toHaveLength(0);
  });

  it('draws no pool at all from the committed capture, whose six colours are all zero', () => {
    // Read off the fixture, not assumed: every `Mana` in it is six zeroes, so six
    // pips would be six lies. The box is there; nothing is in it.
    const { seat } = renderBoard(view);
    for (const p of view.players) {
      expect(p.manaPool, `seat ${p.id}'s pool`).toEqual([]);
      const pool = seat(p.id).querySelector<HTMLElement>('[data-mana-pool]')!;
      expect(pool.dataset.manaTotal).toBe('0');
      expect(pool.children, `seat ${p.id} draws no pip`).toHaveLength(0);
    }
  });

  /**
   * R15 (wave 35): "the mana pool shows each colour as lands are tapped." The
   * pool itself already existed (§A.6, above); this is the one thing left to
   * prove given lane F's own change (the installed jar now offers a tap-only
   * mana ability at priority, so a land can be tapped before casting anything)
   * — that THIS component updates when the wire's `Mana` does, with no stale
   * cache or memo standing between them. Two renders of the SAME match, empty
   * then not — exactly the shape a tap produces over the real wire (`Mana`
   * arrives on the next `PlayerView`, nothing about the card that was tapped) —
   * proves it without needing a live Forge process in this suite: whether the
   * tap itself reaches the wire is lane F/S's own `lands.jvm.test.ts`.
   */
  it('updates reactively when a land is tapped mid-game: the pool goes from empty to coloured on the same seat', () => {
    const { container, rerender } = renderBoard(view);
    const seatOf = () => container.querySelector<HTMLElement>('[data-testid="player"][data-player-id="0"]')!;
    const poolOf = () => seatOf().querySelector<HTMLElement>('[data-mana-pool]')!;
    expect(poolOf().dataset.manaTotal, 'before: nothing tapped yet').toBe('0');
    expect(poolOf().children).toHaveLength(0);

    rerender(createElement(Board, { view: withMana(0, [[8, 1]]), boardLayout: 'type-separated' }));

    expect(poolOf().dataset.manaTotal, 'after: one land tapped for red').toBe('1');
    const pips = [...poolOf().querySelectorAll<HTMLElement>('[data-mana]')].map((m) => [m.dataset.mana, m.dataset.manaCount]);
    expect(pips).toEqual([['R', '1']]);

    // And tapping a second land grows the SAME pool rather than replacing it with a fresh one.
    rerender(createElement(Board, { view: withMana(0, [[8, 1], [1, 1]]), boardLayout: 'type-separated' }));
    expect(poolOf().dataset.manaTotal).toBe('2');
  });
});

/* ── no rotated text ─────────────────────────────────────────────────── */

/**
 * §C.1. The operator, 2026-09-26: *"vertical words are impossible to read, lets
 * try it differently"* — of `BATTLEFIELD`, `HAND` and `GRAVEYARD`, which were
 * set `writing-mode: vertical-rl`.
 *
 * Two halves, because either alone would pass a board that still reads
 * sideways: the stylesheets must set nothing on its side, and the labels must
 * actually still BE there, horizontal, with their counts.
 */
describe('no rotated text (operator, 2026-09-26)', () => {
  /** Anything that can turn text on its side, in a declaration. */
  const SIDEWAYS = /writing-mode\s*:|text-orientation\s*:|\brotate\s*:|\brotate\(/g;

  it('sets no text sideways in board.css, and rotates only a CARD in card.css', () => {
    expect(withoutComments(BOARD_CSS).match(SIDEWAYS), 'board.css turns nothing on its side').toBeNull();
    /*
     * A card keeps exactly two kinds of rotation and neither is a word: a
     * flyer's tilt, a few degrees in depth as it loops (the operator,
     * 2026-10-15: "the card distortion should be a diagonal tilt") — one
     * keyframe list in flight.css, each frame about an axis in the card's own
     * plane (z 0), never the screen's own — and, in card.css, a tapped
     * permanent turned a quarter inside a landscape box, which is the
     * operator's own affordance and stays. If a third one appears, this is the
     * test that says so.
     */
    const cards = withoutComments(CARD_CSS);
    const inCards = cards.match(SIDEWAYS) ?? [];
    expect(inCards, 'the tapped card’s quarter turn ("marks tapped permanents by turning them")').toEqual(['rotate(']);
    const tilts = withoutComments(FLIGHT_CSS).match(/rotate:[^;]*/g) ?? [];
    expect(tilts.length, 'a flyer’s tilt').toBeGreaterThan(0);
    for (const tilt of tilts) expect(tilt, 'a tilt in depth, never a turn on the screen').toMatch(/rotate:\s*-?[\d.]+ -?[\d.]+ 0 -?[\d.]+deg$/);
  });

  it('draws the lane labels that are left horizontally, with their counts', () => {
    const { container, zone } = renderBoard();
    const board = container.querySelector<HTMLElement>('.board')!;
    /*
     * The ZONE captions the operator named are gone outright (§A.3) rather than
     * un-rotated, which is the stronger answer to the same complaint. What is left
     * is a battlefield's four LANE labels — a grouping this board invented — and
     * they read straight, label then count.
     */
    expect(
      [...zone(0, 'battlefield').querySelectorAll('.zone__row-head')].map((h) => h.textContent),
      'the battlefield’s four lane labels',
    ).toEqual(['Lands 4', 'Artifacts 0', 'Creatures 1', 'Other 0']);
    // And nothing anywhere on the board asks for a rotation inline either.
    for (const el of board.querySelectorAll<HTMLElement>('*')) {
      const style = el.getAttribute('style') ?? '';
      expect(style, `${el.className} rotates itself`).not.toMatch(/writing-mode|rotate/);
    }
  });
});

/* ── the seat's vertical bar ─────────────────────────────────────────── */

/**
 * §C.3. The operator, 2026-09-26: *"use a vertical bar for showing the players
 * health, avatar, name, hand, library. horizontal space is precious"*.
 *
 * All five live in one narrow column per seat, and ours stays distinguishable
 * from theirs — which in the new layout is the bar's OUTER track (the top of the
 * board for them, the bottom for us), the `(you)` beside our name, and
 * `data-viewer`. The boxes themselves are `e2e/table-fit.spec.ts`'s; what is
 * checkable here is that the markup and the tracks say it.
 */
describe('the seat’s vertical bar (#9)', () => {
  const view = boardFromFixture(fixture);

  it('holds the health, the avatar, the name, the hand count and the library count — all five, per seat', () => {
    const { seat } = renderBoard(view);
    for (const p of view.players) {
      const bar = seat(p.id).querySelector<HTMLElement>('[data-player-bar]')!;
      expect(bar, `seat ${p.id} has a bar`).not.toBeNull();
      // The avatar, drawn by us, with this seat's life on it and no image.
      const face = bar.querySelector<HTMLElement>('[data-player-face]')!;
      expect(Number(face.dataset.playerId)).toBe(p.id);
      expect(face.querySelector('svg')).not.toBeNull();
      expect(face.querySelector('img')).toBeNull();
      expect(within(bar).getByTestId('life').textContent).toBe(String(p.life));
      expect(bar.querySelector('.seat__name')!.textContent).toContain(p.name);
      // A symbol and a number since §A.10; the word is the accessible name.
      expect(within(bar).getByTestId('library-count').getAttribute('aria-label')).toBe(`library ${p.libraryCount}`);
      expect(within(bar).getByTestId('library-count').textContent).toBe(String(p.libraryCount));
      // One life total per seat, and it is the one on the avatar: the header
      // used to carry a second copy beside it.
      expect(seat(p.id).querySelectorAll('[data-testid="life"]')).toHaveLength(1);
      expect(face.contains(within(bar).getByTestId('life'))).toBe(true);
    }
  });

  it('is not a zone: the set of zones on this board is unchanged by it', () => {
    const { container } = renderBoard(view);
    const board = container.querySelector<HTMLElement>('.board')!;
    for (const bar of board.querySelectorAll<HTMLElement>('[data-player-bar]')) {
      expect(bar.dataset.zone, 'a bar is not a zone').toBeUndefined();
      /*
       * And it holds none either, since §A.2 gave the piles the left column's own
       * lower cell: wave 25 put the graveyard inside the bar to get it under the
       * portrait, and the operator's geometry gets it there without that.
       */
      expect([...bar.querySelectorAll<HTMLElement>('[data-zone]')].map((z) => z.dataset.zone)).toEqual([]);
    }
    expect([...board.querySelectorAll<HTMLElement>('[data-zone]')].map((z) => `${z.dataset.owner}/${z.dataset.zone}`)).toEqual([
      // The two piles of the left column, then the battlefield, then the hand —
      // and still the same nine zones.
      'them/graveyard',
      'them/exile',
      'them/battlefield',
      'them/hand',
      'table/stack',
      'you/graveyard',
      'you/exile',
      'you/battlefield',
      'you/hand',
    ]);
  });

  /**
   * Wave 32 Q9 (the operator: *"please place avatar, then the two counts, then the
   * rest of the space graveyard"*, and of any percentage *"honestly it's just a
   * guess"*). The seat's left column is ONE column, the seat's whole height: the
   * bar — avatar, counts, mana — in fixed tracks, then the piles with everything
   * that is left. It REVERSES wave 26 §A.2's two cells, so a graveyard confined to
   * the hand's rows is the regression this reads for.
   *
   * R3 (wave 35, the fourth ask): Q9's build put the mana pool BETWEEN the avatar
   * and the counts, which is not what the operator asked for ("avatar, [the]
   * counts, then the rest") — the counts were never actually next to the avatar.
   * The three elements' MARKUP order (asserted as a set below, not a sequence) is
   * unchanged; what changed is the `grid-row` each is given, asserted by the CSS
   * checks above and by the dedicated R3 test below, which is what decides the
   * order a player actually sees.
   */
  it('puts the piles in the REST of one left column: avatar, counts, then the graveyard takes the space', () => {
    const { seat } = renderBoard(view);
    for (const p of view.players) {
      const bar = seat(p.id).querySelector<HTMLElement>('[data-player-bar]')!;
      expect(bar.querySelector('[data-zone]'), `seat ${p.id}'s bar holds no zone`).toBeNull();
      expect(new Set([...bar.children].map((c) => c.className)), `seat ${p.id}'s bar holds exactly these four`).toEqual(
        new Set(['seat__ident', 'seat__status', 'seat__mana', 'seat__counts']),
      );
      const side = seat(p.id).querySelector<HTMLElement>(':scope > .seat__side')!;
      expect([...side.children].map((c) => c.className), `seat ${p.id}'s column: the bar, then the piles`).toEqual([
        'seat__who',
        'seat__piles',
      ]);
      const piles = side.querySelector<HTMLElement>('.seat__piles')!;
      expect(
        [...piles.querySelectorAll<HTMLElement>(':scope > [data-zone]')].map((z) => z.dataset.zone),
        `seat ${p.id}'s piles`,
      ).toEqual(['graveyard', 'exile']);
      expect(seat(p.id).querySelectorAll('[data-zone="graveyard"]'), 'one graveyard, not a copy').toHaveLength(1);
    }
  });

  /**
   * R3 (wave 35, the fourth ask): the operator's order, top to bottom, is
   * avatar, counts, then the rest — and the opponent's column is its vertical
   * mirror. Read off the rows the cascade gives each rendered element.
   */
  it('R3 / Q9: the viewer reads avatar, status, counts, mana down the column; the opponent reads it mirrored', () => {
    const css = styled(CANVAS_CSS);
    const { seat } = renderBoard(view);
    // The bar is a flex column in the markup's order; the opponent's runs it in reverse.
    const order = (id: number): string[] => {
      const bar = seat(id).querySelector<HTMLElement>('[data-player-bar]')!;
      const names = [...bar.children].map((el) => ['ident', 'status', 'counts', 'mana'].find((name) => el.classList.contains(`seat__${name}`))!);
      return css(bar, 'flex-direction') === 'column-reverse' ? names.reverse() : names;
    };
    expect(order(0), 'the viewer, top to bottom').toEqual(['ident', 'status', 'counts', 'mana']);
    expect(order(1), 'the opponent, top to bottom').toEqual(['mana', 'counts', 'status', 'ident']);
  });

  it('Q9: exile is drawn only while it holds a card', () => {
    const css = styled(CANVAS_CSS);
    const empty = renderBoard(view);
    expect(empty.zone(0, 'exile').dataset.count).toBe('0');
    expect(css(empty.zone(0, 'exile'), 'display'), 'an empty exile is not drawn').toBe('none');
    empty.unmount();
    const viewer = view.players.find((p) => p.isViewer)!;
    const exiled = { ...view, players: view.players.map((p) => (p.isViewer ? { ...p, exile: [viewer.battlefield[0]!] } : p)) };
    const { zone } = renderBoard(exiled);
    expect(css(zone(0, 'exile'), 'display'), 'one card, and it is').not.toBe('none');
  });

  /*
   * The operator, 2026-11-19: *"there seems to be a stray outline in the graveyard when a card is
   * playable. it seems like behind the top card in the gy it shows the outline but then the actual
   * card that is playable also has an outline"*. One mark, on the card: its strip of the pile is
   * ringed, the pile's own box is not, and the card's glow (clipped by the pile) is not drawn under it.
   */
  it('a card Forge offers in a pile is the one thing outlined there: its own strip, not the pile’s box as well', () => {
    const viewer = view.players.find((p) => p.isViewer)!;
    const seed = viewer.battlefield[0]!;
    const yard = [7000, 7001, 7002].map((id) => ({ ...seed, id }));
    const piled = { ...view, players: view.players.map((p) => (p.isViewer ? { ...p, graveyard: yard } : p)) };
    const { zone } = renderBoard(piled, spyInteraction([7001], [], false, [7001]).interaction);
    const css = styled(CANVAS_CSS);
    const pile = zone(viewer.id, 'graveyard');
    const exile = zone(viewer.id, 'exile');
    expect(css(pile, 'outline'), 'the pile’s box draws no outline of its own').toBe(css(exile, 'outline'));
    expect(css(pile, 'box-shadow'), 'nor a glow').toBe(css(exile, 'box-shadow'));
    const offered = pile.querySelectorAll('[data-board-card][data-can-act]');
    expect([...offered].map((el) => el.getAttribute('data-board-card')), 'the offered card alone is marked').toEqual(['7001']);
    expect(css(offered[0]!.querySelector('.card')!, 'box-shadow'), 'its face draws no second ring under the strip’s').toBe('none');
    const ring = /\.board \.seat :is\(\.zone--graveyard, \.zone--exile\) \.board-card\[data-can-act\]::after \{([^}]*)\}/.exec(BOARD_CSS)?.[1] ?? '';
    expect(ring, 'the strip is ringed in the accent').toContain('outline: 2px solid var(--accent)');
    expect(ring, 'inside its own box, which the pile clips').toContain('outline-offset: -2px');
    expect(ring).toContain('pointer-events: none');
  });

  it('marks a pile that holds a card Forge offers, however deep, and opens it with that card first', () => {
    // The operator, 2026-10-11, on Snapcaster Mage: "lets make sure that works smoothly even if the graveyard is very large."
    const viewer = view.players.find((p) => p.isViewer)!;
    const seed = viewer.battlefield[0]!;
    const yard = Array.from({ length: 60 }, (_, i) => ({ ...seed, id: 7000 + i }));
    const buried = 7020;
    const deep = { ...view, players: view.players.map((p) => (p.isViewer ? { ...p, graveyard: yard } : p)) };
    const idle = renderBoard(deep, spyInteraction([buried]).interaction);
    expect(idle.zone(viewer.id, 'graveyard').hasAttribute('data-can-act'), 'a selection naming it is not an offer to play').toBe(false);
    idle.unmount();
    const { zone, container } = renderBoard(deep, spyInteraction([buried], [], false, [buried]).interaction);
    const pile = zone(viewer.id, 'graveyard');
    expect(pile.hasAttribute('data-can-act')).toBe(true);
    expect(zone(viewer.id, 'exile').hasAttribute('data-can-act')).toBe(false);
    fireEvent.click(pile.querySelector(`[data-board-card="${7059}"]`)!);
    const opened = [...container.querySelectorAll('[data-testid="pile-view"] [data-board-card]')].map((el) => Number(el.getAttribute('data-board-card')));
    expect(opened.length).toBe(60);
    expect(opened[0], 'the offered card first').toBe(buried);
    expect(opened[1], 'then newest first').toBe(7059);
  });

  it("draws a library's top card under its owner's avatar only while the seat may see it, never on the battlefield", () => {
    const hidden = renderBoard(view, undefined, 'single');
    expect(hidden.container.querySelector('[data-library-top]')).toBeNull();
    hidden.unmount();
    const owner = view.players[1]!;
    const top = { ...owner.battlefield[0]!, id: 8001 };
    const shown = renderBoard({ ...view, players: view.players.map((p, i) => (i === 1 ? { ...p, libraryTop: [top] } : p)) }, undefined, 'single');
    const library = shown.zone(owner.id, 'library');
    expect(library.querySelector('[data-board-card="8001"]')!.hasAttribute('data-library-top')).toBe(true);
    expect(library.parentElement!.classList.contains('seat__side'), 'in the seat column, with the avatar').toBe(true);
    const column = [...library.parentElement!.children];
    expect(column.indexOf(library), 'right after the avatar block').toBe(column.findIndex((el) => el.classList.contains('seat__who')) + 1);
    expect(shown.zone(owner.id, 'battlefield').querySelector('[data-board-card="8001"]'), 'not on the battlefield').toBeNull();
    expect(shown.zone(owner.id, 'battlefield').dataset.count, 'not counted as a permanent').toBe(String(owner.battlefield.length));
    shown.unmount();
    const under = { ...owner.battlefield[0]!, id: 8002, onlyViewer: true as const };
    const pile = renderBoard({ ...view, players: view.players.map((p, i) => (i === 1 ? { ...p, libraryTop: [top, under] } : p)) }, undefined, 'single');
    const cards = [...pile.zone(owner.id, 'library').querySelectorAll('[data-library-top]')];
    expect(cards.map((c) => c.getAttribute('data-board-card')), 'every known top card, top first').toEqual(['8001', '8002']);
    expect(cards.map((c) => c.hasAttribute('data-only-viewer')), 'marked when only this screen knows it').toEqual([false, true]);
  });

  it("sizes the library's top card from the column's height as well as its width, and the graveyard keeps a floor: the column fits at any UI scale", () => {
    const css = styled(CANVAS_CSS);
    const owner = view.players[1]!;
    const top = { ...owner.battlefield[0]!, id: 8001 };
    const { zone } = renderBoard({ ...view, players: view.players.map((p, i) => (i === 1 ? { ...p, libraryTop: [top] } : p)) }, undefined, 'single');
    const library = zone(owner.id, 'library');
    // At 125% on a 1280x800 window the avatar block and a whole top card are taller than the column (main's run: the graveyard at 832 in 800).
    expect(css(library, 'flex-shrink'), 'the top card gives way when the column is short').not.toBe('0');
    expect(css(library, 'min-height')).toBe('0px');
    // `zone-box.ts` writes the zone's box as `--zone-w`/`--zone-h`: in a wide column, its height decides the card.
    const cardW = (h: string) => readWith(css, library.querySelector('.zone__cards')!, '--card-w', { '--zone-w': '1000px', '--zone-h': h });
    expect(cardW('100px'), 'drawn no taller than the box it is given').not.toBe(cardW('200px'));
    const piles = library.parentElement!.querySelector('.seat__piles')!;
    expect(css(piles, 'min-height'), 'the graveyard is never squeezed to nothing').not.toMatch(/^(0px|0|auto|)$/);
  });

  it("draws a card of someone else's hand this seat was shown face up in its place, and the rest as backs", () => {
    const them = view.players.find((p) => !p.isViewer)!;
    const known = { ...them.battlefield[0]!, id: 8101 };
    const { zone } = renderBoard({ ...view, players: view.players.map((p) => (p === them ? { ...p, handCount: 3, handShown: [null, known, null] } : p)) });
    const hand = zone(them.id, 'hand');
    const slots = [...hand.querySelectorAll('.card-backs > li')].map((li) => (li.hasAttribute('data-card-back') ? 'back' : li.getAttribute('data-board-card')));
    expect(slots).toEqual(['back', '8101', 'back']);
    expect(hand.querySelector('[data-board-card="8101"] .card__name')!.textContent).toBe(known.card.name);
  });

  it('tells ours from theirs: no visible (you); the seat says data-viewer and its accessible name says (you)', () => {
    const { container, seat } = renderBoard(view);
    const board = container.querySelector<HTMLElement>('.board')!;
    const me = view.players.find((p) => p.isViewer)!;
    const them = view.players.find((p) => !p.isViewer)!;
    expect(seat(me.id).dataset.viewer).toBe('true');
    expect(seat(them.id).dataset.viewer).toBeUndefined();
    // §A.1 (P3): no text node anywhere in the seat reads `(you)`; the section's
    // accessible name is where it survives, for screen readers.
    expect(seat(me.id).querySelector('.seat__you')).toBeNull();
    expect(seat(me.id).textContent).not.toContain('(you)');
    expect(seat(me.id).getAttribute('aria-label')).toBe(`${me.name} (you)`);
    expect(seat(them.id).getAttribute('aria-label')).toBe(them.name);
    // The face carries it too, which is the hook `board.css` and the e2e spec
    // both select on (`[data-player-face][data-viewer]`).
    expect(board.querySelector<HTMLElement>('[data-player-face][data-viewer]')!.dataset.playerId).toBe(String(me.id));
    expect(board.querySelector<HTMLElement>('[data-player-face]:not([data-viewer])')!.dataset.playerId).toBe(String(them.id));
  });

  it('draws no word for whose turn it is, who holds priority or who lost', () => {
    const flagged: BoardView = {
      ...view,
      players: view.players.map((p) => ({ ...p, isActive: true, hasPriority: true, hasLost: true })),
    };
    const { seat } = renderBoard(flagged);
    // The name's mark and the avatar's ring say the first two; the result screen says the last (the operator, 2026-10-17: "weird [lost] text appears, we dont need that").
    for (const p of view.players) {
      const bar = seat(p.id).querySelector<HTMLElement>('[data-player-bar]')!;
      expect(bar.textContent, `seat ${p.id}'s bar`).not.toMatch(/\b(lost|priority)\b/i);
    }
  });
});

/* ── no prose ─────────────────────────────────────────────────────────── */

describe('no prose (operator, 2026-09-24)', () => {
  it('has no empty-state text, no hidden-hand sentence and no hint anywhere', () => {
    for (const view of [boardFromFixture(fixture), withStack(boardFromFixture(fixture), 0)]) {
      const { container } = renderBoard(view);
      const board = container.querySelector<HTMLElement>('.board')!;
      expect(board.querySelectorAll('.zone__empty, .zone__hidden, .stack__hint')).toHaveLength(0);
      expect(board.textContent).not.toMatch(/\bempty\b|\bhidden\b|top first/i);
      cleanup();
    }
  });
});

/* ── the DOM contract other lanes read ────────────────────────────────── */

describe('the DOM contract', () => {
  const view = boardFromFixture(fixture);

  it('gives every card a unique data-card-id, and keeps data-board-card beside it', () => {
    const { container } = renderBoard(view);
    const board = container.querySelector<HTMLElement>('.board')!;
    const cards = [...board.querySelectorAll<HTMLElement>('.board-card')];
    // 5 + 8 battlefield, 3 + 3 graveyard, 5 in hand.
    expect(cards).toHaveLength(24);
    const ids = cards.map((c) => c.dataset.cardId);
    expect(ids.every((id) => id !== undefined && id !== '')).toBe(true);
    expect(cards.map((c) => c.dataset.boardCard)).toEqual(ids);
    expect(new Set(ids).size, 'no id twice').toBe(ids.length);
    // `[data-card-id="<id>"]` names exactly one thing — `CardTile` draws its
    // own `data-card-id`, in the draft's `w<id>` namespace, on the tile inside.
    for (const id of ids) expect(board.querySelectorAll(`[data-card-id="${id}"]`), `card ${id}`).toHaveLength(1);
    expect(board.querySelector(`[data-card-id="${ids[0]}"]`)!.className).toBe('board-card');
    expect(board.querySelector(`[data-card-id="w${ids[0]}"]`)!.getAttribute('data-testid')).toBe('card');
  });

  it('gives every player a face, and leaves the seat its own id and its clickable name', () => {
    const { container, seat } = renderBoard(view);
    const board = container.querySelector<HTMLElement>('.board')!;
    const faces = [...board.querySelectorAll<HTMLElement>('[data-player-face]')];
    expect(faces.map((f) => Number(f.dataset.playerId))).toEqual([1, 0]);
    // Each face is in its own seat's vertical bar, which `board.css` anchors at
    // that seat's outer edge — the top of the board for them, the bottom for us.
    for (const f of faces) {
      const inSeat = f.closest('.seat');
      expect(inSeat, 'a face is in a seat').not.toBeNull();
      expect(f.closest('[data-player-bar]'), 'a face is in its seat’s vertical bar').not.toBeNull();
      expect(Number(inSeat!.getAttribute('data-player-id')), 'a face is in ITS OWN seat').toBe(Number(f.dataset.playerId));
    }
    expect(board.querySelector('.board__mid [data-player-face]'), 'no face is left in the centre band').toBeNull();
    for (const p of view.players) {
      const face = board.querySelector<HTMLElement>(`[data-player-face][data-player-id="${p.id}"]`)!;
      expect(within(face).getByTestId('life').textContent, `${p.name}'s life is on their face`).toBe(String(p.life));
      // Drawn, not fetched: shapes we own, no image, no asset.
      expect(face.querySelector('svg')).not.toBeNull();
      expect(face.querySelector('img')).toBeNull();
      // And the seat still answers to the same id, for the suites that query it.
      expect(seat(p.id).dataset.playerId).toBe(String(p.id));
    }
  });

  it('gives every zone a zone name and a side', () => {
    const { container, seat } = renderBoard(view);
    const board = container.querySelector<HTMLElement>('.board')!;
    for (const z of board.querySelectorAll<HTMLElement>('[data-zone]')) {
      expect(['you', 'them', 'table'], `${z.dataset.zone} has a side`).toContain(z.dataset.owner);
      const inSeat = z.closest('.seat');
      if (inSeat === null) expect(z.dataset.owner).toBe('table');
      else expect(z.dataset.owner).toBe(inSeat === seat(0) ? 'you' : 'them');
    }
    expect(board.querySelector('[data-zone="stack"]')!.getAttribute('data-owner')).toBe('table');
  });

  it('puts a positioned overlay root at the board’s top level, drawn in only by live/placed.ts (§S)', () => {
    const { container } = renderBoard(view);
    const board = container.querySelector<HTMLElement>('.board')!;
    const overlays = [...board.querySelectorAll<HTMLElement>('[data-board-overlay]')];
    expect(overlays).toHaveLength(1);
    expect(overlays[0]!.parentElement).toBe(board);
    expect(overlays[0]!.className).toBe('board__overlay');
    // This lane's own JSX renders nothing into it and hangs no handler on it
    // — `live/placed.ts`, booted imperatively the same way the inspector and
    // the floating numbers are, draws the fixture's own two stack items here.
    for (const el of overlays[0]!.children) {
      expect(['placed', 'placed__arrow', 'placed__defs'].some((c) => el.classList.contains(c)), 'live/placed.ts’s own class, never another lane’s').toBe(true);
    }
    expect(overlays[0]!.querySelectorAll('[data-placed-spell]'), 'the fixture’s own two stack items').toHaveLength(2);
  });
});

/* ── a press on a card is a gesture, not a text selection ─────────────── */

/**
 * §E.2. The operator, 2026-09-27: dragging highlighted the words the pointer
 * crossed.
 *
 * It is STATIC and it is on the card, which is the only place it can be: the
 * gesture layer's own rule lands on the canvas after the press passes the slop
 * (`live/gestures/gestures.css`), and the arrangement's press is a native HTML5
 * drag that no `preventDefault` may cancel.
 */
describe('a card selects no text (#2)', () => {
  it('is on a card the player can drag and on the opponent’s, and not on a card outside the seats', () => {
    const css = styled(CANVAS_CSS);
    const { container, seat } = renderBoard();
    for (const el of [
      container.querySelector<HTMLElement>('.seat[data-viewer] [data-zone="hand"] .board-card')!,
      container.querySelector<HTMLElement>('.seat[data-viewer] [data-zone="battlefield"] .board-card')!,
      seat(1).querySelector<HTMLElement>('[data-zone="battlefield"] .board-card')!,
    ]) {
      expect(css(el, 'user-select'), `${el.dataset.cardId} selects no text`).toBe('none');
    }
    // `card.css` styles `.board-card` too, and a card in a prompt (a tile, `prompts/prompt-cards.css`) is read, not dragged.
    const loose = document.body.appendChild(document.createElement('div'));
    loose.className = 'board-card';
    onTestFinished(() => loose.remove());
    expect(css(loose, 'user-select'), 'a card outside a seat').not.toBe('none');
  });
});

/*
 * The operator, 2026-10-24: *"a 'saturation and focus lighting' effect … during declare blockers/attacks
 * focus on only cards that can actually be clicked … any time you are drawing a targeting arrow, apply
 * the filter over everything else that cannot be targeted"*, for every card pick, over the whole table.
 * Hovering still shows the normal enlargement: the inspector draws a clone in the top layer, outside
 * `.board`, so nothing scoped to `.board[data-focus]` reaches it.
 */
describe('focus lighting: while a pick is open, only what can be picked stays lit', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const focus = (container: HTMLElement) => container.querySelector('.board')!.hasAttribute('data-focus');

  it('is on while Forge asks for a pick (a target, a sacrifice, a discard: an open selection)', () => {
    const { container } = renderBoard(view, spyInteraction([me.battlefield[0]!.id], [], true).interaction);
    expect(focus(container)).toBe(true);
  });

  it('is on while this seat declares attackers or blockers', () => {
    const { container } = renderBoard(view, { ...spyInteraction([]).interaction, combatReady: new Set([me.battlefield[0]!.id]) });
    expect(focus(container)).toBe(true);
  });

  it('is off at an ordinary priority stop, where castable cards are merely clickable, and with nothing asked', () => {
    const clickable = renderBoard(view, spyInteraction([me.battlefield[0]!.id], [], false, [me.battlefield[0]!.id]).interaction);
    expect(focus(clickable.container), 'actionable is not asking').toBe(false);
    cleanup();
    expect(focus(renderBoard(view).container), 'no interaction').toBe(false);
    cleanup();
    expect(focus(renderBoard(view, { ...spyInteraction([]).interaction, combatReady: new Set() }).container), 'an empty combat set').toBe(false);
  });

  it('darkens the whole table with ONE layer, and lifts what can be picked over it', () => {
    const css = withoutComments(BOARD_CSS);
    expect(css, 'one layer over the table, faded in by data-focus').toMatch(/\.board::after\s*\{[^}]*position: absolute;[^}]*inset: 0;[^}]*z-index: var\(--z-focus, 10\);[^}]*opacity: 0;/);
    expect(css).toMatch(/\.board\[data-focus\]::after\s*\{[^}]*opacity: 1;/);
    expect(css, 'the picks rise over the layer').toContain(
      [
        '.board[data-focus] .board-card:is([data-selectable], [data-combat-ready], :is([data-attacking], [data-attacking-pending])),',
        '.board[data-focus] .staging .board-card,',
        '.board[data-focus] .seat[data-selectable] .face {',
        '  z-index: calc(var(--z-focus, 10) + 1);',
      ].join('\n'),
    );
  });

  /*
   * The operator, 2026-12-10: *"Offered and attacking cards stay bright."* A phone's hand is its own stacking context, so the
   * raised hand covers the lower lanes; no card inside it could rise over the layer from there.
   */
  it('on a phone, a hand holding an offered card rises over the layer and dims its own other cards; otherwise it stays under it', () => {
    document.documentElement.dataset.layout = 'portrait';
    onTestFinished(() => {
      delete document.documentElement.dataset.layout;
    });
    const css = styled(`${CANVAS_CSS}\n${readSheet(import.meta.dirname ?? 'games/magic/ui/src/play', 'portrait.css')}`);
    const shade = (el: Element): string => getComputedStyle(el.querySelector(':scope > .board-card__face')!, '::after').getPropertyValue('content');
    const board = document.body.appendChild(document.createElement('div'));
    onTestFinished(() => board.remove());
    board.className = 'board';
    board.innerHTML = `<section class="seat" data-viewer><div class="zone zone--hand" data-offers><ul>${['true', ''].map((s) => `<li class="board-card"${s === '' ? '' : ' data-selectable="true"'}><button class="board-card__face"><div class="card"></div></button></li>`).join('')}</ul></div></section>`;
    const hand = board.querySelector('.zone--hand')!;
    const [offered, other] = [...board.querySelectorAll('.board-card')] as [HTMLElement, HTMLElement];
    const zFocus = Number(css(board, '--z-focus'));
    expect(zFocus, 'the layer itself stays where it is').toBe(10);
    expect(css(hand, 'z-index'), 'no pick open: the raised hand over the lanes, under the layer').toBe('5');
    board.setAttribute('data-focus', '');
    expect(Number(css(hand, 'z-index')), 'a pick offers a hand card: the hand over the layer').toBeGreaterThan(zFocus);
    expect(Number(css(offered, 'z-index')), 'and the offered card over its own hand').toBeGreaterThan(zFocus);
    expect(shade(offered), 'the offered card is not dimmed').toBe('none');
    expect(shade(other), 'its other cards are, by a layer over the art').not.toBe('none');
    expect(css(other.firstElementChild!, 'filter'), 'never a filter').toMatch(/^(none)?$/);
    offered.removeAttribute('data-selectable');
    hand.removeAttribute('data-offers');
    expect(css(hand, 'z-index'), 'a pick that offers nothing in the hand: the hand stays under the layer').toBe('5');
    expect(shade(other), 'and dims nothing of its own').toBe('none');
  });

  it('never filters a card or a surface: no second effect, and no colour-shifted art', () => {
    for (const css of [withoutComments(BOARD_CSS), withoutComments(CARD_CSS)]) {
      expect(css).not.toMatch(/\[data-focus\][^{]*\{[^}]*filter:/);
      expect(css).not.toMatch(/--focus-shade|--focus-step/);
    }
  });
});

/* ── the inspector, booted (lane D) ───────────────────────────────────── */

/**
 * The whole of this file's involvement with the inspector: boot it on the
 * board's root, dispose it on unmount. It attaches its own listeners by
 * delegation and draws into the overlay root; nothing here is a handler, a
 * prop or a piece of markup for it.
 */
describe('the inspector', () => {
  it('is booted on the board root, draws into the zoom layer, and is disposed on unmount', () => {
    inspector.mounts.length = 0;
    const { container, unmount } = renderBoard();
    const board = container.querySelector<HTMLElement>('.board')!;
    expect(inspector.mounts).toHaveLength(1);
    expect(inspector.mounts[0]!.root, 'booted on the board itself').toBe(board);
    expect(inspector.mounts[0]!.disposed).toBe(false);

    // Live, and drawing where the contract says: hovering a card enlarges it
    // into the zoom layer — the board's top layer, a sibling of the overlay
    // root — and nowhere else on the board.
    const zoom = board.querySelector<HTMLElement>('[data-board-zoom]')!;
    expect(zoom.parentElement, 'at the board’s top level').toBe(board);
    expect(zoom.className).toBe('top-layer');
    expect(zoom.querySelectorAll('[data-inspect]')).toHaveLength(0);
    fireEvent.pointerOver(board.querySelector<HTMLElement>('[data-card-id="8"]')!, { pointerType: 'mouse' });
    expect(zoom.querySelectorAll('[data-inspect]'), 'the enlargement is in the zoom layer').toHaveLength(1);
    expect(board.querySelectorAll('[data-inspect]'), 'and nowhere else').toHaveLength(1);

    unmount();
    expect(inspector.mounts[0]!.disposed, 'the mount effect disposed it').toBe(true);
    expect(inspector.mounts, 'booted once, not once a render').toHaveLength(1);
  });
});

/* ── the faces are real click targets ─────────────────────────────────── */

describe('the player faces', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const them = view.players.find((p) => !p.isViewer)!;
  const face = (root: HTMLElement, id: number) => root.querySelector<HTMLElement>(`[data-player-face][data-player-id="${id}"]`)!;

  it('is a button exactly when Forge says that player may be chosen', () => {
    const { interaction, onSelectPlayer, onSelectCard } = spyInteraction([], [them.id]);
    const { container } = renderBoard(view, interaction);
    const board = container.querySelector<HTMLElement>('.board')!;

    expect(face(board, them.id).dataset.selectable).toBe('true');
    expect(face(board, me.id).dataset.selectable).toBeUndefined();
    expect(face(board, me.id).querySelector('button')).toBeNull();

    const hit = face(board, them.id).querySelector<HTMLElement>('.face__hit')!;
    expect(hit.tagName).toBe('BUTTON');
    expect(hit.tabIndex).toBe(0);
    fireEvent.click(hit);
    expect(onSelectPlayer.mock.calls).toEqual([[them.id]]);
    expect(onSelectCard).not.toHaveBeenCalled();
  });

  it('with no interaction at all, no face is a button', () => {
    const { container } = renderBoard(view);
    const board = container.querySelector<HTMLElement>('.board')!;
    for (const p of view.players) expect(face(board, p.id).querySelector('button')).toBeNull();
  });
});

/* ── the stack draws its cards ────────────────────────────────────────── */

describe('the stack’s art (#10)', () => {
  it('draws each item’s source card through the resolver, not a host of its own', () => {
    const { container } = renderBoard(viewWithArt());
    const items = [...container.querySelectorAll<HTMLElement>('[data-placed-spell]')];
    expect(items).toHaveLength(2);
    let spells = 0;
    for (const item of items) {
      // A spell draws its card; an ability its chip (AE29) — either names the source. A chip draws its
      // art only once it can credit it (`placed.test.ts`), and these ids are synthetic, so it is spells only.
      if (item.querySelector('[data-ability-chip]') !== null) continue;
      spells += 1;
      const name = item.querySelector('.card__name')!.textContent!;
      const img = item.querySelector('img');
      expect(img, `${name} on the stack has art`).not.toBeNull();
      expect(img!.getAttribute('src')).toBe(cardImageUrl(TEST_IDS.get(name)));
    }
    expect(spells, 'at least one spell on the stack').toBeGreaterThan(0);
    expect(container.innerHTML).not.toMatch(/url\(/);
  });

  it('draws no art for an item that names no card, and still draws the item — the honest text fallback (§S)', () => {
    const view = boardFromFixture(fixture);
    const bare: BoardView = {
      ...view,
      stack: [{ ...view.stack[0]!, sourceCard: null, sourceCardId: null, sourceName: null }],
    };
    const { container } = renderBoard(bare);
    const item = container.querySelector<HTMLElement>(`[data-placed-spell="${view.stack[0]!.id}"]`)!;
    expect(item, 'drawn, at the default spot (no sourceCardId to draw beside)').not.toBeNull();
    expect(item.querySelector('img')).toBeNull();
    // `live/placed.ts`'s own fallback: the description, never a guessed name or a drawn `.stack__art` —
    // in the ability chip's text when the item is an ability (AE29; `RulesText`, which sets
    // parenthesised reminder text apart), the bare text box otherwise.
    expect(item.querySelector('.placed__text, .placed__chip-text')?.textContent).toContain(view.stack[0]!.description.split('.')[0]!);
  });
});

/* ── wave 27 §A: the table fits 960, and cards find their place ───────── */

/**
 * The operator, 2026-09-27: *"a system that by default snaps to the next
 * avaliable space, but also allows stacking cards with slight off-set similar to
 * how enchantments/equipped artifacts are already represented"*.
 *
 * Two behaviours and one model, and the second half is the operator's own
 * comparison, so it is the SAME rendering an attachment gets rather than a
 * second overlap style.
 */
describe('cards find their place (§A.3, §A.4)', () => {
  /** The viewer's lands lane, as columns of piles: each column bottom card first. */
  const lanes = (container: HTMLElement, row: string): number[][] => {
    const lane = container.querySelector<HTMLElement>(`.seat[data-viewer] [data-board-row="${row}"]`)!;
    return [...lane.querySelectorAll<HTMLElement>(':scope > ul.zone__cards > li.board-card')].map((base) => [
      Number(base.dataset.cardId),
      ...[...base.querySelectorAll<HTMLElement>(':scope > ul.board-card__pile > li.board-card')].map((m) => Number(m.dataset.cardId)),
    ]);
  };

  /** The fixture with one more land on the viewer's battlefield, as Forge would send it. */
  function withNewLand(base: BoardView, id: number): BoardView {
    const me = base.players.find((p) => p.isViewer)!;
    const seed = me.battlefield.find((c) => c.card.typeLine.includes('Land'))!;
    return {
      ...base,
      seq: base.seq + 1,
      players: base.players.map((p) =>
        !p.isViewer ? p : { ...p, battlefield: [...p.battlefield, { ...seed, id, card: { ...seed.card, cardId: `w${id}`, name: `Wastes ${id}` } }] },
      ),
    };
  }

  it('a card entering a zone takes the NEXT FREE SLOT — its own, at the end of its lane', () => {
    // With no arrangement at all first: the default order is the view's, and a
    // permanent that arrives joins the end of the lane it belongs to.
    const bare = renderBoard();
    expect(lanes(bare.container, 'lands')).toEqual([[8], [24], [6], [25]]);
    cleanup();
    const arrived = renderBoard(withNewLand(boardFromFixture(fixture), 777));
    expect(lanes(arrived.container, 'lands'), 'the new land is the last column, on its own').toEqual([[8], [24], [6], [25], [777]]);
    cleanup();

    // And with an arrangement standing — the case that matters, because the
    // arrangement names every card the player has touched and the newcomer is
    // in none of its piles. It must not land in the middle of an order they
    // chose, and it must not join a pile.
    const before = renderBoard();
    const drag = (cardId: number, ontoId: number) => dragCard(before.container, cardId, { card: ontoId, at: 'before' });
    drag(25, 8);
    expect(lanes(before.container, 'lands')).toEqual([[25], [8], [24], [6]]);
    cleanup();
    const after = renderBoard(withNewLand(boardFromFixture(fixture), 778));
    expect(lanes(after.container, 'lands'), 'the arrangement stands and the newcomer is last').toEqual([[25], [8], [24], [6], [778]]);
    // Nothing overlaps unless the player asked for it: every column is a pile of
    // one, and no card on the board carries the pile marks.
    for (const column of lanes(after.container, 'lands')) expect(column).toHaveLength(1);
    expect(
      after.container.querySelectorAll('.seat[data-viewer] [data-zone="battlefield"] .board-card[data-pile-size]'),
      'nothing stacked itself',
    ).toHaveLength(0);
  });

  it('a card dropped ON a card stacks with an offset, drawn exactly as an attachment is', () => {
    const { container } = renderBoard();
    dragCard(container, 25, { card: 8, at: 'top' });

    expect(lanes(container, 'lands'), '25 is stacked on 8, and the lane is a column shorter').toEqual([[8, 25], [24], [6]]);
    // The MARKUP is the attachment's markup: a `ul.board-card__pile` inside the
    // base card's own `<li>`, `data-pile-size` on the base and `data-pile-depth`
    // on each member. `Board.tsx` builds the player's piles and Forge's
    // attachments with the same `Pile`, which is why there is one of these.
    const base = container.querySelector<HTMLElement>('[data-card-id="8"]')!;
    const member = container.querySelector<HTMLElement>('[data-card-id="25"]')!;
    expect(base.dataset.pileSize, 'the base says how deep the pile is').toBe('2');
    expect(member.parentElement!.className).toBe('board-card__pile');
    expect(member.dataset.pileDepth, 'and the member says where in it it sits').toBe('1');
    // A player's stack is NOT marked as Forge's — that attribute is the engine's
    // claim, and the player making a pile must not be able to forge it.
    expect(member.dataset.attached, 'the player stacked it; Forge did not').toBeUndefined();
  });
});

/* ── §A.7 / §A.13 — the stack, and §A.9 — the graveyard ──────────────── */

describe('§A.7 / §A.13 — the stack is hidden at zero and roomy unless a question is open', () => {
  const base = boardFromFixture(fixture);
  const noInteraction = (over: Partial<BoardInteraction> = {}): BoardInteraction => ({
    selectable: new Set<number>(),
    selectablePlayers: new Set<number>(),
    onSelectCard: () => {},
    onSelectPlayer: () => {},
    ...over,
  });

  it('draws nothing when the stack is empty — and the zone itself never draws anything, whatever it holds (§S)', () => {
    // The operator: *"the stack doesn't need to show if its empty."* — now
    // true unconditionally: wave 59 §S deleted the row, so there is no
    // CONDITION left to key on. `.stack`'s own rule simply hides it, full
    // stop (`visibility`, not `display` — the BOX has to stay the box, the
    // older *"the entire canvas must be fully static at all times"* rule,
    // which `e2e/table-fit.spec.ts` still measures).
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard({ ...base, stack: [] });
    const stack = container.querySelector<HTMLElement>('[data-zone="stack"]')!;
    expect(stack.children).toHaveLength(0);
    expect(css(stack, 'visibility')).toBe('hidden');
    expect(css(stack, 'display'), 'the slot is not taken away').not.toBe('none');
  });

  it('is roomy by default and compact while a question is open', () => {
    // *"the stack should allow to be bigger unless there is a decision waiting"*.
    const css = styled(CANVAS_CSS);
    const board = renderBoard(base).container.querySelector('.board')!;
    expect(Number.parseFloat(css(board, '--mid-h')), 'the roomy band is the bigger one').toBeGreaterThan(Number.parseFloat(css(board, '--mid-h-asked')));
    cleanup();

    const quiet = renderBoard(base, noInteraction());
    expect(quiet.container.querySelector<HTMLElement>('.board__mid')!.hasAttribute('data-question')).toBe(false);
    cleanup();
    const asking = renderBoard(base, noInteraction({ questionOpen: true }));
    expect(asking.container.querySelector<HTMLElement>('.board__mid')!.getAttribute('data-question')).toBe('true');
  });
});

/*
 * ── item 11 — one board by default, four lanes as the alternate ─────────
 *
 * *"i said this should be an alternate ui and the real ui should just be a
 * single board, no seperators."* `renderBoard`'s own default keeps every
 * OTHER test above exercising the alternate (it always did, before this prop
 * existed) — these cases are the ones that render `<Board>` with no
 * `boardLayout` prop at all, which is the only way to prove what a caller who
 * supplies none actually gets.
 */
describe('item 11 — one board by default, four lanes as the alternate', () => {
  afterEach(() => {
    cleanup();
    forgetArrangements();
  });

  it('the default — no boardLayout prop at all — draws no type sections anywhere on the board', () => {
    const view = boardFromFixture(fixture);
    const { container } = render(createElement(Board, { view }));
    expect(container.querySelectorAll('[data-board-row]'), 'not one row, on either seat').toHaveLength(0);
    expect(container.querySelectorAll('.zone__rows'), 'not the rows wrapper either').toHaveLength(0);
    expect(container.querySelectorAll('.zone__row-head'), 'nor a lane label').toHaveLength(0);
  });

  it('every permanent is still on the board, in ONE flat list per battlefield, in the view’s own order', () => {
    const view = boardFromFixture(fixture);
    const me = view.players.find((p) => p.isViewer)!;
    const them = view.players.find((p) => !p.isViewer)!;
    const { container } = render(createElement(Board, { view }));
    /** The ids a tier draws, in order. A tier is a list directly under `.zone__tiers`; no row wrapper. */
    const tierIds = (playerId: number, tier: 'front' | 'back') => {
      const zone = container.querySelector<HTMLElement>(
        `[data-testid="player"][data-player-id="${playerId}"] [data-zone="battlefield"]`,
      )!;
      const list = zone.querySelector<HTMLElement>(`:scope > .zone__tiers > ul.zone__cards[data-tier="${tier}"]`)!;
      expect(list, 'a tier list directly under the zone’s tiers, no row wrapper between').not.toBeNull();
      return [...list.querySelectorAll<HTMLElement>(':scope > li.board-card')].map((c) => Number(c.dataset.cardId));
    };
    // Q4a: lands in the BACK row, everything else in the FRONT row, each in the
    // view's own order — nothing lost, nothing duplicated.
    for (const player of [me, them]) {
      const lands = player.battlefield.filter((c) => /\bLand\b/.test(c.card.typeLine.split('—')[0]!)).map((c) => c.id);
      const rest = player.battlefield.filter((c) => !lands.includes(c.id)).map((c) => c.id);
      expect(tierIds(player.id, 'back'), `seat ${player.id}'s back row is its lands`).toEqual(lands);
      expect(tierIds(player.id, 'front'), `seat ${player.id}'s front row is everything else`).toEqual(rest);
    }
    expect(tierIds(me.id, 'back').length + tierIds(me.id, 'front').length, 'a real mix of types is on this seat’s board').toBeGreaterThan(1);
    expect(container.querySelectorAll('[data-board-row]'), 'no type sections in the default').toHaveLength(0);
  });

  it('Q4a: the viewer’s front row is the upper one and the opponent’s is the mirror — back row on top', () => {
    const view = boardFromFixture(fixture);
    const { container } = render(createElement(Board, { view }));
    const order = (id: number) =>
      [...container.querySelectorAll<HTMLElement>(`[data-testid="player"][data-player-id="${id}"] .zone__tiers > ul`)].map((u) => u.dataset.tier);
    expect(order(view.players.find((p) => p.isViewer)!.id), 'towards the centre line first').toEqual(['front', 'back']);
    expect(order(view.players.find((p) => !p.isViewer)!.id), 'their front row is the one nearest the centre').toEqual(['back', 'front']);
  });

  /*
   * The manager's read of `A-board-1280x800.png` caught a real regression in
   * `5b6c73e`: the single list's own selector (`.seat > .zone--battlefield >
   * .zone__cards`) had been added to the `--rows` CALC block but not to the
   * SHARED GRID block that actually gives a battlefield card its size — so the
   * single layout's list fell through to no grid at all, `<li>`s flowed as
   * plain full-width blocks one under another, and a pile's own fan (which
   * still applied — `.board-card__pile` is `position: absolute` and scoped to
   * no layout) had nothing but that oversized block to fan inside, clipping
   * at the lane's bottom the moment a pile or a tenth card needed the row
   * budget `--rows` exists to find.
   *
   * `--card-max` is the SAME token both layouts read (`.seat >
   * .zone--battlefield`'s own `7.5rem`, inherited into whichever child list
   * is actually mounted) — that part was already correct in `5b6c73e` and
   * stays asserted here as the reason a shared cap is enough once the list
   * is actually IN the grid this pins.
   */
  it('the single list is laid out in the lanes’ own grid, not flowed as blocks', () => {
    const css = styled(CANVAS_CSS);
    const view = boardFromFixture(fixture);
    const grid = (container: HTMLElement, list: string) => {
      const el = container.querySelector(`.seat[data-viewer] [data-zone="battlefield"] ${list}`)!;
      return [css(el, 'display'), css(el, 'grid-auto-flow'), css(el, '--card-w')];
    };
    const lane = grid(render(createElement(Board, { view, boardLayout: 'type-separated' })).container, '.zone__row > .zone__cards');
    cleanup();
    const tier = grid(render(createElement(Board, { view })).container, '.zone__tiers > .zone__cards');
    expect(lane[0], 'a lane is a grid').toBe('grid');
    expect(tier, 'and the single list is the same grid, sized the same way').toEqual(lane);
  });

  it('boardLayout="type-separated" still renders the four labelled lanes — the alternate is not deleted', () => {
    const view = boardFromFixture(fixture);
    const { container } = render(createElement(Board, { view, boardLayout: 'type-separated' }));
    const rows = [...container.querySelectorAll<HTMLElement>('[data-board-row]')];
    expect(rows.map((r) => r.dataset.boardRow)).toEqual(
      expect.arrayContaining(['lands', 'artifacts', 'creatures', 'other']),
    );
    // Four lanes on YOUR seat; the opponent's board is always the default one (Q15c).
    expect(container.querySelectorAll('.seat[data-viewer] [data-board-row]')).toHaveLength(4);
    expect(container.querySelectorAll('.seat:not([data-viewer]) [data-board-row]')).toHaveLength(0);
    expect(container.querySelectorAll('.seat:not([data-viewer]) .zone__tiers')).toHaveLength(1);
  });

  it('wave 24’s placement model is not replaced by the default — a drop still stacks, reorders and joins the end, in the one lane', () => {
    const { container } = renderBoard(boardFromFixture(fixture), undefined, 'single');
    const me = boardFromFixture(fixture).players.find((p) => p.isViewer)!;
    const cardEl = (id: number) => container.querySelector<HTMLElement>(`.seat[data-viewer] [data-card-id="${id}"]`)!;
    const tier = (name: string) => {
      const list = container.querySelector<HTMLElement>(`.seat[data-viewer] [data-tier="${name}"]`)!;
      return [...list.querySelectorAll<HTMLElement>(':scope > li.board-card')].map((c) => Number(c.dataset.cardId));
    };

    // 8, 24, 6, 25 are lands (the back row); 21 is the creature (the front row).
    const [first, second, third] = [8, 24, 21];
    expect(me.battlefield.map((c) => c.id)).toEqual(expect.arrayContaining([first, second, third]));
    expect(tier('back')).toEqual([8, 24, 6, 25]);
    expect(tier('front')).toEqual([21]);

    // Stack ON TOP: `second` dropped on the upper third of `first`.
    dragCard(container, second, { card: first, at: 'top' });
    expect(cardEl(first).querySelector('.board-card__pile'), 'a pile, inside the one tier').not.toBeNull();
    expect(tier('back'), 'one column fewer — second joined first’s pile').toEqual([8, 6, 25]);

    // Complete freedom (Q4b): the creature goes into the BACK row, in front of `first` —
    // there is no bucket a card is confined to.
    dragCard(container, third, { card: first, at: 'before' });
    expect(tier('back')[0]).toBe(third);
    expect(tier('front'), 'and the front row is an empty slot now').toEqual([]);
    expect(container.querySelectorAll('[data-board-row]'), 'still no type sections').toHaveLength(0);

    // And back into the EMPTY front row, which is a slot like any other.
    dragCard(container, third, { slot: 'front' });
    expect(tier('front')).toEqual([third]);
    expect(tier('back')).toEqual([8, 6, 25]);
  });
});

/**
 * Wave 31 §A — the board surface after the operator's second play test. One case
 * per item, each reading the thing that item changed rather than a neighbour.
 */
describe('wave 31 §A: the seat, the left column and the stack', () => {

  it('P3: no text node says (you), the life sits under the mark, and the name is the seat’s own', () => {
    const { container, seat, view } = renderBoard();
    const me = view.players.find((p) => p.isViewer)!;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      expect(n.textContent, 'no visible (you) anywhere on the board').not.toContain('(you)');
    }
    // Still there for a screen reader.
    expect(seat(me.id).getAttribute('aria-label')).toBe(`${me.name} (you)`);
    // The life is on the face's last line after the mark, in flow: the card.css rule
    // that used to lay it over the avatar is overridden to `static` in the seat.
    const hit = seat(me.id).querySelector('.face__hit')!;
    // Wave 33 shape 3 inserted `.seat__ring` between the mark and the life
    // badge — decorative, `aria-hidden`, and absolutely positioned, so it
    // changes none of this test's own claims about the other two. The life's
    // line is `.face__vitals`, which poison shares while the seat has any.
    expect([...hit.children].map((c) => (c.getAttribute('class') ?? '').split(' ')[0])).toEqual([
      'face__art',
      'seat__ring',
      'face__vitals',
    ]);
    expect([...hit.querySelector('.face__vitals')!.children].map((c) => c.className)).toEqual(['face__life']);
    expect(styled(CANVAS_CSS)(hit.querySelector('.face__life')!, 'position'), 'in flow under the mark, not laid over it').toBe('static');
  });

  it('P3: the adapter takes the seat’s name from identity.name, and falls back to Forge’s when it is blank or absent', () => {
    const state = foldPackets(loadPackets(fixture)).state;
    const base = toBoardView(withServerArt(state, TEST_ART), 27, { viewerPlayerId: fixture.viewerPlayerId });
    const ids = base.players.map((p) => p.id);
    const named = toBoardView(withServerArt(state, TEST_ART), 27, {
      viewerPlayerId: fixture.viewerPlayerId,
      nameByPlayerId: new Map([
        [ids[0]!, 'Hadoku'],
        [ids[1]!, '   '],
      ]),
    });
    const nameOf = (v: BoardView, id: number) => v.players.find((p) => p.id === id)!.name;
    expect(nameOf(named, ids[0]!)).toBe('Hadoku');
    expect(nameOf(named, ids[1]!), 'blank falls back to what Forge calls them').toBe(nameOf(base, ids[1]!));
    expect(nameOf(base, ids[0]!), 'and no map at all is what it always was').not.toBe('Hadoku');
  });

  it('P2 / Q9: no share of the column is written for the graveyard — it takes what the avatar and counts leave', () => {
    // The count spends none of it: it is in the bar, in its own track.
    const { seat } = renderBoard();
    expect(seat(0).querySelector('.seat__piles [data-testid="library-count"]')).toBeNull();
  });

  it('P5: Regroup is gone from the board', () => {
    const { container } = renderBoard();
    expect(container.querySelector('[data-arrange-reset], .seat__regroup')).toBeNull();
    expect(container.textContent).not.toMatch(/Regroup/i);
  });

  it('P6: the canvas has no outer border or inset shadow, and board.css has no hex literal', () => {
    const css = styled(CANVAS_CSS);
    const { zone } = renderBoard();
    for (const id of [0, 1]) {
      expect(css(zone(id, 'battlefield'), 'border-style'), 'no border').toMatch(/^(none)?$/);
      expect(css(zone(id, 'battlefield'), 'box-shadow'), 'no inset shadow').toMatch(NO_SHADOW);
    }
    expect(BOARD_RULES.match(/#[0-9a-fA-F]{3,8}\b/g), 'every colour comes off a theme token').toBeNull();
  });
});

/* ── wave 32 lane B: the board surface, and a drag that is ours ───────── */

describe('wave 32 §B — the surface: Q2, Q13, Q1b, Q16, the stack', () => {
  const view = boardFromFixture(fixture);

  it('Q2: the opponent’s hand is drawn at the card size of yours, from the same tokens', () => {
    const css = styled(CANVAS_CSS);
    const { zone } = renderBoard(view);
    const theirs = zone(1, 'hand').querySelector(':scope > .card-backs')!;
    const mine = zone(0, 'hand').querySelector(':scope > .zone__cards')!;
    // T6 (wave 36): neither side caps a hand card below what its own row allows.
    expect(css(theirs, '--card-max'), 'no ceiling on theirs').toBe('');
    expect(css(mine, '--card-max'), 'nor on yours').toBe('');
    expect(css(theirs, '--card-slack'), 'the same slack as yours').toBe(css(mine, '--card-slack'));
  });

  it('Q2: the strip tells the stylesheet how many backs it holds, as a hand of faces does', () => {
    const { zone } = renderBoard(view);
    const backs = zone(1, 'hand').querySelector<HTMLElement>('ul.card-backs')!;
    const them = view.players.find((p) => !p.isViewer)!;
    expect(backs.style.getPropertyValue('--cols')).toBe(String(them.handCount));
    expect(backs.querySelectorAll('[data-card-back]')).toHaveLength(them.handCount);
  });

  it('a hidden hand on the VIEWER’s side (a watcher’s perspective seat, 2026-10-12) is the viewer’s strip, sized by the same rule as the top one', () => {
    const css = styled(CANVAS_CSS);
    const watched = { ...view, players: view.players.map((p) => (p.isViewer ? { ...p, hand: null, handCount: 7 } : p)) };
    const { zone } = renderBoard(watched);
    const bottom = zone(0, 'hand');
    const top = zone(1, 'hand');
    expect(bottom.getAttribute('data-owner'), 'the viewer side’s, like the rest of that seat').toBe('you');
    expect(top.getAttribute('data-owner')).toBe('them');
    expect(bottom.classList.contains('zone--backs') && top.classList.contains('zone--backs'), 'both strips are keyed for the stylesheet').toBe(true);
    expect(bottom.querySelectorAll('[data-card-back]')).toHaveLength(7);
    expect(css(bottom.querySelector(':scope > ul.card-backs')!, '--card-slack'), 'the same slack as the top strip').toBe(css(top.querySelector(':scope > ul.card-backs')!, '--card-slack'));
    expect(css(bottom.querySelector(':scope > ul.card-backs')!, 'display'), 'the same grid as the top strip').toBe(css(top.querySelector(':scope > ul.card-backs')!, 'display'));
  });

  it('Q13: power/toughness sits in the card’s BOTTOM-right corner, clear of the counters and the marks', () => {
    const css = styled(CANVAS_CSS);
    const urchin = { ...view, players: view.players.map((p) => (!p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id !== 21 ? c : { ...c, summoningSick: true, counters: [{ name: '+1/+1', count: 1 }] })) })) };
    const card = renderBoard(urchin).container.querySelector('[data-card-id="21"]')!;
    const anchors = (sel: string) => ['top', 'right', 'bottom', 'left'].filter((side) => !/^(auto)?$/.test(css(card.querySelector(`:scope > ${sel}`)!, side)));
    expect(anchors('.board-card__pt'), 'P/T: the bottom-right corner').toEqual(['right', 'bottom']);
    expect(anchors('.board-card__counters'), 'counters: the left edge').toContain('left');
    expect(anchors('.board-card__marks'), 'marks: the top edge').toContain('top');
  });

  it('the ring round the avatar is the seat Forge is waiting on; the active player’s side is lit and the other shaded, not by a ring or the name', () => {
    // Seat 0 is the active player, seat 1 is asked: the two marks part.
    const parted: BoardView = { ...view, players: view.players.map((p, i) => ({ ...p, isActive: i === 0, hasPriority: i === 1 })) };
    const { container, seat } = renderBoard(parted);
    const [active, asked] = [parted.players[0]!, parted.players[1]!];
    const css = styled(CANVAS_CSS);
    expect(seat(active.id).dataset.active).toBe('true');
    expect(seat(asked.id).dataset.active).toBeUndefined();
    expect(seat(asked.id).dataset.priority).toBe('true');
    expect(seat(active.id).dataset.priority).toBeUndefined();
    // Every seat draws its ring element, lit or not, inside the section the hook is on.
    for (const p of parted.players) {
      const ring = seat(p.id).querySelector('.seat__ring');
      expect(ring?.closest('[data-testid="player"]'), `seat ${p.id} has a ring element in its own section`).toBe(seat(p.id));
    }
    const ringOf = (id: number) => seat(id).querySelector('.seat__ring')!;
    const nameOf = (id: number) => seat(id).querySelector('.seat__name')!;
    expect(css(ringOf(asked.id), 'box-shadow'), 'the asked seat’s ring is drawn').not.toMatch(NO_SHADOW);
    expect(css(ringOf(active.id), 'box-shadow'), 'the active seat’s is not').toMatch(NO_SHADOW);
    // Whose turn it is is the seat's own light and shade (`board.css`), keyed off the section's `data-active`.
    expect(css(seat(active.id), '--turn-lit'), 'the active side wears the edge light').toBe('1');
    expect(css(seat(asked.id), '--turn-lit'), 'the other does not').toBe('0');
    expect(css(seat(asked.id), '--turn-shade'), 'the other side sits in the shade').toBe('1');
    expect(css(seat(active.id), '--turn-shade'), 'the active side does not').toBe('0');
    for (const p of parted.players) {
      expect(css(nameOf(p.id), 'box-shadow'), `seat ${p.id}'s name carries no mark`).toMatch(NO_SHADOW);
      expect(css(nameOf(p.id), 'font-weight'), `seat ${p.id}'s name is not bolded`).not.toBe('700');
    }
    // A 50% radius is a circle only on a square box (the operator saw an oval, 2026-10-03).
    const lit = ringOf(asked.id);
    expect(css(lit, 'border-radius')).toBe('50%');
    expect(css(lit, 'width'), 'a square box').toBe(css(lit, 'height'));
    expect(container.textContent).not.toMatch(/their turn|priority/i);
  });

  it('Q16: card badges sit on one rung of the shared scale, inside a stacking context of the card’s own', () => {
    const css = styled(CANVAS_CSS);
    const urchin = { ...view, players: view.players.map((p) => (!p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id !== 21 ? c : { ...c, summoningSick: true, counters: [{ name: '+1/+1', count: 1 }] })) })) };
    const card = renderBoard(urchin).container.querySelector('[data-card-id="21"]')!;
    // The scale's rung moved to 37, so a badge drawn from it reads 37 and one drawn from a literal does not.
    const rung = (sel: string) => readWith(css, card.querySelector(`:scope > ${sel}`)!, 'z-index', { '--z-card-badge': '37' });
    const rungs = ['.board-card__marks', '.board-card__counters'].map(rung);
    expect(rungs, 'every badge on the scale, on the same rung').toEqual(['37', '37']);
    expect(rung('.board-card__pt'), 'save the P/T badge, one rung above them all').toBe('38');
    expect(css(card, 'isolation')).toBe('isolate');
    // No literal that outranks the scale survives in the card's own sheet.
    expect(withoutComments(CARD_CSS)).not.toMatch(/z-index:\s*(?:[2-9]|\d\d+)\s*;/);
  });

  it('stack: a question moves the band, and the band is sized by state alone', () => {
    const css = styled(CANVAS_CSS);
    const band = (n: number, questionOpen: boolean) => {
      const mid = renderBoard(withStack(view, n), { ...spyInteraction([]).interaction, questionOpen }).container.querySelector('[data-testid="board-mid"]')!;
      const got = { question: mid.hasAttribute('data-question'), top: css(mid, 'top'), height: css(mid, 'height') };
      cleanup();
      return got;
    };
    const asked = band(5, true);
    expect(asked.question).toBe(true);
    expect(asked.top, 'the question moves the band').not.toBe(band(5, false).top);
    // The band's size never reads how many items there are.
    expect(band(1, true)).toEqual(asked);
    expect(band(1, false)).toEqual(band(5, false));
  });
});

/*
 * ── wave 33 §B — shape 2 (target ids), poison counters, --accent-ink ────
 */
describe('wave 33 §B', () => {
  it('shape 2: targetCardIds/targetPlayerIds come off the stack item’s own TargetCards/TargetPlayers, empty when it names none', () => {
    const state = new Map(foldPackets(loadPackets(fixture)).state);
    const key = deltaKey(DELTA_TYPE.stackItem, 48);
    const item = state.get(key)!;
    state.set(key, {
      ...item,
      TargetCards: { t: 'list', v: [{ t: 'int', v: 67 }] },
      TargetPlayers: { t: 'list', v: [{ t: 'int', v: 1 }] },
    } as WireObject);
    const adapted = toBoardView(withServerArt(state, TEST_ART), 27, { viewerPlayerId: fixture.viewerPlayerId });
    const targeted = adapted.stack.find((s) => s.id === 48)!;
    expect(targeted.targetCardIds).toEqual([67]);
    expect(targeted.targetPlayerIds).toEqual([1]);
    // The OTHER stack item was never touched: empty, never missing.
    const untouched = adapted.stack.find((s) => s.id !== 48)!;
    expect(untouched.targetCardIds).toEqual([]);
    expect(untouched.targetPlayerIds).toEqual([]);
  });

  it("a Commander game's commander damage draws beside a seat's counters, as it is", () => {
    const state = new Map(foldPackets(loadPackets(fixture)).state);
    const commander = toBoardView(withServerArt(state, TEST_ART), 27, { viewerPlayerId: fixture.viewerPlayerId }).players.flatMap((p) => p.battlefield)[0]!;
    const key = deltaKey(DELTA_TYPE.player, 1);
    const intMap = (pairs: [number, number][]) => ({ t: 'map' as const, v: pairs.map(([k, n]): [{ t: 'int'; v: number }, { t: 'int'; v: number }] => [{ t: 'int', v: k }, { t: 'int', v: n }]) });
    state.set(key, { ...state.get(key)!, CommanderDamage: intMap([[commander.id, 7]]), CommanderCast: intMap([[commander.id, 2]]) } as WireObject);
    const { seat } = renderBoard(toBoardView(withServerArt(state, TEST_ART), 27, { viewerPlayerId: fixture.viewerPlayerId }));
    const theirBar = seat(1).querySelector<HTMLElement>('[data-player-bar]')!;
    const damage = theirBar.querySelector<HTMLElement>('[data-counter="commander-damage"]')!;
    expect([damage.textContent, damage.dataset.tip]).toEqual(['7', `7 commander damage from ${commander.card.name}`]);
    expect(theirBar.querySelector('[data-counter="commander-tax"]'), 'the tax is not in the seat bar').toBeNull();
    expect(seat(0).querySelectorAll('[data-counter^="commander"]')).toHaveLength(0);
  });

  // The operator, 2026-12-30: "when a commander costs more, it should show that marker on the card, not next to the current deck size".
  it("a commander's tax draws on its own card in the command zone, at 2 a cast, and in the pile the zone opens", () => {
    const base = boardFromFixture(fixture);
    const card = base.players[0]!.battlefield[0]!;
    const commander: BoardCard = { ...card, id: 9001, attachedCardIds: [], counters: [] };
    const fresh: BoardCard = { ...card, id: 9002, attachedCardIds: [], counters: [] };
    const view = {
      ...base,
      players: base.players.map((p) => (p.isViewer ? { ...p, command: [commander, fresh], commanderCasts: [{ cardId: 9001, name: card.card.name, casts: 2 }] } : p)),
    };
    const { seat, zone, container } = renderBoard(view);
    const taxed = (root: Element, id: number) => root.querySelector<HTMLElement>(`.board-card[data-card-id="${id}"] [data-counter="commander-tax"]`);
    const tax = taxed(zone(0, 'command'), 9001)!;
    expect([tax.textContent, tax.dataset.tip]).toEqual(['+4', `${card.card.name} costs 4 more`]);
    expect(taxed(zone(0, 'command'), 9002), 'a commander not cast yet costs nothing more').toBeNull();
    expect(seat(0).querySelector('[data-player-bar] [data-counter="commander-tax"]'), 'and nothing beside the library count').toBeNull();
    fireEvent.click(zone(0, 'command'));
    const pile = container.querySelector<HTMLElement>('[data-testid="pile-view"]')!;
    expect(taxed(pile, 9001)?.textContent).toBe('+4');
  });

  it('item 4: a seat’s energy/experience counters draw beside its hand/library counts, abbreviated, and only when non-zero; poison draws beside its life total', () => {
    const state = new Map(foldPackets(loadPackets(fixture)).state);
    const key = deltaKey(DELTA_TYPE.player, 1);
    const them = state.get(key)!;
    state.set(key, {
      ...them,
      Counters: {
        t: 'multiset',
        v: [
          ['Poison', 7],
          ['Energy', 3],
          ['Experience', 0],
        ],
      },
    } as WireObject);
    const adapted = toBoardView(withServerArt(state, TEST_ART), 27, { viewerPlayerId: fixture.viewerPlayerId });
    const { seat } = renderBoard(adapted);
    const theirBar = seat(1).querySelector<HTMLElement>('[data-player-bar]')!;
    const counters = [...theirBar.querySelectorAll('.seat__counter')].map((c) => c.textContent).sort();
    // Zero experience draws nothing — never a drawn zero. Poison is not a counts-line mark.
    expect(counters).toEqual(['E3']);
    expect(theirBar.querySelectorAll('[data-counter="poison"]')).toHaveLength(0);
    // Poison is the face's: one mark, on the life total's line, a drawn skull and the count — no letter.
    const marks = seat(1).querySelectorAll<HTMLElement>('[data-testid="poison"]');
    expect(marks).toHaveLength(1);
    const poison = marks[0]!;
    const life = seat(1).querySelector<HTMLElement>('[data-testid="life"]')!;
    expect(poison.parentElement).toBe(life.parentElement);
    expect(poison.parentElement!.classList.contains('face__vitals')).toBe(true);
    expect(poison.parentElement!.dataset.poisoned).toBe('true');
    expect(seat(1).querySelector('[data-player-face]')!.contains(poison)).toBe(true);
    expect(poison.previousElementSibling).toBe(life);
    expect(poison.querySelector('svg.face__poison-art')).not.toBeNull();
    expect(poison.textContent).toBe('7');
    expect(poison.dataset.tip).toBe('7 poison');
    expect(poison.getAttribute('aria-label')).toBe('7 poison');
    // The life badge is still the number and nothing else.
    expect(life.textContent).toBe(String(adapted.players.find((p) => p.id === 1)!.life));
    // The viewer's own seat was never given any and shows none: its life is alone on its line.
    expect(seat(0).querySelectorAll('.seat__counter, [data-testid="poison"]')).toHaveLength(0);
    expect(seat(0).querySelector<HTMLElement>('.face__vitals')!.dataset.poisoned).toBeUndefined();
  });

  it('with no player counters at all — the fixture path’s own default — nothing is drawn, the safe default every fixture renders in', () => {
    const { seat } = renderBoard(boardFromFixture(fixture));
    expect(seat(0).querySelectorAll('.seat__counter, [data-testid="poison"]')).toHaveLength(0);
    expect(seat(1).querySelectorAll('.seat__counter, [data-testid="poison"]')).toHaveLength(0);
  });
});

/*
 * ── wave 34 §B — the energy line no longer clips, and the graveyard stays put ──
 *
 * w33 B's own screenshot (since removed) showed
 * the THIRD line of `.seat__counts` cut off under the opponent's column: with
 * poison and energy both non-zero the box (`--counts-h`, fixed, `overflow:
 * hidden`) had room for barely two lines, and `poison.state` (lane S) carries
 * poison, energy AND experience together.
 *
 * The first attempt at this fix GREW `--counts-h` to fit a fourth line (one
 * per counter, the full word). That clipped nothing, but
 * `e2e/table-fit.spec.ts`'s Q9/Q2 column check reads the graveyard's own top
 * edge straight off the hand/library marks' rendered box — a gap that tracks
 * the TRACK, not the content — so the grown track moved the graveyard by
 * exactly the growth (measured: 46.3px of "nothing but a pile's own margin",
 * `GAP_MAX` 32). The track went back to 2.2rem, and has since gone altogether (the counts take the
 * room they draw, 2026-10-22); what changed instead is the counter's OWN glyph:
 * `PLAYER_COUNTER_ABBREV` (`Board.tsx`) draws `E3`, `XP5` — short enough
 * to share hand+library's second line rather than each claiming one of their
 * own. Poison has since moved beside the life total (`PoisonMark`). The word itself is not gone: `data-tip` and
 * `aria-label` still carry it in full (asserted on the wave 33 §B case above,
 * which this design also has to keep passing).
 *
 * jsdom cannot lay the box out — whether the abbreviations truly share one
 * line at `--who-w`'s width is a real-browser claim, measured against the
 * real stylesheet in w34's screenshots (since removed) and the scratch
 * repro that produced them, not asserted here. What IS asserted here,
 * structurally: the known counters abbreviate to DIFFERENT
 * glyphs (so nothing in `PLAYER_COUNTER_ABBREV` can silently collide and
 * merge two counters' text into one), and the rendered glyph for each is
 * short — never as long as the word it stands for.
 */
describe('wave 34 §B', () => {
  it('item 1: the known counts-line counters abbreviate to different, short glyphs — never the word itself', () => {
    for (const name of ['Energy', 'Experience']) {
      const state = new Map(foldPackets(loadPackets(fixture)).state);
      const key = deltaKey(DELTA_TYPE.player, 1);
      const them = state.get(key)!;
      state.set(key, { ...them, Counters: { t: 'multiset', v: [[name, 9]] } } as WireObject);
      const adapted = toBoardView(withServerArt(state, TEST_ART), 27, { viewerPlayerId: fixture.viewerPlayerId });
      const { seat } = renderBoard(adapted);
      const el = seat(1).querySelector<HTMLElement>('.seat__counter')!;
      expect(el.textContent!.length, `${name}'s glyph "${el.textContent}" is shorter than the word itself`).toBeLessThan(`9 ${name.toLowerCase()}`.length);
      expect(el.textContent, `${name}'s glyph carries the count`).toContain('9');
      expect(el.textContent!.toLowerCase(), `${name}'s glyph is not the bare word`).not.toBe(name.toLowerCase());
    }
    // And the glyphs (the digit stripped) are pairwise distinct — no collision to merge two counters into one.
    const glyphOf = (name: string): string => {
      const state = new Map(foldPackets(loadPackets(fixture)).state);
      const key = deltaKey(DELTA_TYPE.player, 1);
      const them = state.get(key)!;
      state.set(key, { ...them, Counters: { t: 'multiset', v: [[name, 9]] } } as WireObject);
      const adapted = toBoardView(withServerArt(state, TEST_ART), 27, { viewerPlayerId: fixture.viewerPlayerId });
      const { seat } = renderBoard(adapted);
      return seat(1).querySelector<HTMLElement>('.seat__counter')!.textContent!.replace(/9/g, '');
    };
    const glyphs = ['Energy', 'Experience'].map(glyphOf);
    expect(new Set(glyphs).size, `the glyphs ${JSON.stringify(glyphs)} must be pairwise distinct`).toBe(2);
  });

  it('item 1: a seat with poison, energy and experience all non-zero draws hand, library, energy and experience on the counts line and poison on the face, each with the full word in the tooltip and aria-label', () => {
    const state = new Map(foldPackets(loadPackets(fixture)).state);
    const key = deltaKey(DELTA_TYPE.player, 1);
    const them = state.get(key)!;
    state.set(key, {
      ...them,
      Counters: {
        t: 'multiset',
        v: [
          ['Poison', 7],
          ['Energy', 3],
          ['Experience', 5],
        ],
      },
    } as WireObject);
    const adapted = toBoardView(withServerArt(state, TEST_ART), 27, { viewerPlayerId: fixture.viewerPlayerId });
    const { seat } = renderBoard(adapted);
    const theirBar = seat(1).querySelector<HTMLElement>('[data-player-bar]')!;
    expect(theirBar.querySelector('[data-testid="library-count"]')).not.toBeNull();
    const counters = [...theirBar.querySelectorAll<HTMLElement>('.seat__counter')];
    expect(counters.map((c) => c.textContent).sort()).toEqual(['E3', 'XP5']);
    expect(counters.map((c) => c.getAttribute('data-tip')).sort()).toEqual(['3 energy', '5 experience']);
    expect(counters.map((c) => c.getAttribute('aria-label')).sort()).toEqual(['3 energy', '5 experience']);
    const poison = theirBar.querySelector<HTMLElement>('.seat__ident [data-testid="poison"]')!;
    expect(poison.getAttribute('data-tip')).toBe('7 poison');
    expect(poison.getAttribute('aria-label')).toBe('7 poison');
    // Still inside the SAME box as the library count (item 1's brief:
    // "stay inside their column") — not promoted to a track of its own.
    expect(theirBar.querySelectorAll('.seat__counts').length).toBe(1);
    const counts = theirBar.querySelector('.seat__counts')!;
    for (const el of [...counts.querySelectorAll('[data-testid="library-count"], .seat__counter')]) {
      expect(counts.contains(el)).toBe(true);
    }
  });
});

describe('the pointer is Forge’s offer, on every card of every seat', () => {
  /*
   * The operator, 2026-10-13: "enemy planeswalker is showing as clickable". The face is always a
   * `<button>`, and the page gives every button the pointer (`styles.css`), so a card Forge does not
   * offer read as clickable all the same. `styles.css`'s own button rule is loaded beside the board's.
   */
  function cursorOf(): (el: Element) => string {
    const css = styled(`button { cursor: pointer; }\n${BOARD_CSS}\n${CARD_CSS}`);
    return (el) => css(el, 'cursor');
  }

  it('an opponent’s permanent Forge does not offer has no pointer; one it offers does', () => {
    const view = boardFromFixture(fixture);
    const theirs = view.players.find((p) => !p.isViewer)!.battlefield.map((c) => c.id);
    expect(theirs.length).toBeGreaterThan(1);
    const { interaction } = spyInteraction([theirs[0]!]);
    const { container } = renderBoard(view, interaction);
    const cursor = cursorOf();
    const face = (id: number) => container.querySelector(`[data-card-id="${id}"] > .board-card__face`)!;
    expect(cursor(face(theirs[0]!)), 'offered').toBe('pointer');
    for (const id of theirs.slice(1)) expect(cursor(face(id)), `card ${id}, not offered`).not.toBe('pointer');
  });
});

describe('wave 36 §B / wave 46 X3 — the stack names who/what/target in aria-label, never a drawn sentence', () => {
  it('no item draws Forge’s own resolved prose, or the old one-line summary markup — both are gone entirely (§S: so is the row itself)', () => {
    const { container } = renderBoard();
    // "the stack" describe block above already pins the exact aria-label
    // content for this fixture's two real items; this is the structural
    // claim beyond that: nothing on the board carries the classes that used
    // to hold the one-line summary, the full sentence before it, or the row.
    expect(
      container.querySelectorAll('.stack__text, .stack__what, .stack__source, .stack__controller, .stack__target, .stack__item, .stack__items'),
    ).toHaveLength(0);
  });

  it('the stack zone’s own box does not depend on how many items are on the stack (the canvas stays static)', () => {
    // `.board__mid`'s height is `var(--mid-h)`, a NAMED size with no `:has()`
    // or sibling-count selector reading anything (already pinned above, "is
    // roomy by default…"); this adds the DOM half: the stack ZONE itself
    // never grows a child, at any count — every item is `live/placed.ts`'s,
    // in the overlay, out of flow, never inside `.board__mid`/`.stack`.
    const view = boardFromFixture(fixture);
    // Unique ids per copy (React's own key, and this board's DOM-uniqueness
    // invariant) — `[0, 1, 2]` x the fixture's 2 real items is 6 distinct ids.
    const tripled: BoardView = {
      ...view,
      stack: [0, 1, 2].flatMap((n) => view.stack.map((item) => ({ ...item, id: item.id + n * 1000 }))),
    };
    const { container } = renderBoard(tripled);
    expect(container.querySelector('[data-zone="stack"]')!.children, 'the zone itself is still empty at six').toHaveLength(0);
    expect(container.querySelectorAll('[data-placed-spell]'), 'all six are drawn, just elsewhere').toHaveLength(6);
  });
});

/**
 * Your own face stays a circle while it is a button — the operator, 2026-10-10:
 * *"small bug, i notice that when clicking on my avatar to bring up the settings it causes it to
 * become square instead of circular. why does the circle mask break?"* The face opened the settings
 * then; since 2026-10-30 it is a button only while Forge asks for a player, and the bug was the same.
 *
 * There is no mask: the circle is the priority ring (`.seat__ring`) around the mark. What drew the
 * square was the face button's own focus outline — a press leaves focus on the face, and the next
 * key makes it keyboard focus, which a browser outlines on the BUTTON: a
 * column of the mark and the life under it. So the claim is the cascade on the real markup: with
 * keyboard focus on your face the button overrides the browser's outline and the ring — a circle —
 * carries it, with a character and with the drawn mark, while you are asked (outside the lit ring) and not.
 * Read as `outline-style`: jsdom (31) serializes the `outline` shorthand without its style.
 */
describe('your own face stays a circle while it is a button', () => {
  for (const [who, avatarId] of [
    ['a character', 'rogue'],
    ['the drawn mark', undefined],
  ] as const) {
    it(`${who}: keyboard focus rings the mark, never the button, lit and unlit`, () => {
      const css = styled(CANVAS_CSS);
      const base = boardFromFixture(fixture);
      const view = { ...base, players: base.players.map((p) => (p.isViewer ? { ...p, avatarId } : p)) };
      const { interaction } = spyInteraction([], [view.players.find((p) => p.isViewer)!.id]);
      const { container } = render(createElement(Board, { view, interaction }));
      const button = container.querySelector<HTMLElement>('[data-viewer] button.face__hit')!;
      expect(button.querySelector(avatarId === undefined ? 'svg.face__art' : 'img.face__avatar'), `${who} is what the face draws`).not.toBeNull();
      const seat = button.closest('[data-testid="player"]')!;
      const ring = button.querySelector('.seat__ring')!;
      // Keyboard focus: a key pressed, then focus on the face (a pointer press earlier in the file would make it pointer focus).
      fireEvent.keyDown(document.body, { key: 'Tab' });
      button.focus();
      expect(button.matches(':focus-visible'), 'keyboard focus on the face').toBe(true);

      const offsets: number[] = [];
      for (const lit of [false, true]) {
        if (lit) seat.setAttribute('data-priority', '');
        else seat.removeAttribute('data-priority');
        expect(css(button, 'outline-style'), 'the button (the mark and the life under it) draws no focus outline').toBe('none');
        expect(css(ring, 'outline-style'), 'focus is drawn on the ring').toBe('solid');
        expect(css(ring, 'border-radius'), 'and the ring is a circle').toBe('50%');
        for (const el of button.querySelectorAll('*')) {
          if (el !== ring) expect(css(el, 'outline-style'), `${el.getAttribute('class') ?? el.tagName} draws no outline of its own`).toBe('none');
        }
        offsets.push(Number.parseFloat(css(ring, 'outline-offset')));
      }
      expect(offsets[1], 'while lit, the focus ring steps outside the lit ring').toBeGreaterThan(offsets[0]!);
    });
  }
});

/*
 * One table (operator, 2026-10-27): "let's remove the gap between the two boards. unify them.
 * nothing about placement rules should change, still in code they are two separate boards, but
 * visually unified". jsdom lays nothing out, so this is the same kind of proof as "the canvas is
 * static" above: the cascade, not a measured box — `e2e/table-fit.spec.ts` is where the merge is
 * measured in a browser (two battlefields meeting, and the seam gutter keeping their cards apart).
 */
describe('one table (operator, 2026-10-27): the seam between the seats', () => {
  it('closes the row gap between the opponents and the viewer, and nothing else', () => {
    styled(CANVAS_CSS);
    const { container } = renderBoard();
    const board = container.querySelector<HTMLElement>('.board')!;
    expect(getComputedStyle(board).rowGap).toBe('0px');
    expect(getComputedStyle(board).columnGap).not.toBe('0px');
  });

  it('the seat that faces the viewer loses only the edge that faces it', () => {
    styled(CANVAS_CSS);
    const { seat } = renderBoard();
    const theirs = seat(1);
    const mine = seat(0);
    expect(getComputedStyle(theirs).borderBottomWidth, 'their seam edge').toBe('0px');
    expect(getComputedStyle(theirs).paddingBottom, 'their seam edge').toBe('0px');
    expect(getComputedStyle(theirs).borderTopWidth, 'their far edge, untouched').not.toBe('0px');
    expect(getComputedStyle(mine).borderTopWidth, 'our seam edge').toBe('0px');
    expect(getComputedStyle(mine).paddingTop, 'our seam edge').toBe('0px');
    expect(getComputedStyle(mine).borderBottomWidth, 'our far edge, untouched').not.toBe('0px');
  });

  it('the two facing battlefields square their facing corners only, and keep a gutter off the seam for their cards', () => {
    styled(CANVAS_CSS);
    const { zone } = renderBoard();
    const theirs = zone(1, 'battlefield');
    const mine = zone(0, 'battlefield');
    expect(getComputedStyle(theirs).borderBottomLeftRadius).toBe('0px');
    expect(getComputedStyle(theirs).borderBottomRightRadius).toBe('0px');
    expect(getComputedStyle(mine).borderTopLeftRadius).toBe('0px');
    expect(getComputedStyle(mine).borderTopRightRadius).toBe('0px');
    // The operator, after seeing the merge with no gutter: "it looks like the creatures are
    // touching each other … increase how much empty space is between the placed cards" — a
    // relation, not the tuned length itself: both sides read the SAME gutter token, and it is not
    // the no-gutter value the seats themselves were just asserted to carry.
    expect(getComputedStyle(theirs).paddingBottom, 'their edge keeps a gutter, unlike their seat').not.toBe('0px');
    expect(getComputedStyle(theirs).paddingBottom).toBe(getComputedStyle(mine).paddingTop);
  });

  it('both facing battlefields fade to the half-way turn shade across the seam, the turn wash kept UNDER that fade', () => {
    const css = styled(CANVAS_CSS);
    const { zone } = renderBoard();
    const mine = zone(0, 'battlefield');
    // Each layer's colour moved to one no other layer has, so where each sits in the list is where it paints.
    const bg = readWith(css, mine, 'background-image', { '--seam-field': 'rgb(1, 2, 3)', '--turn-wash': 'rgb(4, 5, 6)' });
    const seamAt = bg.indexOf('rgb(1, 2, 3)');
    const washAt = bg.indexOf('rgb(4, 5, 6)');
    expect(seamAt, 'the seam fade is drawn').toBeGreaterThanOrEqual(0);
    expect(washAt, 'over the viewer’s own turn wash').toBeGreaterThanOrEqual(0);
    expect(seamAt, 'the fade is the FIRST layer — background-image paints its first layer on top').toBeLessThan(washAt);
  });

  it('a battlefield is a containing block for the entry lane’s crack layer, with no stacking context of its own', () => {
    styled(CANVAS_CSS);
    const { zone } = renderBoard();
    for (const id of [0, 1]) {
      const field = zone(id, 'battlefield');
      expect(getComputedStyle(field).position, 'a containing block for an absolutely positioned crack layer').toBe('relative');
      expect(getComputedStyle(field).zIndex, 'no stacking context: a combat-ready card must still rise over the focus layer from inside it').toBe('auto');
      expect(getComputedStyle(field).isolation).toMatch(/^(auto)?$/);
    }
  });
});
