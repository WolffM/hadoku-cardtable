// @vitest-environment jsdom
/**
 * What a card on the board wears (`CardBadges.tsx`): its marks, P/T and loyalty, keyword, choice, state and
 * effect tags, held changes, the seen eye, the other seat's danger marks, a Room's doors, a doomed card and a
 * copy's mark. Every number is read off the committed fixture, as in `Board.test.ts`.
 */

import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { stubBox } from '@hadoku/game-ui/fake-layout.testing.ts';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

import { cardStateKey, DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';

import { follows, readSheet, readWith, styled, withoutComments } from '@hadoku/game-ui/css-source.testing.ts';

import { setMotionChoices } from '@hadoku/ui-shell/motion';
import { HIT_MS, loopPhase, UNLOCK_BEAT_MS } from './motion.ts';
import { forgetCardWidths } from './card-size.ts';
import { toBoardView } from './adapter.ts';
import type { BoardCard, BoardCardChoice, BoardCardState, BoardCardWaiting, BoardView } from './board-view.ts';
import { keywordGlyph } from './card-words.ts';
import { Board } from './Board.tsx';
import { CardOnBoard } from './CardOnBoard.tsx';
import { HoldsContext, type BoardHolds } from './CardBadges.tsx';
import { heldValues } from './live/damage-hold.ts';
import type { PT } from './live/pt-impact.ts';
import type { BoardInteraction } from './interaction.ts';
import { boardFromFixture, loadPackets } from './fixtures.ts';
import { foldPackets } from './fold.ts';
import type { WireObject } from './wire.ts';
import { tipAt } from './tip/index.ts';
import { BOARD_CSS, CANVAS_CSS, CARD_CSS, MANA_CSS, TILE_CSS, fixture, renderBoard, spyInteraction, turnOf, useBoardTest } from './board.testing.ts';

useBoardTest();

/* ── our words, not their marks ────────────────────────────────────────── */

describe('marks', () => {
  /**
   * §A.7 drew `{T}` as the tap symbol inside the stack's own full-text line
   * (D20). **Superseded by T8 (wave 36), third ask**: the operator said the
   * stack shows what is happening, not all the text, so `item.description` —
   * Forge's own prose, `{T}` and all — is no longer drawn on the board at
   * all; wave 46 X3 went further and deleted the drawn line itself, moving
   * the same structured facts (who, what, at what) into `stackItemLabel`'s
   * `aria-label`, never drawn from the description string either way.
   * `ManaPip`/`RulesText` in this
   * file went with it (`Board.tsx` no longer imports either). The tap symbol
   * still ships from the Mana pack and `CardTile` still draws it in a card's
   * own printed rules text — unchanged, and proven by the inspector's own
   * suite (`inspect/index.test.ts`), which is what a hover now shows instead
   * of this board drawing a second copy of it.
   */
  it('draws costs as our own pips, and every card resolved', () => {
    const { view, zone } = renderBoard();
    expect(view.missingCardIds).toEqual([]);
    const boar = [...zone(1, 'battlefield').querySelectorAll('[data-testid="card"]')].find(
      (c) => c.querySelector('.card__name')?.textContent === 'Vulshok War Boar',
    )!;
    expect([...boar.querySelectorAll('.pip')].map((p) => (p as HTMLElement).dataset.token)).toEqual(['2', 'R', 'R']);
    expect(boar.querySelector('.card__stat')?.textContent).toBe('5/5');
  });
});

/* ── P/T tells the truth ──────────────────────────────────────────────── */

/**
 * §A.3 (#12, #18). The operator's spec: *a 1/2 with +2/+2 that has taken 3 shows
 * 3 (blue) / 1 (red)*.
 *
 * And settled at dispatch: **colour may not be the only signal**. So each
 * assertion here checks the state attribute (which carries the ink), the marker
 * glyph, and the accessible name — a reader with no colour at all gets the same
 * answer.
 */
describe('power and toughness on the board (#12, #18)', () => {
  /** The badge on one card: the two numbers, their states, and what it says. */
  function badge(container: HTMLElement, id: number) {
    const el = container.querySelector<HTMLElement>(`[data-card-id="${id}"] > .board-card__pt`);
    if (el === null) return null;
    const parts = [...el.querySelectorAll<HTMLElement>('.board-card__pt-n')];
    return {
      text: el.textContent,
      label: el.getAttribute('aria-label'),
      tip: el.dataset.tip,
      of: parts.map((p) => p.dataset.ptOf),
      states: parts.map((p) => p.dataset.ptState),
    };
  }

  /** The fixture's Fire Urchin (21), with a printed base, a buff and damage. */
  function urchin(power: number, toughness: number, damage: number, printed: { power: number; toughness: number } | null) {
    const base = boardFromFixture(fixture);
    return {
      ...base,
      players: base.players.map((p) =>
        !p.isViewer
          ? p
          : {
              ...p,
              battlefield: p.battlefield.map((c) =>
                c.id !== 21
                  ? c
                  : { ...c, damage, printed, card: { ...c.card, power: String(power), toughness: String(toughness) } },
              ),
            },
      ),
    } as BoardView;
  }

  it('draws the operator’s case: a 1/2 with +2/+2 that has taken 3 reads 3 / 1', () => {
    const { container } = renderBoard(urchin(3, 4, 3, { power: 1, toughness: 2 }));
    expect(badge(container, 21)).toEqual({
      text: '3/1',
      label: 'power 3, up from 1, toughness 4, 3 damage marked',
      tip: 'Power 3, up from 1, toughness 4, 3 damage marked',
      of: ['power', 'toughness'],
      states: ['buffed', 'damaged'],
    });
  });

  it('draws a held creature with the held numbers, not Forge’s, until the hold is released', () => {
    const entry = urchin(3, 4, 0, { power: 1, toughness: 2 }).players.find((p) => p.isViewer)!.battlefield.find((c) => c.id === 21)!;
    const holds: BoardHolds = { damage: heldValues<number>(), pt: heldValues<PT>() };
    holds.pt.hold(21, { power: 1, toughness: 2 });
    const { container } = render(
      createElement(HoldsContext.Provider, { value: holds }, createElement('ul', null, createElement(CardOnBoard, { entry, interaction: undefined, slot: 'front' }))),
    );
    expect(badge(container, 21)?.text, 'the numbers from before the hit still in the air').toBe('1/2');
    act(() => holds.pt.release(21));
    expect(badge(container, 21)?.text, 'Forge’s numbers, once the hit lands').toBe('3/4');
  });

  /**
   * The operator, 2026-10-27: hovering a plain Wurmcoil Engine's badge popped
   * up "Power 15, toughness 15" — a tip that read back the two numbers
   * already sitting right there. A plain/plain badge now carries no tip at
   * all; `aria-label` still says it, for the one reader that never sees the
   * numbers drawn.
   */
  it('draws a plain creature plain — no ink, no marker, no claim, and no tooltip', () => {
    const { container } = renderBoard(urchin(1, 2, 0, { power: 1, toughness: 2 }));
    expect(badge(container, 21)).toEqual({
      text: '1/2',
      label: 'power 1, toughness 2',
      tip: undefined,
      of: ['power', 'toughness'],
      states: [undefined, undefined],
    });
  });

  it('draws a creature whose printed base we do not know as plain, never as buffed', () => {
    // This is the fixture as captured: Forge precon decks, no card of which our
    // card data has ever heard. The numbers are still right; the STATE is not
    // guessed at.
    const { container, view } = renderBoard();
    expect(view.players.find((p) => p.isViewer)!.battlefield.find((c) => c.id === 21)!.printed, 'no printed base').toBeNull();
    expect(badge(container, 21)).toEqual({
      text: '1/3',
      label: 'power 1, toughness 3',
      tip: undefined,
      of: ['power', 'toughness'],
      states: [undefined, undefined],
    });
    // A 5/5 with a big base and no knowledge of it is plain too, not blue.
    expect(badge(container, 99)!.states).toEqual([undefined, undefined]);
  });

  it('marks a shrunk creature hurt, and a damaged one damaged without a base at all', () => {
    const shrunk = renderBoard(urchin(0, 1, 0, { power: 1, toughness: 2 }));
    expect(badge(shrunk.container, 21)!.states).toEqual(['hurt', 'hurt']);
    expect(badge(shrunk.container, 21)!.text).toBe('0/1');
    expect(badge(shrunk.container, 21)!.label).toBe('power 0, down, toughness 1, down');
    cleanup();
    const hurt = renderBoard(urchin(1, 3, 2, null));
    expect(badge(hurt.container, 21), 'damage alone is enough: it needs no printed base').toEqual({
      text: '1/1',
      label: 'power 1, toughness 3, 2 damage marked',
      tip: 'Power 1, toughness 3, 2 damage marked',
      of: ['power', 'toughness'],
      states: [undefined, 'damaged'],
    });
  });

  it('draws the operator’s Tarmogoyf: a 4/5 dealt 3 reads 4/2, the 2 red and unmarked (printed */1+* is no base)', () => {
    const { container } = renderBoard(urchin(4, 5, 3, null));
    expect(badge(container, 21)).toEqual({
      text: '4/2',
      label: 'power 4, toughness 5, 3 damage marked',
      tip: 'Power 4, toughness 5, 3 damage marked',
      of: ['power', 'toughness'],
      states: [undefined, 'damaged'],
    });
  });

  it('never double-marks damage on a creature also shrunk below its printed base: damaged wins, unmarked', () => {
    // A printed 1/3 at -0/-1 (1/2) with 1 damage: what is left is 1, drawn once, as damage.
    const { container } = renderBoard(urchin(1, 2, 1, { power: 1, toughness: 3 }));
    expect(badge(container, 21)).toMatchObject({ text: '1/1', states: [undefined, 'damaged'] });
  });

  it('says the damage in the badge instead of a second time in a chip', () => {
    const { container } = renderBoard(urchin(1, 3, 2, null));
    const card = container.querySelector<HTMLElement>('[data-card-id="21"]')!;
    expect([...card.querySelectorAll(':scope > .board-card__chips > .board-card__chip')].map((c) => c.textContent)).not.toContain(
      '2 damage',
    );
    expect(badge(container, 21)!.label).toContain('2 damage marked');
  });

  it('draws no badge on a land, in a hand, in a graveyard or on the stack', () => {
    const { container, zone } = renderBoard(urchin(3, 4, 3, { power: 1, toughness: 2 }));
    expect(badge(container, 8), 'a land has no P/T').toBeNull();
    expect(zone(0, 'hand').querySelectorAll('.board-card__pt'), 'a hand is not a battlefield').toHaveLength(0);
    expect(zone(0, 'graveyard').querySelectorAll('.board-card__pt')).toHaveLength(0);
    expect(container.querySelectorAll('.stack__item .board-card__pt')).toHaveLength(0);
    // Exactly the creatures on the two battlefields, and nothing else.
    expect(container.querySelectorAll('.board-card__pt')).toHaveLength(3);
  });

  it('draws a state as its number alone — no marker glyph — with the words in its name and damage on the badge', () => {
    const { container } = renderBoard(urchin(3, 4, 3, { power: 1, toughness: 2 }));
    for (const n of container.querySelectorAll<HTMLElement>('[data-card-id="21"] > .board-card__pt .board-card__pt-n')) {
      const state = n.dataset.ptState;
      if (state === undefined) continue;
      if (state === 'damaged') {
        expect(n.closest<HTMLElement>('.board-card__pt')!.dataset.damage, 'damaged: the whole badge wears the damage rule').toBe('3');
        continue;
      }
      expect(n.querySelector('[aria-hidden="true"]'), `${state}: no marker glyph`).toBeNull();
      expect(n.textContent, `${state}: the number alone`).toMatch(/^\d+$/);
    }
    expect(container.querySelector('[data-card-id="21"] > .board-card__pt')!.getAttribute('aria-label')).toContain('up from 1');
  });

  it('sets every state in a heavier weight than a plain number, so the states differ without a colour too', () => {
    const css = styled(CANVAS_CSS);
    const numbers = (view: BoardView) => [...renderBoard(view).container.querySelectorAll<HTMLElement>('[data-card-id="21"] .board-card__pt-n')];
    const plain = numbers(urchin(1, 2, 0, { power: 1, toughness: 2 }))[0]!;
    const stated = [...numbers(urchin(3, 4, 3, { power: 1, toughness: 2 })), ...numbers(urchin(0, 1, 0, { power: 1, toughness: 2 }))];
    expect(new Set(stated.map((n) => n.dataset.ptState))).toEqual(new Set(['buffed', 'damaged', 'hurt']));
    for (const n of stated) expect(css(n, 'font-weight'), n.dataset.ptState).not.toBe(css(plain, 'font-weight'));
  });

  // The operator, 2026-11-01, trailer cut 4: Blasphemous Act's creatures read `2/-12` before any fireball landed.
  it("a creature's damage is drawn as the bolt that deals it lands, not when Forge marks it", async () => {
    vi.useFakeTimers();
    const spell = boardFromFixture(fixture).stack.find((item) => !item.isAbility)!;
    const before = { ...urchin(1, 2, 0, { power: 1, toughness: 2 }), stack: [spell] } as BoardView;
    const after = { ...urchin(1, 2, 1, { power: 1, toughness: 2 }), stack: [], hits: [{ seq: 1, cardId: 21, sourceId: spell.sourceCardId ?? 0, amount: 1 }] } as BoardView;
    const { container, rerender } = renderBoard(before);
    expect(badge(container, 21)?.text).toBe('1/2');
    rerender(createElement(Board, { view: after, boardLayout: 'type-separated' }));
    expect(badge(container, 21)?.text, 'the bolt is in the air: the badge reads as before').toBe('1/2');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HIT_MS);
    });
    expect(badge(container, 21)?.text, 'it landed').toBe('1/1');
  });

  // The operator, 2026-11-01: "make sure the P/T update on the pill looks smooth".
  it('a pump lands as a new number that rolls in from its first frame with the old digit rolling out on the same strip', async () => {
    const css = styled(CANVAS_CSS);
    const spell = boardFromFixture(fixture).stack.find((item) => !item.isAbility)!;
    const before = { ...urchin(1, 2, 0, { power: 1, toughness: 2 }), stack: [spell] } as BoardView;
    const after = { ...urchin(4, 5, 0, { power: 1, toughness: 2 }), stack: [] } as BoardView;
    const { container, rerender } = renderBoard(before);
    const was = container.querySelector<HTMLElement>('[data-card-id="21"] > .board-card__pt [data-pt-of="power"]')!;
    await act(async () => {
      rerender(createElement(Board, { view: after, boardLayout: 'type-separated' }));
    });
    const pill = container.querySelector<HTMLElement>('[data-card-id="21"] > .board-card__pt')!;
    const power = pill.querySelector<HTMLElement>('[data-pt-of="power"]')!;
    expect(pill.textContent).toBe('4/5');
    expect(pill.dataset.ptImpact).toBe('up');
    expect(pill.dataset.ptMoved).toBe('power toughness');
    expect(power, 'the new number is a new element, so its roll starts with it').not.toBe(was);
    expect(was.isConnected, 'the old element is gone').toBe(false);
    expect(power.dataset.ptWas, 'the old digit rides on the new number, to roll out as it rolls in').toBe('1');
    expect(pill.querySelector<HTMLElement>('[data-pt-of="toughness"]')!.dataset.ptWas).toBe('2');
    expect(css(power, 'animation'), 'the roll rule matches the new number').toMatch(/pt-roll-up/);
    expect(css(pill, 'font-variant-numeric'), 'digits keep their width').toBe('tabular-nums');
  });

  it('is out of flow and takes no click: it may not move a card or eat a selection', () => {
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard(urchin(3, 4, 3, { power: 1, toughness: 2 }));
    const pt = container.querySelector('[data-card-id="21"] > .board-card__pt')!;
    expect(css(pt, 'position')).toBe('absolute');
    expect(css(pt, 'pointer-events')).toBe('none');
  });
});

