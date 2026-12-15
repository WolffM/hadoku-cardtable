/**
 * `readCardList` over what people paste: one export from each place a list comes from, as that
 * place writes it.
 */
import { describe, expect, it } from 'vitest';

import { readCardList, type ListBoard } from './card-list.ts';

/** `board count name [set]`, one string a line: easy to read in a failure. */
const read = (text: string, deck = true): string[] =>
  readCardList(text, { deck }).lines.map((l) => `${l.board} ${String(l.count)} ${l.name}${l.set === null ? '' : ` [${l.set}]`}`);

const boards = (text: string): Record<ListBoard, number> => {
  const n: Record<ListBoard, number> = { main: 0, sideboard: 0, command: 0, maybe: 0 };
  for (const l of readCardList(text, { deck: true }).lines) n[l.board] += l.count;
  return n;
};

describe('readCardList — one export from each source', () => {
  it("MTGO's .txt: a blank line, then the sideboard with no heading", () => {
    const mtgo = ['4 Monastery Swiftspear', '4 Lightning Bolt', '4 Lava Spike', '20 Mountain', '', '3 Smash to Smithereens', '2 Pyroclasm', ''].join('\r\n');
    expect(read(mtgo)).toEqual(['main 4 Monastery Swiftspear', 'main 4 Lightning Bolt', 'main 4 Lava Spike', 'main 20 Mountain', 'sideboard 3 Smash to Smithereens', 'sideboard 2 Pyroclasm']);
  });

  it("Arena's export: Deck and Sideboard sections, each line's printing, the About section's name", () => {
    const arena = [
      'About',
      'Name Mono Red Aggro',
      '',
      'Deck',
      '4 Monastery Swiftspear (KTK) 118',
      '4 Lightning Bolt (STA) 42',
      '20 Mountain (ZNR) 381',
      '',
      'Sideboard',
      '3 Abrade (DMU) 114',
    ].join('\n');
    const list = readCardList(arena, { deck: true });
    expect(list.name).toBe('Mono Red Aggro');
    expect(read(arena)).toEqual(['main 4 Monastery Swiftspear [KTK]', 'main 4 Lightning Bolt [STA]', 'main 20 Mountain [ZNR]', 'sideboard 3 Abrade [DMU]']);
  });

  it("Arena's companion is read once, in the sideboard, though Arena lists it twice", () => {
    const arena = ['Companion', '1 Lurrus of the Dream-Den (IKO) 226', '', 'Deck', '4 Ragavan, Nimble Pilferer (MH2) 138', '', 'Sideboard', '1 Lurrus of the Dream-Den (IKO) 226', '2 Abrade (DMU) 114'].join('\n');
    expect(read(arena)).toEqual(['main 4 Ragavan, Nimble Pilferer [MH2]', 'sideboard 1 Lurrus of the Dream-Den [IKO]', 'sideboard 2 Abrade [DMU]']);
    expect(read(['Companion', '1 Lurrus of the Dream-Den (IKO) 226', '', 'Deck', '4 Ragavan, Nimble Pilferer (MH2) 138'].join('\n'))).toEqual([
      'sideboard 1 Lurrus of the Dream-Den [IKO]',
      'main 4 Ragavan, Nimble Pilferer [MH2]',
    ]);
  });

  it("Moxfield's plain text: a SIDEBOARD: heading, foil and etched finishes, an alphanumeric collector number", () => {
    const moxfield = ['1 Sol Ring (CMR) 472 *F*', '1 Arcane Signet (PLST) ELD-331 *E*', '1 Brainstorm (STA) 13', '', 'SIDEBOARD:', '2 Pyroblast (ICE) 213'].join('\n');
    expect(read(moxfield)).toEqual(['main 1 Sol Ring [CMR]', 'main 1 Arcane Signet [PLST]', 'main 1 Brainstorm [STA]', 'sideboard 2 Pyroblast [ICE]']);
  });

  it("Moxfield's commander export: the commander is in the command zone", () => {
    expect(read(['Commander', "1 Atraxa, Praetors' Voice (2X2) 190", '', 'Deck', '1 Sol Ring (CMR) 472'].join('\n'))).toEqual(["command 1 Atraxa, Praetors' Voice [2X2]", 'main 1 Sol Ring [CMR]']);
  });

  it("MTGGoldfish's and TappedOut's `4x` counts and `SB:` lines", () => {
    expect(read(['4x Lightning Bolt', '4X Chain Lightning', '2 x Fireblast', 'SB: 2 Pyroblast', 'SB:1x Red Elemental Blast'].join('\n'))).toEqual([
      'main 4 Lightning Bolt',
      'main 4 Chain Lightning',
      'main 2 Fireblast',
      'sideboard 2 Pyroblast',
      'sideboard 1 Red Elemental Blast',
    ]);
  });

  it("Archidekt's categories and labels: a Sideboard or Maybeboard category says the board", () => {
    const archidekt = ['1x Sol Ring (c21) 263 [Ramp]', "1x Atraxa, Praetors' Voice (2x2) 190 [Commander{top}]", '1x Pyroblast (ice) 213 [Sideboard] ^Have,#37d67a^', '1x Mana Crypt (2xm) 270 [Maybeboard]'].join('\n');
    expect(read(archidekt)).toEqual(['main 1 Sol Ring [C21]', "command 1 Atraxa, Praetors' Voice [2X2]", 'sideboard 1 Pyroblast [ICE]', 'maybe 1 Mana Crypt [2XM]']);
  });

  it("Forge's .dck: [metadata]'s name, [Main], [Sideboard], [Commander]; other sections read past", () => {
    const dck = ['[metadata]', 'Name=Mono Red', 'Description=fast', '[Commander]', '1 Krenko, Mob Boss|M13', '[Main]', '4 Lightning Bolt|M10', '20 Mountain|ZNR|1', '[Sideboard]', '3 Abrade|DMU', '[Planes]', '1 Akoum|HOP'].join('\n');
    const list = readCardList(dck, { deck: true });
    expect(list.name).toBe('Mono Red');
    expect(read(dck)).toEqual(['command 1 Krenko, Mob Boss [M13]', 'main 4 Lightning Bolt [M10]', 'main 20 Mountain [ZNR]', 'sideboard 3 Abrade [DMU]']);
  });

  it("XMage's .dck: NAME:, [SET:number] printings, SB: lines, and its LAYOUT lines read past", () => {
    const xmage = ['NAME:Burn', '4 [M10:146] Lightning Bolt', '20 [ZNR:381] Mountain', 'SB: 3 [DMU:114] Abrade', 'LAYOUT MAIN:(1,6)(CMC,false,50)|([M10:146])', 'LAYOUT SIDEBOARD:(1,1)(NONE,false,50)|([DMU:114])'].join('\n');
    const list = readCardList(xmage, { deck: true });
    expect(list.name).toBe('Burn');
    expect(read(xmage)).toEqual(['main 4 Lightning Bolt [M10]', 'main 20 Mountain [ZNR]', 'sideboard 3 Abrade [DMU]']);
  });

  it('a hand-typed list: bare names, comments, and // or # headings', () => {
    const typed = ['// Burn', 'Lightning Bolt', '# creatures', '3 Goblin Guide', '; nothing', '', '// Sideboard', '2 Smash to Smithereens'].join('\n');
    expect(read(typed)).toEqual(['main 1 Lightning Bolt', 'main 3 Goblin Guide', 'sideboard 2 Smash to Smithereens']);
  });
});

