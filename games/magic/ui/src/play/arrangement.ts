/*
 * The battlefield's arrangement as data: which row a permanent goes in, the piles the player made of
 * them, and what a drop does to those piles. Pure: no DOM and no store. `arrangement-store.ts` keeps
 * each seat's arrangement, `snap.ts` says where a pointer drops, and `Board` draws what `group` returns.
 *
 * ## The arrangement is the player's
 *
 * Grouping is the default order, not a cage. The viewer drags a permanent within a row or into another
 * row and it stays where they put it, and drags a card of their own hand to wherever in the hand they
 * want it. None of it is sent to Forge: there is no wire message, no reply and no ask, which is why a
 * player may tidy a board in the middle of someone else's turn. A card the arrangement names that is no
 * longer on the battlefield is ignored, and a permanent that arrives while an arrangement stands takes
 * the first free column of its row, else the row's end. The two layouts keep independent arrangements
 * (different slot keys), so switching the setting back and forth throws neither away.
 *
 * ## Forge's attachments are not the player's arrangement
 *
 * An equipped creature and its gear are one pile because `AttachedCards` says so, and
 * `withAttachments` applies that after the player's arrangement, so rearranging the board cannot
 * separate them. The player decides where the stack sits; Forge decides what is in it.
 */
import type { BoardCard } from './board-view.ts';

/**
 * Item 11. *"i said this should be an alternate ui and the real ui should
 * just be a single board, no seperators."* `single` — one undivided
 * battlefield, cards in arrival/placement order — is the DEFAULT; the four
 * type-separated lanes below survive as the `type-separated` alternate,
 * behind the settings panel's own choice. Nothing about the placement
 * model changes either way: a drop on a card's top or bottom third still
 * stacks it, the middle still reorders, a permanent nobody placed takes the
 * first free column of its row, else the row's end (`group`).
 */
export type BoardLayout = 'single' | 'type-separated';

/** The type-separated alternate's rows, top to bottom. Every battlefield draws all four. */
export const BOARD_ROWS = ['lands', 'artifacts', 'creatures', 'other'] as const;
/**
 * The single-layout default's two tiers: the BACK row is lands and
 * the FRONT row is everything else, each filled left to right. Where a permanent
 * goes by default — a player may put any card in either row (Q4b).
 */
export const SINGLE_ROWS = ['front', 'back'] as const;
export type BoardRow = (typeof BOARD_ROWS)[number] | (typeof SINGLE_ROWS)[number];

/** Which rows a layout draws, and in what order `--cols` sums them. */
export function rowsForLayout(layout: BoardLayout): readonly BoardRow[] {
  return layout === 'single' ? SINGLE_ROWS : BOARD_ROWS;
}

/** A fresh, empty set of piles per row — one place that names every `BoardRow`. */
function emptyRows<T>(): Record<BoardRow, T[]> {
  return {
    lands: [],
    artifacts: [],
    creatures: [],
    other: [],
    front: [],
    back: [],
  };
}

/**
 * A permanent's TYPE, off its own type line. This is a fact about the card —
 * used by the type-separated alternate to bucket it, and by the attack-declare
 * gesture (`CardOnBoard`) to know which cards are creatures — and it is read
 * the same way whatever the board's layout is: the single layout not drawing
 * lanes does not mean Forge's own rules stop caring what a card is.
 *
 * Read off the types, never the subtypes — `Artifact — Equipment` is an
 * artifact and nothing here should care that "Equipment" is a word. An overlap
 * resolves to what the card is USED as, which is why the order below is land,
 * then creature, then artifact: an artifact land is tapped for mana and an
 * artifact creature attacks.
 */
export function permanentType(card: BoardCard): (typeof BOARD_ROWS)[number] {
  return typeRow(card.card.typeLine);
}

/** `permanentType` off a bare type line: the row a card in hand goes to before there is a permanent to read. */
export function typeRow(typeLine: string): (typeof BOARD_ROWS)[number] {
  const types = typeLine.split('—')[0] ?? '';
  if (/\bLand\b/i.test(types)) return 'lands';
  if (/\bCreature\b/i.test(types)) return 'creatures';
  if (/\bArtifact\b/i.test(types)) return 'artifacts';
  return 'other';
}

