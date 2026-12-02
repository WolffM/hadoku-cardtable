/*
 * The library, checked without the corpus.
 *
 * `$CARDTABLE_SCRYFALL_DIR/cards.jsonl` is 183 MB, outside the repo and absent in CI,
 * so these tests run against `decks/pools/*.generated.json` — pools computed by
 * `build-pool-fixture.ts` from that corpus and committed. Nothing here is
 * conditional and nothing here skips: a test that stands down when its data is
 * missing is a green gate that checks nothing, and this repo has found five of
 * those. The real-corpus run is `validate-library.ts`, by hand, and its result
 * is reported rather than asserted.
 *
 * Reading files is allowed here and nowhere else in this package: test files
 * are node programs (`index.ts`'s last paragraph), and the modules under test
 * take text.
 *
 * ## Wave 34: nine power-summer eras
 *
 * This file used to pin eight mid-season tournament collections and 49 decks.
 * The library is now nine eras, one per year 2008-2016, 96 decks chosen for
 * colour and style spread rather than a hand-picked Top 8 — `catalog.ts`'s
 * header and `docs/planning/deck-selection/` have the full story. The tests
 * below are the same shape, generalised from "one named collection" to "every
 * collection in `LIBRARY`", because there is no longer one collection worth
 * singling out.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { formatAtFamily } from '@hadoku/carddata/formats';

import { poolNameKeys } from '../format.ts';
import { writePrebuiltDeck } from '../prebuilt.ts';
import {
  LIBRARY,
  POOL_FIXTURE_KEYS,
  deckPath,
  libraryDeckPaths,
  poolFixturePath,
  type FormatFamily,
  type LibraryCollection,
  type LibraryEntry,
} from './catalog.ts';
import { deckCostsModule, libraryCardCosts, libraryCardNames } from './build-deck-costs.ts';
import { LIBRARY_CARD_COSTS } from './deck-costs.generated.ts';
import {
  LibraryDeckError,
  libraryIssues,
  libraryPoolMismatch,
  loadLibraryDeck,
  type LibraryDeck,
} from './library.ts';
import {
  parsePoolFixture,
  poolFromFixture,
  PoolFixtureError,
  type PoolFixture,
} from './pool-fixture.ts';

/** `games/magic/packages/deck/src/library` → the repo root. */
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..');

function read(repoRelative: string): string {
  return readFileSync(join(REPO_ROOT, repoRelative), 'utf8');
}

/**
 * A frozen pool, read once for the file: the 92 fixtures are 80 MB of JSON, and the tests below ask for
 * the same ones over and over (one per deck, and three tests each read every one).
 */
const parsedPools = new Map<string, PoolFixture>();
function fixture(date: string, family: FormatFamily = 'standard'): PoolFixture {
  const path = poolFixturePath(date, family);
  let parsed = parsedPools.get(path);
  if (parsed === undefined) {
    parsed = parsePoolFixture(JSON.parse(read(path)));
    parsedPools.set(path, parsed);
  }
  return parsed;
}

/**
 * The budget of a test that reads every frozen pool, since whichever runs first parses all of them itself:
 * 1.3 s on a quiet host for 51 MB, past the default 5 s on a busy one, and 9.8 s at 15% of a core (80 MB
 * since Vintage joined: about half as long again). Three times the 51 MB figure still covers it.
 */
const EVERY_POOL_MS = 30_000;

/** Every deck in the library, with the collection it is filed under. */
const ALL_DECKS = LIBRARY.flatMap((c) => c.decks.map((entry) => ({ collection: c, entry })));

function libraryDeckOf(collection: LibraryCollection, entry: LibraryEntry): LibraryDeck {
  return loadLibraryDeck(read(deckPath(collection, entry)));
}

function sectionCount(deck: LibraryDeck, section: string): number {
  return (deck.file.sections.get(section) ?? []).reduce((sum, e) => sum + e.count, 0);
}

/** `Caw-Blade (Marcello Calvetta)` → `Caw-Blade`. The file's own `Name` is the copy that counts. */
function archetypeOf(deck: LibraryDeck): string {
  const matched = /^(.*) \([^()]+\)$/.exec(deck.name);
  if (matched === null) throw new Error(`deck name "${deck.name}" is not "Archetype (Player)"`);
  return matched[1] as string;
}

const CITATION = /^https:\/\/www\.mtgtop8\.com\/event\?e=\d+&d=\d+&f=(ST|MO|LE|VI)$/;

/**
 * Two provenance classes in the library, and the assertions that name a source
 * follow the source:
 *
 *   - selection decks — transcribed by `build-library.ts` from a deck the
 *     selection chose, cited to mtgtop8's own event/deck ids;
 *   - tournament decks — transcribed by `build-tournament-library.ts` from a
 *     whole event's `MTG_decklistcache` JSON, cited to the deck's own anchor
 *     on the event page (mtgo.com today; the cache's `AnchorUri` is the
 *     source's own pointer and the event's host is not ours to assume).
 *
 * A tournament deck forging the selection's citation shape would be a deck
 * claiming a source it did not have — exactly what a citation is there to
 * prevent — so the class is read off the collection's own id prefix instead.
 */
const TOURNAMENT_COLLECTION = /^tournament-/;
const isTournamentCollection = (c: LibraryCollection): boolean => TOURNAMENT_COLLECTION.test(c.id);
/** mtgo.com (or another event host) deck-anchor URL, the cache's own pointer. */
const TOURNAMENT_CITATION = /^https?:\/\/\S+#deck_\S+$/;

/* ── a deck to tamper with, picked once and reused by name ──────────────── */