describe('readCardList — what a line keeps and what it drops', () => {
  it('keeps a name with brackets of its own, a split bar or a comma', () => {
    expect(read('1 B.F.M. (Big Furry Monster)\n1 Fire // Ice (MH2) 290\n1 Borrowing 100,000 Arrows')).toEqual(['main 1 B.F.M. (Big Furry Monster)', 'main 1 Fire // Ice [MH2]', 'main 1 Borrowing 100,000 Arrows']);
  });

  it('a name that starts with an X is not a count of x', () => {
    expect(read('1 Xenagos, God of Revels\n2x Xathrid Necromancer')).toEqual(['main 1 Xenagos, God of Revels', 'main 2 Xathrid Necromancer']);
  });

  it('says which pasted line each card came from, as pasted', () => {
    const lines = readCardList('Deck\n\n  4x Lightning Bolt (STA) 42  \nSB: 1 Abrade', { deck: true }).lines;
    expect(lines.map((l) => [l.at, l.text])).toEqual([
      [2, '4x Lightning Bolt (STA) 42'],
      [3, 'SB: 1 Abrade'],
    ]);
  });

  it('more than one blank-line gap is a list grouped by blank lines, not a sideboard', () => {
    expect(boards('4 Goblin Guide\n4 Monastery Swiftspear\n\n4 Lightning Bolt\n\n20 Mountain')).toEqual({ main: 32, sideboard: 0, command: 0, maybe: 0 });
  });

  it('a heading turns the blank-line sideboard off', () => {
    expect(boards('Deck\n4 Goblin Guide\n\n4 Lightning Bolt')).toEqual({ main: 8, sideboard: 0, command: 0, maybe: 0 });
  });

  it('a cube list reads blank lines as nothing, and Cube Cobra’s # maybeboard as off the cube', () => {
    expect(read('Forest\n\nIsland\n# maybeboard\nSwamp', false)).toEqual(['main 1 Forest', 'main 1 Island', 'maybe 1 Swamp']);
  });

  it('reads nothing from a list of nothing', () => {
    expect(readCardList('\n# just a comment\nDeck\n\nSideboard\n')).toEqual({ name: null, lines: [] });
  });
});