/*
 * A planeswalker's loyalty reuses `PowerToughness`'s own badge wholesale
 * (`.board-card__pt`/`.board-card__pt-n`, no new class). `adapter.ts` already
 * keeps `card.loyalty` CURRENT (a loyalty counter once the battlefield has
 * one); this is the draw, not the computation.
 */
describe('a planeswalker’s loyalty on the board (W15)', () => {
  /** The fixture's Fire Urchin (21), reshaped into a planeswalker at the given loyalty. */
  function planeswalker(loyalty: number): BoardView {
    const base = boardFromFixture(fixture);
    return {
      ...base,
      players: base.players.map((p) =>
        !p.isViewer
          ? p
          : {
              ...p,
              battlefield: p.battlefield.map((c) =>
                c.id !== 21
                  ? c
                  : {
                      ...c,
                      card: {
                        ...c.card,
                        power: undefined,
                        toughness: undefined,
                        loyalty: String(loyalty),
                        typeLine: 'Legendary Planeswalker — Gideon',
                      },
                    },
              ),
            },
      ),
    } as BoardView;
  }

  it('shows the current loyalty in the SAME badge a creature’s P/T draws in', () => {
    const { container } = renderBoard(planeswalker(5));
    const badges = container.querySelectorAll('[data-card-id="21"] > .board-card__pt');
    expect(badges, 'one badge, not a P/T badge AND a loyalty one').toHaveLength(1);
    const el = badges[0]!;
    expect(el.textContent).toBe('5');
    expect(el.getAttribute('aria-label')).toBe('loyalty 5');
    expect(el.querySelector<HTMLElement>('.board-card__pt-n')!.dataset.ptOf).toBe('loyalty');
  });

  it('updates on the board when the loyalty does — activating an ability, in the fixture’s own scenario proof, moves this number', () => {
    const five = renderBoard(planeswalker(5));
    expect(five.container.querySelector('[data-card-id="21"] > .board-card__pt')!.textContent).toBe('5');
    cleanup();
    const seven = renderBoard(planeswalker(7));
    expect(seven.container.querySelector('[data-card-id="21"] > .board-card__pt')!.textContent, 'the number on the board changed with it').toBe('7');
  });

  it('draws an ordinary P/T badge, not a loyalty one, for a creature whose card carries no loyalty at all', () => {
    // The fixture's other creatures are untouched: card 99's own badge is still power/toughness.
    const { container } = renderBoard(planeswalker(5));
    const of = [...container.querySelectorAll<HTMLElement>('[data-card-id="99"] > .board-card__pt .board-card__pt-n')].map(
      (n) => n.dataset.ptOf,
    );
    expect(of).toEqual(['power', 'toughness']);
  });
});

describe('a battle’s defense on the board', () => {
  /** The fixture's Fire Urchin (21), reshaped into a battle at the given defense. */
  function battle(defense: number): BoardView {
    const base = boardFromFixture(fixture);
    return {
      ...base,
      players: base.players.map((p) =>
        !p.isViewer
          ? p
          : {
              ...p,
              battlefield: p.battlefield.map((c) =>
                c.id !== 21 ? c : { ...c, card: { ...c.card, power: undefined, toughness: undefined, defense: String(defense), typeLine: 'Battle — Siege' } },
              ),
            },
      ),
    } as BoardView;
  }

  it('shows the current defense in the same badge a planeswalker’s loyalty draws in', () => {
    const { container } = renderBoard(battle(4));
    const badges = container.querySelectorAll('[data-card-id="21"] > .board-card__pt');
    expect(badges).toHaveLength(1);
    expect(badges[0]!.textContent).toBe('4');
    expect(badges[0]!.getAttribute('aria-label')).toBe('defense 4');
    expect(badges[0]!.querySelector<HTMLElement>('.board-card__pt-n')!.dataset.ptOf).toBe('defense');
  });
});

describe('a planeswalker that is a creature too (Gideon on his own turn)', () => {
  /** The fixture's Fire Urchin (21) as a planeswalker creature: a 4/4 at loyalty 4. */
  function gideon(): BoardView {
    const base = boardFromFixture(fixture);
    return {
      ...base,
      players: base.players.map((p) =>
        !p.isViewer
          ? p
          : {
              ...p,
              battlefield: p.battlefield.map((c) =>
                c.id !== 21
                  ? c
                  : {
                      ...c,
                      printed: null,
                      card: { ...c.card, power: '4', toughness: '4', loyalty: '4', typeLine: 'Legendary Planeswalker Creature — Gideon Human Soldier' },
                    },
              ),
            },
      ),
    } as BoardView;
  }

  it('draws its loyalty AND its power and toughness', () => {
    const { container } = renderBoard(gideon());
    const badges = [...container.querySelectorAll<HTMLElement>('[data-card-id="21"] > .board-card__pt')];
    expect(badges.map((b) => [b.dataset.pt, b.textContent])).toEqual([
      ['loyalty', '4'],
      ['', '4/4'],
    ]);
  });

  it('stacks the loyalty above the P/T badge rather than on it', () => {
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard(gideon());
    const [loyalty, pt] = [...container.querySelectorAll('[data-card-id="21"] > .board-card__pt')];
    expect(css(loyalty!, 'bottom'), 'not at the P/T badge’s height').not.toBe(css(pt!, 'bottom'));
  });
});

describe('keyword tags and the flyer’s float', () => {
  /** The fixture's card 99 (the opponent's) with these keywords, as Forge's current face would carry them. */
  function withKeywords(keywords: string[]): BoardView {
    const base = boardFromFixture(fixture);
    return {
      ...base,
      players: base.players.map((p) => ({ ...p, battlefield: p.battlefield.map((c) => (c.id !== 99 ? c : { ...c, keywords })) })),
    } as BoardView;
  }
  const tagsOf = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>('[data-card-id="99"] > .board-card__tags > [data-keyword]')].map((t) => t.dataset.keyword);

  it('tags each evergreen keyword in Forge’s own word, in a fixed order, and sways a flyer from its own phase', () => {
    const { container } = renderBoard(withKeywords(['Lifelink', 'Flying', 'Affinity:Mountain', 'Hexproof:Card.Black:black']));
    expect(tagsOf(container)).toEqual(['flying', 'lifelink']);
    const li = container.querySelector<HTMLElement>('[data-card-id="99"]')!;
    expect(li.hasAttribute('data-flying')).toBe(true);
    expect(li.style.getPropertyValue('--fly-phase')).toBe(loopPhase(99).toFixed(4));
  });

  it('draws every keyword as its Mana glyph in a chip, the word in its tip and in the rail’s label', () => {
    const words = ['Flying', 'Reach', 'First Strike', 'Double Strike', 'Deathtouch', 'Lifelink', 'Trample', 'Menace', 'Vigilance', 'Defender', 'Hexproof', 'Indestructible'];
    const { container } = renderBoard(withKeywords(words));
    const chips = [...container.querySelectorAll<HTMLElement>('[data-card-id="99"] > .board-card__tags > [data-keyword]')];
    expect(chips.map((c) => c.dataset.keyword)).toEqual(words.map((w) => w.toLowerCase()));
    for (const [i, chip] of chips.entries()) {
      const glyph = chip.querySelector('i.ms')!;
      const name = [...glyph.classList].find((c) => c.startsWith('ms-ability-'))!;
      expect(MANA_CSS, `${words[i]} has a glyph in the font`).toContain(`.${name}::before`);
      expect(chip.textContent, 'no word on the card').toBe('');
      expect(chip.dataset.tip!.startsWith(words[i]!), 'the word is the tip’s').toBe(true);
    }
    const label = container.querySelector('[data-card-id="99"] > .board-card__tags')!.getAttribute('aria-label')!;
    for (const w of words) expect(label).toContain(w);
  });

  it('finds a keyword’s glyph by its name, whatever Forge appends to it', () => {
    expect(keywordGlyph('First Strike')).toBe('first-strike');
    expect(keywordGlyph('Hexproof:Card.Black:black')).toBe('hexproof');
    expect(keywordGlyph('Ward:2'), 'none for a keyword the board does not tag').toBeUndefined();
  });

  describe('the rail folds what the card cannot hold into +N', () => {
    /** A layout: every chip 15px, the rail's right edge `room + 2` px into the card. */
    function laidOut(room: number): void {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe(): void {}
          unobserve(): void {}
          disconnect(): void {}
        },
      );
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('board-card__tags')) return room + 2;
        return this.classList.contains('board-card__tag') ? 15 : 0;
      });
      onTestFinished(() => {
        cleanup();
        forgetCardWidths();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      });
    }
    const rail = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-card-id="99"] > .board-card__tags > li')];

    it('draws every chip when the row fits', () => {
      laidOut(100);
      const { container } = renderBoard(withKeywords(['Flying', 'Lifelink', 'Trample']));
      expect(rail(container).map((c) => c.dataset.keyword ?? c.dataset.more)).toEqual(['flying', 'lifelink', 'trample']);
    });

    it('ends in a +N chip whose tip names the keywords it holds', () => {
      laidOut(40);
      const { container } = renderBoard(withKeywords(['Flying', 'First Strike', 'Lifelink', 'Trample', 'Deathtouch']));
      const chips = rail(container);
      expect(chips.map((c) => c.dataset.keyword ?? `+${c.dataset.more}`)).toEqual(['flying', '+4']);
      const more = chips[1]!;
      expect(more.textContent).toBe('+4');
      expect(more.dataset.tip).toBe('First Strike, Deathtouch, Lifelink, Trample');
      expect(container.querySelector('[data-card-id="99"] > .board-card__tags')!.getAttribute('aria-label'), 'the label still says each').toContain('Trample');
    });
  });

  it('draws no tag and no sway when the keyword goes', () => {
    const { container } = renderBoard(withKeywords([]));
    expect(tagsOf(container)).toEqual([]);
    const li = container.querySelector<HTMLElement>('[data-card-id="99"]')!;
    expect(li.hasAttribute('data-flying')).toBe(false);
    expect(li.style.getPropertyValue('--fly-phase')).toBe('');
  });

  it('the sway and its shadow stand still for reduced motion', () => {
    // jsdom evaluates no media query, so this one reads the rule.
    expect(withoutComments(CARD_CSS)).toMatch(/prefers-reduced-motion: reduce\) \{[^@]*\[data-flying\][^}]*\{\s*animation: none;/);
  });

  const protectionOf = (container: HTMLElement) => {
    const li = container.querySelector<HTMLElement>('[data-card-id="99"]')!;
    return { kind: li.dataset.protection, overlays: li.querySelectorAll('.board-card__face > .board-card__protection').length };
  };

  it.each([
    [['Ward:1'], 'ward'],
    [['Ward:PayLife<3>'], 'ward'],
    [['Hexproof'], 'hexproof'],
    [['Hexproof:Card.Black:black'], 'hexproof'],
    [['Shroud'], 'shroud'],
    // One effect a card: the widest protection it has.
    [['Ward:2', 'Hexproof'], 'hexproof'],
    [['Hexproof', 'Shroud'], 'shroud'],
  ])('wears one protection effect for %j, by Forge’s current keywords', (keywords, kind) => {
    const { container } = renderBoard(withKeywords(keywords));
    expect(protectionOf(container)).toEqual({ kind, overlays: 1 });
  });

  it('wears none when the keyword goes', () => {
    const { container } = renderBoard(withKeywords(['Flying']));
    expect(protectionOf(container)).toEqual({ kind: undefined, overlays: 0 });
  });

  it('the protection effects stand still for reduced motion', () => {
    expect(withoutComments(CARD_CSS)).toMatch(/prefers-reduced-motion: reduce\) \{[^@]*\.board-card__protection[^}]*\{\s*animation: none;/);
  });
});