// Looked up by id rather than `LIBRARY[0]` — wave 48 §T put 2003-2007 ahead of
// 2008 in catalog order (oldest first), so the index that used to BE 2008 no
// longer is.
const POWER_SUMMER_2008 = LIBRARY.find((c) => c.id === 'power-summer-2008') as LibraryCollection;
const RED_DECK_WINS = POWER_SUMMER_2008.decks.find((d) => d.id === 'power-2008-1-michael-jacob-red-deck-wins')!;
const POWER_1995 = LIBRARY.find((c) => c.id === 'power-summer-1995') as LibraryCollection;
function redDeckWinsText(): string {
  return read(deckPath(POWER_SUMMER_2008, RED_DECK_WINS));
}

describe('every collection: catalog, files and citations agree', () => {
  it.each(LIBRARY.map((c) => c.id))('%s lists every .dck in its directory, and no others', (id) => {
    const c = LIBRARY.find((x) => x.id === id) as LibraryCollection;
    const onDisk = readdirSync(join(REPO_ROOT, c.directory))
      .filter((f) => f.endsWith('.dck'))
      .sort();
    expect(onDisk).toEqual(c.decks.map((d) => d.file).sort());
  });

  it.each(ALL_DECKS.map(({ collection, entry }) => [collection.id, entry.id] as const))(
    '%s / %s is filed under its collection, cites its event, and is a legal size',
    (collectionId, entryId) => {
      const c = LIBRARY.find((x) => x.id === collectionId) as LibraryCollection;
      const entry = c.decks.find((d) => d.id === entryId) as LibraryEntry;
      const deck = libraryDeckOf(c, entry);
      expect(deck.format).toBe(c.format);
      expect(deck.date).toBe(c.date);
      if (isTournamentCollection(c)) {
        expect(deck.citation).toMatch(TOURNAMENT_CITATION);
        expect(deck.provenance).toMatch(/Transcribed from MTG_decklistcache \(/);
      } else {
        expect(deck.citation).toMatch(CITATION);
        expect(deck.provenance).toMatch(/Transcribed from mtgtop8 deck \d+\.$/);
        // The citation and the provenance name the same mtgtop8 deck.
        const cited = /&d=(\d+)&/.exec(deck.citation)?.[1];
        expect(deck.provenance).toContain(`mtgtop8 deck ${String(cited)}.`);
      }
      // 60 is a minimum, not a target — a handful of these decks registered 61.
      expect(sectionCount(deck, 'main')).toBeGreaterThanOrEqual(60);
      expect(sectionCount(deck, 'sideboard')).toBeLessThanOrEqual(15);
      expect(writePrebuiltDeck(deck)).toBe(read(deckPath(c, entry)));
    },
  );
});

describe('every deck loads, with a citation, an archetype and a pilot', () => {
  it.each(ALL_DECKS.map(({ collection, entry }) => [collection.id, entry.id] as const))(
    '%s / %s',
    (collectionId, entryId) => {
      const c = LIBRARY.find((x) => x.id === collectionId) as LibraryCollection;
      const entry = c.decks.find((d) => d.id === entryId) as LibraryEntry;
      const deck = libraryDeckOf(c, entry);
      expect(deck.name.length).toBeGreaterThan(0);
      if (isTournamentCollection(c)) {
        expect(deck.citation).toMatch(TOURNAMENT_CITATION);
        expect(deck.provenance).toMatch(/Transcribed from MTG_decklistcache \(/);
        // The pilot is the cache's own player string; the name carries it too.
        expect(deck.pilot.trim().length).toBeGreaterThan(0);
        expect(deck.name).toContain(deck.pilot);
      } else {
        expect(deck.citation).toMatch(CITATION);
        expect(deck.provenance).toMatch(/Transcribed from mtgtop8 deck \d+\.$/);
        expect(deck.archetype.trim().length).toBeGreaterThan(0);
        expect(deck.pilot.trim().length).toBeGreaterThan(0);
        // The name is the two, as `build-library.ts` writes it: one source, never parsed back.
        expect(deck.name).toBe(`${deck.archetype} (${deck.pilot})`);
      }
    },
  );
});

describe('the committed pool fixtures', () => {
  it('agree with the rotation table about which snapshot was in force, for every family', { timeout: EVERY_POOL_MS }, () => {
    // The fixture's card list needs the corpus; its FORMAT block does not —
    // `formatAtFamily` answers from the committed rotation table alone. So
    // this is the one join that can be checked in CI, and it is the join that
    // would break if a fixture were regenerated for the wrong date or family.
    for (const { family, date } of POOL_FIXTURE_KEYS) {
      const frozen = fixture(date, family);
      const live = formatAtFamily(family, date);
      const label = `${family} ${date}`;
      expect(live.ok, label).toBe(true);
      if (!live.ok) continue;
      expect(frozen.name, label).toBe(live.name);
      expect(frozen.effective, label).toBe(live.effective);
      expect(frozen.source, label).toBe(live.source);
      expect(frozen.sets, label).toEqual([...live.setList]);
      expect(frozen.banned, label).toEqual([...live.banned]);
    }
  });

  it('is exactly one fixture per catalogued collection, even where two families share a date', () => {
    // Modern/Legacy eras are pinned to Standard's own dates (Settled), so the
    // DATE alone is not unique across the library — (family, date) is.
    expect(POOL_FIXTURE_KEYS).toEqual(LIBRARY.map((c) => ({ family: c.family, date: c.date })));
    expect(new Set(POOL_FIXTURE_KEYS.map((k) => `${k.family}:${k.date}`)).size).toBe(LIBRARY.length);
  });

  it('the 2011 pool carries the Jace/Stoneforge ban this era’s window crosses', () => {
    const frozen = fixture('2011-07-15');
    expect(frozen.name).toBe('Standard (M12)');
    expect(frozen.banned).toEqual(['Jace, the Mind Sculptor', 'Stoneforge Mystic']);
    for (const banned of frozen.banned) expect(frozen.cards).not.toContain(banned);
  });

  it('refuses a fixture that is missing fields, naming every one', () => {
    expect(() => parsePoolFixture({ date: '2008-07-25' })).toThrow(PoolFixtureError);
    try {
      parsePoolFixture({ date: '2008-07-25' });
      expect.unreachable('a fixture with one field should not parse');
    } catch (error) {
      const message = (error as Error).message;
      for (const key of ['name', 'effective', 'source', 'sets', 'banned', 'cards']) {
        expect(message).toContain(`\`${key}\``);
      }
    }
  });

  it('refuses an empty pool, which passes every shape check and fails every deck', () => {
    const empty = { ...fixture(LIBRARY[0]!.date), cards: [] };
    expect(() => parsePoolFixture(empty)).toThrow(/`cards` is empty/);
  });
});

describe('validating the library against its own pool', () => {
  // One test per deck, named, so a list that stops validating fails by name.
  it.each(ALL_DECKS.map(({ collection, entry }) => [collection.id, entry.id] as const))(
    '%s / %s is legal in its own era\'s frozen pool',
    (collectionId, entryId) => {
      const c = LIBRARY.find((x) => x.id === collectionId) as LibraryCollection;
      const entry = c.decks.find((d) => d.id === entryId) as LibraryEntry;
      const pool = poolFromFixture(fixture(c.date, c.family));
      expect(pool.name).toBe(c.format);
      const deck = libraryDeckOf(c, entry);
      expect(libraryPoolMismatch(deck, pool)).toBeNull();
      expect(libraryIssues(deck, pool).map((i) => i.message)).toEqual([]);
    },
  );

  it('says so when the pool is for a different format', () => {
    const deck = libraryDeckOf(POWER_SUMMER_2008, RED_DECK_WINS);
    const laterPool = poolFromFixture(fixture('2011-07-15'));
    expect(libraryPoolMismatch(deck, laterPool)).toBe(
      'deck "Red Deck Wins (Michael Jacob)" is built for "Standard (EVE)" as of 2008-07-25, but the pool supplied is "Standard (M12)"',
    );
  });
});

describe('the failure path, named card by card', () => {
  /**
   * Real cross-era data, not a tampered list: 2010's UG Polymorph (Antoine
   * Ruel) plays four Jace, the Mind Sculptor, legal in `Standard (M11)`
   * (2010-07-16). Checked against `Standard (M12)` (2011-07-15), a year on, it
   * is illegal twice over — genuinely, not by invention: Essence Scatter and
   * Polymorph were M10 cards that had rotated out by then, and the Jace that
   * survived rotation was banned the same day M12 took effect. A deck that
   * ages out this way across two real rules changes is worth more here than a
   * tampered list with one fault.
   */
  it('reports a real card as banned, and rotation-illegal, when checked against a LATER era', () => {
    const c2010 = LIBRARY.find((x) => x.id === 'power-summer-2010') as LibraryCollection;
    const ugPolymorph = c2010.decks.find((d) => d.id === 'power-2010-3-antoine-ruel-ug-polymorph') as LibraryEntry;
    const deck = libraryDeckOf(c2010, ugPolymorph);
    expect(sectionCount(deck, 'main')).toBeGreaterThanOrEqual(60);

    const laterPool = poolFromFixture(fixture('2011-07-15'));
    const issues = libraryIssues(deck, laterPool);
    expect(issues.map((i) => [i.kind, i.message])).toEqual([
      ['not-in-pool', 'plays 1x Essence Scatter, which is not in Standard (M12)'],
      ['not-in-pool', 'plays 4x Polymorph, which is not in Standard (M12)'],
      ['banned', 'plays 4x Jace, the Mind Sculptor, which Standard (M12) bans'],
    ]);
  });

  it('reports which card is not in the pool, and that it is not a ban', () => {
    // Derived from a real list rather than invented, so what is being tested is
    // one swapped card and not a hand-built deck's shape. Birthing Pod is New
    // Phyrexia: legal from 2011-05-13, three years after this 2008 deck.
    const original = redDeckWinsText();
    const tampered = original.replace('4 Skred|CSP', '4 Birthing Pod|NPH');
    expect(tampered).not.toBe(original);

    const pool2008 = fixture('2008-07-25');
    const pool2012 = fixture('2012-07-13');
    expect(pool2008.cards).not.toContain('Birthing Pod');
    expect(pool2012.cards).toContain('Birthing Pod');

    const issues = libraryIssues(loadLibraryDeck(tampered), poolFromFixture(pool2008));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.kind).toBe('not-in-pool');
    expect(issues[0]!.cardName).toBe('Birthing Pod');
    expect(issues[0]!.count).toBe(4);
    expect(issues[0]!.message).toBe('plays 4x Birthing Pod, which is not in Standard (EVE)');
  });

  // Type 2 kept a restricted list until 1996, and until 1995-11 allowed one of each
  // legendary card. Both ride in the era's fixture as `restricted`, so the gate holds
  // a 1995 deck to them the way the selection did.
  it.each([
    ['1 Ivory Tower|4E', '2 Ivory Tower|4E', 'Ivory Tower'],
    ['1 Channel|4E', '2 Nicol Bolas|CHR', 'Nicol Bolas'],
  ])('holds a 1995 deck to Type 2’s one-copy rules: %s → %s', (from, to, name) => {
    const original = read(deckPath(POWER_1995, POWER_1995.decks.find((d) => d.file === '1-mark-justice-gruul-aggro.dck')!));
    const tampered = original.replace(from, to);
    expect(tampered).not.toBe(original);
    const pool = poolFromFixture(fixture(POWER_1995.date));
    expect(libraryIssues(loadLibraryDeck(original), pool)).toEqual([]);
    const issues = libraryIssues(loadLibraryDeck(tampered), pool);
    expect(issues.map((i) => [i.kind, i.message])).toEqual([['restricted', `plays 2x ${name}, but Type 2 (CHR) restricts it to 1`]]);
  });

  // Vintage's restricted list is the one rule no other family's eras carry every year: a deck plays
  // one copy of each restricted card. It rides in every Vintage fixture as `restricted`, so a second
  // Black Lotus is refused by the same gate that refuses a fifth copy anywhere else.
  it('holds every Vintage deck playing Black Lotus to one copy of it', { timeout: EVERY_POOL_MS }, () => {
    const vintage = LIBRARY.filter((c) => c.family === 'vintage');
    expect(vintage.length).toBeGreaterThan(0);
    let checked = 0;
    for (const c of vintage) {
      const pool = fixture(c.date, 'vintage');
      expect(pool.restricted, c.id).toContain('Black Lotus');
      for (const d of c.decks) {
        const original = read(deckPath(c, d));
        const tampered = original.replace(/^1 Black Lotus\|/m, '2 Black Lotus|');
        if (tampered === original) continue;
        checked++;
        expect(libraryIssues(loadLibraryDeck(original), poolFromFixture(pool)), d.id).toEqual([]);
        const issues = libraryIssues(loadLibraryDeck(tampered), poolFromFixture(pool));
        expect(issues.map((i) => [i.kind, i.message]), d.id).toEqual([['restricted', `plays 2x Black Lotus, but ${c.format} restricts it to 1`]]);
      }
    }
    expect(checked, 'Vintage decks that play Black Lotus').toBeGreaterThan(0);
  });

  it('reports a copy-limit break by card and by number', () => {
    const original = redDeckWinsText();
    const tampered = original
      .replace('4 Flame Javelin|SHM', '5 Flame Javelin|SHM')
      .replace('4 Incinerate|10E', '3 Incinerate|10E');
    const issues = libraryIssues(loadLibraryDeck(tampered), poolFromFixture(fixture('2008-07-25')));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.kind).toBe('over-the-copy-limit');
    expect(issues[0]!.message).toBe('plays 5x Flame Javelin, but Standard (EVE) allows 4');
  });

  /**
   * 2008 is the only era with Coldsnap legal, and five of its twelve decks play
   * more than four of one snow-covered basic — `pool-fixture.ts`'s
   * `SNOW_BASIC_LAND_NAMES` is why that is not a false `over-the-copy-limit`.
   * Reverting that exemption and re-running this one is this fix's mutation
   * test (see the lane report).
   */
  it('does not flag a snow-covered basic over 4 copies as over the limit', () => {
    const deck = libraryDeckOf(POWER_SUMMER_2008, RED_DECK_WINS);
    expect(deck.file.sections.get('main')?.some((e) => e.card.name === 'Snow-Covered Mountain' && e.count === 22)).toBe(true);
    const issues = libraryIssues(deck, poolFromFixture(fixture('2008-07-25')));
    expect(issues).toEqual([]);
  });
});