/**
 * Which row a permanent draws in, for the layout actually on screen: its type
 * in the alternate, the one lane in the default. Only the default's grouping
 * is new here — the alternate is `permanentType`, unchanged.
 */
export function visualRow(card: BoardCard, layout: BoardLayout): BoardRow {
  if (layout === 'single') return permanentType(card) === 'lands' ? 'back' : 'front';
  return permanentType(card);
}

/**
 * A pile: cards drawn as one, BOTTOM FIRST. A lone card is a pile of one, and
 * that is the overwhelming case — a battlefield with nothing stacked and nothing
 * attached draws exactly the markup it drew before piles existed.
 *
 * An EMPTY pile is a gap: a column the player left open on purpose (the operator, 2026-10-07: *"if i want to place a card in a particular slot
 * further to the right with gaps in between i should be able to"*). It is
 * drawn as an empty column (`.zone__gap`), counts toward `--cols`, and is a
 * place a card can be dropped. Only the player makes one — by dropping a card
 * at a column past the row's end, or by moving the only card out of a column
 * onto a pile or a column of the same row (`withMove`); a pile that empties
 * because its card left the battlefield closes up, as it always did. Trailing
 * gaps are trimmed at every write.
 */
export type Pile = readonly BoardCard[];

/**
 * The same card, as a player names one: the same name, and both tokens or both cards (a Goblin token
 * is not a Goblin card). A card this seat cannot see is never the same as anything — its name says
 * nothing about which card it is. Whether two are also INTERCHANGEABLE (counters, tapped, text) is
 * the card menu's stricter question (`card-menu/actions.ts`'s `sameToken`), built on this one.
 */
export function sameCard(a: BoardCard, b: BoardCard): boolean {
  return a.hidden !== true && b.hidden !== true && a.card.name === b.card.name && a.token === b.token;
}

/**
 * How many copies of one card a pile is, for its `×N` badge — the operator, 2026-10-12: *"when
 * multiple copies of the same creature or token are stacked let's show an xN on top so it's clear
 * how many there are."* `null` unless the pile holds two or more cards that are all the same card
 * (`sameCard`): a pile that mixes cards — gear on a creature, a land under a creature — is not copies.
 */
export function copiesIn(pile: Pile): number | null {
  return pile.length >= 2 && pile.every((card) => sameCard(card, pile[0]!)) ? pile.length : null;
}

/**
 * One battlefield, in rows of piles. Always every `BoardRow` key, whether or
 * not the layout on screen draws it — `rowsForLayout` says which ones a given
 * render actually uses, and the rest sit empty.
 */
export type Grouped = Readonly<Record<BoardRow, readonly Pile[]>>;

/**
 * A slot of one seat the player may arrange: one of the battlefield's four
 * type rows, the single layout's one lane, or their own hand. The hand's slot
 * holds piles of ONE — a hand is a row of cards you hold and nothing in it
 * stacks — which is what lets it share the store, the gesture and the reset
 * with the battlefield instead of inventing a second of each.
 */
export type ArrangeSlot = BoardRow | 'hand';
/**
 * The player's own arrangement, as PILES of card ids per `<playerId>:<slot>`. A
 * slot the store does not name is drawn in the view's order, each card on its
 * own; a slot it names is drawn in the player's piles, and then anything the
 * store has never heard of, in the view's order.
 */
export type Arrangement = Readonly<Record<string, readonly (readonly number[])[]>>;

export const NO_ARRANGEMENT: Arrangement = {};
export const slotKey = (playerId: number, slot: ArrangeSlot): string => `${playerId}:${slot}`;

/** How many cards a row holds, across all its piles. */
export const cardsIn = (piles: readonly Pile[]): number => piles.reduce((n, p) => n + p.length, 0);

/**
 * How many COLUMNS a whole battlefield draws — every pile in every lane the
 * layout on screen draws (all four in the alternate, the one lane by default).
 *
 * `zones.css` sizes the zone from this (`--cols`) because nothing in CSS can
 * count across lanes: `:has(> li:nth-child(n))` counts inside ONE list, and a
 * lane is a size container whose contents contribute nothing to its box.
 */
