/*
 * What changed between two views (`ViewDiff`), and combat's plan: who rams what, and when each blow lands (`planRams`).
 * Pure, so both seats' screens draw the same beats from the same facts; `numbers.ts` draws them.
 */

import type { BoardView, DamageHit, FaceHit, StackEntry } from '../board-view.ts';
import { damagePower } from '../motion.ts';
import { departuresOf, type Departure } from './departures.ts';
import { entryHeft } from './entries.ts';
import { ptChanges, type PTChange } from './pt-impact.ts';
import { contactMs, RAM_STAGGER_MS, type RamEnd, type RamKind } from './ram.ts';

export interface LifeChange {
  readonly playerId: number;
  readonly from: number;
  readonly to: number;
}

export interface DamageChange {
  readonly cardId: number;
  readonly ownerId: number;
  readonly from: number;
  readonly to: number;
}

/**
 * A permanent on a battlefield now that was not on one before. `origin` is where it came from:
 * `'graveyard'`/`'exile'` for a permanent rising or blinking back in, `'token'` for one Forge made
 * (`entries.ts`'s `entryMotionFor`'s `release` — it materialises over its own slot rather than
 * travelling from its maker), `'hand'` for a card something put there out of a hand (Show and
 * Tell), `'stack'` for a permanent spell resolving (cascade's, the AI's), `'library'` for a card out
 * of a library (Solemn Simulacrum's land), which travels from that library's pile, and `'other'` for
 * a card from nowhere visible that Forge names a maker for, which travels from its maker. A card a seat PLAYED is drawn by
 * `gestures/cast.ts`'s `landCastGhost` instead, on either screen, so the board skips it here
 * (`NumbersHost.landingDrawn`, the AC8 reservation): never drawn twice.
 */
export interface Arrival {
  readonly cardId: number;
  /** The card that made it (`BoardCard.createdBy`), when Forge keeps one. */
  readonly source: number | null;
  readonly origin: 'graveyard' | 'exile' | 'token' | 'hand' | 'stack' | 'library' | 'other';
  /** Whose graveyard, exile, hand or library it left, when `origin` names one — where it travels from. */
  readonly fromPlayerId?: number;
  /** The stack item it resolved from, for `'stack'`: where the stack drew it is where it travels from. */
  readonly stackItemId?: number;
  /** What its landing weighs by (`entries.ts`'s `entryHeft`): a creature's power, any other permanent's mana value. */
  readonly heft: number;
}

export interface ViewDiff {
  readonly life: readonly LifeChange[];
  readonly damage: readonly DamageChange[];
  /** The stack items that left the stack in this view, top first: what resolved (or was countered). */
  readonly resolved: readonly StackEntry[];
  readonly arrivals: readonly Arrival[];
  /** The damage Forge dealt since the last view (`BoardView.hits` above the last `seq` seen), to a card that was or is on a battlefield. */
  readonly hits: readonly DamageHit[];
  /** The damage Forge dealt to players since the last view (`BoardView.faceHits` above the last `seq` seen). */
  readonly faceHits: readonly FaceHit[];
  /** The permanents that left every battlefield in this view (`departures.ts`). */
  readonly departures: readonly Departure[];
  /** The creatures of a seat not the viewer's that are attacking in this view and were not in the last: an attack to be seen. */
  readonly attacks: readonly number[];
  /** The creatures whose power or toughness moved (`./pt-impact.ts`). */
  readonly pt: readonly PTChange[];
}

const NO_DIFF: ViewDiff = { life: [], damage: [], resolved: [], arrivals: [], hits: [], faceHits: [], departures: [], attacks: [], pt: [] };

/**
 * How a creature's ram ends, from who dies of the fight (`ram.ts`'s `RamEnd`): both, it crumples into
 * the other; only it, it is blasted away; only the other, it wins and holds the blow; neither, a bounce.
 */
export function ramEnd(kind: RamKind, dies: boolean, struckDies: boolean): RamEnd {
  if (kind === 'charge') return 'charge';
  if (dies) return struckDies ? 'crumple' : 'blasted';
  return struckDies ? 'win' : 'bounce';
}