describe('combat-ready: the creatures that can attack or block right now', () => {
  it('marks exactly the battlefield cards in `combatReady`', () => {
    const view = boardFromFixture(fixture);
    const me = view.players.find((p) => p.isViewer)!;
    const ready = me.battlefield[0]!.id;
    const { interaction } = spyInteraction([]);
    const { container } = renderBoard(view, { ...interaction, combatReady: new Set([ready, me.hand![0]!.id]) });
    expect([...container.querySelectorAll<HTMLElement>('[data-combat-ready]')].map((el) => Number(el.dataset.cardId))).toEqual([ready]);
  });

  it('grows from the bottom edge, so the extra size never runs down out of the battlefield', () => {
    const css = styled(CANVAS_CSS);
    const view = boardFromFixture(fixture);
    const ready = view.players.find((p) => p.isViewer)!.battlefield[0]!.id;
    const { container } = renderBoard(view, { ...spyInteraction([]).interaction, combatReady: new Set([ready]) });
    expect(css(container.querySelector(`[data-card-id="${ready}"] > .board-card__face`)!, 'transform-origin')).toMatch(/(100%|bottom)$/);
  });
});

/* ── haste is not summoning sickness ──────────────────────────────────── */

describe('a hasty creature does not claim to be summoning sick (#17)', () => {
  /** The state marks one card wears, by name. */
  const marksOf = (container: HTMLElement, id: number) =>
    [...container.querySelectorAll<HTMLElement>(`[data-card-id="${id}"] > .board-card__marks > .board-card__mark`)].map(
      (m) => m.dataset.mark,
    );

  it('draws the mark from summoningSick, not from Forge’s raw Sickness', () => {
    const base = boardFromFixture(fixture);
    const view: BoardView = {
      ...base,
      players: base.players.map((p) =>
        !p.isViewer
          ? p
          : {
              ...p,
              battlefield: p.battlefield.map((c) =>
                c.id !== 21 ? c : { ...c, summoningSick: false, keywords: ['Haste'] },
              ),
            },
      ),
    };
    const { container } = renderBoard(view);
    expect(marksOf(container, 21), 'it arrived this turn and it can still act').not.toContain('sick');
    cleanup();
    const sick = renderBoard({
      ...base,
      players: base.players.map((p) =>
        !p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id !== 21 ? c : { ...c, summoningSick: true })) },
      ),
    });
    expect(marksOf(sick.container, 21), 'and a creature that cannot act still says so').toContain('sick');
  });
});

/* ── §A.15 — a card's state is DRAWN, not written ─────────────────────── */

/**
 * Wave 28's headline. The operator, 2026-09-28: *"+1/+1 looks really ugly, we
 * need a better way to show that. actually all the text you have written
 * on the card looks ugly, we need to find a way to handle all of that with
 * effects."*
 *
 * One case per visual claim, each failing on its own when the treatment it names
 * is reverted. The committed fixture's board carries NONE of these states — no
 * card in the captured game is sick, attacking, blocking, damaged, a token or
 * carrying a counter — so every case here builds the state it is about onto the
 * viewer's own battlefield and leaves the rest of the board alone.
 */