export const cols = (rows: Grouped, layout: BoardLayout): number =>
  layout === 'single'
    ? Math.max(rows.front.length, rows.back.length)
    : rowsForLayout(layout).reduce((n, row) => n + rows[row].length, 0);

/**
 * A battlefield's rows: what the player arranged first, then everything else
 * in the row `visualRow` puts it in for this layout — and Forge's attachments
 * folded in on top of both.
 *
 * Every card appears exactly once whatever the store says — an id the store
 * lists twice, or lists for a card that has left the battlefield, cannot
 * duplicate a card or lose one. `data-card-id` is unique across the board and
 * three other lanes depend on that.
 *
 * `foreign` is every OTHER player's battlefield cards, for `withAttachments` alone: an
 * attachment's host may be a permanent somebody else controls (item 6). This player's own
 * placement and arrival, above, never look at it — those are `cards` only, exactly as before.
 */
export function group(
  cards: readonly BoardCard[],
  playerId: number,
  arranged: Arrangement,
  layout: BoardLayout,
  foreign: readonly BoardCard[] = [],
): Grouped {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const rows: Record<BoardRow, BoardCard[][]> = emptyRows();
  const placed = new Set<number>();
  /** The pile each placed card was drawn in. */
  const pileOf = new Map<number, BoardCard[]>();
  for (const row of rowsForLayout(layout)) {
    for (const pile of arranged[slotKey(playerId, row)] ?? []) {
      // A gap the player left: an empty column, kept as one.
      if (pile.length === 0) {
        rows[row].push([]);
        continue;
      }
      const members: BoardCard[] = [];
      for (const id of pile) {
        const card = byId.get(id);
        if (card === undefined || placed.has(id)) continue;
        placed.add(id);
        members.push(card);
        pileOf.set(id, members);
      }
      if (members.length > 0) rows[row].push(members);
    }
  }
  // A card nobody placed that carries one somebody did — a Germ born holding the Batterskull the
  // player let go, a token an aura was moved onto — is drawn in that card's column: the pile stays
  // where its placed card was put. Repeated while one joins, for a chain of attachments.
  for (let joined = true; joined; ) {
    joined = false;
    for (const card of cards) {
      if (placed.has(card.id)) continue;
      const pile = (card.attachedCardIds ?? []).map((id) => pileOf.get(id)).find((p) => p !== undefined);
      if (pile === undefined) continue;
      pile.push(card);
      placed.add(card.id);
      pileOf.set(card.id, pile);
      joined = true;
    }
  }
  // An attachment nobody placed takes no column: `withAttachments` draws it in its host's pile, and a
  // column it filled here would close up there, moving every column right of it. The host making that
  // claim may be a FOREIGN card (someone else's permanent) — still a claim on one of OUR OWN cards.
  const attached = attachedIds(cards, foreign);
  for (const card of cards) {
    if (placed.has(card.id) || attached.has(card.id)) continue;
    // A card nobody placed — a token, a card an effect put onto the battlefield, any arrival with no
    // placement of its own — takes the first free column of its row from the left, else the row's end.
    const row = rows[visualRow(card, layout)];
    const gap = row.findIndex((pile) => pile.length === 0);
    if (gap === -1) row.push([card]);
    else row[gap] = [card];
  }
  return withAttachments(rows, cards, layout, foreign);
}

/**
 * A phone held upright places every permanent by its type, never by an arrangement (the operator,
 * 2026-11-04: "force creatures/planeswalkers/artifacts/enchantments in front, lands in back"): nonlands in
 * the front lane, lands in the back one, in the order they came. Tokens always stack by name, a pile per
 * state — tapped, attacking, blocking, summoning sick, damaged or countered apart — drawn as any pile is,
 * with its count. A token something is attached to stands alone, as its attachments go in its pile.
 */