/** One creature ramming what it hit (`ram.ts`): a card, or a player's avatar. */
export interface RamPlan {
  readonly sourceId: number;
  readonly kind: RamKind;
  readonly target: { readonly cardId: number } | { readonly playerId: number };
  readonly delayMs: number;
  /** The most damage it dealt to any one thing, and how hard that hits (`damagePower`). */
  readonly amount: number;
  readonly power: number;
}

/**
 * Who rams what, and when each blow lands: creatures ram each other and the player's avatar. Every hit
 * whose source is a creature drawn on a battlefield (`canRam`) — on a card, or on a player in combat — is
 * that creature's ram; a creature that hit several things (a trampler, its blocker and the player) rams
 * the first card it hit, else the player, and every one of its hits lands as it strikes. Two creatures
 * that hit each other first meet halfway, at one time. A hit on a card that is no creature — a
 * planeswalker, a battle — is a charge at it, as at a player: nothing can fight back.
 * Rams go one after another, `RAM_STAGGER_MS` apart, weakest first and the strongest last, so the
 * strongest hit at the end, ties in the order Forge dealt the damage; a pair that meets goes by the
 * heavier of the two. Each as hard as its heaviest hit, and two that meet as hard as the heavier of
 * them, so they arrive together. `hitAt`: when each hit (by `seq`) lands; a hit not in it has no ram and
 * lands at once.
 */
export function planRams(
  hits: readonly DamageHit[],
  faceHits: readonly FaceHit[],
  canRam: (cardId: number) => boolean,
  isCreature: (cardId: number) => boolean = () => true,
): { rams: RamPlan[]; hitAt: Map<number, number> } {
  const groups = new Map<number, { cards: DamageHit[]; faces: FaceHit[] }>();
  const group = (sourceId: number): { cards: DamageHit[]; faces: FaceHit[] } => {
    let g = groups.get(sourceId);
    if (g === undefined) groups.set(sourceId, (g = { cards: [], faces: [] }));
    return g;
  };
  const all = [...hits.map((h) => ({ seq: h.seq, card: h })), ...faceHits.filter((h) => h.combat).map((h) => ({ seq: h.seq, face: h }))].sort((a, b) => a.seq - b.seq);
  for (const h of all) {
    const sourceId = 'card' in h ? h.card.sourceId : h.face!.sourceId;
    if (sourceId === null || !canRam(sourceId)) continue;
    if ('card' in h) group(sourceId).cards.push(h.card);
    else group(sourceId).faces.push(h.face!);
  }
  const plans: RamPlan[] = [];
  const hitAt = new Map<number, number>();
  const planned = new Set<number>();
  let slot = 0;
  const most = (sourceId: number): number => Math.max(...[...groups.get(sourceId)!.cards, ...groups.get(sourceId)!.faces].map((h) => h.amount));
  const heaviest = (sourceId: number): number => damagePower(most(sourceId));
  const strikes = (sourceId: number, kind: RamKind, delayMs: number, power = heaviest(sourceId)): void => {
    const g = groups.get(sourceId)!;
    const first = g.cards[0];
    const amount = most(sourceId);
    plans.push({ sourceId, kind, target: first !== undefined ? { cardId: first.cardId } : { playerId: g.faces[0]!.playerId }, delayMs, amount, power });
    for (const h of [...g.cards, ...g.faces]) hitAt.set(h.seq, delayMs + contactMs(kind));
    planned.add(sourceId);
  };
  // Whom each ram meets, if it is hit back by what it hits: the two go as one, as hard as the heavier.
  const partnerOf = (sourceId: number): number | undefined => {
    const target = groups.get(sourceId)!.cards[0]?.cardId;
    return target !== undefined && groups.get(target)?.cards[0]?.cardId === sourceId ? target : undefined;
  };
  const strength = (sourceId: number): number => Math.max(most(sourceId), ...[partnerOf(sourceId)].filter((t) => t !== undefined).map(most));
  // Weakest first, the strongest last; ties in the order Forge dealt them (a stable sort of the dealt order).
  const order = [...groups.keys()].sort((a, b) => strength(a) - strength(b));
  for (const sourceId of order) {
    if (planned.has(sourceId)) continue;
    const g = groups.get(sourceId)!;
    const delayMs = slot++ * RAM_STAGGER_MS;
    const target = g.cards[0]?.cardId;
    const back = target === undefined ? undefined : groups.get(target)?.cards[0]?.cardId;
    if (target !== undefined && back === sourceId && !planned.has(target)) {
      // Two that meet arrive together: both at the pace of the heavier blow.
      const power = Math.max(heaviest(sourceId), heaviest(target));
      strikes(sourceId, 'meet', delayMs, power);
      strikes(target, 'meet', delayMs, power);
    } else strikes(sourceId, target === undefined || !isCreature(target) ? 'charge' : 'strike', delayMs);
  }
  return { rams: plans, hitAt };
}