describe('§A.15 — a card’s state is drawn', () => {
  const base = boardFromFixture(fixture);
  /** The viewer's first creature, given some state. Everything else is the fixture's. */
  const withState = (state: Partial<BoardCard>, cardId = 21): BoardView => ({
    ...base,
    players: base.players.map((p) =>
      !p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id === cardId ? { ...c, ...state } : c)) },
    ),
  });
  const card = (container: HTMLElement, id = 21) => container.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!;

  it('no card on the board writes its state in words any more', () => {
    const { container } = renderBoard(
      withState({ tapped: true, summoningSick: true, attacking: true, blocking: true, token: true, damage: 2, counters: [{ name: '+1/+1', count: 3 }] }),
    );
    const text = container.querySelector<HTMLElement>('[data-zone="battlefield"]')!.textContent ?? '';
    for (const word of ['tapped', 'summoning sick', 'attacking', 'blocking', 'token', '3 +1/+1', '2 damage']) {
      expect(text, `the board still writes "${word}"`).not.toContain(word);
    }
    // And there is no chip list left anywhere to write one into.
    expect(container.querySelectorAll('.board-card__chips, .board-card__chip')).toHaveLength(0);
  });

  it('an ATTACKING creature draws turned, exactly as a tapped one does (item 6)', () => {
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard(withState({ attacking: true, tapped: false }));
    expect(card(container).getAttribute('data-attacking')).toBe('true');
    expect(card(container).hasAttribute('data-tapped'), 'and Forge’s own tapped is untouched').toBe(false);
    expect(turnOf(css, card(container)), 'turned').toContain('90deg');
  });

  it('a creature with vigilance attacks upright: it is attacking, and the rule that turns an attacker leaves it out', () => {
    const { container } = renderBoard(withState({ attacking: true, tapped: false, keywords: ['Flying', 'Vigilance', 'Haste'] }));
    expect(card(container).getAttribute('data-attacking'), 'still attacking, for everything that reads it').toBe('true');
    expect(card(container).getAttribute('data-vigilant')).toBe('true');
    expect(renderBoard(withState({ attacking: true, tapped: false, keywords: ['Flying'] })).container.querySelector('[data-vigilant]')).toBeNull();
    // Upright while attacking; a TAPPED vigilant creature still turns.
    const css = styled(CANVAS_CSS);
    expect(turnOf(css, card(container)), 'a vigilant attacker stands').not.toContain('90deg');
    const tapped = renderBoard(withState({ attacking: true, tapped: true, keywords: ['Vigilance'] })).container;
    expect(turnOf(css, card(tapped)), 'a tapped one turns, vigilance or not').toContain('90deg');
  });

  /*
   * The operator asked twice for tapping to turn the card instead of snapping it. The layout changes at once and the
   * drawn card eases (`./turn.ts`, on the compositor), so at every angle it has to fit the place the row already gave
   * it: as wide as its face, no taller than a portrait card. A turn without its scale is 1.2× as wide at 45°, the
   * overflow that took the first attempt off main. jsdom runs no animation, so each turn's keyframes are read.
   */
  type Started = { el: Element; pseudo: string | undefined; frames: Keyframe[]; options: KeyframeAnimationOptions };
  /** Every turn `installTurns` starts while `run` changes the board: jsdom has no `animate` nor timeline, so they are stubbed, and the face is 100px wide. */
  async function turnsDuring(run: () => unknown): Promise<Started[]> {
    const started: Started[] = [];
    const animate = vi.fn(function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      started.push({ el: this, pseudo: options.pseudoElement ?? undefined, frames, options });
      return { cancel: () => undefined, finished: new Promise(() => undefined), effect: null } as unknown as Animation;
    });
    Object.defineProperty(Element.prototype, 'animate', { value: animate, configurable: true, writable: true });
    Object.defineProperty(document, 'timeline', { configurable: true, value: { currentTime: 0 } });
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
    onTestFinished(() => {
      delete (Element.prototype as Partial<Element>).animate;
      Reflect.deleteProperty(document, 'timeline');
      width.mockRestore();
    });
    run();
    // A mutation's callback runs as a microtask, as it does before a frame is drawn.
    await Promise.resolve();
    return started;
  }
  /** Each keyframe's angle and its scales multiplied, off its `rotate()` and `scale()`s. */
  const angleOf = (transform: string): number => Number(/rotate\(([-\d.e]+)deg\)/.exec(transform)?.[1]);
  const scaleOf = (transform: string): number => [...transform.matchAll(/scale\(([-\d.e]+)\)/g)].reduce((at, m) => at * Number(m[1]), 1);
  const shiftOf = (transform: string): number => Number(/translateY\((-?[\d.e]+)px\)/.exec(transform)?.[1] ?? 0);
  const transformsOf = (turn: Started | undefined): string[] => (turn?.frames ?? []).map((f) => String(f.transform));

  it('turns through every angle inside its own place, and the badges ride the drawn edges', async () => {
    const sheet = withoutComments(CARD_CSS);
    expect(sheet, 'no angle is animated in the style any more: the turn is the compositor\'s').not.toMatch(/--card-turn/);
    const css = styled(CANVAS_CSS);
    const r = 488 / 680;
    for (const tapped of [true, false]) {
      const { container, rerender } = renderBoard(withState({ tapped: !tapped, summoningSick: true }));
      const turns = await turnsDuring(() => rerender(createElement(Board, { view: withState({ tapped, summoningSick: true }), boardLayout: 'type-separated' })));
      const li = card(container);
      const face = li.querySelector(':scope > .board-card__face')!;
      const art = face.querySelector(':scope > .card')!;
      const marks = li.querySelector(':scope > .board-card__marks')!;
      const where = tapped ? 'tapping' : 'untapping';
      // Only the art turns: a flyer's loop is the art's own `translate`, drawn in the face's frame, so a turned face swings it.
      expect(turns.some((t) => t.el === face && t.pseudo === undefined), `${where}: the face never turns`).toBe(false);
      expect(css(face, 'transform'), `${where}: nor at rest`).toMatch(/^(none)?$/);
      const turn = turns.find((t) => t.el === art);
      expect(turn?.options, `${where}: eased at the house's pace`).toMatchObject({ duration: 220, easing: 'cubic-bezier(0.3, 0.7, 0.3, 1)' });
      const frames = transformsOf(turn);
      expect([angleOf(frames[0]!), angleOf(frames.at(-1)!)], `${where}: from one rest to the other`).toEqual(tapped ? [0, 90] : [90, 0]);
      const shifts = transformsOf(turns.find((t) => t.el === marks)).map(shiftOf);
      expect(shifts, `${where}: the marks ride every frame`).toHaveLength(frames.length);
      frames.forEach((transform, i) => {
        const deg = angleOf(transform);
        const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
        // The drawn card, in face widths: turned, the art is laid out r wide and 1 tall; upright, 1 wide and 1/r tall.
        const scale = scaleOf(transform) * (tapped ? r : 1);
        const [wide, tall] = [scale * (c + s / r), scale * (s + c / r)];
        expect(wide, `${where} at ${deg}°: as wide as the face`).toBeCloseTo(1, 4);
        expect(tall, `${where} at ${deg}°: no taller than a portrait card`).toBeLessThanOrEqual(1 / r + 1e-4);
        expect(shifts[i]! / 100, `${where} at ${deg}°: the marks on the drawn top edge`).toBeCloseTo(((tapped ? r : 1 / r) - tall) / 2, 4);
      });
      // Its last frame is where the style rests it, so nothing jumps as the turn lets go.
      expect(css(art, 'transform'), `${where}: the rest`).toMatch(tapped ? /^translate\(-50%, -50%\) rotate\(90deg\)$/ : /^(none)?$/);
      expect(scaleOf(frames.at(-1)!), `${where}: the last frame drawn at the rest's own size`).toBeCloseTo(1, 6);
      cleanup();
    }
    // Card motion off: the snap, as a card mounted turned or upright rests.
    setMotionChoices({ cardMotion: false });
    onTestFinished(() => setMotionChoices({}));
    const { rerender } = renderBoard(withState({ tapped: false }));
    expect(await turnsDuring(() => rerender(createElement(Board, { view: withState({ tapped: true }), boardLayout: 'type-separated' }))), 'card motion off').toEqual([]);
    expect(await turnsDuring(() => renderBoard(withState({ tapped: true }))), 'mounted turned').toEqual([]);
  });

  /*
   * The operator, 2026-12-10: *"Turn the overlays with the art."* What is drawn on the art is laid in the art's box and takes
   * the art's turn, at every angle and in either box; the face itself still never turns (above).
   */
  it('what is drawn on the art turns with it in its box: the protection layer and the attacking flyer’s ring', async () => {
    const sheet = withoutComments(CARD_CSS);
    expect(sheet, 'one rule for every overlay on the art').toContain(
      ['.board-card > .board-card__face > .board-card__protection,', '.board-card > .board-card__face::before,', '.board-card[data-shimmer] > .board-card__face::after {'].join('\n'),
    );
    const css = styled(CANVAS_CSS);
    const before = (el: Element, property: string): string => getComputedStyle(el, '::before').getPropertyValue(property).trim();
    const percent = (value: string): number => Number(/(-?[\d.e+-]+)%/.exec(value)?.[1] ?? 0) / 100;
    const r = 488 / 680;
    const state = (tapped: boolean) => withState({ tapped, attacking: tapped, keywords: ['Flying', 'Ward:1'] });
    for (const tapped of [true, false]) {
      const { container, rerender } = renderBoard(state(!tapped));
      const turns = await turnsDuring(() => rerender(createElement(Board, { view: state(tapped), boardLayout: 'type-separated' })));
      const li = card(container);
      expect(li.hasAttribute('data-flying') && li.dataset.protection === 'ward', 'a warded flyer').toBe(true);
      const face = li.querySelector(':scope > .board-card__face')!;
      const art = face.querySelector(':scope > .card')!;
      const layer = face.querySelector(':scope > .board-card__protection')!;
      const where = tapped ? 'tapping' : 'untapping';
      // The art's turn, less the step that centres a turned art in its landscape box: an overlay's box is centred already.
      const turn = transformsOf(turns.find((t) => t.el === art)).map((t) => t.replace(/^translate\(-50%, -50%\)\s*/, ''));
      expect(turn.length, `${where}: the art turns`).toBeGreaterThan(2);
      expect(transformsOf(turns.find((t) => t.el === layer)), `${where}: the layer takes the art's turn`).toEqual(turn);
      expect(transformsOf(turns.find((t) => t.el === face && t.pseudo === '::before')), `${where}: the ring takes the art's turn`).toEqual(turn);
      // At rest, laid in the art's own box: as tall and as wide as it, in either box.
      expect(css(layer, 'transform'), `${where}: the layer rests turned with the art`).toMatch(tapped ? /^rotate\(90deg\)$/ : /^(none)?$/);
      expect(percent(css(layer, 'top')), `${where}: the layer is as tall as the art`).toBeCloseTo(tapped ? (1 - 1 / r) / 2 : 0, 4);
      expect(percent(css(layer, 'left')), `${where}: and as wide`).toBeCloseTo(tapped ? (1 - r) / 2 : 0, 4);
      if (tapped) {
        expect(readWith(before, face, 'transform', {}), `${where}: the ring rests turned with the art`).toBe('rotate(90deg)');
        expect(readWith(before, face, 'top', {}), `${where}: the ring stands 4px off the art`).toMatch(/- 4px\)$/);
      }
      cleanup();
    }
  });

  /**
   * The operator: *"after declaring attackers there is no visible change
   * (Lightning Angel has vigilance, so nothing turns); mark committed
   * attackers, e.g. a red border."* The turn rule above leaves a vigilant
   * attacker exactly as it was on purpose — this is the SECOND, independent
   * mark the vigilant case still needs: an outline in the danger token, on
   * `[data-attacking]` alone, with no `:not([data-vigilant])` anywhere on it.
   */
  it('a committed attacker gets a danger-token outline whether or not it is vigilant', () => {
    const vigilant = renderBoard(withState({ attacking: true, tapped: false, keywords: ['Vigilance'] })).container;
    const ordinary = renderBoard(withState({ attacking: true, tapped: false })).container;
    expect(card(vigilant).getAttribute('data-attacking')).toBe('true');
    expect(card(ordinary).getAttribute('data-attacking')).toBe('true');

    const css = styled(CANVAS_CSS);
    const outline = (c: HTMLElement) => css(card(c).querySelector(':scope > .board-card__face')!, 'outline');
    expect(outline(ordinary), 'the attacker mark').not.toMatch(/^(none)?$/);
    expect(outline(vigilant), 'the same mark on a vigilant attacker').toBe(outline(ordinary));
    // Never the accent — that ring already means "Forge is offering this".
    expect(outline(ordinary)).not.toContain('var(--accent)');
  });

  it('a card in a graveyard or exile pile is not raised under the pointer: the cards below it stay readable', () => {
    for (const rule of withoutComments(BOARD_CSS).matchAll(/([^{}]*zone--(?:graveyard|exile)[^{}]*:hover[^{}]*)\{([^{}]*)\}/g)) {
      expect(rule[2], `${rule[1]!.trim()} must not restack the pile`).not.toMatch(/z-index|translate|transform|scale/);
    }
  });

  it('summoning sickness is a drawn corner mark, and nothing is laid over the art', () => {
    const { container } = renderBoard(withState({ summoningSick: true }));
    const mark = card(container).querySelector<HTMLElement>('.board-card__mark[data-mark="sick"]')!;
    expect(mark, 'a mark of its own').not.toBeNull();
    expect(mark.querySelector('svg.board-card__mark-art'), 'drawn, not a glyph a font might not have').not.toBeNull();
    expect(mark.textContent, 'and the word is still said, for anything that cannot see it').toBe('summoning sick');
    // The operator, 2026-10-15: "let's drop the dashed summoning sickness on the art, not needed".
    expect(card(container).hasAttribute('data-sick'), 'no attribute for a layer to hang off').toBe(false);
    expect(withoutComments(CARD_CSS), 'no rule draws over a sick card').not.toMatch(/sick/);
  });

  it('neither a blocker, an attacker nor a token wears a corner mark, and no mark is drawn in the accent', () => {
    // The operator, 2026-11-18: "just remove the extra attacking and blocking chips. we'll just use the arrows for now."
    for (const state of [{ blocking: true }, { attacking: true }, { attacking: true, tapped: false, keywords: ['Vigilance'] }]) {
      expect(renderBoard(withState(state)).container.querySelector('[data-card-id="21"] > .board-card__marks'), JSON.stringify(state)).toBeNull();
      cleanup();
    }
    const { container } = renderBoard(withState({ blocking: true, token: true }));
    // The operator, 2026-10-14: "let's just get rid of the token indicator, its noise."
    expect(card(container).querySelector('.board-card__mark')).toBeNull();
    expect(card(container).hasAttribute('data-token')).toBe(false);
    // The three outlines a card can already wear belong to the two gesture states
    // and nothing here may add a fourth colour to that conversation. `--accent-ink`
    // (R15's own `changed` mark, below) is a different, legitimate token, so only
    // the raw `--accent` itself is checked for.
    const cards = withoutComments(CARD_CSS);
    const anchor = cards.indexOf('.board-card__marks {');
    expect(anchor, 'card-badges.css opens the state layer with .board-card__marks').toBeGreaterThanOrEqual(0);
    const layer = cards.slice(anchor);
    expect(layer, 'the state layer never draws in the accent').not.toMatch(/\.board-card__mark[^}]*--accent(?!-)/);
  });

  /*
   * The operator, 2026-10-15: "in hearthstone the card turns orange when its conditional effect is
   * 'active'. how can we indicate it?" The tile itself glows inward, in the hand and on the table,
   * and the ability word that names the condition is tinted in the tile's rules text.
   */
  it('a card whose condition is on glows inward on its own tile, in hand and on the table, and its ability word is tinted', () => {
    const metalcraft = 'Metalcraft — CARDNAME gets +2/+2 as long as you control three or more artifacts.';
    const lit = withState({ conditionMet: true });
    const view: BoardView = {
      ...lit,
      players: lit.players.map((p) =>
        !p.isViewer
          ? p
          : {
              ...p,
              battlefield: p.battlefield.map((c) => (c.id === 21 ? { ...c, abilityText: metalcraft, card: { ...c.card, oracleText: metalcraft } } : c)),
              hand: p.hand!.map((c, i) => (i === 0 ? { ...c, conditionMet: true as const } : c)),
            },
      ),
    };
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard(view);
    const tile = card(container).querySelector<HTMLElement>(':scope > .board-card__face > .card')!;
    expect(tile.hasAttribute('data-condition-met'), 'the battlefield card’s tile').toBe(true);
    const handId = view.players.find((p) => p.isViewer)!.hand![0]!.id;
    expect(card(container, handId).querySelector('.card')!.hasAttribute('data-condition-met'), 'the held card’s tile').toBe(true);
    expect(tile.querySelector('.card__ability-word')?.textContent, 'the clause’s ability word').toBe('Metalcraft');
    expect(tile.querySelector('.card__rules-line')?.textContent).toBe(metalcraft);
    expect(css(tile, 'isolation'), 'the glow stays inside the tile, under the face’s badges').toBe('isolate');
    // Inward, on a layer of its own: every other card state draws OUTSIDE the tile (the offered
    // ring and the can-act blur are the tile's box-shadow, combat rings the face's outline), so
    // this rule may set neither, and an offered card that is also met shows both.
    const rules = withoutComments(TILE_CSS);
    for (const rule of rules.matchAll(/([^{}]*data-condition-met[^{}]*)\{([^{}]*)\}/g)) {
      if (rule[1]!.includes('::after')) expect(rule[2], 'drawn inward').toMatch(/box-shadow:[^;]*inset/);
      else expect(rule[2], `${rule[1]!.trim()} leaves the tile's own rings alone`).not.toMatch(/(^|[^-])(box-shadow|outline)\s*:/);
    }
    cleanup();
    const plain = renderBoard(withState({})).container;
    expect(plain.querySelectorAll('.card[data-condition-met]'), 'a card whose condition is off glows nowhere').toHaveLength(0);
    expect(plain.querySelectorAll('.card__ability-word'), 'and no word is singled out').toHaveLength(0);
  });

  // The operator, 2026-10-21: "yeah show the anger glow in the gy".
  it('a graveyard card whose condition is on glows on the pile’s top card and in the pile’s view; the card under it does not', () => {
    const viewer = base.players.find((p) => p.isViewer)!;
    const seed = viewer.battlefield[0]!;
    const under = { ...seed, id: 7100 };
    const anger = { ...seed, id: 7101, conditionMet: true as const };
    const view: BoardView = { ...base, players: base.players.map((p) => (p.isViewer ? { ...p, graveyard: [under, anger] } : p)) };
    const { container, zone } = renderBoard(view);
    const pile = zone(viewer.id, 'graveyard');
    const tile = (root: ParentNode, id: number) => root.querySelector<HTMLElement>(`[data-board-card="${id}"] .card`)!;
    expect(tile(pile, anger.id).hasAttribute('data-condition-met'), 'the pile’s top card').toBe(true);
    expect(tile(pile, under.id).hasAttribute('data-condition-met'), 'the card under it').toBe(false);
    fireEvent.click(pile.querySelector(`[data-board-card="${anger.id}"]`)!);
    const opened = container.querySelector<HTMLElement>('[data-testid="pile-view"]')!;
    expect(tile(opened, anger.id).hasAttribute('data-condition-met'), 'its entry in the pile’s view').toBe(true);
    expect(tile(opened, under.id).hasAttribute('data-condition-met'), 'the other entry').toBe(false);
  });

  it('a creature that can’t block wears its own corner mark — a struck shield, said in words — and keeps it when it turns', () => {
    const { container } = renderBoard(withState({ cantBlock: true, summoningSick: true }));
    const marks = [...card(container).querySelectorAll<HTMLElement>(':scope > .board-card__marks > .board-card__mark')];
    expect(marks.map((m) => m.dataset.mark), 'in the fixed order').toEqual(['sick', 'cantBlock']);
    const mark = marks[1]!;
    expect(mark.querySelector('svg.board-card__mark-art path')?.getAttribute('d'), 'drawn, and not the crescent').not.toBe(
      marks[0]!.querySelector('svg.board-card__mark-art path')?.getAttribute('d'),
    );
    expect(mark.textContent, 'the word, for anything that cannot see it').toBe("can't block");
    expect(mark.dataset.tip).toBe("Can't block");
    cleanup();
    // Tapped, the mark is still a child of the card the quarter turn is applied to, so it turns with it.
    const turned = renderBoard(withState({ cantBlock: true, tapped: true })).container;
    expect(card(turned).hasAttribute('data-tapped')).toBe(true);
    expect(card(turned).querySelector(':scope > .board-card__marks > [data-mark="cantBlock"]'), 'on the turned card').not.toBeNull();
    cleanup();
    expect(renderBoard(withState({})).container.querySelector('[data-mark="cantBlock"]'), 'a creature that can block wears none').toBeNull();
  });

  it('an attacker is turned, and its corner marks are not: they stay upright beside the quarter turn', () => {
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard(withState({ attacking: true, tapped: false, summoningSick: true }));
    const marks = [...card(container).querySelectorAll<HTMLElement>(':scope > .board-card__marks > .board-card__mark')];
    expect(marks.map((m) => m.dataset.mark), 'its own sickness, and nothing for the attack').toEqual(['sick']);
    // The quarter turn is on the art inside the face; the marks are the <li>'s own, so they stay upright.
    expect(turnOf(css, card(container)), 'the attacker is turned').toContain('90deg');
    expect(marks[0]!.closest('.board-card__face'), 'and the mark is not inside what turns').toBeNull();
    expect(css(card(container).querySelector(':scope > .board-card__marks')!, 'transform'), 'nor turned itself').toMatch(/^(none)?$/);
  });

  /**
   * R15 (wave 53 T), the operator, Playtest 9: *"cards like 'Magus of the
   * moon' and 'Urborg tomb of yawgmoth' change the types of cards … put one
   * of our overlay pills over the type bar."* Replaces wave 35's corner mark
   * (same fact, a pill now): the pill's own visible text is the CURRENT type
   * line, and its `data-tip` — the board's one tooltip (`tip/index.ts`) —
   * carries the PRINTED one.
   */
  it('a changed permanent (R15) wears a pill over the type bar: current type visible, printed type on hover', () => {
    const { container } = renderBoard(withState({ changedFrom: { name: 'Wasteland', printed: 'Land', current: 'Land — Mountain' } }));
    const pill = card(container).querySelector<HTMLElement>('.board-card__type-pill')!;
    expect(pill, 'the pill is drawn').not.toBeNull();
    expect(pill.textContent, 'the visible text is the CURRENT type line').toBe('Land — Mountain');
    expect(pill.dataset.tip, 'the printed line is in the tooltip').toBe('Printed as Land');
    // No corner mark duplicates the same fact any more (wave 35's was dropped
    // in favour of this pill).
    expect(
      card(container).querySelector('.board-card__mark[data-mark="changed"]'),
      'wave 35’s corner mark is gone, not doubled up with the pill',
    ).toBeNull();
  });

  it('an unchanged permanent (the common case) wears no type pill at all', () => {
    const { container } = renderBoard(withState({ changedFrom: null }));
    expect(card(container).querySelector('.board-card__type-pill')).toBeNull();
  });

  /**
   * R15, the ADAPTER's own half: `toBoardCard` reading Forge's `printedTypes` (`BoardFacts.java`)
   * onto `changedFrom`. The fixture's Izzet Guildgate (id 8, current type line "Land — Gate") stands
   * in for a changed permanent: the printed line is whatever the bridge names for its id.
   */
  it("R15: the adapter sets changedFrom from Forge's printed type when it disagrees with the current one", () => {
    const state = foldPackets(loadPackets(fixture)).state;
    const guildgateId = 8;
    const land = (v: BoardView) => v.players.find((p) => p.isViewer)!.battlefield.find((c) => c.id === guildgateId)!;
    const printed = (sub: string[], token = false) => new Map([[guildgateId, { type: { t: 'cardtype' as const, sup: [], core: ['Land'], sub, all: false, exc: [] }, token }]]);

    const unnamed = toBoardView(state, 27, { viewerPlayerId: fixture.viewerPlayerId });
    expect(land(unnamed).card.typeLine, 'a precondition: this is really the wire’s current type line').toBe('Land — Gate');
    expect(land(unnamed).changedFrom, 'Forge names no printed type: nothing changed').toBeNull();

    const changed = toBoardView(state, 27, { viewerPlayerId: fixture.viewerPlayerId, printedTypes: printed([]) });
    expect(land(changed).changedFrom, 'a printed line that differs sets it, naming the card and carrying both lines').toEqual({
      name: 'Izzet Guildgate',
      printed: 'Land',
      current: 'Land — Gate',
    });

    const same = toBoardView(state, 27, { viewerPlayerId: fixture.viewerPlayerId, printedTypes: printed(['Gate']) });
    expect(land(same).changedFrom, 'a printed line equal to the current one is no change').toBeNull();

    // A token copy of a card: the same types, but a token printed as a card — Vaultborn Tyrant's death copy,
    // a Cackling Counterpart copy. Drawn with the card's own art, so the pill says what the art does not.
    const asToken = new Map(state);
    const view = deltaKey(DELTA_TYPE.card, guildgateId);
    asToken.set(view, { ...asToken.get(view)!, Token: { t: 'bool', v: true } } as WireObject);
    const copy = land(toBoardView(asToken, 27, { viewerPlayerId: fixture.viewerPlayerId, printedTypes: printed(['Gate']) }));
    expect(copy.token).toBe(true);
    expect(copy.changedFrom, 'a token printed as a card is a change, its line led by Token').toEqual({
      name: 'Izzet Guildgate',
      printed: 'Land — Gate',
      current: 'Token Land — Gate',
    });
    const tokenPrinted = land(toBoardView(asToken, 27, { viewerPlayerId: fixture.viewerPlayerId, printedTypes: printed(['Gate'], true) }));
    expect(tokenPrinted.changedFrom, 'a token printed as a token, types unchanged, is no change').toBeNull();

    // Off the battlefield a printed type is never read: Fire Urchin (id 20) is this fixture's graveyard card.
    const grave = new Map([[20, { type: { t: 'cardtype' as const, sup: [], core: ['Creature'], sub: ['Something'], all: false, exc: [] }, token: false }]]);
    const fireUrchin = toBoardView(state, 27, { viewerPlayerId: fixture.viewerPlayerId, printedTypes: grave })
      .players.find((p) => p.isViewer)!
      .graveyard.find((c) => c.id === 20)!;
    expect(fireUrchin.changedFrom, 'a graveyard card is never "changed"').toBeNull();
  });

  /**
   * AF74: Maskwood Nexus gives a creature every creature type, which crosses as the cardtype's `all`
   * flag rather than a list. The type line reads it as Forge does (`(All)`), so it disagrees with the
   * printed line and the pill shows. (A changeling's own every-type is printed: Forge's bridge counts
   * characteristic-defining abilities as printed, so it never names one.)
   */
  it('AF74: a creature given every creature type is changed', () => {
    const gateId = 8;
    const printedTypes = new Map([[gateId, { type: { t: 'cardtype' as const, sup: [], core: ['Creature'], sub: ['Elemental'], all: false, exc: [] }, token: false }]]);
    const state = new Map(foldPackets(loadPackets(fixture)).state);
    const key = cardStateKey(gateId, 0);
    state.set(key, { ...state.get(key)!, Type: { t: 'cardtype', sup: [], core: ['Creature'], sub: ['Elemental'], all: true, exc: [] } } as WireObject);
    const nexus = toBoardView(state, 27, { viewerPlayerId: fixture.viewerPlayerId, printedTypes }).players.find((p) => p.isViewer)!.battlefield.find((c) => c.id === gateId)!;

    expect(nexus.card.typeLine).toBe('Creature — Elemental (All)');
    expect(nexus.changedFrom).toEqual({ name: 'Izzet Guildgate', printed: 'Creature — Elemental', current: 'Creature — Elemental (All)' });
    const { container } = renderBoard(withState({ card: nexus.card, changedFrom: nexus.changedFrom }));
    expect(card(container).querySelector('.board-card__type-pill')?.textContent).toBe('Creature — Elemental (All)');
  });

  it('counters are a badge with a number: +1/+1 is the compact +3, a counter the Mana font draws is its glyph, any other falls back to its name', () => {
    const { container } = renderBoard(
      withState({ counters: [{ name: '+1/+1', count: 3 }, { name: '-1/-1', count: 1 }, { name: 'Shield', count: 1 }, { name: 'Oil', count: 2 }] }),
    );
    const badges = [...card(container).querySelectorAll<HTMLElement>('.board-card__counter')];
    expect(badges.map((b) => b.textContent)).toEqual(['+3', '−1', '1', '2 Oil']);
    expect(badges.map((b) => b.dataset.counter)).toEqual(['plus', 'minus', 'named', 'named']);
    expect(badges[2]!.querySelector('i.ms.ms-counter-shield'), 'Shield is its Mana glyph').not.toBeNull();
    expect(
      card(container).querySelector('.board-card__counters')!.getAttribute('aria-label'),
      'and the whole of it is still said in words',
    ).toBe('Fire Urchin counters: 3 +1/+1, 1 -1/-1, 1 Shield, 2 Oil');
  });

  it('a card with several kinds of counters draws a marker per kind, each with its own count and its own look', () => {
    const kinds = [{ name: '+1/+1', count: 2 }, { name: 'Shield', count: 1 }, { name: 'Stun', count: 3 }, { name: 'Oil', count: 1 }, { name: 'Flying', count: 1 }];
    const { container } = renderBoard(withState({ counters: kinds }));
    const badges = [...card(container).querySelectorAll<HTMLElement>('.board-card__counter')];
    expect(badges.map((b) => b.dataset.kind), 'one marker per kind, in Forge’s order').toEqual(kinds.map((k) => k.name));
    expect(badges.map((b) => Number(b.dataset.count))).toEqual(kinds.map((k) => k.count));
    // What the eye tells apart: the marker's look (its category and glyph) and its words with the count taken out.
    const look = (b: HTMLElement) =>
      [b.dataset.counter, b.querySelector('i.ms')?.className ?? '', (b.textContent ?? '').replace(String(b.dataset.count), '').trim()].join('|');
    expect(new Set(badges.map(look)).size, `no two kinds look alike: ${badges.map(look).join(' ; ')}`).toBe(kinds.length);
  });

  it('hovering a counter names it: its kind and how many', () => {
    const { container } = renderBoard(withState({ counters: [{ name: '+1/+1', count: 3 }, { name: 'Shield', count: 1 }] }));
    const li = card(container).closest<HTMLElement>('.board-card')!;
    stubBox(li, { left: 0, top: 0, width: 70, height: 98 });
    const [plus, shield] = [...li.querySelectorAll<HTMLElement>('.board-card__counter')];
    stubBox(plus!, { left: 2, top: 80, width: 16, height: 15 });
    stubBox(shield!, { left: 20, top: 80, width: 16, height: 15 });
    const face = li.querySelector<HTMLElement>(':scope > .board-card__face')!;
    expect(tipAt(face, 10, 88)?.dataset.tip).toBe('+1/+1 counter ×3');
    expect(tipAt(face, 28, 88)?.dataset.tip).toBe('Shield counter');
  });

  it('damage is on the P/T badge — and is the badge itself when a card has no P/T', () => {
    const hit = renderBoard(withState({ damage: 2 }));
    const badge = card(hit.container).querySelector<HTMLElement>('.board-card__pt')!;
    expect(badge.dataset.damage, 'the badge says it was hit').toBe('2');
    expect(badge.querySelector('[data-pt-of="toughness"]')!.getAttribute('data-pt-state')).toBe('damaged');
    cleanup();
    // A land: no power, no toughness, and damage marked on it anyway.
    const land = renderBoard(withState({ damage: 3 }, 25));
    const only = card(land.container, 25).querySelector<HTMLElement>('.board-card__pt')!;
    expect(only, 'a card with no P/T still shows its damage').not.toBeNull();
    expect(only.dataset.damage).toBe('3');
    expect(only.getAttribute('aria-label')).toBe('3 damage marked');
    expect(only.textContent, 'the number, not the word').toBe('3');
  });

  it('nothing the state layer draws can change a card’s box', () => {
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard(withState({ summoningSick: true, token: true, counters: [{ name: '+1/+1', count: 1 }] }));
    for (const sel of ['.board-card__marks', '.board-card__counters']) {
      const layer = card(container).querySelector(sel)!;
      expect(css(layer, 'position'), `${sel} is out of flow`).toBe('absolute');
      expect(css(layer, 'pointer-events'), `${sel} eats no click`).toBe('none');
    }
  });

  it('the state layer is drawn on the battlefield, and ONLY its counters also in an exile pile', () => {
    const view = withState({ summoningSick: true, token: true, counters: [{ name: '+1/+1', count: 1 }] });
    const sicken = (cards: BoardCard[]) => cards.map((c) => ({ ...c, summoningSick: true, token: true, counters: [{ name: '+1/+1', count: 1 }] }));
    // The committed fixture's exile is empty (this file's own header above),
    // so a card with the SAME marks-and-counters shape has to be put there to
    // ask the question at all — reusing a graveyard card's own shape, the way
    // every other case in this describe block builds its state onto the
    // fixture rather than inventing one from scratch.
    const { zone } = renderBoard({
      ...view,
      players: view.players.map((p) =>
        !p.isViewer
          ? p
          : {
              ...p,
              hand: p.hand === null ? null : sicken(p.hand),
              graveyard: sicken(p.graveyard),
              exile: p.graveyard.length > 0 ? [sicken(p.graveyard)[0]!] : p.exile,
            },
      ),
    });
    expect(zone(0, 'battlefield').querySelectorAll('.board-card__marks').length).toBeGreaterThan(0);
    expect(zone(0, 'battlefield').querySelectorAll('.board-card__counters').length).toBeGreaterThan(0);
    for (const where of ['hand', 'graveyard'] as const) {
      expect(zone(0, where).querySelectorAll('.board-card__marks, .board-card__counters'), where).toHaveLength(0);
    }
    // Exile is the one off-battlefield zone that draws counters (a suspended
    // card's time counters) — marks (summoning sick, a token) still mean
    // nothing there, so those stay undrawn.
    expect(zone(0, 'exile').querySelectorAll('.board-card__marks'), 'exile marks').toHaveLength(0);
    expect(zone(0, 'exile').querySelectorAll('.board-card__counters').length, 'exile counters').toBeGreaterThan(0);
  });

  it('a card this seat may not see is its back, named "Hidden card" — in exile and on the battlefield, never a text tile', () => {
    const view = boardFromFixture(fixture);
    const hide = (c: BoardCard): BoardCard => ({ ...c, hidden: true, card: { ...c.card, name: 'Hidden card', scryfallId: undefined } });
    const theirs = view.players.find((p) => !p.isViewer)!;
    const exiled = hide(theirs.graveyard[0]!);
    const faceDown = hide(theirs.battlefield[0]!);
    const { zone } = renderBoard({
      ...view,
      players: view.players.map((p) =>
        p !== theirs ? p : { ...p, exile: [exiled], battlefield: p.battlefield.map((c) => (c.id === faceDown.id ? faceDown : c)) },
      ),
    });
    for (const [where, id] of [['exile', exiled.id], ['battlefield', faceDown.id]] as const) {
      const li = zone(theirs.id, where).querySelector<HTMLElement>(`li[data-card-id="${id}"]`)!;
      const back = li.querySelector('.board-card__face > [data-card-back]');
      expect(back, `${where}: a back`).not.toBeNull();
      expect(back!.getAttribute('aria-label'), where).toBe('Hidden card');
      // The inspector enlarges a `.card` carrying the tile's own id: the back is that element.
      expect(back!.matches(`.card[data-card-id="w${id}"]`), where).toBe(true);
      expect(li.querySelector('.card__name, img'), `${where}: no text tile, no art`).toBeNull();
    }
  });

  it('a suspended card’s Time counter leads in an exile pile — Forge’s own order everywhere else', () => {
    // 'charge' before 'Time' in the INPUT, deliberately: a suspended card is
    // never only suspended (Ancestral Vision's own case has nothing else),
    // but the rule has to hold for one that is, and the only way to tell
    // "reordered" from "happened to already be in order" is to start in the
    // wrong one.
    const mixed = [{ name: 'charge', count: 2 }, { name: 'Time', count: 5 }];
    const view = withState({ counters: mixed });
    const { zone } = renderBoard({
      ...view,
      players: view.players.map((p) => (!p.isViewer ? p : { ...p, exile: p.graveyard.length > 0 ? [{ ...p.graveyard[0]!, counters: mixed }] : p.exile })),
    });
    const faces = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('.board-card__counter')].map((b) => `${b.dataset.count} ${b.dataset.kind}`);
    expect(faces(zone(0, 'exile')), 'exile: Time first, moved ahead of charge').toEqual(['5 Time', '2 charge']);
    expect(
      zone(0, 'exile').querySelector('.board-card__counters')!.getAttribute('aria-label'),
      'the accessible name follows the same, reordered list',
    ).toContain('5 Time, 2 charge');
    expect(faces(zone(0, 'battlefield')), 'the battlefield keeps Forge’s own order, unsorted').toEqual(['2 charge', '5 Time']);
  });
});