export function portraitGroup(cards: readonly BoardCard[], foreign: readonly BoardCard[] = []): Grouped {
  const attached = attachedIds(cards, foreign);
  const rows: Record<BoardRow, BoardCard[][]> = emptyRows();
  const tokenPiles = new Map<string, BoardCard[]>();
  for (const card of cards) {
    if (attached.has(card.id)) continue;
    const row = visualRow(card, 'single');
    const stacks = card.token && (card.attachedCardIds ?? []).length === 0;
    const key = stacks ? tokenKey(card, row) : null;
    const pile = key === null ? undefined : tokenPiles.get(key);
    if (pile !== undefined) {
      pile.push(card);
      continue;
    }
    const fresh = [card];
    rows[row].push(fresh);
    if (key !== null) tokenPiles.set(key, fresh);
  }
  return withAttachments(rows, cards, 'single', foreign);
}

/** The cards of `cards` that a card on the table, this side's or anyone's, has attached to it. */
function attachedIds(cards: readonly BoardCard[], foreign: readonly BoardCard[]): ReadonlySet<number> {
  const own = new Set(cards.map((c) => c.id));
  return new Set([...cards, ...foreign].flatMap((c) => (c.attachedCardIds ?? []).filter((id) => id !== c.id && own.has(id))));
}

/** What makes two tokens one pile on a phone: the same token, doing the same thing. */
function tokenKey(card: BoardCard, row: BoardRow): string {
  const counters = card.counters.map((c) => `${c.name}${c.count}`).join(',');
  return [row, card.card.name, card.tapped, card.attacking, card.blocking, card.summoningSick, card.damage, counters].join('|');
}

/** The bottom of a chain of attachments (equipment on a creature, an aura on that equipment), by attachment id → host id; a cycle stops where it closes. */
function chainRoot(hostOf: ReadonlyMap<number, number>, id: number): number {
  const seen = new Set([id]);
  for (let at = id; ; ) {
    const next = hostOf.get(at);
    if (next === undefined || seen.has(next)) return at;
    seen.add(next);
    at = next;
  }
}

/**
 * Forge's attachments, drawn as one stack with what they are attached to — and
 * drawn that way whatever the player arranged, because this is the engine's
 * truth about the board rather than the player's opinion about it (#11).
 *
 * The relation is read from the HOST's `AttachedCards`, never from the
 * attachment's `EntityAttachedTo`: that one is a bare int that may name a card
 * or a player and the two id spaces overlap (`adapter.ts`'s header).
 *
 * An attachment joins its host's pile wherever the player has put that host, so
 * rearranging cannot separate an equipped creature from its gear. It follows the
 * HOST, never who controls the attachment (item 6, playtest 2026-10-24): an
 * aura, equipment or fortification you control on an opponent's permanent is
 * drawn in THEIR pile, because that is where the host — and so the stack — is.
 * `cards` is this player's own battlefield; `foreign` is everyone else's, read
 * here ONLY to find a host that lives there, never drawn on this side by itself
 * (the host's own side's call, where it is `cards`, draws it there instead).
 *
 * With nothing attached anywhere this returns the rows it was given, unchanged
 * — the common case costs one map and no allocation.
 */
function withAttachments(
  rows: Record<BoardRow, BoardCard[][]>,
  cards: readonly BoardCard[],
  layout: BoardLayout,
  foreign: readonly BoardCard[] = [],
): Grouped {
  const foreignIds = new Set(foreign.map((c) => c.id));
  const byId = new Map([...cards, ...foreign].map((c) => [c.id, c]));
  /** attachment id → the host that claims it. First claim wins, this side's own cards before anyone else's. */
  const hostOf = new Map<number, number>();
  for (const card of [...cards, ...foreign]) {
    for (const attached of card.attachedCardIds ?? []) {
      if (attached === card.id || !byId.has(attached) || hostOf.has(attached)) continue;
      hostOf.set(attached, card.id);
    }
  }
  if (hostOf.size === 0) return rows;

  const out: Record<BoardRow, BoardCard[][]> = emptyRows();
  /** Which pile array a host ended up in, so its attachments can be spliced into it. */
  const home = new Map<number, BoardCard[]>();
  for (const row of rowsForLayout(layout)) {
    for (const pile of rows[row]) {
      if (pile.length === 0) {
        out[row].push([]);
        continue;
      }
      const kept = pile.filter((c) => chainRoot(hostOf, c.id) === c.id);
      if (kept.length === 0) continue;
      out[row].push(kept);
      for (const c of kept) home.set(c.id, kept);
    }
  }
  for (const card of [...cards, ...foreign]) {
    const rootId = chainRoot(hostOf, card.id);
    if (rootId === card.id) continue;
    const pile = home.get(rootId);
    if (pile === undefined) {
      // Not ours to draw: a foreign card we never place by itself, or one of our own whose
      // (foreign) host's side will splice it in from their own call instead.
      if (foreignIds.has(card.id) || foreignIds.has(rootId)) continue;
      // A host that is itself an attachment of an attachment in a cycle, on THIS side, has no
      // home anywhere; its gear is still drawn, on its own, rather than lost.
      out[visualRow(card, layout)].push([card]);
      continue;
    }
    const at = pile.findIndex((c) => c.id === hostOf.get(card.id));
    pile.splice(at === -1 ? pile.length : at + 1, 0, card);
  }
  return out;
}