function battlefieldDamage(view: BoardView): Map<number, { damage: number; ownerId: number }> {
  const out = new Map<number, { damage: number; ownerId: number }>();
  for (const player of view.players) for (const card of player.battlefield) out.set(card.id, { damage: card.damage, ownerId: player.id });
  return out;
}

/**
 * `prev === null` (the first view this module ever sees) diffs to nothing —
 * there is no "before" to compare the opening hand's life totals against,
 * and spawning numbers for the deal-in would be a number for every player at
 * the moment the board first mounts, which nothing changed.
 */
export function diffViews(prev: BoardView | null, next: BoardView): ViewDiff {
  if (prev === null) return NO_DIFF;

  const life: LifeChange[] = [];
  for (const player of next.players) {
    const before = prev.players.find((p) => p.id === player.id);
    if (before !== undefined && before.life !== player.life) life.push({ playerId: player.id, from: before.life, to: player.life });
  }

  const prevDamage = battlefieldDamage(prev);
  const nextDamage = battlefieldDamage(next);
  const damage: DamageChange[] = [];
  for (const [cardId, cur] of nextDamage) {
    const was = prevDamage.get(cardId);
    if (was !== undefined && was.damage !== cur.damage) damage.push({ cardId, ownerId: cur.ownerId, from: was.damage, to: cur.damage });
  }


  const stillOn = new Set(next.stack.map((item) => item.id));
  const resolved = prev.stack.filter((item) => !stillOn.has(item.id));

  // Everywhere the viewer could see a card before: a battlefield, a graveyard, an exile, a hand they
  // see, a library top shown, the stack. A card on a battlefield now and in none of those came from
  // nowhere visible — a hidden hand excepted: a card played from one is the other seat's landing.
  const seen = new Set<number>(prevDamage.keys());
  for (const player of prev.players) {
    for (const card of [...player.graveyard, ...player.exile, ...(player.hand ?? [])]) seen.add(card.id);
    for (const card of player.libraryTop ?? []) seen.add(card.id);
  }
  for (const item of prev.stack) if (item.sourceCardId !== null) seen.add(item.sourceCardId);
  // Where a card sat before, when it was a graveyard or an exile: whichever player's pile it rose
  // or blinked out of, for `entries.ts`'s `rise`/`blink` motion to travel from.
  const graveyardOf = new Map<number, number>();
  const exileOf = new Map<number, number>();
  const handOf = new Map<number, number>();
  const libraryTopOf = new Map<number, number>();
  for (const player of prev.players) {
    for (const card of player.graveyard) graveyardOf.set(card.id, player.id);
    for (const card of player.exile) exileOf.set(card.id, player.id);
    for (const card of player.hand ?? []) handOf.set(card.id, player.id);
    for (const card of player.libraryTop ?? []) libraryTopOf.set(card.id, player.id);
  }
  // A permanent spell that left the stack this view: the card it resolves into.
  const spellOff = new Map<number, StackEntry>();
  for (const item of resolved) if (!item.isAbility && item.sourceCardId !== null) spellOff.set(item.sourceCardId, item);
  // A hand the viewer cannot see that a resolution took a card out of: Show and Tell, Sneak Attack.
  const hiddenHandShrank = (id: number): boolean => {
    const before = prev.players.find((p) => p.id === id);
    const now = next.players.find((p) => p.id === id);
    return before !== undefined && now !== undefined && before.hand == null && now.handCount < before.handCount;
  };
  // A library that shrank this view: where a card from nowhere visible most likely came out of (Bribery's is the other seat's).
  const libraryShrank = (id: number): boolean => {
    const before = prev.players.find((p) => p.id === id);
    const now = next.players.find((p) => p.id === id);
    return before !== undefined && now !== undefined && now.libraryCount < before.libraryCount;
  };
  const arrivals: Arrival[] = [];
  // Every permanent that reaches a battlefield arrives, however it got there: anything that hits the
  // board gets the whole effect, every time.
  // Something made it: a maker Forge names (Kalitas's Zombie in combat damage), or a resolution in
  // this same view. Never a board being set up — a match's opening state, a scenario putting its
  // permanents in place as its libraries fill — which no resolution or maker explains: drawn as
  // arrivals, every card on the table was hidden until its beat and could not be hovered or dragged.
  // A card someone played (a drag, the other seat's echo) is an arrival here too; the board drops
  // the ones that play draws itself (`installNumbers`'s `host.landingDrawn`, AC8: never twice).
  for (const player of next.players) {
    const library = [player.id, ...next.players.map((p) => p.id)].find(libraryShrank);
    for (const card of player.battlefield) {
      const heft = entryHeft(card.card);
      const source = card.createdBy ?? null;
      if (seen.has(card.id)) {
        const gy = graveyardOf.get(card.id);
        const ex = gy === undefined ? exileOf.get(card.id) : undefined;
        const hand = handOf.get(card.id);
        if (gy !== undefined) arrivals.push({ cardId: card.id, source, origin: 'graveyard', fromPlayerId: gy, heft });
        else if (ex !== undefined) arrivals.push({ cardId: card.id, source, origin: 'exile', fromPlayerId: ex, heft });
        else if (spellOff.has(card.id)) arrivals.push({ cardId: card.id, source, origin: 'stack', stackItemId: spellOff.get(card.id)!.id, heft });
        // Put there out of a hand by something resolving (a land played from one resolves nothing).
        else if (hand !== undefined && resolved.length > 0) arrivals.push({ cardId: card.id, source, origin: 'hand', fromPlayerId: hand, heft });
        // Off a library's revealed top, by something resolving (Oath of Druids under Courser of Kruphix).
        else if (libraryTopOf.has(card.id) && resolved.length > 0) arrivals.push({ cardId: card.id, source, origin: 'library', fromPlayerId: libraryTopOf.get(card.id)!, heft });
        continue;
      }
      if (card.createdBy === undefined && resolved.length === 0) continue;
      if (card.token) arrivals.push({ cardId: card.id, source, origin: 'token', heft });
      else if (library !== undefined) arrivals.push({ cardId: card.id, source, origin: 'library', fromPlayerId: library, heft });
      else if (card.createdBy !== undefined) arrivals.push({ cardId: card.id, source, origin: 'other', heft });
      else {
        const hand = [player.id, ...next.players.map((p) => p.id)].find(hiddenHandShrank);
        if (hand !== undefined) arrivals.push({ cardId: card.id, source, origin: 'hand', fromPlayerId: hand, heft });
      }
    }
  }
  const lastHit = Math.max(0, ...(prev.hits ?? []).map((h) => h.seq));
  const nowOnField = new Set(nextDamage.keys());
  const hits = (next.hits ?? []).filter((h) => h.seq > lastHit && (prevDamage.has(h.cardId) || nowOnField.has(h.cardId)));
  const lastFaceHit = Math.max(0, ...(prev.faceHits ?? []).map((h) => h.seq));
  const faceHits = (next.faceHits ?? []).filter((h) => h.seq > lastFaceHit);
  const attackingBefore = new Set(prev.players.flatMap((p) => p.battlefield.filter((c) => c.attacking).map((c) => c.id)));
  const attacks = next.players.filter((p) => !p.isViewer).flatMap((p) => p.battlefield.filter((c) => c.attacking && !attackingBefore.has(c.id)).map((c) => c.id));
  return { life, damage, resolved, arrivals, hits, faceHits, departures: departuresOf(prev, next), attacks, pt: ptChanges(prev, next) };
}