/*
 * ── wave 36 §B — T6, T7, T8, T10 ─────────────────────────────────────────
 *
 * One case per item, each reading the thing that item changed. See the
 * lane's report for mutation counts (revert each change, this case fails;
 * restore, it passes).
 */

describe('choice tags: a permanent wears what was chosen for it', () => {
  const base = boardFromFixture(fixture);
  /** The viewer's battlefield card 21, with these choices. */
  const withChoices = (choices: BoardCardChoice[], cardId = 21): BoardView => ({
    ...base,
    players: base.players.map((p) =>
      !p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id === cardId ? { ...c, choices } : c)) },
    ),
  });
  const tags = (container: HTMLElement, id = 21) => [...container.querySelectorAll<HTMLElement>(`[data-card-id="${id}"] > .board-card__tags > [data-choice]`)];

  it('a chosen colour is its mana symbol, and the tip says what was chosen', () => {
    const [tag, ...rest] = tags(renderBoard(withChoices([{ kind: 'color', values: ['Blue'] }])).container);
    expect(rest).toEqual([]);
    expect(tag!.dataset.choice).toBe('color');
    expect(tag!.querySelector('.ms')?.className).toMatch(/\bms-u\b/);
    expect(tag!.textContent, 'the symbol, not the word').toBe('');
    expect(tag!.dataset.tip).toBe('Chosen colour: Blue');
  });

  it('every other kind is its words, one tag per choice, before the keyword tags', () => {
    const view = withChoices([
      { kind: 'type', values: ['Goblin'] },
      { kind: 'card', values: ['Llanowar Elves'] },
      { kind: 'player', values: ['Bob'] },
    ]);
    const withKeyword: BoardView = {
      ...view,
      players: view.players.map((p) => (!p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id === 21 ? { ...c, keywords: ['Flying'] } : c)) })),
    };
    const { container } = renderBoard(withKeyword);
    expect(tags(container).map((t) => [t.textContent, t.dataset.tip])).toEqual([
      ['Goblin', 'Chosen type: Goblin'],
      ['Llanowar Elves', 'Named card: Llanowar Elves'],
      ['Bob', 'Chosen player: Bob'],
    ]);
    const column = [...container.querySelectorAll<HTMLElement>('[data-card-id="21"] > .board-card__tags > li')];
    expect(column.map((t) => t.dataset.choice ?? t.dataset.keyword)).toEqual(['type', 'card', 'player', 'flying']);
  });

  it('the rail is out of flow, takes no click, and is one row anchored above the P/T badge', () => {
    const css = styled(CANVAS_CSS);
    const column = renderBoard(withChoices([{ kind: 'type', values: ['Elf'] }])).container.querySelector('[data-card-id="21"] > .board-card__tags')!;
    expect(css(column, 'position')).toBe('absolute');
    expect(css(column, 'pointer-events')).toBe('none');
    expect(['top', 'right', 'bottom', 'left'].filter((side) => !/^(auto)?$/.test(css(column, side)))).toEqual(['right', 'bottom']);
    expect(css(column, 'flex-direction')).toBe('row-reverse');
    // Above the badge's own bottom (the credit strip under it), its line and its rule: it moves with each.
    for (const token of ['--credit-strip', '--pt-font']) expect(follows(css, column, 'bottom', token, ['10px', '20px']), `above the badge’s own bottom, line and rule: ${token}`).toBe(true);
  });

  it('a card with nothing chosen and no gained keyword (the common case) wears no column at all', () => {
    const { container } = renderBoard(withChoices([]));
    expect(container.querySelector('[data-card-id="21"] > .board-card__tags')).toBeNull();
  });

  it('is drawn on the battlefield only, not in a hand', () => {
    const view = withChoices([{ kind: 'type', values: ['Elf'] }]);
    const withHand: BoardView = {
      ...view,
      players: view.players.map((p) =>
        !p.isViewer || p.hand === null ? p : { ...p, hand: p.hand.map((c, i) => (i === 0 ? { ...c, choices: [{ kind: 'type', values: ['Elf'] }] } : c)) },
      ),
    };
    const { zone } = renderBoard(withHand);
    expect(zone(0, 'hand').querySelector('.board-card__tags'), 'not off the battlefield').toBeNull();
  });
});