/**
 * The rows as DRAWN: every attacking card in its own column, out of whatever pile it sits in, with
 * the gear attached to it (the operator, 2026-10-28: *"when a 'stack' of tokens attacks … let's have
 * them split up into individual cards and not show the 9x pill while the attack is happening"*). A
 * pile of nine Goblins with three attacking draws as the six left behind, still a pile with its ×6,
 * then the three attackers one per column right after it; with all nine attacking, nine columns and
 * no ×N anywhere.
 *
 * A drawing rule, never an arrangement: it runs on `group()`'s result in `Battlefield` alone, so the
 * store — and `withMove`, the card menu, the other seat's copy — keep the pile as the player made
 * it, and combat ending (Forge clearing `Attacking`) draws the pile again with nothing to restore.
 * Everything that counts columns for the fit (`cols`, a lane's `--cols`, a waiting placement's gap) reads
 * these rows, so the split shrinks the cards through the same path any other column would.
 *
 * With nothing attacking it returns the rows it was given — the common case allocates nothing.
 */
export function drawnRows(rows: Grouped, layout: BoardLayout): Grouped {
  const splits = (pile: Pile) => pile.length > 1 && pile.some((c) => c.attacking);
  if (!rowsForLayout(layout).some((row) => rows[row].some(splits))) return rows;
  const out: Record<BoardRow, Pile[]> = emptyRows();
  for (const row of rowsForLayout(layout)) {
    for (const pile of rows[row]) {
      if (!splits(pile)) {
        out[row].push(pile);
        continue;
      }
      /** attachment id → the card in this pile it is attached to. */
      const hostOf = new Map<number, number>();
      for (const c of pile) for (const id of c.attachedCardIds ?? []) if (id !== c.id) hostOf.set(id, c.id);
      const attackers = pile.filter((c) => c.attacking && chainRoot(hostOf, c.id) === c.id);
      const leaving = new Set(attackers.map((a) => a.id));
      const left = pile.filter((c) => !leaving.has(chainRoot(hostOf, c.id)));
      if (left.length > 0) out[row].push(left);
      for (const a of attackers) out[row].push(pile.filter((c) => chainRoot(hostOf, c.id) === a.id));
    }
  }
  return out;
}

/**
 * Where a drop landed, and so what the player meant by it.
 *
 * The SLOT's own box — a battlefield row's, or the hand's list — is `end`: "at
 * the end of this slot, on its own". A CARD is three targets on a battlefield,
 * because the operator asked for two different things at once — *"put cards
 * wherever they want"* and *"snap above/below each other in any order"*:
 *
 *   - most of its box (everything but a thin strip at each edge): stack
 *     ON TOP of that card if the drop is in the upper half, UNDERNEATH it if
 *     in the lower half;
 *   - a thin strip at its left or right edge: the old behaviour, in front of
 *     that card's pile.
 *
 * In a HAND a card is one target, `before` — nothing stacks in a hand, so the
 * edge strips are not read there at all.
 *
 * Exported for `live/gestures/hand.ts`: the hand's own reorder gesture builds
 * one of these (always `before`/`end` — a hand never stacks, see below) to
 * hand to `withHandMove` across the lane boundary, the same seam
 * `notePlayedTo`/`commitHandMove` already cross it by.
 */
