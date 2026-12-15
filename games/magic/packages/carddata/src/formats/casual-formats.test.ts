/*
 * `casual-formats.generated.ts` is Forge's Canadian Highlander file, transcribed.
 *
 * The first block regenerates it in memory from an initialised Forge checkout —
 * the repo's own `forge/`, or `$CARDTABLE_FORGE_RES/formats` where a worktree
 * names its pinned tree that way — and fails on any difference, so a pin bump
 * that moves the points list fails here until the file is regenerated. Without
 * a checkout it is skipped, and its title says so. The second block pins what
 * the committed data says, and always runs.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { CANADIAN_HIGHLANDER, COMMANDER, DUEL_COMMANDER, OATHBREAKER, CASUAL_FORMATS_FORGE_COMMIT } from './casual-formats.generated.ts';
import { DEFAULT_FORMATS_DIR, casualFormatsText, forgeCommitOf, hasCasualFormats, parseFormatFile } from './gen-format-history.ts';

const res = process.env.CARDTABLE_FORGE_RES;
const formatsDir = [DEFAULT_FORMATS_DIR, ...(res === undefined || res === '' ? [] : [join(res, 'formats')])].find(hasCasualFormats);

describe.skipIf(formatsDir === undefined)('the generated file against Forge (skipped: no initialised forge/ and no CARDTABLE_FORGE_RES)', () => {
  it('is exactly what the generator writes from that checkout', () => {
    const dir = formatsDir as string;
    const committed = readFileSync(join(import.meta.dirname, 'casual-formats.generated.ts'), 'utf8');
    expect(casualFormatsText(dir, forgeCommitOf(dir))).toBe(committed);
  });
});

describe('Canadian Highlander, as committed', () => {
  it('is singleton, 100 cards, 10 points, with Forge\'s points and Vintage\'s banned list', () => {
    expect(CASUAL_FORMATS_FORGE_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    const { deck } = CANADIAN_HIGHLANDER;
    const points = deck.points ?? {};
    expect([deck.minMain, deck.maxCopies, deck.maxPoints]).toEqual([100, 1, 10]);
    expect(points['Black Lotus']).toBe(7);
    expect(points['Sol Ring']).toBe(3);
    expect(Object.values(points).every((n) => Number.isInteger(n) && n >= 1)).toBe(true);
    expect(deck.banned).toContain('Shahrazad');
    expect(new Set(deck.banned).size).toBe(deck.banned.length);
    expect(CANADIAN_HIGHLANDER.bannedSource).toBe('Sanctioned/Vintage.txt');
  });
});

describe('the command zone formats, as committed', () => {
  it('Commander is 100 singleton with a commander, Forge\'s banned list', () => {
    expect(COMMANDER.deck).toMatchObject({ minMain: 100, maxMain: 100, maxSideboard: 10, maxCopies: 1, command: 'commander' });
    expect(COMMANDER.deck.banned).toContain('Dockside Extortionist');
    expect(COMMANDER.startingLife).toBeUndefined();
  });

  it("Duel Commander is Commander's shape at 20 life, Vintage's banned list plus its own, and its banned-as-commander list", () => {
    expect(DUEL_COMMANDER.deck).toMatchObject({ minMain: 100, maxMain: 100, maxCopies: 1, command: 'commander' });
    expect(DUEL_COMMANDER.startingLife).toBe(20);
    expect(DUEL_COMMANDER.deck.banned).toEqual(expect.arrayContaining(['Shahrazad', 'Sol Ring', 'Ragavan, Nimble Pilferer']));
    expect(DUEL_COMMANDER.deck.banned).not.toContain('Dockside Extortionist');
    expect(DUEL_COMMANDER.deck.bannedAsCommander).toContain('Edgar Markov');
    expect(new Set(DUEL_COMMANDER.deck.banned).size).toBe(DUEL_COMMANDER.deck.banned.length);
  });

  it('Oathbreaker is 60 singleton with an Oathbreaker and its spell', () => {
    expect(OATHBREAKER.deck).toMatchObject({ minMain: 60, maxMain: 60, maxCopies: 1, command: 'oathbreaker' });
  });
});

describe("the format file reader's deck rules", () => {
  it('reads Singleton, MinDeckSize, MaxPoints and Points as Forge splits them', () => {
    const parsed = parseFormatFile(
      ['[format]', 'Name:Test', 'CardPool:Vintage', 'Singleton:true', 'MinDeckSize:100', 'MaxPoints:10', 'Points:A=1; B, the C=2; Fire // Ice=3'].join('\n'),
    );
    expect(parsed).toMatchObject({ cardPool: 'Vintage', singleton: true, minDeckSize: 100, maxPoints: 10, points: { A: 1, 'B, the C': 2, 'Fire // Ice': 3 } });
  });

  it('refuses a points entry that is not Name=Points rather than drop it', () => {
    expect(() => parseFormatFile('Name:Test\nPoints:A=1; B')).toThrow('Points entry "B" is not Name=Points');
    expect(() => parseFormatFile('Name:Test\nMaxPoints:ten')).toThrow('not a whole number');
  });

  it('reads a file without them as no deck rules', () => {
    expect(parseFormatFile('Name:Vintage\nSets:LEA')).toMatchObject({ cardPool: null, singleton: false, minDeckSize: null, maxPoints: null, points: {} });
  });
});