describe('state marks: a permanent wears the state Forge tracks on it', () => {
  const base = boardFromFixture(fixture);
  const withStates = (states: BoardCardState[]): BoardView => ({
    ...base,
    players: base.players.map((p) => (!p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id === 21 ? { ...c, states } : c)) })),
  });
  const mark = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-card-id="21"] > .board-card__tags > [data-state]');

  it('a level of a known top is a pip per level, the reached ones filled, and the tip says which', () => {
    const tag = mark(renderBoard(withStates([{ kind: 'classLevel', value: 2, max: 3 }])).container)!;
    expect(tag.dataset.state).toBe('classLevel');
    expect([...tag.querySelectorAll('.board-card__state-pip')].map((p) => p.hasAttribute('data-filled'))).toEqual([true, true, false]);
    expect(tag.textContent, 'pips, no words').toBe('');
    expect(tag.dataset.tip).toBe('Level 2 of 3');
  });

  it('a level with no known top is its number', () => {
    const tag = mark(renderBoard(withStates([{ kind: 'classLevel', value: 2 }])).container)!;
    expect(tag.querySelectorAll('.board-card__state-pip')).toHaveLength(0);
    expect(tag.textContent).toBe('2');
    expect(tag.dataset.tip).toBe('Level 2');
  });

  it('is drawn on the battlefield only', () => {
    const view = withStates([]);
    const withHand: BoardView = {
      ...view,
      players: view.players.map((p) => (!p.isViewer || p.hand === null ? p : { ...p, hand: p.hand.map((c, i) => (i === 0 ? { ...c, states: [{ kind: 'classLevel', value: 1, max: 3 }] } : c)) })),
    };
    expect(renderBoard(withHand).zone(0, 'hand').querySelector('[data-state]')).toBeNull();
  });
});