describe('a deck that cannot be traced does not load', () => {
  const ORIGINAL = redDeckWinsText;

  it('refuses a deck with no Source URL', () => {
    const stripped = ORIGINAL()
      .split('\n')
      .filter((l) => !l.startsWith('Source URL='))
      .join('\n');
    expect(() => loadLibraryDeck(stripped)).toThrow(LibraryDeckError);
    expect(() => loadLibraryDeck(stripped)).toThrow(/needs a citation \(metadata key `Source URL`\)/);
  });

  it('names the citation and the provenance together when both are gone', () => {
    const stripped = ORIGINAL()
      .split('\n')
      .filter((l) => !l.startsWith('Source URL=') && !l.startsWith('Comment='))
      .join('\n');
    expect(() => loadLibraryDeck(stripped)).toThrow(
      /needs a citation \(metadata key `Source URL`\), and a provenance line \(metadata key `Comment`\)/,
    );
  });

  it('names the archetype and the pilot when they are gone', () => {
    const stripped = ORIGINAL()
      .split('\n')
      .filter((l) => !l.startsWith('Archetype=') && !l.startsWith('Pilot='))
      .join('\n');
    expect(() => loadLibraryDeck(stripped)).toThrow(
      /needs an archetype \(metadata key `Archetype`\), and a pilot \(metadata key `Pilot`\)/,
    );
  });

  it('re-throws a prebuilt fault as a library fault, message intact', () => {
    const stripped = ORIGINAL()
      .split('\n')
      .filter((l) => !l.startsWith('Effective='))
      .join('\n');
    expect(() => loadLibraryDeck(stripped)).toThrow(LibraryDeckError);
    expect(() => loadLibraryDeck(stripped)).toThrow(/needs a date \(metadata key `Effective`, YYYY-MM-DD\)/);
  });

  it('accepts overrides for a file that predates the convention', () => {
    const stripped = ORIGINAL()
      .split('\n')
      .filter((l) => !l.startsWith('Source URL=') && !l.startsWith('Comment='))
      .join('\n');
    const deck = loadLibraryDeck(stripped, { citation: 'https://example.invalid/x', provenance: 'somewhere' });
    expect(deck.citation).toBe('https://example.invalid/x');
    expect(deck.provenance).toBe('somewhere');
  });
});