export type DropTarget =
  | { kind: 'end' }
  | { kind: 'before'; id: number }
  | { kind: 'stack'; id: number; onTop: boolean }
  /** A column of the row by index, counting gaps: an existing gap, or one past the end with gaps opened up to it. */
  | { kind: 'at'; column: number };

/**
 * `moving` put into a row's columns where a drop at `target` lands it: into a gap or a new column
 * (`at`, opening gaps up to it), at the end, in front of a pile, or onto one (`stack`). With nothing
 * moving it is the gap a waiting placement holds open, so the card lands exactly where the gap was.
 * Returns the row and the column it took.
 */
export function placeInto<T>(row: readonly (readonly T[])[], target: DropTarget, moving: readonly T[], idOf: (item: T) => number): { row: (readonly T[])[]; index: number } {
  const into = [...row];
  if (target.kind === 'at') {
    while (into.length < target.column) into.push([]);
    if (into.length === target.column) into.push(moving);
    else if (into[target.column]!.length === 0) into[target.column] = moving;
    else into.splice(target.column, 0, moving);
    return { row: into, index: target.column };
  }
  const id = target.kind === 'end' ? null : target.id;
  const index = id === null ? -1 : into.findIndex((p) => p.some((item) => idOf(item) === id));
  if (index === -1) return { row: into, index: into.push(moving) - 1 };
  if (target.kind === 'stack') {
    const pile = into[index]!;
    const at = pile.findIndex((item) => idOf(item) === id) + (target.onTop ? 1 : 0);
    into[index] = [...pile.slice(0, at), ...moving, ...pile.slice(at)];
  } else into.splice(index, 0, moving);
  return { row: into, index };
}

/**
 * The arrangement after a drag: `cardId` lands in `row`, at `target`. Several ids are a whole pile
 * carried at once (a long press, `useArrangeDrag`), bottom first: they land together, as one pile in
 * that order, wherever one card would.
 *
 * Every row the ACTIVE LAYOUT draws is written out, not just the two the card
 * moved between: what the player is looking at becomes what is stored, so the
 * next permanent to arrive joins the end of its row instead of landing in the
 * middle of an order they arranged. Forge's attachments are written out with
 * it and re-applied on the next render, so an equip stack survives every one
 * of these moves. The OTHER layout's rows are left untouched in the store —
 * rearranging the single lane does not disturb the type-separated rows a
 * player set up earlier, and switching layouts does not throw either away.
 */
export function withMove(
  rows: Grouped,
  playerId: number,
  arranged: Arrangement,
  cardId: number | readonly number[],
  row: BoardRow,
  target: DropTarget,
  layout: BoardLayout,
): Arrangement {
  const moving = typeof cardId === 'number' ? [cardId] : [...cardId];
  const carried = new Set(moving);
  const active = rowsForLayout(layout);
  const piles: Record<BoardRow, (readonly number[])[]> = emptyRows();
  // A gap the player left stays a gap. So does the column a card leaves within its own row, so that no
  // column of that row moves because another one emptied — a card placed at a column, or stacked onto
  // a pile (the operator, 2026-10-13: a lone card stacked onto the pile to its right moved the pile one
  // column left). Only a reorder closes it up: the card takes a column of its own in the row (`before`,
  // `end`), so the row is the same columns re-ordered. A card that leaves the row closes its column too.
  const keepsColumn = target.kind !== 'before' && target.kind !== 'end';
  for (const r of active) {
    piles[r] = rows[r]
      .map((p) => ({ was: p.length, ids: p.map((c) => c.id).filter((id) => !carried.has(id)) }))
      .filter((p) => p.was === 0 || p.ids.length > 0 || (keepsColumn && r === row))
      .map((p) => p.ids);
  }
  if ((target.kind === 'before' || target.kind === 'stack') && carried.has(target.id)) {
    // Dropped back on its own column: it stays exactly where it was.
    for (const r of active) piles[r] = rows[r].map((p) => p.map((c) => c.id));
  } else piles[row] = placeInto(piles[row], target, moving, (id) => id).row;
  // Trailing gaps hold no column anyone can see; only the ones between cards stay.
  for (const r of active) while (piles[r].length > 0 && piles[r][piles[r].length - 1]!.length === 0) piles[r].pop();
  const next: Record<string, readonly (readonly number[])[]> = { ...arranged };
  for (const r of active) next[slotKey(playerId, r)] = piles[r];
  return next;
}