describe('effect tags: what a resolved ability left waiting sits on its source until it is used', () => {
  const base = boardFromFixture(fixture);
  const withWaiting = (waiting: BoardCardWaiting[], cardId = 21): BoardView => ({
    ...base,
    players: base.players.map((p) => (!p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id === cardId ? { ...c, waiting } : c)) })),
  });
  const effects = (container: HTMLElement, id = 21) => [...container.querySelectorAll<HTMLElement>(`[data-card-id="${id}"] > .board-card__tags > [data-effect]`)];

  it('one inverted chip per waiting effect, first in the column, its tip Forge’s own words', () => {
    const view = withWaiting([
      { kind: 'trigger', text: 'When you cast your next instant or sorcery spell from your hand this turn, it gains rebound.' },
      { kind: 'effect', text: 'Creatures you control get +1/+1.' },
    ]);
    const withChoice: BoardView = {
      ...view,
      players: view.players.map((p) => (!p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id === 21 ? { ...c, choices: [{ kind: 'type', values: ['Elf'] }] } : c)) })),
    };
    const { container } = renderBoard(withChoice);
    expect(effects(container).map((t) => [t.dataset.effect, t.dataset.tip])).toEqual([
      ['trigger', 'Waiting: When you cast your next instant or sorcery spell from your hand this turn, it gains rebound.'],
      ['effect', 'In effect: Creatures you control get +1/+1.'],
    ]);
    expect(effects(container).every((t) => t.textContent === '' && t.querySelector('svg') !== null), 'a glyph, never words').toBe(true);
    const column = [...container.querySelectorAll<HTMLElement>('[data-card-id="21"] > .board-card__tags > li')];
    expect(column.map((t) => t.dataset.effect ?? t.dataset.choice)).toEqual(['trigger', 'effect', 'type']);
    const css = styled(CANVAS_CSS);
    expect(css(effects(container)[0]!, 'background-color'), 'ink on the card: the family’s one inverted chip').toBe(css(effects(container)[0]!, 'border-color'));
  });

  /*
   * The operator, 2026-10-20: "notice the many white hourglass effects of kappa cannoneer? once the
   * white hourglass happens more than once, let's just display it once and show a number next to it
   * that we increment rather than continuing to stack the icon lower."
   */
  it('the same mark twice or more is one mark with its count beside it, and its tip still lists each', () => {
    const cant = "Kappa Cannoneer can't be blocked this turn.";
    const view = withWaiting([
      { kind: 'effect', text: cant },
      { kind: 'effect', text: cant },
      { kind: 'trigger', text: 'At the beginning of the next end step, sacrifice it.' },
      { kind: 'effect', text: cant },
      { kind: 'effect', text: 'Creatures you control get +1/+1.' },
    ]);
    const { container } = renderBoard(view);
    const chips = effects(container);
    expect(chips.map((t) => t.dataset.effect), 'one chip per kind of mark, in the order each first appears').toEqual(['effect', 'trigger']);
    const [effect, trigger] = chips as [HTMLElement, HTMLElement];
    expect(effect.dataset.count, 'four effects on the one chip').toBe('4');
    expect(effect.querySelectorAll('svg'), 'drawn once').toHaveLength(1);
    expect(effect.querySelector('.board-card__tag-count')?.textContent, 'the number beside it').toBe('4');
    expect(effect.dataset.tip, 'the tip lists what they are').toBe(`In effect: ${cant} (×3)\nIn effect: Creatures you control get +1/+1.`);
    expect(trigger.dataset.count, 'a lone mark has no count').toBeUndefined();
    expect(trigger.textContent, 'nor a number').toBe('');
    expect(container.querySelector('[data-card-id="21"] > .board-card__tags')!.getAttribute('aria-label'), 'and the column still says each').toContain(`In effect: ${cant} (×3)`);
  });

  it('used up, it is gone: no waiting, no chip', () => {
    expect(effects(renderBoard(withWaiting([])).container)).toEqual([]);
  });
});

/**
 * The operator, 2026-10-12: *"can we display modified costs on cards in hand
 * using our applied overlay tags? should apply to anything that modifies
 * anything in hand"* — `BoardInteraction.held`, the bridge's `heldChanges`.
 */
describe('held changes — a changed cost and a granted flash are tags on the hand card', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const [changed, plain] = me.hand!;
  const onField = me.battlefield[0]!;
  const tags = (container: HTMLElement, id: number) =>
    container.querySelector<HTMLElement>(`[data-zone="hand"][data-owner="you"] [data-board-card="${id}"] > .board-card__tags`);

  function withHeld(held: BoardInteraction['held']) {
    const { interaction } = spyInteraction([]);
    return renderBoard(view, { ...interaction, held });
  }

  const costOf = (container: HTMLElement, id: number) =>
    container.querySelector<HTMLElement>(`[data-zone="hand"][data-owner="you"] [data-board-card="${id}"] > .board-card__cost`);

  it('draws the cost now as pips, says the source on hover, and colours a reduction', () => {
    const tip = "Costs {U} instead of {1}{U}: Jace's Sanctum";
    const { container } = withHeld(new Map([[changed!.id, { cost: { tokens: ['U'], change: 'less', tip } }]]));
    const cost = costOf(container, changed!.id)!;
    expect(cost.dataset.cost).toBe('U');
    expect(cost.dataset.costChange).toBe('less');
    expect(cost.dataset.tip).toBe(tip);
    expect([...cost.querySelectorAll('.pip[data-token]')].map((p) => p.getAttribute('data-token'))).toEqual(['U']);
    expect(costOf(container, plain!.id), 'a card nothing changes wears none').toBeNull();
    expect(tags(container, plain!.id), 'nor a tag').toBeNull();
  });

  /*
   * The operator, 2026-11-19: *"Huskburster Swarm's alternate cost is showing above the power/toughness
   * but it should be on top of the manacost at the top of the card."*
   */
  it('draws the cost now over the printed cost at the top of the card, not in the rail above the P/T', () => {
    const css = styled(CANVAS_CSS);
    const { container } = withHeld(new Map([[changed!.id, { cost: { tokens: ['U'], change: 'less', tip: 'x' } }]]));
    expect(tags(container, changed!.id), 'a changed cost alone draws no tag rail').toBeNull();
    const cost = costOf(container, changed!.id)!;
    expect(css(cost, 'position')).toBe('absolute');
    expect(css(cost, 'top'), 'held to the top edge, where the cost is printed').not.toBe('auto');
    expect(css(cost, 'bottom'), 'and not to the bottom, where the P/T is').toBe('auto');
    expect(css(cost, 'left'), 'at the right, where the cost is printed').toBe('auto');
    expect(css(cost, 'pointer-events'), 'it never eats a click on the card').toBe('none');
    expect(Number(cost.style.getPropertyValue('--printed-pips')), 'as wide as the printed cost it covers').toBe(changed!.card.manaCost.length);
  });

  it('draws a granted flash as a tag with its source', () => {
    const { container } = withHeld(new Map([[changed!.id, { grants: [{ word: 'Flash', tip: 'Flash: can be cast any time you could cast an instant (from Vedalken Orrery)' }] }]]));
    const flash = tags(container, changed!.id)!.querySelector<HTMLElement>(':scope > [data-keyword="flash"]')!;
    expect(flash.querySelector('i.ms.ms-ability-flash'), 'its glyph').not.toBeNull();
    expect(flash.dataset.tip).toMatch(/Vedalken Orrery/);
    expect(costOf(container, changed!.id)).toBeNull();
  });

  // The operator, 2026-11-28: under Ral, Crackling Wit's emblem the instants and sorceries in hand show storm.
  it('draws a keyword a held card would be cast with as a tag with its source, beside a granted flash', () => {
    const grants = [
      { word: 'Flash', tip: 'Flash (from Vedalken Orrery)' },
      { word: 'Storm', tip: 'Storm (from Emblem — Ral, Crackling Wit)' },
    ];
    const { container } = withHeld(new Map([[changed!.id, { grants }]]));
    const rail = tags(container, changed!.id)!;
    const storm = rail.querySelector<HTMLElement>(':scope > [data-keyword="storm"]')!;
    expect(storm, 'a storm tag').not.toBeNull();
    expect(storm.querySelector('svg.board-card__keyword-art'), 'drawn as the storm mark the seat status draws').not.toBeNull();
    expect(storm.dataset.tip).toMatch(/Ral, Crackling Wit/);
    expect(rail.querySelector(':scope > [data-keyword="flash"]'), 'and the flash beside it').not.toBeNull();
  });

  // The operator, 2026-11-29: "i dont like the icon in the storm indicator nor on the card. need different art".
  it('draws storm as one mark in both places, the storm count and the tag, and not the retired cloud over a bolt', () => {
    const { interaction } = spyInteraction([]);
    const stormy = { ...view, players: view.players.map((p) => (p.isViewer ? { ...p, storm: 2 } : p)) };
    const { container } = renderBoard(stormy, { ...interaction, held: new Map([[changed!.id, { grants: [{ word: 'Storm', tip: 'Storm' }] }]]) });
    const art = (el: Element | null) => el!.querySelector('svg')!.innerHTML;
    const count = art(container.querySelector('[data-testid="storm-count"]'));
    expect(art(tags(container, changed!.id)!.querySelector(':scope > [data-keyword="storm"]')), 'the tag draws the count’s mark').toBe(count);
    expect(count, 'the retired cloud over a bolt').not.toContain('M4.5 9.5a3 3 0 0 1 .4-6');
  });

  it('is a hand fact: an id on the battlefield draws none of it', () => {
    const { container } = withHeld(new Map([[onField.id, { cost: { tokens: ['1'], change: 'less', tip: 'x' }, grants: [{ word: 'Flash', tip: 'y' }] }]]));
    expect(container.querySelector(`[data-board-card="${onField.id}"] [data-cost]`)).toBeNull();
    expect(container.querySelector(`[data-board-card="${onField.id}"] [data-keyword="flash"]`)).toBeNull();
  });
});

/**
 * The operator, 2026-10-15: *"much like how we created a pill for cost reduction in hand, let's also
 * create an 'eye' pill for cards that have been revealed to your opponent"* — `BoardCard.seenByOpponent`.
 */
describe('seen — an eye on a card of yours the opponent was shown', () => {
  const base = boardFromFixture(fixture);
  const me = base.players.find((p) => p.isViewer)!;
  const [seen, unseen] = me.hand!;
  const view: BoardView = {
    ...base,
    players: base.players.map((p) => (!p.isViewer ? p : { ...p, hand: p.hand!.map((c) => (c.id === seen!.id ? { ...c, seenByOpponent: true } : c)) })),
  };
  const eye = (container: HTMLElement, id: number) => container.querySelector<HTMLElement>(`[data-board-card="${id}"] > .board-card__tags > [data-seen]`);

  it('draws an eye tag, a drawn glyph, that says what it means on hover — on exactly the seen card', () => {
    const { container } = renderBoard(view);
    const tag = eye(container, seen!.id)!;
    expect(tag, 'the seen card wears the eye').not.toBeNull();
    expect(tag.querySelector('svg.board-card__seen-glyph'), 'drawn, not a glyph a font might not have').not.toBeNull();
    expect(tag.dataset.tip).toBe('Your opponent has seen this card');
    expect(eye(container, unseen!.id), 'a card nobody else saw wears none').toBeNull();
    expect(container.querySelectorAll('[data-seen]')).toHaveLength(1);
  });

  it("draws it on the viewer's revealed library top too", () => {
    const top = { ...unseen!, id: 4242, seenByOpponent: true };
    const { container } = renderBoard({ ...view, players: view.players.map((p) => (p.isViewer ? { ...p, libraryTop: [top] } : p)) });
    expect(eye(container, 4242)).not.toBeNull();
  });
});

/*
 * The operator, 2026-10-17: "when enemy has circle make it color danger, same with the phase counter"
 * and "creature gave +1/0 to enhance a creatures power, it should have shown the number in green if
 * the stats have been changed." Theme tokens only.
 */
