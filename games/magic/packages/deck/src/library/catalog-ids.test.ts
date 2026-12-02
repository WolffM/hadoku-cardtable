/*
 * Every id, directory and source the catalog answers with, pinned.
 *
 * A collection's id and a deck's id reach `/api/tables/decks`, stored rooms
 * and e2e specs, so the catalog deriving them must not move one of them.
 * `catalog-ids.fixture.json` holds every collection's identifying fields and
 * every deck's id and file, in `LIBRARY` order, as the catalog answered before
 * it derived them; the catalog must still answer exactly that.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { LIBRARY, powerSummer, type LibraryCollection } from './catalog.ts';

const FIXTURE = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'catalog-ids.fixture.json'), 'utf8'),
) as readonly LibraryCollection[];

/** The arguments `powerSummer` takes for a row: what the catalog writes by hand. */
function rebuilt(row: LibraryCollection): LibraryCollection {
  return powerSummer(row.family, Number(row.date.slice(0, 4)), {
    event: row.event,
    format: row.format,
    date: row.date,
    decks: row.decks.map((d) => d.file),
  });
}

describe('the catalog keeps every id it answers with', () => {
  it('every collection and deck, in order, equals the fixture', () => {
    expect(JSON.parse(JSON.stringify(LIBRARY))).toEqual(FIXTURE);
  });

  it('powerSummer rebuilds the 1995 Standard row from its family, year and files', () => {
    const row = FIXTURE.find((c) => c.id === 'power-summer-1995') as LibraryCollection;
    expect(powerSummer('standard', 1995, {
      event: row.event,
      format: row.format,
      date: row.date,
      decks: row.decks.map((d) => d.file),
    })).toEqual(row);
  });

  it('powerSummer rebuilds every power-summer row of the fixture', () => {
    const rows = FIXTURE.filter((c) => c.id.startsWith('power-summer-'));
    expect(rows).toHaveLength(90);
    for (const row of rows) expect(rebuilt(row)).toEqual(row);
  });
});
