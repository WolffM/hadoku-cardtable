// @vitest-environment jsdom
/*
 * A permanent leaving the battlefield (`departures.ts`): which cards left and where to, which exit
 * motion each plays, and the stand-in drawn over the place its row keeps.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeRect, stubBox } from '@hadoku/game-ui/fake-layout.testing.ts';

import type { BoardCard, BoardPlayer, BoardView } from '../board-view.ts';
import { boardView } from '../board-view.testing.ts';
import { claimParticles, PARTICLE_BUDGET, resetFrames } from '@hadoku/ui-shell/motion';
import { closeUp, departureCause, placeOver, departuresOf, DISSOLVE_SWEEP, dissolveSweep, withLeaving, EXIT_MOTIONS, shards, exitMotionFor, installDepartures, LANDING_ATTR, LEAVING_GAP_ATTR, specks, type Departure, type DepartureCause } from './departures.ts';

function departure(to: Departure['to'], cause?: DepartureCause): Departure {
  return { cardId: 7, playerId: 0, to, toPlayerId: 0, card: { id: 7 } as BoardCard, index: 0, ...(cause === undefined ? {} : { cause }) };
}

function board(): HTMLElement {
  const canvas = document.createElement('div');
  canvas.innerHTML = `
    <div data-zone="battlefield"><ul><li class="board-card" data-board-card="7" data-card-id="7" data-testid="board-card"><span class="name">Thalia</span></li></ul></div>
    <div data-board-overlay=""></div>`;
  stubBox(canvas.querySelector<HTMLElement>('[data-board-overlay]')!, { left: 0, top: 0, width: 1000, height: 800 });
  document.body.append(canvas);
  return canvas;
}

/** What `Board.tsx` draws in the commit the card left in: its place kept as a gap. */
function keepPlace(canvas: HTMLElement): void {
  const gap = document.createElement('li');
  gap.className = 'zone__gap';
  gap.setAttribute(LEAVING_GAP_ATTR, '7');
  stubBox(gap, { left: 300, top: 400, width: 60, height: 84 });
  canvas.querySelector('[data-board-card="7"]')!.replaceWith(gap);
}