describe('2026-10-17 — the other seat’s marks in danger, a raised number in green', () => {
  const RAIL_CSS = readSheet(import.meta.dirname ?? 'games/magic/ui/src/play', 'live/phase-rail.css');
  const rule = (css: string, selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    expect(at, `${selector} has a rule`).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };

  it('rings the other seat in the theme’s danger while it holds priority, and the viewer’s own in the accent', () => {
    expect(rule(CARD_CSS, '.seat[data-priority]:not([data-viewer]) .seat__ring')).toMatch(/0 0 0 6px var\(--danger\)/);
    expect(rule(CARD_CSS, '.seat[data-priority] .seat__ring')).toMatch(/0 0 0 6px var\(--accent\)/);
  });

  it('marks the current step in danger on the other seat’s turn, a stop on it keeping its warning ink', () => {
    expect(rule(RAIL_CSS, ".live__phases[data-whose='theirs'] .live__step[data-current]")).toMatch(/inset 3px 0 0 0 var\(--danger\)/);
    expect(rule(RAIL_CSS, ".live__phases[data-whose='theirs'] .live__step[data-current]:not([data-stop]) .live__step-name")).toMatch(/var\(--danger-ink\)/);
    expect(rule(RAIL_CSS, ".live__phases[data-whose='theirs'] .live__step[data-stop][data-current]")).toMatch(/inset -3px 0 0 0 var\(--warn\)/);
  });

  it('lights the active seat’s edge in the theme’s danger on the other seat’s turn, and in its success on the viewer’s — one shadow, coloured per seat', () => {
    const css = styled(CANVAS_CSS);
    const view = boardFromFixture(fixture);
    for (const activeIsViewer of [true, false]) {
      const turn: BoardView = { ...view, players: view.players.map((p) => ({ ...p, isActive: p.isViewer === activeIsViewer })) };
      const { seat } = renderBoard(turn);
      const active = turn.players.find((p) => p.isActive)!;
      const whose = activeIsViewer ? 'the viewer’s turn' : 'the other seat’s turn';
      expect(seat(active.id).dataset.active, whose).toBe('true');
      expect(css(seat(active.id), '--turn-lit'), `${whose}: the active seat is lit`).toBe('1');
      // The page's own tokens, resolved: which of them each one is.
      const token = (name: string) => css(document.documentElement, name);
      expect([css(seat(active.id), '--turn-line'), css(seat(active.id), '--turn-glow')], `${whose}: the edge and its glow`).toEqual(
        activeIsViewer ? [token('--turn-edge'), token('--success')] : [token('--danger-ink'), token('--danger')],
      );
      cleanup();
    }
    // The operator, 2026-10-24, picking the stronger of two edge lights: a 6px line and a glow reaching 70px in.
    expect(rule(BOARD_CSS, '.board .seat')).toMatch(/inset 0 calc\(var\(--turn-y\) \* 6px\) 0 color-mix\(in srgb, var\(--turn-line\)/);
    expect(rule(BOARD_CSS, '.board .seat')).toMatch(/inset 0 calc\(var\(--turn-y\) \* 70px\) 60px -24px color-mix\(in srgb, var\(--turn-glow\) calc\(var\(--turn-lit\) \* 60%\)/);
    expect(rule(BOARD_CSS, '.board .seat')).toMatch(/color-mix\(in srgb, var\(--turn-glow\)/);
    expect(rule(BOARD_CSS, '.board .seat:not([data-viewer])'), 'the other seat restates no shadow, only its colours and edge').not.toMatch(/box-shadow/);
  });

  it('draws a buffed number and a +1/+1 counter in the success ink', () => {
    expect(rule(CARD_CSS, ".board-card__pt-n[data-pt-state='buffed']")).toMatch(/color: var\(--success-ink\)/);
    expect(rule(CARD_CSS, ".board-card__counter[data-counter='plus']")).toMatch(/color: var\(--success-ink\)/);
  });
});

/*
 * The operator, 2026-10-19: "cards like 'Walk-In Closet' it's hard to tell whats actually going on.
 * which room was played, which room is active? has the door been unlocked?" A Room on the battlefield
 * is drawn as its two doors, each its own half of the card, marked locked or unlocked; a door that
 * unlocks while drawn plays a beat.
 */
describe('a Room on the battlefield', () => {
  const ROOM = 'Walk-In Closet // Forgotten Cellar';

  /** The fixture with its first battlefield card made a Room whose doors are `left` and `right`. */
  function withRoom(left: boolean, right: boolean): { view: BoardView; id: number } {
    const view = boardFromFixture(fixture);
    const player = view.players.find((p) => p.battlefield.length > 0)!;
    const base = player.battlefield[0]!;
    const door = (name: string, faceCrop: 'split-left' | 'split-right', unlocked: boolean) => ({
      ...base.card,
      name,
      faceCrop,
      door: unlocked ? ('unlocked' as const) : ('locked' as const),
    });
    const room: BoardCard = {
      ...base,
      card: { ...base.card, name: ROOM, faces: [door('Walk-In Closet', 'split-left', left), door('Forgotten Cellar', 'split-right', right)] },
      doors: [
        { name: 'Walk-In Closet', unlocked: left },
        { name: 'Forgotten Cellar', unlocked: right },
      ],
    };
    const players = view.players.map((p) => (p === player ? { ...p, battlefield: [room, ...p.battlefield.slice(1)] } : p));
    return { view: { ...view, players }, id: base.id };
  }

  const roomLi = (container: HTMLElement, id: number) => container.querySelector<HTMLElement>(`[data-zone="battlefield"] .board-card[data-board-card="${id}"]`)!;
  const doorStates = (li: HTMLElement) =>
    [...li.querySelectorAll<HTMLElement>('.board-card__door')].map((d) => ({
      side: d.dataset.doorSide,
      name: d.querySelector('.card__name')?.textContent,
      door: d.querySelector<HTMLElement>('.card')?.dataset.door,
      tip: d.querySelector<HTMLElement>('.card__door')?.dataset.tip,
      crop: d.querySelector<HTMLElement>('.card')?.dataset.faceCrop,
    }));

  it('draws its two doors, left then right, each its half of the card, the locked one marked locked', () => {
    const { view, id } = withRoom(true, false);
    const { container } = renderBoard(view);
    const li = roomLi(container, id);
    expect(li.dataset.room).toBe('true');
    expect(doorStates(li)).toEqual([
      { side: 'left', name: 'Walk-In Closet', door: 'unlocked', tip: 'Unlocked door', crop: 'split-left' },
      { side: 'right', name: 'Forgotten Cellar', door: 'locked', tip: 'Locked door', crop: 'split-right' },
    ]);
  });

  it('a door that unlocks while drawn plays its beat, and only for its beat; one open on arrival plays none', () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const before = withRoom(true, false);
    const { container, rerender } = renderBoard(before.view);
    const unlocking = () => [...roomLi(container, before.id).querySelectorAll<HTMLElement>('.board-card__door[data-unlocking]')].map((d) => d.dataset.doorSide);
    expect(unlocking(), 'nothing unlocked yet').toEqual([]);
    rerender(createElement(Board, { view: withRoom(true, true).view, boardLayout: 'type-separated' }));
    expect(unlocking()).toEqual(['right']);
    const doors = roomLi(container, before.id).querySelector<HTMLElement>('.board-card__doors')!;
    expect(doors.style.getPropertyValue('--unlock-ms'), 'the sheet’s beat is the timer’s length').toBe(`${UNLOCK_BEAT_MS}ms`);
    expect(doorStates(roomLi(container, before.id)).map((d) => d.door)).toEqual(['unlocked', 'unlocked']);
    act(() => {
      vi.advanceTimersByTime(UNLOCK_BEAT_MS);
    });
    expect(unlocking(), 'the beat is over').toEqual([]);
  });

  it('is drawn as one card when its doors are not both in hand to draw', () => {
    const { view, id } = withRoom(false, false);
    const players = view.players.map((p) => ({ ...p, battlefield: p.battlefield.map((c) => (c.id === id ? { ...c, card: { ...c.card, faces: c.card.faces!.slice(0, 1) } } : c)) }));
    const { container } = renderBoard({ ...view, players });
    expect(roomLi(container, id).dataset.room).toBeUndefined();
  });
});

/*
 * AF397 (doomed cards): `data-doomed`, from an open `doomAsk` and where the seat points
 * (`Board.tsx`'s own `doomedMark`). `keep-one` is the legend rule (candidates default to `maybe`,
 * hovering one clears it and marks every other candidate `sure`); `chosen-goes` is a sacrifice or a
 * destroy/exile target (nothing marked until a hover makes its own candidate `sure`).
 */
describe('AF397: doomed cards — data-doomed from an open choice and where the seat points', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const [a, b] = [me.battlefield[0]!.id, me.battlefield[1]!.id];
  const doomed = (container: HTMLElement, id: number) => container.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!.dataset.doomed;
  const hover = (container: HTMLElement, id: number) => fireEvent.pointerEnter(container.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!);
  const unhover = (container: HTMLElement, id: number) => fireEvent.pointerLeave(container.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!);

  it('no doomAsk: neither card is marked', () => {
    const { container } = renderBoard(view, spyInteraction([]).interaction);
    expect(doomed(container, a)).toBeUndefined();
    expect(doomed(container, b)).toBeUndefined();
  });

  it('keep-one, no hover yet: every candidate is maybe', () => {
    const { container } = renderBoard(view, { ...spyInteraction([]).interaction, doomAsk: { candidates: new Set([a, b]), fate: 'keep-one' } });
    expect(doomed(container, a)).toBe('maybe');
    expect(doomed(container, b)).toBe('maybe');
  });

  it('keep-one, hovering one candidate: the hovered one clears (it is the one staying), the other turns sure', () => {
    const { container } = renderBoard(view, { ...spyInteraction([]).interaction, doomAsk: { candidates: new Set([a, b]), fate: 'keep-one' } });
    hover(container, a);
    expect(doomed(container, a), 'the pointed-at copy is the one being kept').toBeUndefined();
    expect(doomed(container, b), 'every other copy would go').toBe('sure');
    unhover(container, a);
    expect(doomed(container, a), 'back to maybe once the pointer leaves').toBe('maybe');
    expect(doomed(container, b)).toBe('maybe');
  });

  it('chosen-goes (a sacrifice or a destroy/exile target), no hover yet: nothing is marked', () => {
    const { container } = renderBoard(view, { ...spyInteraction([]).interaction, doomAsk: { candidates: new Set([a, b]), fate: 'chosen-goes' } });
    expect(doomed(container, a)).toBeUndefined();
    expect(doomed(container, b)).toBeUndefined();
  });

  it('chosen-goes, hovering one candidate: only that one turns sure', () => {
    const { container } = renderBoard(view, { ...spyInteraction([]).interaction, doomAsk: { candidates: new Set([a, b]), fate: 'chosen-goes' } });
    hover(container, a);
    expect(doomed(container, a), 'this one goes if chosen').toBe('sure');
    expect(doomed(container, b), 'untouched — the other was never at stake').toBeUndefined();
  });

  it('after the pick: the ask closes (no more doomAsk) and the mark clears, whatever the last hover was', () => {
    const { container, rerender } = renderBoard(view, { ...spyInteraction([]).interaction, doomAsk: { candidates: new Set([a, b]), fate: 'keep-one' } });
    hover(container, a);
    expect(doomed(container, b)).toBe('sure');
    rerender(createElement(Board, { view, interaction: spyInteraction([]).interaction, boardLayout: 'type-separated' }));
    expect(doomed(container, a)).toBeUndefined();
    expect(doomed(container, b)).toBeUndefined();
  });

  it('never both colours at once: `sure` replaces the selectable ring, it does not add to it', () => {
    const css = withoutComments(CARD_CSS);
    expect(css).toMatch(/\.board-card\[data-doomed='sure'\] > \.board-card__face \.card\s*\{[^}]*border-color: var\(--danger\);[^}]*box-shadow: 0 0 0 2px var\(--danger\);/);
    // `maybe` touches only the overlay, never the ring's own colour — the blue ring stays.
    expect(css).not.toMatch(/\.board-card\[data-doomed='maybe'\][^{]*\.card\s*\{[^}]*border-color/);
  });

  it('no filter on a card (cardImageRules.test.ts’s own rule) — overlays only', () => {
    expect(CARD_CSS).not.toMatch(/(?<!backdrop-)filter:\s*[^;]*\b(grayscale|brightness|saturate|sepia|hue-rotate|blur|contrast|invert)\(/);
  });

  it('stands still for reduced motion', () => {
    expect(withoutComments(CARD_CSS)).toMatch(/prefers-reduced-motion: reduce\) \{[^@]*\[data-doomed\][^}]*\{\s*animation: none;/);
  });
});

describe('a copy wears a mark the card it copies does not (Draft Major #1, Heirloom Epic)', () => {
  /** The capture's two Izzet Guildgates (8, 6), 6 made a copy as a recorded game carried a Mockingbird's. */
  const withCopy = (): BoardView => {
    const state = new Map(foldPackets(loadPackets(fixture)).state);
    const key = deltaKey(DELTA_TYPE.card, 6);
    state.set(key, {
      ...state.get(key)!,
      Cloned: { t: 'bool', v: true },
      Cloner: { t: 'str', v: 'Izzet Guildgate (6)' },
      PaperCardBackup: { t: 'papercard', n: 'Mockingbird', e: 'BLB', a: 1, f: false },
    } as WireObject);
    return toBoardView(state, 27, { viewerPlayerId: fixture.viewerPlayerId });
  };
  const copyMark = (root: ParentNode, id: number) => root.querySelector<HTMLElement>(`[data-board-card="${id}"] > .board-card__marks > [data-mark="copy"]`);

  it('the copy wears a drawn corner mark, its tip says what it really is; the original wears none', () => {
    const view = withCopy();
    const cards = view.players.flatMap((p) => p.battlefield);
    expect(cards.filter((c) => c.card.name === 'Izzet Guildgate').map((c) => c.id), 'both on the battlefield, one name').toEqual([8, 6]);
    const { container } = renderBoard(view);
    const mark = copyMark(container, 6);
    expect(mark, 'the copy').not.toBeNull();
    expect(mark!.querySelector('svg.board-card__mark-art path')?.getAttribute('d'), 'a drawn mark').toBeTruthy();
    expect(mark!.dataset.tip).toBe('Mockingbird, copying Izzet Guildgate');
    expect(copyMark(container, 8), 'the original').toBeNull();
  });
});