describe('the library as a whole', () => {
  // Pins the library's exact shape on purpose, so adding or changing an era is
  // a deliberate act with a visible diff rather than something that drifts in.
  // Wave 34 replaced the previous pin (eight collections, 49 decks) wholesale:
  // nine power-summer eras, 2008-2016, 96 decks. Wave 48 §T extended Standard
  // back to 2003 and added Modern (2012-2016, §M) and Legacy (2005-2016, §L):
  // 31 eras across three families, 338 decks. 2026-10-10 doubled the target to
  // 24 per era (the operator: "can you try to get 24?") and kept every one of
  // the 338: 676 decks. Thin seasons (fewer than 24 legal, distinct
  // candidates on mtgtop8, competitive and regular events both — not padded):
  // Standard 2003 (8), 2005 (7) and 2009 (11); Legacy 2005 (9) and 2006 (17).
  // 2026-10-13 (AF41, the operator: "try to back as far as possible") took
  // Standard back to Type 2's 1995 summer and Modern back to 2011, the earliest
  // years mtgtop8 has decks for: 40 eras, 811 decks. Every one of 1995-2002 is
  // thin — mtgtop8 holds only a few events a year then — 1995 (9), 1996 (12),
  // 1997 (12), 1998 (6), 1999 (15), 2000 (16), 2001 (20), 2002 (21); Modern
  // 2011 is 24. 2026-10-16 (the operator: "let's go up to protour 2025") ran
  // all three forward to 2025's summer: 67 eras, 1459 decks, and every one of
  // the 27 new eras has 24. Every other era is 24. 2026-11-08: the first
  // tournament import (a whole MTGO field, not a selection) is the 68th —
  // 32 decks, the complete Modern Challenge 32 of 2026-02-07. 2026-11-30 (the
  // operator: "let's properly support vintage") added Vintage the same way:
  // 2002-2025 on Standard's dates, 23 eras and 451 decks — no 2009 (mtgtop8
  // has no Vintage list from that season at all), and thin 2002 (7), 2003
  // (16), 2004 (5), 2005 (13), 2006 (5), 2010 (5), 2013 (17) and 2019 (23,
  // the Mental Misstep / Karn restrictions refused most of that summer). With
  // the three February tournament imports on top: 95 eras, 2068 decks.
  it('is ninety-five eras across four families and 2068 decks, oldest first within each family', () => {
    expect(LIBRARY.map((c) => [c.id, c.family, c.format, c.date, c.decks.length])).toEqual([
      ['power-summer-1995', 'standard', 'Type 2 (CHR)', '1995-07-01', 9],
      ['power-summer-1996', 'standard', 'Type 2 (ALL)', '1996-07-10', 12],
      ['power-summer-1997', 'standard', 'Standard (WTH)', '1997-07-01', 12],
      ['power-summer-1998', 'standard', 'Standard (EXO)', '1998-07-01', 6],
      ['power-summer-1999', 'standard', 'Standard (UDS)', '1999-07-01', 15],
      ['power-summer-2000', 'standard', 'Standard (PCY)', '2000-07-01', 16],
      ['power-summer-2001', 'standard', 'Standard (APC)', '2001-07-01', 20],
      ['power-summer-2002', 'standard', 'Standard (JUD)', '2002-07-01', 21],
      ['power-summer-2003', 'standard', 'Standard (8ED)', '2003-09-01', 8],
      ['power-summer-2004', 'standard', 'Standard (5DN)', '2004-06-20', 24],
      ['power-summer-2005', 'standard', 'Standard (9ED)', '2005-08-20', 7],
      ['power-summer-2006', 'standard', 'Standard (CSP)', '2006-08-20', 24],
      ['power-summer-2007', 'standard', 'Standard (10E)', '2007-07-20', 24],
      ['power-summer-2008', 'standard', 'Standard (EVE)', '2008-07-25', 24],
      ['power-summer-2009', 'standard', 'Standard (M10)', '2009-07-17', 11],
      ['power-summer-2010', 'standard', 'Standard (M11)', '2010-07-16', 24],
      ['power-summer-2011', 'standard', 'Standard (M12)', '2011-07-15', 24],
      ['power-summer-2012', 'standard', 'Standard (M13)', '2012-07-13', 24],
      ['power-summer-2013', 'standard', 'Standard (M14)', '2013-07-19', 24],
      ['power-summer-2014', 'standard', 'Standard (M15)', '2014-07-18', 24],
      ['power-summer-2015', 'standard', 'Standard (ORI)', '2015-07-17', 24],
      ['power-summer-2016', 'standard', 'Standard (EMN)', '2016-07-22', 24],
      ['power-summer-2017', 'standard', 'Standard (HOU)', '2017-07-14', 24],
      ['power-summer-2018', 'standard', 'Standard (M19)', '2018-07-13', 24],
      ['power-summer-2019', 'standard', 'Standard (2019-08-30)', '2019-08-30', 24],
      ['power-summer-2020', 'standard', 'Standard (2020-08-03)', '2020-08-03', 24],
      ['power-summer-2021', 'standard', 'Standard (AFR)', '2021-07-23', 24],
      ['power-summer-2022', 'standard', 'Standard (SNC)', '2022-04-29', 24],
      ['power-summer-2023', 'standard', 'Standard (2023-05-29)', '2023-05-29', 24],
      ['power-summer-2024', 'standard', 'Standard (OTJ)', '2024-04-19', 24],
      ['power-summer-2025', 'standard', 'Standard (2025-06-30)', '2025-06-30', 24],
      ['power-summer-modern-2011', 'modern', 'Modern (M12)', '2011-07-15', 24],
      ['power-summer-modern-2012', 'modern', 'Modern (M13)', '2012-07-13', 24],
      ['power-summer-modern-2013', 'modern', 'Modern (M14)', '2013-07-19', 24],
      ['power-summer-modern-2014', 'modern', 'Modern (M15)', '2014-07-18', 24],
      ['power-summer-modern-2015', 'modern', 'Modern (ORI)', '2015-07-17', 24],
      ['power-summer-modern-2016', 'modern', 'Modern (EMN)', '2016-07-22', 24],
      ['power-summer-modern-2017', 'modern', 'Modern (HOU)', '2017-07-14', 24],
      ['power-summer-modern-2018', 'modern', 'Modern (M19)', '2018-07-13', 24],
      ['power-summer-modern-2019', 'modern', 'Modern (2019-08-30)', '2019-08-30', 24],
      ['power-summer-modern-2020', 'modern', 'Modern (2020-07-13)', '2020-08-03', 24],
      ['power-summer-modern-2021', 'modern', 'Modern (AFR)', '2021-07-23', 24],
      ['power-summer-modern-2022', 'modern', 'Modern (SNC)', '2022-04-29', 24],
      ['power-summer-modern-2023', 'modern', 'Modern (MAT)', '2023-05-29', 24],
      ['power-summer-modern-2024', 'modern', 'Modern (OTJ)', '2024-04-19', 24],
      ['power-summer-modern-2025', 'modern', 'Modern (FIN)', '2025-06-30', 24],
      ['tournament-modern-2026-02-07', 'modern', 'Modern (ECL)', '2026-02-07', 32],
      ['power-summer-legacy-2005', 'legacy', 'Legacy (9ED)', '2005-08-20', 9],
      ['power-summer-legacy-2006', 'legacy', 'Legacy (CSP)', '2006-08-20', 17],
      ['power-summer-legacy-2007', 'legacy', 'Legacy (10E)', '2007-07-20', 24],
      ['power-summer-legacy-2008', 'legacy', 'Legacy (EVE)', '2008-07-25', 24],
      ['power-summer-legacy-2009', 'legacy', 'Legacy (M10)', '2009-07-17', 24],
      ['power-summer-legacy-2010', 'legacy', 'Legacy (M11)', '2010-07-16', 24],
      ['power-summer-legacy-2011', 'legacy', 'Legacy (M12)', '2011-07-15', 24],
      ['power-summer-legacy-2012', 'legacy', 'Legacy (M13)', '2012-07-13', 24],
      ['power-summer-legacy-2013', 'legacy', 'Legacy (M14)', '2013-07-19', 24],
      ['power-summer-legacy-2014', 'legacy', 'Legacy (M15)', '2014-07-18', 24],
      ['power-summer-legacy-2015', 'legacy', 'Legacy (ORI)', '2015-07-17', 24],
      ['power-summer-legacy-2016', 'legacy', 'Legacy (EMN)', '2016-07-22', 24],
      ['power-summer-legacy-2017', 'legacy', 'Legacy (HOU)', '2017-07-14', 24],
      ['power-summer-legacy-2018', 'legacy', 'Legacy (M19)', '2018-07-13', 24],
      ['power-summer-legacy-2019', 'legacy', 'Legacy (C19)', '2019-08-30', 24],
      ['power-summer-legacy-2020', 'legacy', 'Legacy (JMP)', '2020-08-03', 24],
      ['power-summer-legacy-2021', 'legacy', 'Legacy (AFR)', '2021-07-23', 24],
      ['power-summer-legacy-2022', 'legacy', 'Legacy (SNC)', '2022-04-29', 24],
      ['power-summer-legacy-2023', 'legacy', 'Legacy (MAT)', '2023-05-29', 24],
      ['power-summer-legacy-2024', 'legacy', 'Legacy (OTJ)', '2024-04-19', 24],
      ['power-summer-legacy-2025', 'legacy', 'Legacy (FIN)', '2025-06-30', 24],
      ['tournament-legacy-2026-02-01', 'legacy', 'Legacy (2026-01-26)', '2026-02-01', 31],
      ['tournament-legacy-2026-02-04', 'legacy', 'Legacy (2026-01-26)', '2026-02-04', 32],
      ['tournament-legacy-2026-02-07', 'legacy', 'Legacy (2026-01-26)', '2026-02-07', 32],
      ['tournament-legacy-2026-02-08', 'legacy', 'Legacy (2026-01-26)', '2026-02-08', 31],
      ['power-summer-vintage-2002', 'vintage', 'Type 1 (JUD)', '2002-07-01', 7],
      ['power-summer-vintage-2003', 'vintage', 'Type 1 (8ED)', '2003-09-01', 16],
      ['power-summer-vintage-2004', 'vintage', 'Type 1 (5DN)', '2004-06-20', 5],
      ['power-summer-vintage-2005', 'vintage', 'Vintage (9ED)', '2005-08-20', 13],
      ['power-summer-vintage-2006', 'vintage', 'Vintage (CSP)', '2006-08-20', 5],
      ['power-summer-vintage-2007', 'vintage', 'Vintage (10E)', '2007-07-20', 24],
      ['power-summer-vintage-2008', 'vintage', 'Vintage (EVE)', '2008-07-25', 24],
      ['power-summer-vintage-2010', 'vintage', 'Vintage (M11)', '2010-07-16', 5],
      ['power-summer-vintage-2011', 'vintage', 'Vintage (M12)', '2011-07-15', 24],
      ['power-summer-vintage-2012', 'vintage', 'Vintage (M13)', '2012-07-13', 24],
      ['power-summer-vintage-2013', 'vintage', 'Vintage (M14)', '2013-07-19', 17],
      ['power-summer-vintage-2014', 'vintage', 'Vintage (M15)', '2014-07-18', 24],
      ['power-summer-vintage-2015', 'vintage', 'Vintage (ORI)', '2015-07-17', 24],
      ['power-summer-vintage-2016', 'vintage', 'Vintage (EMN)', '2016-07-22', 24],
      ['power-summer-vintage-2017', 'vintage', 'Vintage (HOU)', '2017-07-14', 24],
      ['power-summer-vintage-2018', 'vintage', 'Vintage (M19)', '2018-07-13', 24],
      ['power-summer-vintage-2019', 'vintage', 'Vintage (2019-08-30)', '2019-08-30', 23],
      ['power-summer-vintage-2020', 'vintage', 'Vintage (JMP)', '2020-08-03', 24],
      ['power-summer-vintage-2021', 'vintage', 'Vintage (AFR)', '2021-07-23', 24],
      ['power-summer-vintage-2022', 'vintage', 'Vintage (SNC)', '2022-04-29', 24],
      ['power-summer-vintage-2023', 'vintage', 'Vintage (MAT)', '2023-05-29', 24],
      ['power-summer-vintage-2024', 'vintage', 'Vintage (OTJ)', '2024-04-19', 24],
      ['power-summer-vintage-2025', 'vintage', 'Vintage (FIN)', '2025-06-30', 24],
    ]);
    expect(ALL_DECKS).toHaveLength(2068);
    expect(libraryDeckPaths()).toHaveLength(2068);
  });

  it('is oldest-first WITHIN each family, in Standard/Modern/Legacy/Vintage order', () => {
    // Settled (wave 48 plan): catalog order is oldest-first within a family.
    // Across families, T chose Standard, then Modern, then Legacy — the order
    // Standard already had, with each new family appended after it; Vintage
    // (2026-11-30) came last.
    const families = LIBRARY.map((c) => c.family);
    const firstModern = families.indexOf('modern');
    const firstLegacy = families.indexOf('legacy');
    const firstVintage = families.indexOf('vintage');
    expect(families.slice(0, firstModern).every((f) => f === 'standard')).toBe(true);
    expect(families.slice(firstModern, firstLegacy).every((f) => f === 'modern')).toBe(true);
    expect(families.slice(firstLegacy, firstVintage).every((f) => f === 'legacy')).toBe(true);
    expect(families.slice(firstVintage).every((f) => f === 'vintage')).toBe(true);
    for (const family of ['standard', 'modern', 'legacy', 'vintage'] as const) {
      const dates = LIBRARY.filter((c) => c.family === family).map((c) => c.date);
      expect(dates, family).toEqual([...dates].sort());
    }
  });

  it('every archetype appears once within its own era (selection collections)', () => {
    // A selection searched for spread, so a repeated archetype in one of its
    // eras is a selection bug. A tournament field is the opposite: the whole
    // point is whatever the real meta brought, duplicates included, and
    // tournament decks carry no archetype at all (`unclassified`) — the
    // uniqueness question is not theirs to answer.
    for (const c of LIBRARY) {
      if (isTournamentCollection(c)) continue;
      const archetypes = c.decks.map((d) => archetypeOf(libraryDeckOf(c, d)));
      expect(new Set(archetypes).size, `${c.id}: ${archetypes.join(', ')}`).toBe(archetypes.length);
    }
  });

  // The five-colour rule the selection searched for, checked here the same way
  // `review/README.md` describes it being judged: a basic land in at least one
  // maindeck is the plainest evidence a deck plays that colour. Not every era
  // can hit all five with 4-12 decks (2009's four decks field only four
  // colours — `review/2009.md` records it), so this reports rather than
  // requires five, except where the review table says an era has all five.
  // Every era EXCEPT the four thinnest ones (fewer than 8 chosen decks):
  // Standard 2009 (4) and 2010 (8, misses one colour anyway) and Legacy 2005
  // (4, no black deck at all) do not field all five — checked directly off
  // the basics each era's decks actually play, not assumed from deck count.
  // Modern has no thin era (every one of its five is 12 decks, all five
  // colours) — wave 48 §M found no season that thin.
  const FIVE_COLOUR_ERAS = new Set([
    'power-summer-1995', 'power-summer-1996', 'power-summer-1997', 'power-summer-1998', 'power-summer-1999',
    'power-summer-2000', 'power-summer-2001', 'power-summer-2002',
    'power-summer-2003', 'power-summer-2004', 'power-summer-2005', 'power-summer-2006', 'power-summer-2007',
    'power-summer-2008', 'power-summer-2011', 'power-summer-2012', 'power-summer-2013', 'power-summer-2014',
    'power-summer-2015', 'power-summer-2016',
    'power-summer-modern-2011', 'power-summer-modern-2012', 'power-summer-modern-2013', 'power-summer-modern-2014',
    'power-summer-modern-2015', 'power-summer-modern-2016',
    'power-summer-legacy-2006', 'power-summer-legacy-2007', 'power-summer-legacy-2008', 'power-summer-legacy-2009',
    'power-summer-legacy-2010', 'power-summer-legacy-2011', 'power-summer-legacy-2012', 'power-summer-legacy-2013',
    'power-summer-legacy-2014', 'power-summer-legacy-2015', 'power-summer-legacy-2016',
    ...[2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025].flatMap((y) => [
      `power-summer-${y}`,
      `power-summer-modern-${y}`,
      `power-summer-legacy-${y}`,
    ]),
    // Vintage's thin early eras and 2023 (no deck of the 24 plays a Mountain) do not.
    ...[2007, 2008, 2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2024, 2025].map(
      (y) => `power-summer-vintage-${y}`,
    ),
  ]);

  /** `Snow-Covered Plains` counts as white the same as `Plains` does — 2008 is the only
   * Coldsnap-legal era, and every white-playing deck in it chose the snow basic. */
  const BASIC_TO_COLOUR: Readonly<Record<string, string>> = {
    Plains: 'Plains',
    'Snow-Covered Plains': 'Plains',
    Island: 'Island',
    'Snow-Covered Island': 'Island',
    Swamp: 'Swamp',
    'Snow-Covered Swamp': 'Swamp',
    Mountain: 'Mountain',
    'Snow-Covered Mountain': 'Mountain',
    Forest: 'Forest',
    'Snow-Covered Forest': 'Forest',
  };

  it.each([...FIVE_COLOUR_ERAS])('%s can field every colour', (id) => {
    const c = LIBRARY.find((x) => x.id === id) as LibraryCollection;
    const basics = new Set<string>();
    for (const d of c.decks) {
      for (const e of libraryDeckOf(c, d).file.sections.get('main') ?? []) {
        const colour = BASIC_TO_COLOUR[e.card.name];
        if (colour !== undefined) basics.add(colour);
      }
    }
    expect([...basics].sort(), c.id).toEqual(['Forest', 'Island', 'Mountain', 'Plains', 'Swamp']);
  });

  it('every deck id is unique across the whole library', () => {
    const ids = LIBRARY.flatMap((c) => c.decks.map((d) => d.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every deck file is unique within its own era', () => {
    for (const c of LIBRARY) {
      const files = c.decks.map((d) => d.file);
      expect(new Set(files).size, c.id).toBe(files.length);
    }
  });
});

/*
 * The double-faced-card trap.
 *
 * Scryfall names a DFC `Front // Back`; Forge's `.dck` and every human-written
 * decklist name the front face alone. A pool frozen from Scryfall therefore
 * holds `Delver of Secrets // Insectile Aberration` while the deck that plays
 * it says `Delver of Secrets`.
 *
 * Before `poolNameKeys`, a straight set-membership test on the full name made
 * EVERY Innistrad-era deck illegal — Delver of Secrets, Huntmaster, Garruk
 * Relentless. It was found by adding the first real decks from that block and
 * watching a Pro Tour winner's list get refused in the format it won.
 */
describe('double-faced cards are named by their front face', () => {
  it('splits a Scryfall DFC name into both keys, and leaves a single name alone', () => {
    expect(poolNameKeys('Huntmaster of the Fells // Ravager of the Fells')).toEqual([
      'Huntmaster of the Fells // Ravager of the Fells',
      'Huntmaster of the Fells',
    ]);
    expect(poolNameKeys('Ponder')).toEqual(['Ponder']);
  });

  it('a frozen pool accepts the front-face spelling a decklist actually uses', () => {
    // 2012's era is the Innistrad-to-M13 pool, so its decks play Delver and
    // double-faced Innistrad cards by their front face.
    const pool = poolFromFixture(fixture('2012-07-13'));
    expect(pool.legal.has('Delver of Secrets')).toBe(true);
    // A card that is genuinely not in the format stays out, so the widening
    // above is a front-face rule and not a hole.
    expect(pool.legal.has('Jace, the Mind Sculptor')).toBe(false);
  });
});

/*
 * The cost map the browser gets, checked against the fixtures it came from.
 *
 * `deck-costs.generated.ts` is a SECOND COPY of costs that are already in
 * `decks/pools/*.generated.json`, and `catalog.ts`' own rule is that a second
 * copy of a fact is a copy free to drift invisibly. This is what buys the
 * exception: the map is re-derived here from the fixtures and the `.dck` files
 * on every run, and compared as TEXT, so regenerating is the only way to change
 * it and forgetting to regenerate is red.
 *
 * It exists because the room screen's deck dropdown folds a library deck's
 * colours in the browser, which has no `readFileSync` and is sent card names
 * without costs (`GET /api/tables/decks`).
 */
describe('the library cost map a browser is handed', () => {
  it('is exactly what build-deck-costs.ts would write now', { timeout: EVERY_POOL_MS }, () => {
    expect(deckCostsModule(libraryCardCosts())).toBe(
      read('games/magic/packages/deck/src/library/deck-costs.generated.ts'),
    );
  });

  it('is the fixtures unchanged, not a re-computation of them', { timeout: EVERY_POOL_MS }, () => {
    // Every entry must be byte-identical to the frozen pool's own string, in at
    // least one pool. A cost invented here would fold to the wrong colours.
    // By (family, date), not date alone: Modern/Legacy eras share a
    // DATE with Standard's own era (Settled), so the date alone would read
    // the wrong family's fixture (default 'standard') for those keys.
    const fixtures = POOL_FIXTURE_KEYS.map(({ family, date }) => fixture(date, family));
    for (const [name, cost] of Object.entries(LIBRARY_CARD_COSTS)) {
      const seen = fixtures.map((f) => f.manaCost[name]).filter((c) => c !== undefined);
      expect(seen.length, `${name} is in no frozen pool`).toBeGreaterThan(0);
      expect(new Set(seen), `${name} disagrees between pools`).toEqual(new Set([cost]));
    }
  });

  it('covers every card the library plays that has a cost, and no land', { timeout: EVERY_POOL_MS }, () => {
    const played = libraryCardNames();
    // Absence means "no coloured pip", so a name absent from the map must be
    // absent from every pool's cost map too — otherwise the dropdown silently
    // drops a colour the deck is playing.
    const fixtures = POOL_FIXTURE_KEYS.map(({ family, date }) => fixture(date, family));
    const missing = [...played].filter(
      (n) => LIBRARY_CARD_COSTS[n] === undefined && fixtures.some((f) => f.manaCost[n] !== undefined),
    );
    expect(missing).toEqual([]);
    // And nothing in the map that no deck plays: this is the library's slice,
    // not the pool's.
    expect(Object.keys(LIBRARY_CARD_COSTS).filter((n) => !played.has(n))).toEqual([]);
  });

  it('is small enough to ship, which is why it is a slice and not the pools', () => {
    // Thresholds raised for wave 48 §T: 9 Standard fixtures / a ~27KB map
    // became 31 fixtures across three families / a ~52KB map once Modern and
    // Legacy's much wider card pools (every paper set ever, for Legacy) were
    // added. The MAP stays small because it is a slice of the library's own
    // played cards, not the pools themselves — the ratio check is the one
    // that actually matters here. 80KB became 100KB when Standard went back
    // to 1995 and Modern to 2011 (AF41): 2,790 cards, an 87.5KB map; 160KB
    // when all three ran forward to 2025: 4,576 cards, a 148KB map; 200KB when
    // Vintage joined: 4,820 cards, a 156KB map.
    const map = read('games/magic/packages/deck/src/library/deck-costs.generated.ts').length;
    const pools = POOL_FIXTURE_KEYS.reduce((n, { family, date }) => n + read(poolFixturePath(date, family)).length, 0);
    expect(map).toBeLessThan(200_000);
    expect(pools).toBeGreaterThan(20 * map);
  });
});