afterEach(() => {
  document.body.innerHTML = '';
  // A departure's report owes a frame (`snapshot`): one owed under fake timers is never drawn under real ones.
  resetFrames();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('exitMotionFor', () => {
  it('Forge’s causes fold to a departure’s: lethal damage and deathtouch are damage', () => {
    expect(departureCause('LETHAL_DAMAGE')).toBe('damage');
    expect(departureCause('DEATHTOUCH')).toBe('damage');
    expect(departureCause('DESTROYED')).toBe('destroyed');
    expect(departureCause('SACRIFICED')).toBe('sacrificed');
    expect(departureCause('ZERO_TOUGHNESS')).toBe('zero-toughness');
    expect(departureCause('STATE_RULE')).toBe('state-rule');
  });

  it('killed by damage it cracks and crumbles; destroyed is sliced; every other death crumples', () => {
    expect(exitMotionFor(departure('graveyard', 'damage'))).toBe('shatter');
    expect(exitMotionFor(departure('graveyard', 'destroyed'))).toBe('slice');
    for (const cause of ['sacrificed', 'zero-toughness', 'state-rule'] as const) expect(exitMotionFor(departure('graveyard', cause)), cause).toBe('crumple');
  });

  it('with no cause (a Forge too old to say, and no hit): killed by damage it shatters; destroyed any other way (a graveyard, or gone) is sliced', () => {
    expect(exitMotionFor(departure('graveyard', 'damage'))).toBe('shatter');
    expect(exitMotionFor(departure('graveyard'))).toBe('slice');
    expect(exitMotionFor(departure('gone'))).toBe('slice');
    expect(exitMotionFor(departure('gone', 'damage'))).toBe('shatter');
  });

  it('exiled dissolves', () => {
    expect(exitMotionFor(departure('exile'))).toBe('dissolve');
  });

  it('back to a hand flies there, face up', () => {
    expect(exitMotionFor(departure('hand'))).toBe('return');
  });

  it('into a library (Condemn, Chaos Warp) is tucked in, never sliced as if destroyed', () => {
    expect(exitMotionFor(departure('library'))).toBe('tuck');
    expect(exitMotionFor({ ...departure('library'), cause: 'destroyed' }), 'whatever the cause').toBe('tuck');
  });
});

describe('departuresOf', () => {
  const card = (id: number): BoardCard => ({ id }) as BoardCard;
  const player = (id: number, over: Partial<BoardPlayer>): BoardPlayer =>
    ({ id, hand: null, handCount: 3, battlefield: [], graveyard: [], exile: [], ...over }) as BoardPlayer;
  const view = (...players: BoardPlayer[]): BoardView => boardView(players);

  it('a card in a hand this screen sees went to that hand, face up', () => {
    const prev = view(player(0, { hand: [], handCount: 0, battlefield: [card(7)] }), player(1, {}));
    const next = view(player(0, { hand: [card(7)], handCount: 1 }), player(1, {}));
    expect(departuresOf(prev, next)).toEqual([expect.objectContaining({ cardId: 7, to: 'hand', toPlayerId: 0 })]);
  });

  it('a card in a library now went into that library: its owner’s, top or bottom, shuffled or not', () => {
    const prev = view(player(0, { libraryIds: [1, 2] }), player(1, { battlefield: [card(7), card(8)], libraryIds: [3] }));
    const next = view(player(0, { libraryIds: [1, 8, 2] }), player(1, { libraryIds: [3, 7] }));
    expect(departuresOf(prev, next).map((d) => [d.cardId, d.to, d.toPlayerId])).toEqual([
      [7, 'library', 1],
      [8, 'library', 0],
    ]);
  });

  it('a card found nowhere went to a hidden hand that grew — its own player’s first — and nowhere shown when none did', () => {
    const prev = view(player(0, { hand: [] }), player(1, { battlefield: [card(7), card(8)] }));
    const intoTheirs = view(player(0, { hand: [] }), player(1, { handCount: 4 }));
    expect(departuresOf(prev, intoTheirs).map((d) => [d.cardId, d.to, d.toPlayerId])).toEqual([
      [7, 'hand', 1],
      [8, 'gone', 1],
    ]);
  });

  it('a card a hidden hand shows this screen is found there, face up', () => {
    const prev = view(player(0, { hand: [] }), player(1, { battlefield: [card(7)] }));
    const next = view(player(0, { hand: [] }), player(1, { handCount: 4, handShown: [null, null, null, card(7)] }));
    expect(departuresOf(prev, next).map((d) => [d.to, d.toPlayerId])).toEqual([['hand', 1]]);
  });

  it('a wipe Forge sends in two views keeps every place where its card was drawn, and closes each in turn', () => {
    // Measured (Blasphemous Act): the resolution's view takes the first two, a later view the rest.
    const row = [1, 2, 3, 4, 5, 6].map(card);
    const lands = [card(50), card(51)];
    const prev = view(player(0, { battlefield: [...row, ...lands] }));
    const mid = view(player(0, { battlefield: [...row.slice(2), ...lands], graveyard: row.slice(0, 2) }));
    const after = view(player(0, { battlefield: lands, graveyard: row }));
    const first = departuresOf(prev, mid);
    const second = departuresOf(mid, after, first);
    expect(second.map((d) => [d.cardId, d.index])).toEqual([
      [3, 2],
      [4, 3],
      [5, 4],
      [6, 5],
    ]);
    const drawn = (leaving: readonly Departure[]): number[] => withLeaving(after.players[0]!.battlefield, leaving).map((c) => c.id);
    expect(drawn([...first, ...second]), 'both views’ gaps, each where its card stood').toEqual([1, 2, 3, 4, 5, 6, 50, 51]);
    // The first two finish first: the rest keep their places among what is left.
    const once = closeUp([...first.slice(1), ...second], first[0]!);
    const rest = closeUp(once.slice(1), once[0]!);
    expect(drawn(rest)).toEqual([3, 4, 5, 6, 50, 51]);
  });
});

describe('installDepartures', () => {
  it('a copy of the card as it was stands over its place, still until its beat, then plays its motion and is gone, and the place is given back', () => {
    vi.useFakeTimers();
    const canvas = board();
    const onDone = vi.fn();
    const handle = installDepartures(canvas, { onDone });
    handle.snapshot();
    keepPlace(canvas);
    handle.leave([{ departure: departure('graveyard', 'sacrificed'), delayMs: 100 }]);

    const standIn = canvas.querySelector<HTMLElement>('[data-board-overlay] .board-departure')!;
    expect(standIn.getAttribute('data-exit')).toBe('crumple');
    expect(standIn.querySelectorAll('.board-departure__piece'), 'one copy').toHaveLength(1);
    expect(standIn.hasAttribute('data-exit-go'), 'still, until its beat').toBe(false);
    expect([standIn.style.left, standIn.style.top, standIn.style.width]).toEqual(['300px', '400px', '60px']);
    expect(standIn.textContent, 'the card as it was drawn').toBe('Thalia');
    expect(standIn.querySelector('[data-card-id], [data-board-card], [data-testid]'), 'no card of the board’s: nothing finds it as one').toBeNull();

    vi.advanceTimersByTime(100);
    expect(standIn.hasAttribute('data-exit-go'), 'its motion plays').toBe(true);
    expect(onDone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(EXIT_MOTIONS.crumple.ms);
    expect(canvas.querySelector('.board-departure')).toBeNull();
    expect(onDone).toHaveBeenCalledWith(7);
    handle.dispose();
  });

  it('the stand-in is drawn where the card was drawn, not where its kept place lies: a row still gliding closed is no reason for a death to jump', () => {
    vi.useFakeTimers();
    const canvas = board();
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    // Its row is mid-glide: the card is drawn 62 px right of the place its gap will take.
    stubBox(canvas.querySelector<HTMLElement>('[data-board-card="7"]')!, { left: 362, top: 400, width: 60, height: 84 });
    handle.capture();
    keepPlace(canvas);
    handle.leave([{ departure: departure('graveyard', 'damage'), delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('[data-board-overlay] .board-departure')!;
    expect([standIn.style.left, standIn.style.top, standIn.style.width]).toEqual(['362px', '400px', '60px']);
    handle.dispose();
  });

  it('its killing hit landing starts its exit then, once — however late or early that is next to its beat — and its place is held until its exit is over', () => {
    vi.useFakeTimers();
    const canvas = board();
    const onDone = vi.fn();
    const handle = installDepartures(canvas, { onDone });
    handle.snapshot();
    keepPlace(canvas);
    handle.leave([{ departure: departure('graveyard', 'damage'), delayMs: 900 }]);
    const standIn = canvas.querySelector<HTMLElement>('[data-board-overlay] .board-departure')!;
    vi.advanceTimersByTime(600);
    expect(standIn.hasAttribute('data-exit-go'), 'still, until its hit lands').toBe(false);
    expect(handle.holds(7), 'its place is held').toBe(true);
    handle.strike(7);
    expect(standIn.hasAttribute('data-exit-go'), 'the hit landed: it goes').toBe(true);
    vi.advanceTimersByTime(300);
    handle.strike(7);
    vi.advanceTimersByTime(EXIT_MOTIONS.shatter.ms - 300);
    expect(onDone, 'once, a motion after its hit — not after its beat').toHaveBeenCalledTimes(1);
    expect(handle.holds(7)).toBe(false);
    handle.dispose();
  });

  it('a commit’s departures read every box before drawing any stand-in: a read after one is drawn lays the page out again, once per card', () => {
    vi.useFakeTimers();
    const canvas = document.createElement('div');
    canvas.innerHTML = `
      <div data-zone="battlefield"><ul>
        <li class="board-card" data-board-card="7"><span class="name">Thalia</span></li>
        <li class="board-card" data-board-card="8"><span class="name">Bear</span></li>
      </ul></div>
      <div data-board-overlay=""></div>`;
    document.body.append(canvas);
    const order: string[] = [];
    const overlay = canvas.querySelector<HTMLElement>('[data-board-overlay]')!;
    vi.spyOn(overlay, 'getBoundingClientRect').mockImplementation(() => (order.push('read'), fakeRect({ left: 0, top: 0, width: 1000, height: 800 })));
    const append = overlay.append.bind(overlay);
    overlay.append = (...nodes) => (order.push('write'), append(...nodes));
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    for (const [id, left] of [[7, 300], [8, 380]] as const) {
      const gap = document.createElement('li');
      gap.setAttribute(LEAVING_GAP_ATTR, String(id));
      vi.spyOn(gap, 'getBoundingClientRect').mockImplementation(() => (order.push('read'), fakeRect({ left, top: 400, width: 60, height: 84 })));
      canvas.querySelector(`[data-board-card="${id}"]`)!.replaceWith(gap);
    }
    handle.leave([
      { departure: departure('graveyard'), delayMs: 0 },
      { departure: { ...departure('graveyard'), cardId: 8, card: { id: 8 } as BoardCard }, delayMs: 0 },
    ]);
    expect(canvas.querySelectorAll('.board-departure')).toHaveLength(2);
    expect(order.lastIndexOf('read'), `every read before the first stand-in is drawn: ${order.join(' ')}`).toBeLessThan(order.indexOf('write'));
    handle.dispose();
  });

  it('reduced motion: no copy; the place is given back at the beat', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') }));
    const canvas = board();
    const onDone = vi.fn();
    const handle = installDepartures(canvas, { onDone });
    handle.snapshot();
    keepPlace(canvas);
    handle.leave([{ departure: departure('graveyard'), delayMs: 100 }]);
    expect(canvas.querySelector('.board-departure')).toBeNull();
    vi.advanceTimersByTime(100);
    expect(onDone).toHaveBeenCalledWith(7);
    handle.dispose();
  });

  it('a slice is drawn as two copies of the card, the two halves, and goes once its motion is over', () => {
    vi.useFakeTimers();
    const canvas = board();
    const onDone = vi.fn();
    const handle = installDepartures(canvas, { onDone });
    handle.snapshot();
    keepPlace(canvas);
    handle.leave([{ departure: departure('graveyard'), delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    expect(standIn.getAttribute('data-exit')).toBe('slice');
    expect([...standIn.querySelectorAll<HTMLElement>('.board-departure__piece')].map((p) => [p.dataset.piece, p.textContent])).toEqual([
      ['1', 'Thalia'],
      ['2', 'Thalia'],
    ]);
    vi.advanceTimersByTime(EXIT_MOTIONS.slice.ms);
    expect(canvas.querySelector('.board-departure')).toBeNull();
    expect(onDone).toHaveBeenCalledWith(7);
    handle.dispose();
  });

  it('a commit with no departure to draw reads no card’s box: only one that draws departures does, before its writes', () => {
    const canvas = board();
    const card = canvas.querySelector<HTMLElement>('[data-board-card="7"]')!;
    const read = vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(fakeRect({ left: 300, top: 380, width: 60, height: 84 }));
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    handle.snapshot();
    handle.snapshot();
    expect(read, 'three commits, no departure').not.toHaveBeenCalled();
    handle.capture();
    expect(read, 'the commit drawing one reads each card once').toHaveBeenCalledTimes(1);
    handle.dispose();
  });

  it('reports how the board held still in a commit that drew departures: the stand-in off its card, and the most any card moved', () => {
    vi.useFakeTimers();
    const canvas = board();
    const report = vi.fn();
    const handle = installDepartures(canvas, { onDone: () => undefined, report });
    stubBox(canvas.querySelector<HTMLElement>('[data-board-card="7"]')!, { left: 300, top: 380, width: 60, height: 84 });
    handle.snapshot();
    handle.capture();
    keepPlace(canvas); // the gap stands at (300, 400): 20 px lower than the card was, and the stand-in is drawn where the card was
    handle.leave([{ departure: departure('graveyard'), delayMs: 0 }]);
    handle.snapshot();
    // Its first look is with the next frame's reads, its second 250 ms after.
    vi.advanceTimersToNextFrame();
    vi.advanceTimersByTime(250);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ what: 'departure-layout', departures: 1, copyDx: 0, copyDy: 0 }));
    handle.dispose();
  });

  it('back to a hand: the copy is aimed at its own card there, which is hidden until the copy arrives', () => {
    vi.useFakeTimers();
    const canvas = board();
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    keepPlace(canvas);
    const hand = document.createElement('section');
    hand.setAttribute('data-zone', 'hand');
    hand.innerHTML = '<ul><li class="board-card" data-board-card="7"></li></ul>';
    canvas.append(hand);
    const own = hand.querySelector<HTMLElement>('li')!;
    stubBox(own, { left: 500, top: 700, width: 45, height: 63 });
    handle.leave([{ departure: departure('hand'), delayMs: 50 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    expect(standIn.getAttribute('data-exit')).toBe('return');
    // From the gap's centre (330, 442) to the card's (522.5, 731.5), at the card's width over the gap's.
    expect(['--to-x', '--to-y', '--to-scale'].map((v) => standIn.style.getPropertyValue(v))).toEqual(['192.5px', '289.5px', '0.75']);
    expect(own.hasAttribute(LANDING_ATTR), 'not drawn twice while the copy flies').toBe(true);
    vi.advanceTimersByTime(50 + EXIT_MOTIONS.return.ms);
    expect(own.hasAttribute(LANDING_ATTR)).toBe(false);
    expect(canvas.querySelector('.board-departure')).toBeNull();
    handle.dispose();
  });

  it('into a library: the copy lifts off and flies into the library’s count mark, which is never hidden', () => {
    vi.useFakeTimers();
    const canvas = board();
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    keepPlace(canvas);
    canvas.insertAdjacentHTML('beforeend', '<section class="seat" data-testid="player" data-player-id="1"><div data-player-face="" data-player-id="1"></div><span data-testid="library-count">30</span></section>');
    const count = canvas.querySelector<HTMLElement>('[data-testid="library-count"]')!;
    stubBox(count, { left: 20, top: 20, width: 30, height: 42 });
    handle.leave([{ departure: { ...departure('library'), toPlayerId: 1 }, delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    expect(standIn.getAttribute('data-exit')).toBe('tuck');
    // From the gap's centre (330, 442) to the count's (35, 41), at the count's width over the gap's.
    expect(['--to-x', '--to-y', '--to-scale'].map((v) => standIn.style.getPropertyValue(v))).toEqual(['-295px', '-401px', '0.5']);
    expect(count.hasAttribute(LANDING_ATTR), 'a count, not a card: it stays drawn').toBe(false);
    vi.advanceTimersByTime(EXIT_MOTIONS.tuck.ms);
    expect(canvas.querySelector('.board-departure')).toBeNull();
    handle.dispose();
  });

  it('into a hidden hand: the card, face up, flown to the newest back — and a second card to the one before it', () => {
    vi.useFakeTimers();
    const canvas = board();
    const handle = installDepartures(canvas, { onDone: () => undefined });
    canvas.querySelector('[data-zone="battlefield"] ul')!.insertAdjacentHTML('beforeend', '<li class="board-card" data-board-card="8"></li>');
    handle.snapshot();
    keepPlace(canvas);
    const gap8 = document.createElement('li');
    gap8.setAttribute(LEAVING_GAP_ATTR, '8');
    stubBox(gap8, { left: 370, top: 400, width: 60, height: 84 });
    canvas.querySelector('[data-board-card="8"]')!.replaceWith(gap8);
    const seat = document.createElement('div');
    seat.className = 'seat';
    seat.innerHTML = `<div data-player-face="" data-player-id="1"></div>
      <section data-zone="hand"><ul class="card-backs"><li class="card-back" data-card-back=""></li><li class="card-back" data-card-back=""></li></ul></section>`;
    canvas.append(seat);
    const newest = seat.querySelectorAll<HTMLElement>('.card-back')[1]!;
    handle.leave([{ departure: { ...departure('hand'), toPlayerId: 1 }, delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    expect(standIn.getAttribute('data-exit')).toBe('return');
    expect([...standIn.querySelectorAll('.board-departure__piece')].map((p) => p.firstElementChild!.className)).toEqual(['board-card']);
    expect(newest.hasAttribute(LANDING_ATTR)).toBe(true);
    expect(seat.querySelectorAll('.card-back')[0]!.hasAttribute(LANDING_ATTR)).toBe(false);
    handle.leave([{ departure: { ...departure('hand'), cardId: 8, toPlayerId: 1 }, delayMs: 0 }]);
    expect(seat.querySelectorAll('.card-back')[0]!.hasAttribute(LANDING_ATTR), 'a second card into the hand lands on the next back').toBe(true);
    vi.advanceTimersByTime(EXIT_MOTIONS.return.ms);
    expect(newest.hasAttribute(LANDING_ATTR)).toBe(false);
    handle.dispose();
  });

  it('a dissolve is drawn in the colour of what exiled it, shedding its motes, and grey for nothing', () => {
    const canvas = board();
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    keepPlace(canvas);
    handle.leave([{ departure: { ...departure('exile'), hue: 'U' }, delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    expect(standIn.getAttribute('data-colour')).toBe('U');
    expect(standIn.querySelectorAll('.board-departure__speck')).toHaveLength(EXIT_MOTIONS.dissolve.specks);
    expect(standIn.querySelectorAll('.board-departure__piece'), 'the card and its crumbs').toHaveLength(2);
    handle.dispose();
    const plain = board();
    const again = installDepartures(plain, { onDone: () => undefined });
    again.snapshot();
    keepPlace(plain);
    again.leave([{ departure: departure('exile'), delayMs: 0 }]);
    expect(plain.querySelector('.board-departure')!.hasAttribute('data-colour')).toBe(false);
    again.dispose();
  });

  it('a turned card’s stand-in is the turned card’s box: its centring margins are dropped and the stand-in moved down by them', () => {
    const canvas = board();
    const card = canvas.querySelector<HTMLElement>('[data-board-card="7"]')!;
    card.style.marginTop = '26px';
    card.style.marginBottom = '26px';
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    keepPlace(canvas);
    handle.leave([{ departure: departure('exile'), delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    expect(standIn.style.top).toBe('426px');
    for (const copy of standIn.querySelectorAll<HTMLElement>('.board-departure__piece > .board-card')) expect(copy.style.marginBlock).toBe('0px');
    handle.dispose();
  });

  it('a tapped creature that dies is drawn exactly over its own turned box, not a step below it (an Incinerate on an attacked Figure of Destiny dropped 42 px)', () => {
    vi.useFakeTimers();
    const canvas = board();
    const card = canvas.querySelector<HTMLElement>('[data-board-card="7"]')!;
    Object.assign(card.style, { width: '60px', marginTop: '42px', marginBottom: '42px' });
    card.insertAdjacentHTML('afterbegin', '<div class="board-card__face" style="width: 60px"></div>');
    // Its row slot is at 400; its margin puts its own box, the turned card, at 442.
    stubBox(card, { left: 300, top: 442, width: 60, height: 43 });
    const report = vi.fn();
    const handle = installDepartures(canvas, { onDone: () => undefined, report });
    handle.snapshot();
    handle.capture();
    keepPlace(canvas);
    handle.leave([{ departure: departure('graveyard', 'damage'), delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    expect([standIn.style.left, standIn.style.top], 'on the card, where it was drawn').toEqual(['300px', '442px']);
    handle.snapshot();
    // Its first look is with the next frame's reads, its second 250 ms after.
    vi.advanceTimersToNextFrame();
    vi.advanceTimersByTime(250);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ what: 'departure-layout', copyDx: 0, copyDy: 0 }));
    handle.dispose();
  });

  it('a turned card’s step is worked out from the row card before it left, never read off its copies once they are built (cut 3: the wipe’s second layout)', () => {
    const canvas = board();
    const card = canvas.querySelector<HTMLElement>('[data-board-card="7"]')!;
    // A card 100px wide whose face is a pile's 10px fan narrower, turned: its margins a share of the face.
    Object.assign(card.style, { width: '100px', marginTop: '27px', marginBottom: '27px' });
    card.insertAdjacentHTML('afterbegin', '<div class="board-card__face" style="width: 90px"></div>');
    // Its own box starts its step below its upright place, the row slot at 400.
    stubBox(card, { left: 300, top: 427, width: 100, height: 84 });
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    handle.capture();
    keepPlace(canvas);
    const styled = vi.spyOn(window, 'getComputedStyle');
    handle.leave([{ departure: departure('exile'), delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    // Its place is 60px wide: the copy's face is 50px, so its step is 27 × 50 / 90 = 15.
    expect(standIn.style.top, 'moved down by the copy’s own step').toBe('415px');
    expect(styled.mock.calls.filter(([el]) => standIn.contains(el)), 'no copy read').toEqual([]);
    handle.dispose();
  });

  it('a turned card with no face to measure is read off its copy, as before', () => {
    const canvas = board();
    const card = canvas.querySelector<HTMLElement>('[data-board-card="7"]')!;
    card.style.marginTop = '26px';
    stubBox(card, { left: 300, top: 426, width: 60, height: 84 });
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    handle.capture();
    keepPlace(canvas);
    const styled = vi.spyOn(window, 'getComputedStyle');
    handle.leave([{ departure: departure('exile'), delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    expect(styled.mock.calls.filter(([el]) => standIn.contains(el))).toHaveLength(1);
    expect(standIn.style.top).toBe('426px');
    handle.dispose();
  });

  it('killed by damage: seven pieces, each clipped to its shard and sent its own way, the cracks drawn over them, and falling dust', () => {
    const canvas = board();
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    keepPlace(canvas);
    handle.leave([{ departure: departure('graveyard', 'damage'), delayMs: 0 }]);
    const standIn = canvas.querySelector<HTMLElement>('.board-departure')!;
    expect(standIn.getAttribute('data-exit')).toBe('shatter');
    const pieces = [...standIn.querySelectorAll<HTMLElement>('.board-departure__piece')];
    expect(pieces).toHaveLength(EXIT_MOTIONS.shatter.pieces);
    expect(pieces.every((p) => p.style.clipPath.startsWith('polygon(')), 'each a shard').toBe(true);
    // "Its own way" is the whole displacement, not the horizontal component alone: two of seven can
    // share a rounded --dx (a coincidence of the angle and magnitude it is projected from) while still
    // flying in different directions.
    expect(new Set(pieces.map((p) => `${p.style.getPropertyValue('--dx')},${p.style.getPropertyValue('--dy')}`)).size, 'each its own way').toBe(pieces.length);
    expect(standIn.querySelectorAll('.board-departure__cracks polyline')).toHaveLength(EXIT_MOTIONS.shatter.pieces);
    expect(standIn.querySelectorAll('.board-departure__speck')).toHaveLength(EXIT_MOTIONS.shatter.specks);
    handle.dispose();
  });

  it('a board wipe shares one budget of shards and specks: four shattering at once draw about two shatters’ worth, each still a shatter', () => {
    const canvas = document.createElement('div');
    canvas.innerHTML = `<div data-zone="battlefield"><ul>${[7, 8, 9, 10].map((id) => `<li class="board-card" data-board-card="${id}"><span class="name">C${id}</span></li>`).join('')}</ul></div><div data-board-overlay=""></div>`;
    stubBox(canvas.querySelector<HTMLElement>('[data-board-overlay]')!, { left: 0, top: 0, width: 1000, height: 800 });
    document.body.append(canvas);
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    for (const id of [7, 8, 9, 10]) {
      const gap = document.createElement('li');
      gap.setAttribute(LEAVING_GAP_ATTR, String(id));
      stubBox(gap, { left: id * 70, top: 400, width: 60, height: 84 });
      canvas.querySelector(`[data-board-card="${id}"]`)!.replaceWith(gap);
    }
    handle.leave([7, 8, 9, 10].map((id) => ({ departure: { ...departure('graveyard', 'damage'), cardId: id, card: { id } as BoardCard }, delayMs: 0 })));
    const standIns = [...canvas.querySelectorAll<HTMLElement>('.board-departure')];
    expect(standIns.map((w) => w.getAttribute('data-exit'))).toEqual(['shatter', 'shatter', 'shatter', 'shatter']);
    const pieces = standIns.map((w) => w.querySelectorAll('.board-departure__piece').length);
    expect(Math.min(...pieces), 'each still breaks').toBeGreaterThanOrEqual(3);
    expect(pieces.reduce((a, b) => a + b, 0), 'every shard is a whole copy of its card: about two shatters’ worth in all').toBeLessThanOrEqual(2 * EXIT_MOTIONS.shatter.pieces);
    const specks = canvas.querySelectorAll('.board-departure__speck').length;
    expect(specks, 'about one budget of dust, not four shatters’').toBeLessThan(2 * EXIT_MOTIONS.shatter.specks);
    handle.dispose();
  });

  it('a shatter while the board is already full of particles (a crash’s rocks, an impact’s sparks) throws only its floor of dust', () => {
    const canvas = board();
    claimParticles(canvas.querySelector('[data-board-overlay]')!, PARTICLE_BUDGET, 4, Date.now(), Date.now() + 5000);
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    keepPlace(canvas);
    handle.leave([{ departure: departure('graveyard', 'damage'), delayMs: 0 }]);
    expect(canvas.querySelectorAll('.board-departure__speck')).toHaveLength(6);
    handle.dispose();
  });

  it('dispose takes every copy down', () => {
    const canvas = board();
    const handle = installDepartures(canvas, { onDone: () => undefined });
    handle.snapshot();
    keepPlace(canvas);
    handle.leave([{ departure: departure('exile'), delayMs: 0 }]);
    expect(canvas.querySelector('.board-departure[data-exit="dissolve"]')).not.toBeNull();
    handle.dispose();
    expect(canvas.querySelector('.board-departure')).toBeNull();
  });
});

describe('specks', () => {
  it('a card always comes apart the same way, each mote leaving as the edge passes it, from the bottom left corner on', () => {
    expect(specks(7, 28)).toEqual(specks(7, 28));
    expect(specks(7, 28)).not.toEqual(specks(8, 28));
    for (const s of specks(7, 28)) {
      expect(s.at).toBeGreaterThanOrEqual(0);
      expect(s.at).toBeLessThanOrEqual(DISSOLVE_SWEEP);
      expect(s.at).toBeCloseTo(((s.x + 1 - s.y) / 2) * DISSOLVE_SWEEP);
      expect(s.dy, 'up and away').toBeLessThan(0);
    }
  });
});

describe('shards', () => {
  it('a card always breaks the same way: cracks from one point out to its edges, one shard between each two, every shard falling', () => {
    expect(shards(7, 7)).toEqual(shards(7, 7));
    const { clips, cracks, parts } = shards(7, 7);
    expect([clips.length, cracks.length, parts.length]).toEqual([7, 7, 7]);
    const start = cracks.map((c) => c.split(' ')[0]);
    expect(new Set(start).size, 'every crack runs from one point').toBe(1);
    for (const c of cracks) {
      const [x, y] = c.split(' ').at(-1)!.split(',').map(Number);
      expect(x === 0 || x === 100 || y === 0 || y === 100 || Math.abs(x! - 100) < 0.05 || Math.abs(y! - 100) < 0.05 || x! < 0.05 || y! < 0.05, `${c} ends on an edge`).toBe(true);
    }
    for (const p of parts) expect(p.dy, 'it falls').toBeGreaterThan(0);
  });
});

describe('dissolveSweep: the window that eats a dissolving card moves on the compositor and always covers what is left', () => {
  /** Where a card point sits along the sweep (`p0`), and whether the window still holds it after `d` px. */
  const at = (g: ReturnType<typeof dissolveSweep>, w: number, h: number, x: number, y: number, d: number) => {
    const ux = w / g.diag;
    const uy = h / g.diag;
    const bh = g.pad + h + g.margin;
    // The point in the window's own box (card at margin, pad), with the window moved d along the sweep.
    const lx = g.margin + x - d * ux;
    const ly = g.pad + y + d * uy;
    const p0 = (g.margin + x) * ux + (bh - (g.pad + y)) * uy;
    return { ahead: p0 - d > g.edge, inside: lx >= -0.01 && ly <= bh + 0.01 };
  };

  for (const [w, h] of [
    [100, 140],
    [140, 100],
    [64, 88],
    [180, 120],
  ] as const) {
    it(`a ${w}×${h} card: whole at the start, gone at the end, never uncovered while still drawn`, () => {
      const g = dissolveSweep(w, h);
      expect(g.sweepX).toBeCloseTo((g.travel * w) / g.diag);
      expect(g.sweepY).toBeCloseTo((-g.travel * h) / g.diag);
      for (let i = 0; i <= 10; i++)
        for (let j = 0; j <= 10; j++) {
          const x = (w * i) / 10;
          const y = (h * j) / 10;
          expect(at(g, w, h, x, y, 0).ahead, `(${x},${y}) whole at the start`).toBe(true);
          expect(at(g, w, h, x, y, g.travel).ahead, `(${x},${y}) eaten at the end`).toBe(false);
          for (let k = 0; k <= 40; k++) {
            const p = at(g, w, h, x, y, (g.travel * k) / 40);
            if (p.ahead) expect(p.inside, `(${x},${y}) at ${k}/40 is still drawn, so the window holds it`).toBe(true);
          }
        }
    });
  }
});

describe('placeOver', () => {
  it('places a stand-in over a client box in the overlay\'s own coordinates, its height and --card-w only when asked', () => {
    const el = document.createElement('div');
    placeOver(el, { left: 130, top: 90, width: 70, height: 98 }, { left: 100, top: 40 });
    expect([el.style.left, el.style.top, el.style.width, el.style.height, el.style.getPropertyValue('--card-w')]).toEqual(['30px', '50px', '70px', '', '']);
    placeOver(el, { left: 130, top: 90, width: 70, height: 98 }, { left: 100, top: 40 }, { sized: true, card: true });
    expect([el.style.height, el.style.getPropertyValue('--card-w')]).toEqual(['98px', '70px']);
  });
});