/**
 * The viewer's own hand, in the order they arranged it: what the store names
 * first, then every card it has never heard of, in the view's order.
 *
 * A card the store names that is no longer in the hand is ignored and a card
 * drawn while an arrangement stands joins the end of it — the same contract a
 * battlefield row has, and for the same reason: the store holds ids, so a
 * resync that rebuilds every object redraws the same hand.
 */
export function handOrder(cards: readonly BoardCard[], playerId: number, arranged: Arrangement): readonly BoardCard[] {
  const named = arranged[slotKey(playerId, 'hand')];
  if (named === undefined) return cards;
  const byId = new Map(cards.map((c) => [c.id, c]));
  const out: BoardCard[] = [];
  const placed = new Set<number>();
  for (const pile of named) {
    for (const id of pile) {
      const card = byId.get(id);
      if (card === undefined || placed.has(id)) continue;
      placed.add(id);
      out.push(card);
    }
  }
  for (const card of cards) if (!placed.has(card.id)) out.push(card);
  return out;
}

/**
 * The hand after a drag: `cardId` lands in front of `target`, or at the end.
 *
 * The whole hand is written out, not just the card that moved — what the player
 * is looking at becomes what is stored, so the next card drawn joins the end
 * rather than the middle of an order they chose. Each card is its own pile of
 * one: a hand does not stack.
 *
 * Takes the current order as bare ids, not `BoardCard[]` — `live/gestures/hand.ts`
 * reads its own order straight off the DOM (`data-card-id`) and has no card
 * objects to hand back; `handOrder`'s own callers still pass `.map((c) => c.id)`.
 */
export function withHandMove(
  orderedIds: readonly number[],
  playerId: number,
  arranged: Arrangement,
  cardId: number,
  target: DropTarget,
): Arrangement {
  const ids = orderedIds.filter((id) => id !== cardId);
  const at = target.kind === 'before' ? ids.indexOf(target.id) : -1;
  if (at === -1) ids.push(cardId);
  else ids.splice(at, 0, cardId);
  return { ...arranged, [slotKey(playerId, 'hand')]: ids.map((id) => [id]) };
}

/**
 * The battlefield as drawn: each face-down card exiled with a permanent here (`BoardCard.tuckedUnder`,
 * Hideaway's card) put in that permanent's pile as gear is, so it draws behind and under it. A drawing
 * rule only: the card stays in `exile` for every other reader, and the exile pile leaves it out
 * ({@link untucked}). With nothing tucked it returns the cards it was given.
 */
export function withTucked(battlefield: readonly BoardCard[], exile: readonly BoardCard[]): readonly BoardCard[] {
  const tucked = exile.filter((c) => c.tuckedUnder !== undefined);
  if (tucked.length === 0) return battlefield;
  return [
    ...battlefield.map((c) => {
      const under = tucked.filter((t) => t.tuckedUnder === c.id).map((t) => t.id);
      return under.length === 0 ? c : { ...c, attachedCardIds: [...(c.attachedCardIds ?? []), ...under] };
    }),
    ...tucked,
  ];
}

/** The exile pile as drawn: without the cards drawn under their keeper ({@link withTucked}). */
export function untucked(exile: readonly BoardCard[]): readonly BoardCard[] {
  return exile.some((c) => c.tuckedUnder !== undefined) ? exile.filter((c) => c.tuckedUnder === undefined) : exile;
}

/** A pile less the cards still on their way to it. */
export function unheld(cards: readonly BoardCard[], held: ReadonlySet<number>): readonly BoardCard[] {
  return held.size === 0 || !cards.some((c) => held.has(c.id)) ? cards : cards.filter((c) => !held.has(c.id));
}
