/*
 * The constructed table's wire, as `games/magic/server/src/http/routes.ts` answers it. Each fixture is the
 * shape that file builds (`/formats`, `/decks`, `tableView`, `publicVerdict`), so a schema that stops
 * accepting what the server sends goes red here. `games/magic/server/src/http/gate.test.ts` parses the
 * gate's own verdicts with `VerdictRowSchema`.
 */

import { describe, expect, it } from 'vitest';

import {
  DECK_ISSUE_KINDS,
  SeatChoiceSchema,
  TableDeckRowSchema,
  TableFormatRowSchema,
  TableViewRowSchema,
  VerdictRowSchema,
} from './table-wire.ts';

const FREE_ROW = { id: 'free', name: 'Free play', effective: '', sets: [], banned: [], cardCount: 0, source: 'free', family: 'standard' };
const ERA_ROW = { id: 'modern-2014-07-18', name: 'Modern (M15)', effective: '2014-07-18', sets: ['M15'], banned: ['Birthing Pod'], cardCount: 9000, source: 'forge', family: 'modern' };

const DECK_ROW = {
  id: 'power-2010-3-ug-polymorph',
  collection: 'power-summer-2010',
  era: '2010-07-16',
  name: 'UG Polymorph (A Pilot)',
  archetype: 'UG Polymorph',
  pilot: 'A Pilot',
  format: 'Standard (M11)',
  date: '2010-07-16',
  provenance: 'An event: A Pilot, UG Polymorph',
  citation: 'https://example.invalid/deck',
  main: [{ count: 4, name: 'Polymorph', set: 'M10' }, { count: 20, name: 'Island' }],
  sideboard: [],
};

const ILLEGAL = {
  deckName: 'UG Polymorph (A Pilot)',
  rulesName: 'Standard (M12)',
  legal: false,
  issues: [{ kind: 'banned', message: 'plays 4x Jace, the Mind Sculptor, which Standard (M12) bans', cardName: 'Jace, the Mind Sculptor', count: 4, limit: 0 }],
  note: null,
};

/** `tableView`: the room, the caller, and the players, the caller's own row with its deck. */
const TABLE = {
  room: { id: 'r-1', name: 'Friday', gameType: 'constructed-1v1', format: 'draft:amber-lantern-k7q4', draftId: 'amber-lantern-k7q4', matchId: null, seats: 2, locked: false, phase: 'seating' },
  you: { player: true, leader: false },
  players: [
    { seat: 0, name: 'them', avatarId: 'fox', you: false, ready: true },
    {
      seat: 1,
      name: 'me',
      you: true,
      ready: false,
      deck: { name: 'My pool', rulesName: 'your pool from amber-lantern-k7q4', legal: true, issueCount: 0, choice: { deck: { dck: '[main]\n' }, rules: { kind: 'draft', draftId: 'amber-lantern-k7q4', deck: { maxCopies: 1 } } } },
    },
  ],
};

describe('the table wire', () => {
  it('reads every answer the server builds', () => {
    expect(TableFormatRowSchema.array().parse([FREE_ROW, ERA_ROW])).toEqual([FREE_ROW, ERA_ROW]);
    expect(TableDeckRowSchema.parse(DECK_ROW)).toEqual(DECK_ROW);
    expect(VerdictRowSchema.parse(ILLEGAL)).toEqual(ILLEGAL);
    expect(TableViewRowSchema.parse(TABLE)).toEqual(TABLE);
  });

  it('reads a seat with no deck yet, and a table from before its series phase and pool were sent', () => {
    const seated = { ...TABLE, players: [{ seat: 0, name: 'me', you: true, ready: false, deck: null }] };
    expect(TableViewRowSchema.parse(seated)).toEqual(seated);
    const { phase: _phase, format: _format, draftId: _draftId, locked: _locked, ...older } = TABLE.room;
    expect(TableViewRowSchema.safeParse({ ...TABLE, room: older }).success).toBe(true);
  });

  it('refuses a format row with no family, naming the field', () => {
    const { family: _family, ...noFamily } = ERA_ROW;
    const read = TableFormatRowSchema.safeParse(noFamily);
    expect(read.success).toBe(false);
    expect(read.error?.issues.map((i) => i.path)).toEqual([['family']]);
  });

  it('refuses an issue kind the gate never sends', () => {
    expect(DECK_ISSUE_KINDS).toContain('banned');
    expect(VerdictRowSchema.safeParse({ ...ILLEGAL, issues: [{ ...ILLEGAL.issues[0], kind: 'too-shiny' }] }).success).toBe(false);
  });

  it('refuses a seat choice whose rules name no arm', () => {
    expect(SeatChoiceSchema.safeParse({ deck: { library: 'x' }, rules: { kind: 'standard', format: '2010-07-16' } }).success).toBe(true);
    expect(SeatChoiceSchema.safeParse({ deck: { library: 'x' }, rules: { kind: 'sealed' } }).success).toBe(false);
  });
});
