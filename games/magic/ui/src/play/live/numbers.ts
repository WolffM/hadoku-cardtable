/*
 * Floating combat numbers: life changing at a seat's face. A creature gets no
 * number since 2026-10-15 — its hit is the projectile's impact (the operator:
 * "we dont have to show a number, just the impact would be fine"), and the
 * damage that stays is its P/T badge's. Approved design (its creature
 * artboards are retired):
 * https://claude.ai/artifact/BZGfndqa4MeDCDrDwDdCvn — four artboards (damage
 * to a player, life gain with stacking, damage on a creature that survives or
 * dies, and the 700ms timeline). The rules below restate it so this module
 * needs no link to read.
 *
 * ## What spawns, and from what
 *
 * Every call to `notify(view)` diffs the new view against the one before it
 * (`diffViews`, pure — no DOM, unit-tested on hand-built views): a player
 * whose `life` moved, and what a resolution did (below).
 * Nothing spawns from a click or a local guess — only from what the view
 * itself says changed, so the two seats' screens draw the same numbers from
 * the same facts, at mirrored positions, by construction.
 *
 * ## Where it lands
 *
 * A life number lands on `[data-player-face][data-player-id="<id>"]`
 * (`Board.tsx`'s own face markup; `data-viewer` on that element is also how
 * this module tells a seat's own face apart).
 *
 * ## The theme, not a colour of our own
 *
 * `--danger`/`--danger-ink` for a loss (life down, a hit),
 * `--success`/`--success-ink` for a life gain, `--bg` for every number's own
 * outline. No other colour exists here. A cleanup wipe (damage decreasing) is
 * not drawn at all.
 *
 * ## Life's counter
 *
 * `Board.tsx` renders `player.life` directly — this module does not own that
 * markup and does not change it structurally. What it does is reach into the
 * ALREADY-RENDERED `[data-testid="life"]` span: each instance of a change
 * (`lifeChunks`: one of Forge's damage events, or what the total moved beyond
 * them) lands on it whole — the new total at once, in the loss or gain colour
 * for `LIFE_COLOUR_MS`, with a punch — never counted down a point at a time
 * (the operator, 2026-11-01). React has already rendered the final total
 * there; the span reads the old one until the first instance lands. A hit
 * that lands after a newer change to the same total was drawn writes
 * nothing: its number is history by then. Nothing is drawn beside it: the operator, 2026-10-10,
 * of a struck-through old value that sat above the counter, *"let's just remove
 * teh weird crossed out number so the UI doesn't shift"*.
 *
 * ## Reduced motion and Fast Mode
 *
 * `prefers-reduced-motion`: no rise, no pop — `data-number-reduced` switches
 * `numbers.css` to a fade-only rule, read here too (not only in CSS) so the
 * cleanup timer waits the right amount either way, the same device
 * `gestures/cast.ts`'s `floatCastLiftHome` already uses; the counter fades
 * in its new total instead of punching. Fast Mode lands every instance of a
 * change in the same frame — the floating number itself still rises exactly
 * the same.
 *
 * ## A resolution's effects, in beats
 *
 * Forge applies a resolution in ONE frame: the spell or ability leaves the
 * stack, the life total moves, the token is on the battlefield (the operator,
 * 2026-10-14: Kalitas's Zombie "was too instant"; Sorin, Grim Nemesis's +1
 * "reveals a card and then does damage. we need some kind of reveal and then
 * damage dealt animation"). In a frame where a stack item resolved
 * (`ViewDiff.resolved`), what it changed is drawn in Forge's order instead:
 *
 *  1. a reveal first — when a reveal (`Revealed`) arrived while
 *     that item was on the stack, nothing below starts until its beat
 *     (`REVEAL_BEAT_MS`) is over, and its card — where it is drawn now: the
 *     reveal notice (`../prompts/RevealNotice.tsx`), else its own zone on the
 *     board, which marks it `data-reveal-beat` for the beat — is where the
 *     hits come from;
 *  2. each hit — a player's life or a creature's damage moving — travels from
 *     that card (else the resolving item's source on the battlefield, else
 *     where the item was drawn on the stack) to its target as a
 *     `[data-hit]` mark over `HIT_MS`, staggered `BEAT_STAGGER_MS`; a card it
 *     hits flashes (`data-hit-flash`) and only then does its number rise and a
 *     life counter land;
 *  3. each permanent that entered from nowhere the viewer could see
 *     (`ViewDiff.arrivals`: a token, or a card out of a library) travels from
 *     the card that made it (`BoardCard.createdBy`, the bridge's
 *     `tokenSources`; else the resolving item, as above) into its slot —
 *     the played card's own trip, `gestures/cast.ts`'s `landCastGhost` — its
 *     row element marked `data-arriving-from` while it does. A token made
 *     outside any resolution (a replacement during combat damage) arrives
 *     the same way, from its maker. A permanent no resolution and no maker
 *     explains (a board being set up) is not an arrival.
 *
 * Every mark is in the overlay or the stand-in layer, never a transform on a
 * card in a row (table-fit). Reduced motion: no travel — the target flashes,
 * an arrival fades in, the number appears in place.
 *
 * ## The other seat's attack is a beat
 *
 * A view in which creatures of a seat not the viewer's start attacking (`ViewDiff.attacks`) holds the
 * board for `ATTACK_BEAT_MS`: `live/pace.ts` draws nothing after it until the attack has been seen, so
 * their ram comes after the attack as a person's does, whoever declared it. The viewer's own
 * declarations are theirs to see as they click. Fast Mode: no beat.
 *
 * ## A combat loss counts up, blow by blow
 *
 * A player struck by several attackers gets ONE number that counts up as each one strikes (the operator,
 * 2026-10-28: "the first creature does one damage it shows "-1" then the next creature does 4 damage and
 * it gets updated to show "-5""), and the counter lands each blow whole with it. The amounts are Forge's
 * own per-source hits (`diff.faceHits`, `PlayBridge.java`'s `faceDamage`), each timed to its ram's blow
 * (`combat.hitAt`); what the life total moved beyond them is one more instance after the last blow
 * (`lifeChunks`). The number holds where it appeared (`data-number-running`), bumps on each new total
 * (`data-number-bump`), and rises once the last blow is in. Reduced motion and Fast Mode draw no ram:
 * the instances land in turn without one (Fast Mode: together).
 *
 * A resolution that dealt a player damage more than once (`diff.faceHits` again) sends a bolt per
 * instance, `BOLT_STAGGER_MS` apart, each with its own number. Forge reports damage per instance and
 * nothing else: a gain, or a loss that is not damage, reaches the board only as the total moving, so
 * two such in one frame are one instance here.
 *
 * ## A life gain in combat is a hit too
 *
 * The loss above holds a struck player's counter for the blow that caused it (`charged`, built from
 * `diff.faceHits`); a GAIN in the same combat view is the other side of the same fact and gets the same
 * treatment, not an immediate landing before anyone has swung. Its source is this view's hits and face hits
 * already in `combat.hitAt` whose own source the gaining player controls — looked up on `before`, where
 * a creature that traded away in the same blow still stands. A lifelink-tagged source wins over any other
 * of the player's own sources that struck, so a gain this seat cannot tie to the keyword (hidden from it,
 * or a source this module has not met) still times to the blow rather than to nothing. A heal mote
 * (`hit`'s 'success' look) travels from each source to the gaining face, started at the strike so it lands
 * just after; several at once land the counter once, at the last mote in.
 */

import { cheerRole, impactRole, type ManaColor } from '@hadoku/shared';

import { hasKeyword, type BoardCard, type BoardView, type DamageHit, type FaceHit, type StackEntry } from '../adapter.ts';
import {
  ATTACK_BEAT_MS,
  BEAT_STAGGER_MS,
  BOLT_STAGGER_MS,
  CUE,
  damagePower,
  GLIDE_MS,
  HIT_MS,
  REVEAL_BEAT_MS,
  type BoardSound,
} from '../motion.ts';
import { at, hold, markTempo, moment, particleShare, prefersReducedMotion, Stage, timerSet, together, writeDurations, type Running, type Timed } from '@hadoku/ui-shell/motion';
import { battlefieldCard, faceBox, overlayOf, zoneOf } from './board-dom.ts';
import { DEPARTURE_ATTR, departureCause, departuresOf, exitMotionFor, exitMs, LEAVING_GAP_ATTR, type Departure } from './departures.ts';
import { ALIGN_MS, bendOf, BLAST_MS, blast, boxIn, contactMs, fanOf, ram, RAM_STAGGER_MS, ramMs, strikeOffset, windUpOf, type Point, type RamEnd, type RamKind } from './ram.ts';
import { crash, crashParticles, shake } from './crash.ts';
import { blowContext, fly, impact } from './projectile.ts';
import { cardColours, colourRow } from './sound-events.ts';
import { CAST_LANDING_ATTR, landCastGhost, parkedGhost } from './gestures/cast.ts';
import { entryHeft, entryMotionFor, entryWeight, entryDurationMs, landingWeight, playEntry, playLanding } from './entries.ts';
import { installMill, millsOf, setAsideAfter, type Mill, type SetAside } from './mill.ts';
import { clearImpact, glintCard, impactBadge, ptBadge, ptChanges, PT_GLINT_CLASS, PT_IMPACT_ATTR, PT_IMPACT_MS, type PT, type PTChange } from './pt-impact.ts';
import { quake } from './quake.ts';
import { recoil } from './recoil.ts';
import { boardTempoCount, countInstance, instanceKey, itemKey, nextTempo, noteResolvedTempo, noteTempoStack, tempoOf } from './tempo.ts';
import './numbers.css';
import { timed } from './work-meter.ts';

/* ── timing and thresholds, as Settled fixed them ────────────────────── */

export const RISE_MS = 700;
export const POP_MS = 90;
export const POP_THRESHOLD = 5;
export const STACK_OFFSET_PX = 12;
/**
 * How long past its hit's due time a death waits for that hit to land (`strike`) before it goes anyway. Every
 * hit lands (`hit` calls its `land` on every path), so this is for one this module stopped drawing; a page
 * running a second late is no reason to draw a death before its blow.
 */
export const STRIKE_SLACK_MS = 2000;

export const STACK_STAGGER_MS = 80;
export const LIFE_COLOUR_MS = 1500;
/** How long one instance's punch on the life counter lasts (`numbers.css`'s `life-punch`). */
export const LIFE_PUNCH_MS = 320;
/** How long what a hit reached flashes (`numbers.css`'s `effect-hit-flash`). */
const HIT_FLASH_MS = 360;
/**
 * How long a resolution may still claim a life change that arrives without one (the `lastResolution`
 * note in `installNumbers`). The split seen took 212 ms on a loaded host; a second covers that with
 * room, and the face-hit check, not this window, is what keeps an unrelated loss from borrowing it.
 */
export const RESOLUTION_CARRY_MS = 1000;
/** An arrival with nowhere to travel from fades in over this long. */
const ARRIVE_FADE_MS = 240;

/**
 * How far a SPELL's own blow shakes the table (px), 0 to the cap (AF420): nothing below 5, 0.6px at
 * 5 climbing straight to 16px at the cap. A creature's blow shakes by `entryWeight` (`quake.ts`).
 */
export function boltShakePx(amount: number): number {
  if (amount < 5) return 0;
  return 0.6 + ((Math.min(amount, 20) - 5) * 15.4) / 15;
}
/** The lengths `numbers.css` animates over, set on the canvas so the sheet never restates one. */
const DURATIONS = [
  ['--rise-ms', RISE_MS],
  ['--pop-ms', POP_MS],
  ['--life-punch-ms', LIFE_PUNCH_MS],
  ['--hit-flash-ms', HIT_FLASH_MS],
  ['--arrive-fade-ms', ARRIVE_FADE_MS],
  ['--reveal-beat-ms', REVEAL_BEAT_MS],
  ['--pt-impact-ms', PT_IMPACT_MS],
] as const;
/** On a permanent's row element while it arrives from what made it: that card's id, empty when unknown. */
const ARRIVING_ATTR = 'data-arriving-from';
/** A reveal the server answered for this seat (`match.ts`'s `revealed`): the cards it showed, and when it arrived. */
export interface Revealed {
  readonly cardIds: readonly number[];
  readonly at: number;
}

/** A revealed card on the board, while its reveal's beat runs (`markReveal`). */
const REVEAL_BEAT_ATTR = 'data-reveal-beat';
/** A reveal drawn in the same paint as the stack item it belongs to can be noted a few ms before the item is. */
const SAME_PAINT_MS = 150;

/* ── pure: diffing two views ──────────────────────────────────────────── */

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
 * Tell), `'stack'` for a permanent spell resolving (cascade's, the AI's), `'other'` for a card out
 * of a library, which still travels from its maker as before. A card a seat PLAYED is drawn by
 * `gestures/cast.ts`'s `landCastGhost` instead, on either screen, so the board skips it here
 * (`NumbersHost.landingDrawn`, the AC8 reservation): never drawn twice.
 */
export interface Arrival {
  readonly cardId: number;
  /** The card that made it (`BoardCard.createdBy`), when Forge keeps one. */
  readonly source: number | null;
  readonly origin: 'graveyard' | 'exile' | 'token' | 'hand' | 'stack' | 'other';
  /** Whose graveyard, exile or hand it left, when `origin` names one — where it travels from. */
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
 * Who rams what, and when each blow lands (the operator, 2026-10-16: creatures "'ram' eachother and
 * the player avatar"). Every hit whose source is a creature drawn on a battlefield (`canRam`) — on a
 * card, or on a player in combat — is that creature's ram; a creature that hit several things (a
 * trampler, its blocker and the player) rams the first card it hit, else the player, and every one of
 * its hits lands as it strikes. Two creatures that hit each other first meet halfway, at one time.
 * A hit on a card that is no creature — a planeswalker, a battle — is a charge at it, as at a player:
 * nothing can fight back (the operator, 2026-10-17: "make sure that works when attacking planeswalkers also").
 * Rams go one after another, `RAM_STAGGER_MS` apart, weakest first and the strongest last, ties in the order
 * Forge dealt the damage (the operator, 2026-10-31: "have the creature attack in order of strength with the
 * strongest creatures hitting at the end"); a pair that meets goes by the heavier of the two. Each as hard
 * as its heaviest hit, and two that meet as hard as the heavier of them, so they arrive together. `hitAt`: when
 * each hit (by `seq`) lands; a hit not in it has no ram and lands at once.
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
  const rams: RamPlan[] = [];
  const hitAt = new Map<number, number>();
  const planned = new Set<number>();
  let slot = 0;
  const most = (sourceId: number): number => Math.max(...[...groups.get(sourceId)!.cards, ...groups.get(sourceId)!.faces].map((h) => h.amount));
  const heaviest = (sourceId: number): number => damagePower(most(sourceId));
  const strikes = (sourceId: number, kind: RamKind, delayMs: number, power = heaviest(sourceId)): void => {
    const g = groups.get(sourceId)!;
    const first = g.cards[0];
    const amount = most(sourceId);
    rams.push({ sourceId, kind, target: first !== undefined ? { cardId: first.cardId } : { playerId: g.faces[0]!.playerId }, delayMs, amount, power });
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
  return { rams, hitAt };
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
  const arrivals: Arrival[] = [];
  // Every permanent that reaches a battlefield arrives, however it got there (the operator,
  // 2026-11-11: "if they ever hit the board, all the effect should always happen consistently").
  // Something made it: a maker Forge names (Kalitas's Zombie in combat damage), or a resolution in
  // this same view. Never a board being set up — a match's opening state, a scenario putting its
  // permanents in place as its libraries fill — which no resolution or maker explains: drawn as
  // arrivals, every card on the table was hidden until its beat and could not be hovered or dragged.
  // A card someone played (a drag, the other seat's echo) is an arrival here too; the board drops
  // the ones that play draws itself (`installNumbers`'s `host.landingDrawn`, AC8: never twice).
  for (const player of next.players) {
    const before = prev.players.find((p) => p.id === player.id);
    const fromLibrary = before !== undefined && player.libraryCount < before.libraryCount;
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
        else if (libraryTopOf.has(card.id) && resolved.length > 0) arrivals.push({ cardId: card.id, source, origin: 'other', heft });
        continue;
      }
      if (card.createdBy === undefined && resolved.length === 0) continue;
      if (card.token) arrivals.push({ cardId: card.id, source, origin: 'token', heft });
      else if (fromLibrary || card.createdBy !== undefined) arrivals.push({ cardId: card.id, source, origin: 'other', heft });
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

/* ── pure: stacking (simultaneous numbers at one anchor) ─────────────── */

export interface SpawnLayout {
  readonly offsetPx: number;
  readonly delayMs: number;
}

/** `index` is how many numbers are already active at this exact anchor when this one spawns. */
export function stackLayout(index: number): SpawnLayout {
  return { offsetPx: index * STACK_OFFSET_PX, delayMs: index * STACK_STAGGER_MS };
}

/* ── pure: a life change, instance by instance ───────────────────────── */

/** One instance of damage at a player, as it is timed: when it lands (ms from now, or just an order) and Forge's own amount (`FaceHit.amount`). */
export interface TimedHit {
  readonly at: number;
  readonly amount: number;
}

/** One instance of a life change: when it lands and what it moves the total by. */
export interface LifeChunk {
  readonly at: number;
  readonly delta: number;
}

/**
 * A player's life change as the instances that made it, each landing whole (the operator, 2026-11-01:
 * "individual instances of health gain or loss should land as a full instance rather than counting the
 * life total down"). Each instance is one of Forge's per-source damage events (`diff.faceHits`), in the
 * order they land; hits landing at the same moment are one instance, since they land together. The life
 * total is the fact, and Forge says nothing else per instance: whatever it moved that the hits do not
 * account for (a gain beside the damage — lifelink — or a loss that was not damage) is one more instance,
 * `gapMs` after the last hit. The chunks always add up to `delta`; no hits is one chunk with all of it.
 */
export function lifeChunks(delta: number, hits: readonly TimedHit[], gapMs: number): LifeChunk[] {
  const landed = hits.filter((h) => h.amount > 0).sort((a, b) => a.at - b.at);
  if (landed.length === 0) return delta === 0 ? [] : [{ at: 0, delta }];
  const chunks: { at: number; delta: number }[] = [];
  for (const h of landed) {
    const last = chunks[chunks.length - 1];
    if (last?.at === h.at) last.delta -= h.amount;
    else chunks.push({ at: h.at, delta: -h.amount });
  }
  const rest = delta - chunks.reduce((sum, c) => sum + c.delta, 0);
  if (rest !== 0) chunks.push({ at: chunks[chunks.length - 1]!.at + gapMs, delta: rest });
  return chunks;
}

/* ── pure: a change's colour and text ─────────────────────────────────── */

export type NumberColour = 'danger' | 'success';

/** Life: up is a gain, down is a loss — the sign IS the colour. */
export function lifeColour(delta: number): NumberColour {
  return delta < 0 ? 'danger' : 'success';
}

/** `+3` for a gain, `-3` for a loss. */
export function formatDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : `${delta}`;
}

/* ── the module: finding anchors and drawing into the overlay ────────── */

export interface NumbersHost {
  /** Defaults to the real `prefers-reduced-motion` media query. Injectable for tests and for a host that already tracks it. */
  readonly reducedMotion?: () => boolean;
  /** Defaults to `false` (paced). */
  readonly fastMode?: () => boolean;
  /** Told what each view's beats were (the seat's `effect` client event): one call per view that drew any. */
  readonly report?: (data: Record<string, string | number | boolean>) => void;
  /** Permanents left the battlefield: draw each leaving, from its `delayMs` on, at its `tempo` (`departures.ts`'s `leave`) — the view's whole batch in one call. */
  readonly leave?: (batch: readonly { departure: Departure; delayMs: number; tempo: number }[]) => void;
  /** A hit landed on this card: a death waiting on it starts now (`departures.ts`'s `strike`). */
  readonly strike?: (cardId: number) => void;
  /** A hit is on its way to this card: draw `damage`, its damage before the hit, until it lands (`./damage-hold.ts`). */
  readonly holdDamage?: (cardId: number, damage: number) => void;
  /** That hit has landed: draw the card's damage as Forge marks it. */
  readonly releaseDamage?: (cardId: number) => void;
  /** A change to this creature's power or toughness is on its way: draw `pt`, its numbers before, until it lands. */
  readonly holdPT?: (cardId: number, pt: PT) => void;
  /** That change has landed: draw the creature's numbers as Forge has them. */
  readonly releasePT?: (cardId: number) => void;
  /**
   * True when a seat's play draws this card's arrival itself (`gestures/cast.ts`'s `landCastGhost`: this
   * screen's own drag, the other seat's echo): the board draws no second one. Asked once, as the view that
   * brings the card is drawn. Without it every arrival is the board's.
   */
  readonly landingDrawn?: (cardId: number) => boolean;
}

export interface NumbersHandle {
  /** Call with every new `BoardView` the board renders — diffs it against the last one seen and spawns whatever changed. */
  /** `revealed` is the last reveal the seat was shown, if any: what gives a resolution its reveal's beat. */
  notify(view: BoardView, revealed?: Revealed): void;
  /**
   * Note where each stack item of `view` is drawn — `notify` does, and a host whose stack layer draws
   * after `notify` (`Board.tsx`: `numbers` decides the beats `placed` reads) calls this again once it has.
   */
  noteStack(view: BoardView): void;
  dispose(): void;
}

/** Anything with a box: a live element, or a snapshot of one taken before it left the DOM (`lastSeenBox`, below). */
type Boxed = Element | Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

function boxOf(target: Boxed): Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> {
  return 'getBoundingClientRect' in target ? target.getBoundingClientRect() : target;
}

/** The overlay-relative centre of a box, plus a pixel offset — what every spawn and every drift target is placed in terms of. */
function centreIn(target: Boxed, box: DOMRect, dx = 0, dy = 0): { x: number; y: number } {
  const r = boxOf(target);
  return { x: r.left + r.width / 2 - box.left + dx, y: r.top + r.height / 2 - box.top + dy };
}

export function installNumbers(canvas: HTMLElement, host: NumbersHost = {}): NumbersHandle {
  let live = true;
  writeDurations(canvas, DURATIONS);
  let prevView: BoardView | null = null;
  /** How many numbers are currently active at each anchor key — `stackLayout`'s own input, decremented on cleanup. */
  const activeAt = new Map<string, number>();
  const timers = timerSet();
  /** When each stack item was first drawn here — a reveal shown after it was put there is its reveal. */
  const firstSeen = new Map<number, number>();
  /**
   * Each stack item's card as of the last commit (`placed.ts`'s cards): a resolved one is gone from there by the next.
   * Its box is read only when its effects need a source: `notify` runs before `placed.ts` draws the new view, so the
   * card is still where it was, and a commit that resolves nothing forces no layout.
   */
  const stackCards = new Map<number, Element>();
  /** The marks a beat put on a row card or a face, cleared on dispose. */
  const marked = new Set<Element>();
  /** `el` wears a beat's mark: its `effect-*` animation (`numbers.css`) is a beat of the board's stage. */
  const mark = (el: Element): void => {
    marked.add(el);
    Stage.of(el)?.trackCss(el, 'effect-');
  };
  /** How many instances of each thing this turn has drawn (`./tempo.ts`): each view's tempo. */
  const tempoCount = boardTempoCount();

  const reduced = (): boolean => host.reducedMotion?.() ?? prefersReducedMotion();
  const fast = (): boolean => host.fastMode?.() ?? false;
  /** Each ram drawn, to put back at once on dispose. */
  const rams = new Set<() => void>();
  /**
   * When the last hit drawn at each card is due to land (epoch ms), across views, until it has. Forge sends a wipe as more than one
   * view (measured, Blasphemous Act: the resolution with every hit and five deaths, then the other six deaths
   * 30–80 ms later, with no hits): a card that leaves in a later view than the hit that killed it still goes
   * as that hit lands, never before it (the operator, 2026-10-28: "6 opponent creatures all did their death
   * animation immediately before being hit by a fireball").
   */
  const hitsDue = new Map<number, { at: number; tempo: number }>();
  /** When each creature attacking now was first drawn attacking: how long its attack was seen before it rammed. */
  const attackingSince = new Map<number, number>();
  /** Each shake of the table, likewise. */
  const shakes = new Set<() => void>();
  /** Cards milled, library to graveyard (`mill.ts`). */
  const mill = installMill(canvas, reduced, (data) => host.report?.(data));
  /** Cards out of a library and in no zone yet (`mill.ts`'s `setAsideAfter`). */
  let setAside: ReadonlyMap<number, SetAside> = new Map();

  const overlay = (): HTMLElement | null => overlayOf(canvas);

  /** Each view still drawing: cancelled on dispose, since a board taken down draws nothing more. */
  const views = new Set<Running>();

  /**
   * A view's drawing on `stage`: over once its last part is and every beat it started on the board has finished —
   * a ram home, a crumble, a number risen — timed by the animations themselves; at once when cancelled.
   */
  function drawing(parts: readonly Running[], stage: Stage | undefined): Running {
    const timeline = together(parts);
    let cancelled = (): void => undefined;
    const view: Running = {
      finished: Promise.race([timeline.finished.then(() => stage?.settled(canvas)), new Promise<void>((over) => (cancelled = over))]).then(() => void views.delete(view)),
      cancel: () => (timeline.cancel(), cancelled()),
      endsInMs: timeline.endsInMs,
    };
    views.add(view);
    return view;
  }

  const schedule = timers.after;

  /**
   * `fn` now when its beat is now — so a beat with nothing before it starts in the frame that caused it — else at its
   * beat: `delayMs` on its instance's clock, which runs `tempo` times the wall's (`./tempo.ts`).
   */
  const atBeat = (fn: () => void, delayMs: number, tempo: number): void => (delayMs <= 0 ? fn() : schedule(fn, delayMs / tempo));

  function bumpActive(key: string, by: 1 | -1): number {
    const next = (activeAt.get(key) ?? 0) + by;
    if (next <= 0) activeAt.delete(key);
    else activeAt.set(key, next);
    return next - by; // the count BEFORE this change — the index a spawn wants
  }

  /** A number's text, colour and size for `delta` (AF420: 15px for a point to 38px at the cap; the pop stays an accent). */
  function dress(el: HTMLElement, delta: number, isReduced: boolean): void {
    el.dataset.numberColour = lifeColour(delta);
    if (Math.abs(delta) >= POP_THRESHOLD && !isReduced) el.dataset.numberPop = '';
    else delete el.dataset.numberPop;
    el.textContent = formatDelta(delta);
    const grown = damagePower(Math.abs(delta));
    el.style.fontSize = `${(15 + 23 * grown).toFixed(1)}px`;
    el.style.setProperty('-webkit-text-stroke-width', `${(2 + 2 * grown).toFixed(1)}px`);
  }

  /**
   * A number at `at` reading `delta`. `holdMs`: it holds where it is that long (`data-number-running`)
   * before it rises, for a total still counting up — the returned function sets what it reads now, and
   * bumps it so the change reads. Its rise (and pop) is decided by what it reads when it lets go.
   */
  function spawn(options: { anchorKey: string; at: Boxed; delta: number; holdMs?: number; tempo: number }): (delta: number) => void {
    const root = overlay();
    if (root === null || options.delta === 0) return () => undefined;
    const box = root.getBoundingClientRect();
    const index = bumpActive(options.anchorKey, 1);
    const { tempo } = options;
    // Every length below is on the instance's clock, as a wall's length.
    const layout = stackLayout(index);
    const delayMs = layout.delayMs / tempo;
    const isReduced = reduced();
    const holdMs = isReduced ? 0 : (options.holdMs ?? 0) / tempo;

    const el = document.createElement('div');
    el.className = 'board-number';
    el.setAttribute('aria-hidden', 'true');
    markTempo(el, tempo);
    if (isReduced) el.dataset.numberReduced = '';
    if (holdMs > 0) el.dataset.numberRunning = '';
    dress(el, options.delta, isReduced);

    const centre = centreIn(options.at, box, layout.offsetPx);
    el.style.left = `${centre.x}px`;
    el.style.top = `${centre.y}px`;

    const place = (): void => {
      if (!live) return;
      root.append(el);
      Stage.of(root)?.trackCss(root, 'board-number-');
    };
    if (delayMs > 0) schedule(place, delayMs);
    else place();

    /** It rises from `afterMs` on, and is gone when its rise is over. */
    const letGo = (afterMs: number): void => {
      const riseMs = (el.dataset.numberPop === undefined ? RISE_MS : POP_MS + RISE_MS) / tempo;
      schedule(() => {
        el.remove();
        bumpActive(options.anchorKey, -1);
      }, afterMs + riseMs);
    };
    if (holdMs > 0)
      schedule(() => {
        delete el.dataset.numberRunning;
        letGo(0);
      }, delayMs + holdMs);
    else letGo(delayMs);
    return (delta: number) => {
      dress(el, delta, isReduced);
      // Restarted on every change: the attribute off, a style flush, and on again, so the bump replays.
      delete el.dataset.numberBump;
      void el.offsetWidth;
      el.dataset.numberBump = '';
    };
  }

  /**
   * Each life change gets the next number in the order the views brought them; `lifeLanded` is, per
   * player, the newest one whose hit has landed. A hit in flight can land after a newer change was drawn
   * (a bolt still travelling when combat damage arrives, which lands at once): its total is history by
   * then, and writing it would leave the counter on it, since React, drawing the same newer total again,
   * never writes the span back.
   */
  let lifeOrder = 0;
  const lifeLanded = new Map<number, number>();

  /**
   * One instance lands on the seat bar's own life span: it reads the new total at once, in the loss or gain
   * ink, with a punch (`data-life-landed`; a fade under reduced motion) — unless a newer change has landed first.
   */
  function landLife(playerId: number, to: number, delta: number, order: number, tempo: number): void {
    const face = faceBox(canvas, playerId);
    const lifeSpan = face?.querySelector<HTMLElement>('[data-testid="life"]') ?? null;
    if (lifeSpan === null || (lifeLanded.get(playerId) ?? 0) > order) return;
    lifeLanded.set(playerId, order);
    lifeSpan.textContent = String(to);
    lifeSpan.dataset.numberLifeColour = lifeColour(delta);
    markTempo(lifeSpan, tempo);
    // Restarted on every instance: off, a style flush, and on again, so each one punches.
    delete lifeSpan.dataset.lifeLanded;
    void lifeSpan.offsetWidth;
    lifeSpan.dataset.lifeLanded = reduced() ? 'fade' : 'punch';
    schedule(() => {
      if (lifeLanded.get(playerId) !== order) return;
      delete lifeSpan.dataset.numberLifeColour;
      delete lifeSpan.dataset.lifeLanded;
    }, LIFE_COLOUR_MS / tempo);
  }

  /**
   * The flash a hit leaves on the card it reached, once. Never on a player's avatar: its ring drew as a box,
   * clipped to bars by the seat, around the avatar (the operator, 2026-10-17: "an awkward red box or red
   * bars above/below the avatar when i get hit. can we just get rid of those?") — the impact, the number and
   * the life total landing are the hit there.
   */
  function flash(target: Element | null, colour: NumberColour, tempo: number): void {
    if (target === null || target.hasAttribute('data-player-face')) return;
    // A card leaving is drawn as its copy (`departures.ts`): the copy's piece flashes, not the empty gap
    // — the piece, so the flash never replaces the copy's own exit animation.
    const leavingId = target.getAttribute(LEAVING_GAP_ATTR);
    const el = (leavingId === null ? null : canvas.querySelector(`[${DEPARTURE_ATTR}="${leavingId}"] .board-departure__piece`)) ?? target;
    el.removeAttribute('data-hit-flash');
    void (el as HTMLElement).offsetWidth;
    markTempo(el, tempo);
    el.setAttribute('data-hit-flash', colour);
    mark(el);
    schedule(() => el.removeAttribute('data-hit-flash'), HIT_FLASH_MS / tempo);
  }

  /** Where a resolving item's effects come from: its source on the battlefield, else where it was drawn on the stack. */
  function sourceOf(item: StackEntry | undefined): Boxed | null {
    if (item === undefined) return null;
    const onField = item.sourceCardId === null ? null : battlefieldCard(canvas, item.sourceCardId);
    return onField ?? stackBox(item.id);
  }

  /** Where the stack drew an item as of the last commit, as a box: null once it is no longer drawn. */
  function stackBox(itemId: number): Boxed | null {
    const drawn = stackCards.get(itemId);
    return drawn?.isConnected === true ? drawn.getBoundingClientRect() : null;
  }

  /** Where a revealed card is drawn now: in the reveal notice when it has one, else in its own zone on the board. */
  function revealedCard(cardId: number): Element | null {
    return canvas.ownerDocument.querySelector(`[data-testid="live-reveal"] [data-card-id="${cardId}"]`) ?? canvas.querySelector(`[data-board-card="${cardId}"]`);
  }

  /**
   * The reveal most recently linked to a resolving item FROM EACH SOURCE CARD, so a reflexive trigger
   * from the same source can still take it (below). Set whenever {@link revealOf} links one directly,
   * consumed the first time a later item from that source cannot link its own.
   */
  const revealedBySource = new Map<number, Revealed>();

  /**
   * The last resolution and where its hit flies from, kept for a view or two after it left the stack.
   * Forge can send a resolution's life change a delta after the one that takes the item off the stack
   * (a loaded host split Sorin's +1 into three deltas over 212 ms), and a hit needs both. A life change
   * with no resolution of its own takes this one only when it carries a face hit from the same source
   * card: Forge fires that hit with the life loss (`Player.java`'s `addDamageAfterPrevention`), so a
   * payment or a drain from anything else never borrows it.
   */
  let lastResolution: { item: StackEntry; origin: Boxed | null; hue: ManaColor | null; at: number } | null = null;

  /** {@link lastResolution}, when this player's face hits name its source and it is recent enough. */
  function carriedResolution(faceHits: readonly FaceHit[]): { item: StackEntry; origin: Boxed; hue: ManaColor | null } | null {
    const last = lastResolution;
    if (last === null || Date.now() - last.at > RESOLUTION_CARRY_MS) return null;
    const source = last.item.sourceCardId;
    if (source === null || !faceHits.some((h) => h.sourceId === source)) return null;
    // Where it flew from may have been redrawn since: where the source is now, else nothing travels.
    const origin = last.origin instanceof Element && !last.origin.isConnected ? sourceOf(last.item) : last.origin;
    return origin === null ? null : { item: last.item, origin, hue: last.hue };
  }

  function revealLink(revealed: Revealed, waitMs: number): { at: Boxed | null; waitMs: number } {
    const first = revealed.cardIds[0];
    return { at: first === undefined ? null : revealedCard(first), waitMs };
  }

  /**
   * The reveal this resolution made: directly, when it arrived while the item was on the stack (where
   * its card is, and how long its beat still runs) — else, failing that, the reveal already linked to
   * ANOTHER item sharing this one's source card, consumed once. A reflexive trigger (Calibrated Blast:
   * telemetry `m-bafaa3d3238f`) is new in the frame it resolves — `firstSeen` holds nothing for it, so
   * it never links its own reveal by timing — but it shares its source with the spell whose resolution
   * caused the reveal; its own beat is long over by then, so it waits no further (`waitMs: 0`). `waitMs` is on
   * the resolution's clock (`tempo`).
   */
  function revealOf(item: StackEntry | undefined, revealed: Revealed | undefined, tempo: number): { at: Boxed | null; waitMs: number } | null {
    if (item === undefined) return null;
    if (revealed !== undefined) {
      const put = firstSeen.get(item.id);
      if (put !== undefined && revealed.at >= put - SAME_PAINT_MS) {
        if (item.sourceCardId !== null) revealedBySource.set(item.sourceCardId, revealed);
        // What is left of its beat, on the resolution's clock.
        return revealLink(revealed, Math.max(0, REVEAL_BEAT_MS - (Date.now() - revealed.at) * tempo));
      }
    }
    if (item.sourceCardId === null) return null;
    const fromSource = revealedBySource.get(item.sourceCardId);
    if (fromSource === undefined) return null;
    revealedBySource.delete(item.sourceCardId);
    return revealLink(fromSource, 0);
  }

  /**
   * A reveal's cards on the board wear {@link REVEAL_BEAT_ATTR} while its beat runs (`board.css`): the card
   * is seen before what it causes. Again on every view inside the beat, since a card that moves (Sorin's
   * revealed top card, into its owner's hand) is a new element where it lands. At the tempo of the resolution it
   * belongs to.
   */
  function markReveal(revealed: Revealed | undefined, tempo: number): void {
    if (revealed === undefined) return;
    const left = revealed.at + REVEAL_BEAT_MS / tempo - Date.now();
    if (left <= 0) return;
    for (const id of revealed.cardIds) {
      const el = canvas.querySelector(`[data-board-card="${id}"]`);
      if (el !== null) markBeat(el, tempo, left);
    }
  }

  /** `el` wears {@link REVEAL_BEAT_ATTR} for `ms`, at `tempo`; a card already wearing it keeps its own. */
  function markBeat(el: Element, tempo: number, ms: number): void {
    if (el.hasAttribute(REVEAL_BEAT_ATTR)) return;
    markTempo(el, tempo);
    el.setAttribute(REVEAL_BEAT_ATTR, '');
    mark(el);
    schedule(() => el.removeAttribute(REVEAL_BEAT_ATTR), ms);
  }

  /**
   * One hit: a mark from `from` to `to`, then `land` — at once under reduced motion, where only the flash is drawn.
   * `delayMs` and the flight are on the instance's clock (`tempo`).
   * `retarget` finds where it lands again when `to` is no longer drawn by its beat: a card that left its row in a
   * view after this one is its kept gap, and its stand-in, by then.
   */
  function hit(
    from: Boxed,
    to: Element,
    key: string,
    colour: NumberColour,
    delayMs: number,
    land: () => void,
    hue: ManaColor | null,
    amount: number,
    tempo: number,
    retarget?: () => Element | null,
  ): void {
    const power = damagePower(amount);
    const ms = HIT_MS;
    const root = overlay();
    if (root === null || reduced()) {
      atBeat(
        () => {
          flash(to, colour, tempo);
          land();
        },
        delayMs,
        tempo,
      );
      return;
    }
    atBeat(() => {
      const target = to.isConnected ? to : (retarget?.() ?? null);
      if (target === null) return land();
      const box = root.getBoundingClientRect();
      // A card leaving is drawn as its copy over the kept gap (`departures.ts`): aim at the card, not the gap.
      const leavingId = target.getAttribute(LEAVING_GAP_ATTR);
      const end = centreIn((leavingId === null ? null : root.querySelector(`[${DEPARTURE_ATTR}="${leavingId}"]`)) ?? target, box);
      const look = colour === 'danger' ? 'bolt' : 'heal';
      const ball = fly(root, centreIn(from, box), end, key, look, ms, hue, power, tempo);
      schedule(() => {
        ball.remove();
        impact(root, end, look, key, hue, power, tempo);
        // AF420: a spell's own blow shakes the table too (`boltShakePx`).
        if (look === 'bolt') shakes.add(shake(canvas, boltShakePx(amount), key, tempo));
        flash(target.isConnected ? target : (retarget?.() ?? target), colour, tempo);
        land();
      }, ms / tempo);
    }, delayMs, tempo);
  }

  /**
   * A blow with no projectile (combat damage): a crash where it lands — dust and rocks, not fire — and
   * the table shaking, as heavy as the damage: the crash by `damagePower` (`crash.ts`), the table as a
   * landing of that power moves it (`entries.ts`'s `entryWeight`, the one curve). At `at` when given
   * (where two cards meet), else on `to`. A charge's blow (`charger`, the size of the card that struck)
   * is a landing's quake (`quake.ts`) less its cracks: from 8 the cards around it are knocked away (the
   * operator, 2026-10-30: "remember how we added that nice board animation for when emrakul hits the
   * board? i want to try something similar with when strong creatures hit the opponent"), but the
   * table cracks only under a landing (2026-11-01, of a crack out of the struck player's portrait: "the
   * crack looks ugly"); two creatures' blow only shakes it, the rammers being out on the table.
   */
  function bang(to: Element, key: string, amount: number, tempo: number, at: Point | null = null, share = 1, charger: { w: number; h: number } | null = null): void {
    const root = overlay();
    if (root === null || reduced()) return;
    const point = at ?? centreIn(to, root.getBoundingClientRect());
    crash(root, point, damagePower(amount), key, share, tempo);
    const weight = entryWeight(amount);
    if (charger === null) {
      shakes.add(shake(canvas, weight.shakePx, key, tempo));
      return;
    }
    const box = root.getBoundingClientRect();
    shakes.add(quake(canvas, root, { x: box.left + point.x, y: box.top + point.y, ...charger }, { ...weight, cracks: null }, key, null, tempo).cancel);
  }

  /**
   * Where an entry's stand-in starts: the graveyard pile it left; a card's size at the middle of the hand
   * it left (the hand is a whole row of cards, and the stand-in starts the size of what it starts from);
   * where the stack drew it. Null for exile and tokens, which appear over their slot.
   */
  function entryFrom(origin: Arrival['origin'], from: Boxed | null, pileOwner: 'you' | 'them' | null, card: Element): Pick<Element, 'getBoundingClientRect'> | null {
    if (origin === 'graveyard') return pileOwner === null ? null : zoneOf(canvas, pileOwner, origin);
    let box: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> | null = null;
    if (origin === 'stack' && from !== null) box = boxOf(from);
    const hand = origin === 'hand' && pileOwner !== null ? zoneOf(canvas, pileOwner, 'hand') : null;
    if (hand !== null) {
      const h = hand.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      box = { left: h.left + h.width / 2 - c.width / 2, top: h.top + h.height / 2 - c.height / 2, width: c.width, height: c.height };
    }
    if (box === null) return null;
    const at = box;
    return { getBoundingClientRect: () => DOMRect.fromRect(at) };
  }

  /**
   * A permanent from nowhere visible (a card out of a library) travels from `from` into its slot and
   * lands as heavy as its `heft`, as a played card lands; in place when there is nowhere to come
   * from. Every other origin plays its own motion as one stand-in (`entries.ts`): raised out of a
   * graveyard, blinked back from exile, released as a token, and off the stack (`from`, where the
   * stack drew it) or out of a hand (its owner's hand) as a cast card lands — Fast Mode: the landing
   * alone, no climb to the hang point.
   */
  function arrive(
    cardId: number,
    source: number | null,
    from: Boxed | null,
    delayMs: number,
    origin: Arrival['origin'],
    heft: number,
    pileOwner: 'you' | 'them' | null,
    tempo: number,
  ): void {
    const el = battlefieldCard(canvas, cardId);
    if (el === null) return;
    const root = overlay();
    if (origin !== 'other' && root !== null && !reduced()) {
      const weight = entryWeight(heft);
      el.setAttribute(ARRIVING_ATTR, source === null ? '' : String(source));
      markTempo(el, tempo);
      mark(el);
      atBeat(() => {
        // React may have drawn the row again meanwhile: the card as it is drawn now.
        const now = el.isConnected ? el : battlefieldCard(canvas, cardId);
        if (now === null) {
          el.removeAttribute(ARRIVING_ATTR);
          return;
        }
        now.setAttribute(ARRIVING_ATTR, source === null ? '' : String(source));
        markTempo(now, tempo);
        mark(now);
        const key = `entry:${cardId}`;
        const run = fast()
          ? playLanding(canvas, root, now, weight, key, tempo)
          : playEntry({
              board: canvas,
              overlay: root,
              card: now,
              from: entryFrom(origin, from, pileOwner, now),
              motion: entryMotionFor(origin),
              weight,
              key,
              tempo,
            });
        run.then(() => now.removeAttribute(ARRIVING_ATTR));
      }, delayMs, tempo);
      return;
    }
    el.setAttribute(ARRIVING_ATTR, source === null ? '' : String(source));
    markTempo(el, tempo);
    mark(el);
    const settle = (): void => {
      el.removeAttribute(ARRIVING_ATTR);
      el.removeAttribute(CAST_LANDING_ATTR);
    };
    if (from === null || reduced()) {
      // Fades in where it is (`numbers.css`), from the moment its beat comes.
      el.setAttribute(CAST_LANDING_ATTR, '');
      atBeat(
        () => {
          el.removeAttribute(CAST_LANDING_ATTR);
          schedule(settle, ARRIVE_FADE_MS / tempo);
        },
        delayMs,
        tempo,
      );
      return;
    }
    el.setAttribute(CAST_LANDING_ATTR, '');
    atBeat(() => {
      // React may have drawn the row again meanwhile: the card as it is drawn now.
      const now = el.isConnected ? el : battlefieldCard(canvas, cardId);
      if (now === null) return settle();
      now.setAttribute(ARRIVING_ATTR, source === null ? '' : String(source));
      markTempo(now, tempo);
      mark(now);
      now.removeAttribute(CAST_LANDING_ATTR);
      const ghost = parkedGhost(canvas, cardId);
      if (ghost === null) return settle();
      ghost.removeAttribute(ARRIVING_ATTR);
      const r = boxOf(from);
      landCastGhost(canvas, null, ghost, { x: r.left + r.width / 2, y: r.top + r.height / 2 }, now, landingWeight(heft), tempo);
      schedule(() => now.removeAttribute(ARRIVING_ATTR), GLIDE_MS / tempo);
    }, delayMs, tempo);
  }

  /** Where a card's hit lands: its row card, else the gap its row keeps while it leaves. */
  function hitTarget(cardId: number): HTMLElement | null {
    return battlefieldCard(canvas, cardId) ?? canvas.querySelector<HTMLElement>(`[${LEAVING_GAP_ATTR}="${cardId}"]`);
  }

  /**
   * Draws a view's beats. Every length here is on the instance's own clock (`./tempo.ts`), which runs `tempo` times
   * the wall's: a beat's timer, a note of when something lands, and what each effect is handed are wall time.
   */
  function apply(diff: ViewDiff, before: BoardView | null, revealed: Revealed | undefined, mills: readonly Mill[], tempo: number): void {
    const item = diff.resolved[0];
    const reveal = revealOf(item, revealed, tempo);
    // The card the hits leave glows for a beat from the moment the resolution is drawn, so they always leave it
    // glowing: drawn with little or none of its reveal's beat left (a slow client, or a reflexive trigger's borrowed
    // reveal), the reveal is still seen before the damage.
    if (reveal !== null && reveal.at instanceof Element && canvas.contains(reveal.at)) markBeat(reveal.at, tempo, REVEAL_BEAT_MS / tempo);
    const origin = reveal?.at ?? sourceOf(item);
    const effects =
      diff.life.length + diff.hits.length + diff.departures.length + diff.arrivals.length + mills.length + diff.pt.length + diff.damage.filter((c) => c.to > c.from).length > 0;
    // What it does starts at once (a reveal's beat aside); the spell waits on the stack meanwhile and goes last (`placed.ts`).
    const startMs = reveal?.waitMs ?? 0;
    /**
     * A hit is drawn in its spell's colour (the operator, 2026-10-15): the resolving card's first colour,
     * colourless for none — a land's as its sounds take it, from what it makes (2026-10-17: "the source
     * damage for valakut should be red, not colorless"; `sound-events.ts`'s `cardColours`).
     */
    const sourceOnBoard = before?.players.flatMap((pl) => pl.battlefield).find((c) => c.id === item?.sourceCardId);
    const spellHue = item?.sourceCard == null ? null : ((cardColours(item.sourceCard, sourceOnBoard?.choices)[0] as ManaColor | undefined) ?? null);
    if (item !== undefined) lastResolution = { item, origin, hue: spellHue, at: Date.now() };
    let beat = 0;
    const nextDelay = (): number => startMs + beat++ * BEAT_STAGGER_MS;
    /** Bolts go one after another, far enough apart that each one's slam (and the death it causes) reads on its own (the operator, 2026-10-15: "all cards seem to go away at the same time"). */
    let bolt = 0;
    const nextBolt = (): number => startMs + bolt++ * BOLT_STAGGER_MS;
    /** The view's timeline, each part set off as it is reached, on this instance's clock: its length is theirs. */
    const stage = Stage.of(canvas);
    const ctx = blowContext(overlay() ?? canvas, tempo);
    const parts: Running[] = [];
    const play = (clip: Timed): void => void parts.push(clip(ctx));
    const leaving = new Map(diff.departures.map((d) => [d.cardId, d]));
    /** When the hit on each card that is leaving lands: it goes then (the operator: "die when they get impacted"). */
    const fatalLand = new Map<number, number>();
    /** When the first hit on a player lands, this view: its life total's sound waits for it. */
    let firstLifeLand: number | null = null;
    /** When the first hit on a card lands, and when the first permanent starts leaving: the damage and death sounds wait for them. */
    let firstCardImpact: number | null = null;
    let firstExit: number | null = null;
    /** The sounds only this drawing knows the moment of (a charge, a blow, a crack), in ms from now. */
    const sounds: { role: string; ms: number; intensity: number; mine: boolean; colourCell?: string | null }[] = [];
    /**
     * Each ball is heard as it slams in, once per target (the operator, 2026-10-25: Pyroclasm's fire "multiple
     * times for each target", and an impact "when the fireball hits"): on the caster's side, a spell's with its
     * colour's spell cell on top, as `sound-events.ts` layers the resolve.
     */
    const caster = before?.players.find((p) => p.name === item?.controllerName) ?? before?.players.find((p) => p.id === before.activePlayerId);
    const spellCell = item === undefined || item.isAbility || item.sourceCard === null ? null : `${colourRow(cardColours(item.sourceCard, sourceOnBoard?.choices))}|spell`;
    const boltSound = (landsAt: number, amount: number): void => {
      sounds.push({ role: 'g.spell-hit', ms: landsAt, intensity: damagePower(amount), mine: caster?.isViewer === true, colourCell: spellCell });
    };
    /** Whether `cardId` stood on the viewer's side of the table: whose sound it is. */
    const viewers = (cardId: number): boolean =>
      prevView?.players.some((p) => p.isViewer && p.battlefield.some((c) => c.id === cardId)) === true ||
      diff.departures.some((d) => d.cardId === cardId && prevView?.players.find((p) => p.id === d.playerId)?.isViewer === true);

    /*
     * Combat: each creature rams what it hit (`ram.ts`, `planRams`), and what it hit is hit — the
     * impact, a death, a player's life — as it strikes. Outside a resolution only: what resolved draws
     * its bolts instead. Fast Mode and reduced motion draw no ram, and every hit lands at once.
     */
    // A card struck is a creature if it was one before the blow or still is after (one that died of it is gone after).
    const creatures = new Set([before, prevView].flatMap((v) => v?.players.flatMap((pl) => pl.battlefield.filter((c) => c.card.typeLine.includes('Creature')).map((c) => c.id)) ?? []));
    const combat =
      origin === null && !fast() && !reduced() && overlay() !== null
        ? planRams(diff.hits, diff.faceHits, (id) => leaving.has(id) || battlefieldCard(canvas, id) !== null, (id) => creatures.has(id))
        : null;
    /** The players a ram strikes, this view. */
    const charged = new Set(diff.faceHits.filter((h) => combat?.hitAt.has(h.seq) === true).map((h) => h.playerId));

    /** Who stood on a battlefield as this fought, in whichever of `before`/the view just drawn still has it. */
    const controllerOf = (cardId: number): number | null => {
      for (const v of [before, prevView]) {
        const found = v?.players.find((p) => p.battlefield.some((c) => c.id === cardId));
        if (found !== undefined) return found.id;
      }
      return null;
    };
    const cardOn = (cardId: number): BoardCard | null => {
      for (const v of [before, prevView]) {
        for (const p of v?.players ?? []) {
          const found = p.battlefield.find((c) => c.id === cardId);
          if (found !== undefined) return found;
        }
      }
      return null;
    };
    /**
     * `playerId`'s own sources that struck in this combat (see the header's "A life gain in combat"):
     * lifelink-tagged ones win when any are, else every source of theirs that landed a blow this view.
     */
    const gainSourcesAt = (playerId: number): { cardId: number; at: number; amount: number }[] => {
      if (combat === null) return [];
      const struck = [
        ...diff.hits.map((h) => ({ seq: h.seq, cardId: h.sourceId, amount: h.amount })),
        ...diff.faceHits.map((h) => ({ seq: h.seq, cardId: h.sourceId, amount: h.amount })),
      ];
      const bySource = new Map<number, { cardId: number; at: number; amount: number }>();
      for (const h of struck) {
        if (h.cardId === null || controllerOf(h.cardId) !== playerId) continue;
        const at = combat.hitAt.get(h.seq);
        if (at === undefined) continue;
        const prior = bySource.get(h.cardId);
        if (prior === undefined || h.amount > prior.amount) bySource.set(h.cardId, { cardId: h.cardId, at, amount: h.amount });
      }
      const all = [...bySource.values()];
      const lifelinkers = all.filter((s) => hasKeyword(cardOn(s.cardId)?.keywords, 'lifelink'));
      return lifelinkers.length > 0 ? lifelinkers : all;
    };

    /** A combat blow's life landings, scheduled after the rams' blows so a timer due at the same moment fires second. */
    const afterBlows: (() => void)[] = [];
    for (const change of diff.life) {
      const face = faceBox(canvas, change.playerId);
      if (face === null) continue;
      const delta = change.to - change.from;
      /** This player's damage instances this view, by Forge's own seq (`diff.faceHits`). */
      const faceHitsHere = diff.faceHits.filter((h) => h.playerId === change.playerId);
      // Until its first instance lands, the counter still reads what it read before the resolution (or the ram).
      const span = face.querySelector<HTMLElement>('[data-testid="life"]');
      if (span !== null) span.textContent = String(change.from);
      /**
       * Each instance lands whole, in order (`lifeChunks`): the counter moves by it at once, each its own
       * order so a hit still in flight from an older change never writes over a newer total.
       */
      const landChunk = (before: number, chunk: LifeChunk): (() => void) => {
        const order = ++lifeOrder;
        return () => landLife(change.playerId, change.from + before + chunk.delta, chunk.delta, order, tempo);
      };
      if (charged.has(change.playerId) && combat !== null) {
        /*
         * One number counts the loss up blow by blow, from Forge's own per-source hits as each attacker
         * strikes, and the counter lands each blow whole with it.
         */
        const blows = faceHitsHere.flatMap((h) => {
          const at = combat.hitAt.get(h.seq);
          return at === undefined ? [] : [{ at, amount: h.amount }];
        });
        const chunks = lifeChunks(delta, blows, RAM_STAGGER_MS);
        const firstAt = chunks[0]!.at;
        if (firstLifeLand === null || firstAt < firstLifeLand) firstLifeLand = firstAt;
        let update: (delta: number) => void = () => undefined;
        let running = 0;
        chunks.forEach((chunk, i) => {
          const before = running;
          running += chunk.delta;
          const total = running;
          const landed = landChunk(before, chunk);
          // Timed once the blows are (`afterBlows`): at the same moment, the blow draws first and its number after.
          afterBlows.push(() => play(at(chunk.at, moment(() => {
            landed();
            if (i === 0) update = spawn({ anchorKey: `face:${change.playerId}`, at: face, delta: total, holdMs: chunks[chunks.length - 1]!.at - firstAt, tempo });
            else update(total);
          }))));
        });
        continue;
      }
      const gainSources = delta > 0 ? gainSourcesAt(change.playerId) : [];
      if (gainSources.length > 0) {
        const landAt = Math.max(...gainSources.map((s) => s.at));
        if (firstLifeLand === null || landAt < firstLifeLand) firstLifeLand = landAt;
        play(hold(landAt));
        let left = gainSources.length;
        const landed = landChunk(0, { at: 0, delta });
        for (const source of gainSources) {
          const from = hitTarget(source.cardId) ?? face;
          hit(
            from,
            face,
            `lifelink:${source.cardId}:${change.playerId}`,
            'success',
            source.at,
            () => {
              // Forge reports a combat's lifelink as one gain: it lands once, at the last mote in.
              if (--left > 0) return;
              landed();
              spawn({ anchorKey: `face:${change.playerId}`, at: face, delta, tempo });
            },
            null,
            source.amount,
            tempo,
          );
        }
        continue;
      }
      // In the order Forge dealt them: an ordinal is all the timing a resolution's instances need.
      const chunks = lifeChunks(
        delta,
        faceHitsHere.map((h, i) => ({ at: i, amount: h.amount })),
        1,
      );
      let running = 0;
      chunks.forEach((chunk, i) => {
        const before = running;
        running += chunk.delta;
        const landed = landChunk(before, chunk);
        const land = (): void => {
          landed();
          spawn({ anchorKey: `face:${change.playerId}`, at: face, delta: chunk.delta, tempo });
        };
        const carried = item === undefined ? carriedResolution(faceHitsHere) : null;
        const hitItem = item ?? carried?.item;
        const hitOrigin = item === undefined ? (carried?.origin ?? null) : origin;
        if (hitOrigin === null || hitItem === undefined) {
          // Nothing travels (a payment, Fast Mode, reduced motion): each instance in turn, Fast Mode all at once.
          play(at(fast() ? 0 : i * BOLT_STAGGER_MS, moment(land)));
          return;
        }
        const delay = nextBolt();
        play(hold(delay + HIT_MS));
        if (firstLifeLand === null) firstLifeLand = delay + HIT_MS;
        // AF420: seeded by the resolution too (the stack item's own id), so every cast flies its own
        // arc — the same key on both screens; a later instance of the same resolution adds its index.
        const key = i === 0 ? `player:${change.playerId}:${hitItem.id}` : `player:${change.playerId}:${hitItem.id}:${i}`;
        hit(hitOrigin, face, key, lifeColour(chunk.delta), delay, land, item === undefined ? (carried?.hue ?? null) : spellHue, Math.abs(chunk.delta), tempo);
        if (chunk.delta < 0) boltSound(delay + HIT_MS, -chunk.delta);
      });
    }
    /*
     * Forge's own hits (`PlayBridge.java`'s `damage`): a creature that took lethal damage is already in
     * its graveyard in this view, so this is the only word that it was hit. From what resolved, else
     * from the source on a battlefield (an attacker, a blocker), else where it lands.
     */
    for (const h of diff.hits) {
      const target = hitTarget(h.cardId);
      if (target === null) continue;
      const departure = leaving.get(h.cardId);
      // Its badge keeps the damage it had until the hit lands: Forge marks a wipe's damage before any of it is drawn.
      const wasDamage = before?.players.flatMap((pl) => pl.battlefield).find((c) => c.id === h.cardId)?.damage;
      if (wasDamage !== undefined) host.holdDamage?.(h.cardId, wasDamage);
      // No number: the slam is the hit (the operator, 2026-10-15) — what is left of its toughness is the badge's.
      const land = (): void => {
        if (wasDamage !== undefined) host.releaseDamage?.(h.cardId);
        flash(hitTarget(h.cardId) ?? target, 'danger', tempo);
        hitsDue.delete(h.cardId);
        host.strike?.(h.cardId);
      };
      const key = `card:${h.cardId}:${h.seq}`;
      // A projectile only from what resolved: combat damage is a crash, as its rammer strikes.
      const delay = origin === null ? (combat?.hitAt.get(h.seq) ?? 0) : nextBolt();
      const landsAt = origin === null ? delay : delay + HIT_MS;
      if (departure !== undefined) fatalLand.set(h.cardId, Math.max(fatalLand.get(h.cardId) ?? 0, landsAt));
      hitsDue.set(h.cardId, { at: Math.max(hitsDue.get(h.cardId)?.at ?? 0, Date.now() + landsAt / tempo), tempo });
      if (firstCardImpact === null || landsAt < firstCardImpact) firstCardImpact = landsAt;
      if (origin === null) {
        play(at(delay, moment(() => {
          // A rammed hit's crash is its ram's (below): one per blow, where the two cards meet.
          if (!combat?.hitAt.has(h.seq)) bang(target, key, h.amount, tempo);
          land();
        })));
      } else {
        play(hold(landsAt));
        hit(origin, target, key, 'danger', delay, land, spellHue, h.amount, tempo, () => hitTarget(h.cardId));
        boltSound(landsAt, h.amount);
      }
    }
    /*
     * Power and toughness (`./pt-impact.ts`): the creature's card glints along its edge, up from the bottom for a
     * gain and down from the top for a loss, and its badge rolls to the new numbers at that moment, holding the old
     * ones until then. What a resolution changed glints one card after another, a beat apart (battle cry down the
     * line of attackers); a change nothing resolved (a lord's static, the cleanup) glints on every card at once.
     */
    let ptStaggered = 0;
    for (const change of diff.pt) {
      if (ptBadge(canvas, change.cardId) === null) continue;
      host.holdPT?.(change.cardId, change.from);
      const land = (): void => {
        host.releasePT?.(change.cardId);
        const root = overlay();
        const card = battlefieldCard(canvas, change.cardId);
        if (root !== null && card !== null) glintCard(root, card.querySelector('.board-card__face') ?? card, change, reduced(), schedule, tempo);
        const badge = ptBadge(canvas, change.cardId);
        if (badge !== null) impactBadge(badge, change, reduced(), schedule, tempo);
      };
      const delay = item === undefined ? startMs : nextDelay();
      if (item !== undefined) ptStaggered += 1;
      play(at(delay, moment(land, PT_IMPACT_MS)));
    }
    let fromMaker = 0;
    for (const arrival of diff.arrivals) {
      const maker = arrival.source === null ? null : battlefieldCard(canvas, arrival.source);
      if (maker !== null) fromMaker += 1;
      const delay = nextDelay();
      const weight = entryWeight(arrival.heft);
      play(hold(delay + entryDurationMs(entryMotionFor(arrival.origin === 'other' ? 'stack' : arrival.origin), weight)));
      const pileOwner: 'you' | 'them' | null =
        arrival.fromPlayerId === undefined ? null : before?.players.find((p) => p.id === arrival.fromPlayerId)?.isViewer === true ? 'you' : 'them';
      // Off the stack: from where the stack drew its spell, read now — `placed.ts` takes that card away in this same commit.
      const from = arrival.stackItemId !== undefined ? stackBox(arrival.stackItemId) : (maker ?? sourceOf(item));
      arrive(arrival.cardId, arrival.source, from, delay, arrival.origin, arrival.heft, pileOwner, tempo);
    }
    /*
     * Cards milled fly from their library to their graveyard as the effects start. The spell waits for them on the
     * stack, but nothing else does: they are in the graveyard already, and Forge sends one mill in more than one
     * frame (measured, Glimpse the Unthinkable: nine cards, then the tenth with the resolution), whose second frame
     * a hold would keep from the other seat's screen until the first run had landed.
     */
    const millEnd = mills.length === 0 ? 0 : mill.fly(mills, startMs, tempo);
    if (mills.length > 0 && prevView !== null) stage?.cue(CUE.mill, prevView.seq, Date.now() + startMs / tempo);
    /*
     * What left the battlefield goes at its beat: what a hit killed the moment that hit lands, everything
     * else (destroyed, sacrificed, exiled) as the effects start.
     */
    const exits: { departure: Departure; delayMs: number; tempo: number }[] = [];
    for (const dep of diff.departures) {
      // Why it died: Forge's word, else a hit drawn here killed it, else unknown (`departures.ts`'s `exitMotionFor`).
      const said = prevView?.deathCauses?.get(dep.cardId);
      // A hit an earlier view drew at it, still to land (`hitsDue`): due by now, perhaps, on a page running late.
      const due = hitsDue.get(dep.cardId);
      const dueMs = due === undefined ? undefined : Math.max(0, due.at - Date.now()) * tempo;
      const cause = said !== undefined ? departureCause(said) : fatalLand.has(dep.cardId) || dueMs !== undefined ? 'damage' : undefined;
      const departure: Departure = { ...dep, ...(cause === undefined ? {} : { cause }), ...(spellHue === null ? {} : { hue: spellHue }) };
      const hitAt = fatalLand.get(departure.cardId) ?? dueMs;
      // It leaves at the tempo of what killed it: a wipe's later deaths are its instance's, not a view of their own.
      const exitTempo = fatalLand.has(departure.cardId) ? tempo : (due?.tempo ?? tempo);
      const delay = fast() ? 0 : (hitAt ?? startMs);
      if (firstExit === null || delay < firstExit) firstExit = delay;
      play(hold(delay + (exitMs(departure) * tempo) / exitTempo));
      // Killed by a hit drawn here: it goes as that hit lands (`strike`); its due time, a little late, only should it never.
      exits.push({ departure, delayMs: delay / tempo + (hitAt === undefined || fast() ? 0 : STRIKE_SLACK_MS), tempo: exitTempo });
      if (exitMotionFor(departure) === 'shatter') {
        const killedBy = Math.max(0, ...diff.hits.filter((h) => h.cardId === departure.cardId).map((h) => h.amount));
        sounds.push({ role: 'g.crumble', ms: delay, intensity: damagePower(killedBy), mine: viewers(departure.cardId) });
      }
    }
    if (exits.length > 0) host.leave?.(exits);
    // After the departures: a creature that died in the fight rams as its departure's stand-in.
    const root = overlay();
    const rammers = new Set((combat?.rams ?? []).map((r) => r.sourceId));
    // The chargers form up together, at the first one's start, in a fan around the player or the card each attacks,
    // and each bends its charge out from the pack (`bendOf`).
    const chargers = (combat?.rams ?? []).filter((r) => r.kind === 'charge');
    const chargeStart = chargers.length === 0 ? 0 : Math.min(...chargers.map((r) => r.delayMs));
    const fanned = new Map<number, Point>();
    const bent = new Map<number, -1 | 1>();
    const struckEl = (target: RamPlan['target']): HTMLElement | null =>
      'playerId' in target ? faceBox(canvas, target.playerId) : (root?.querySelector<HTMLElement>(`[${DEPARTURE_ATTR}="${target.cardId}"]`) ?? hitTarget(target.cardId));
    const packOf = (target: RamPlan['target']): string => ('playerId' in target ? `fan:${target.playerId}` : `fan:card:${target.cardId}`);
    if (root !== null) {
      const packs = new Map<string, RamPlan[]>();
      for (const r of chargers) packs.set(packOf(r.target), [...(packs.get(packOf(r.target)) ?? []), r]);
      for (const [key, members] of packs) {
        const at = struckEl(members[0]!.target);
        const boxes = members.map((r) => root.querySelector<HTMLElement>(`[${DEPARTURE_ATTR}="${r.sourceId}"]`) ?? battlefieldCard(canvas, r.sourceId));
        if (at === null || boxes.some((b) => b === null)) continue;
        const froms = boxes.map((b) => boxIn(b!, root));
        const to = boxIn(at, root);
        const spots = fanOf(froms, to, key, boxIn(root, root));
        const sides = bendOf(froms.map((b, i) => ({ x: b.x + spots[i]!.x, y: b.y + spots[i]!.y })), to);
        members.forEach((r, i) => {
          fanned.set(r.sourceId, spots[i]!);
          bent.set(r.sourceId, sides[i]!);
        });
      }
    }
    const keep = (cancel: () => void, untilMs: number): void => {
      rams.add(cancel);
      play(at(untilMs, moment(() => rams.delete(cancel))));
    };
    /** The rams drawn, and the least time a rammer's attack had been on screen when its ram set off (-1 for none). */
    let ramsDrawn = 0;
    let attackLeadMs = -1;
    // Every ram's boxes first, then the rams: each one draws a copy, and a box read after a copy is
    // drawn lays the page out again — once per creature, the attack's longest frames.
    const measured = (combat?.rams ?? []).flatMap((plan) => {
      const source = root?.querySelector<HTMLElement>(`[${DEPARTURE_ATTR}="${plan.sourceId}"]`) ?? battlefieldCard(canvas, plan.sourceId);
      const target = struckEl(plan.target);
      if (root === null || source === null || target === null) return [];
      return [{ plan, source, target, from: boxIn(source, root), to: boxIn(target, root) }];
    });
    // One crash per blow: a pair that meets is one blow, drawn by whichever of the two rams first.
    const planned = combat?.rams ?? [];
    const partnerFirstOf = (plan: RamPlan): boolean =>
      plan.kind === 'meet' && planned.indexOf(plan) > planned.findIndex((r) => 'cardId' in plan.target && r.sourceId === plan.target.cardId);
    // The combat's crashes share one budget of rocks and dust (`@hadoku/ui-shell/motion`'s `particles.ts`).
    const crashShare = particleShare(measured.filter((m) => !partnerFirstOf(m.plan)).reduce((n, m) => n + crashParticles(damagePower(m.plan.amount)), 0));
    for (const { plan, source, target, from, to } of measured) {
      const struck = 'cardId' in plan.target ? plan.target.cardId : null;
      if (root === null) continue;
      ramsDrawn += 1;
      const lead = Date.now() + plan.delayMs / tempo - (attackingSince.get(plan.sourceId) ?? Date.now());
      attackLeadMs = attackLeadMs === -1 ? lead : Math.min(attackLeadMs, lead);
      const end = ramEnd(plan.kind, leaving.has(plan.sourceId), struck !== null && leaving.has(struck));
      // The blow: one crash per ram (a pair that meets is one blow), where the cards meet, or on the avatar.
      const partnerFirst = partnerFirstOf(plan);
      if (!partnerFirst) {
        const strike = strikeOffset(from, to, plan.kind);
        const hitPoint = plan.kind === 'charge' ? to : { x: (from.x + strike.x + to.x) / 2, y: (from.y + strike.y + to.y) / 2 };
        const point = plan.kind === 'meet' ? { x: from.x + strike.x, y: from.y + strike.y } : hitPoint;
        // The struck player's avatar recoils from the blow, away from where the charge set off (`recoil.ts`),
        // in the blow's own callback: from two timers the browser can paint the crash a frame before the recoil.
        const spot = fanned.get(plan.sourceId) ?? { x: 0, y: 0 };
        const launch = plan.kind === 'charge' && 'playerId' in plan.target ? { x: from.x + spot.x, y: from.y + spot.y } : null;
        play(
          at(
            plan.delayMs + contactMs(plan.kind),
            moment(() => {
              bang(target, `crash:${plan.sourceId}`, plan.amount, tempo, point, crashShare, plan.kind === 'charge' ? { w: from.w, h: from.h } : null);
              if (launch !== null) shakes.add(recoil(target, launch, to, plan.amount, `crash:${plan.sourceId}`, tempo));
            }),
          ),
        );
        const contact = plan.delayMs + contactMs(plan.kind);
        const mine = viewers(plan.sourceId);
        // On a player the blow is as big as its damage, and a crowd cheers from 5 (`impactRole`, `cheerRole`).
        // A charge into a planeswalker or a battle is its own blow (the operator, 2026-10-25).
        const blow = plan.kind !== 'charge' ? 'g.crash' : 'playerId' in plan.target ? impactRole(plan.amount) : 'g.walker-hit';
        sounds.push({ role: blow, ms: contact, intensity: plan.power, mine });
        const cheer = plan.kind === 'charge' ? cheerRole(plan.amount) : null;
        if (cheer !== null) sounds.push({ role: cheer, ms: contact, intensity: plan.power, mine });
      }
      // A charge winds up and punches by its damage on the landing's curve; it sounds as it launches, out of its wind-up.
      const weight = entryWeight(plan.amount).power;
      if (plan.kind === 'charge') sounds.push({ role: 'g.charge', ms: plan.delayMs + ALIGN_MS + windUpOf(weight).ms, intensity: plan.power, mine: viewers(plan.sourceId) });
      // Blasted as hard as what struck it hit: its partner's power when they met.
      const struckBy = (combat?.rams ?? []).find((r) => 'cardId' in r.target && r.target.cardId === plan.sourceId)?.power ?? plan.power;
      keep(
        ram(root, source, from, to, plan.kind, end, `ram:${plan.sourceId}`, plan.delayMs, plan.power, struckBy, { start: plan.kind === 'charge' ? chargeStart : plan.delayMs, at: fanned.get(plan.sourceId) ?? null, weight, side: bent.get(plan.sourceId), tempo }),
        plan.delayMs + ramMs(plan.kind, end, weight),
      );
      // A creature killed by a blow it did not ram back into is blasted away from the one that struck it.
      if (struck !== null && !rammers.has(struck) && leaving.has(struck)) {
        const contact = plan.delayMs + contactMs(plan.kind);
        keep(blast(root, target, from, to, `blast:${struck}`, contact, plan.power, tempo), contact + BLAST_MS);
      }
    }
    for (const later of afterBlows) later();
    /** When something on this instance's clock happens, on the wall's. */
    const wall = (ms: number): number => Date.now() + ms / tempo;
    if (prevView !== null && firstCardImpact !== null) stage?.cue(CUE.card, prevView.seq, wall(firstCardImpact));
    if (prevView !== null) stage?.cue<readonly BoardSound[]>(CUE.sounds, prevView.seq, sounds.map((s) => ({ role: s.role, at: wall(s.ms), intensity: s.intensity, mine: s.mine, colourCell: s.colourCell ?? null })));
    if (prevView !== null && firstExit !== null) stage?.cue(CUE.exit, prevView.seq, wall(firstExit));
    if (item !== undefined && effects) stage?.cue(CUE.effects, item.id, Math.max(Date.now() + together(parts).endsInMs, wall(Math.max(startMs, millEnd))));
    if (item !== undefined) noteResolvedTempo(item.id, tempo);
    // The other seat's attack is seen before anything after it is drawn (`live/pace.ts` waits on this beat).
    if (diff.attacks.length > 0 && !fast()) {
      play(hold(ATTACK_BEAT_MS));
      host.report?.({ what: 'attack', attackers: diff.attacks.length, beatMs: Math.round(ATTACK_BEAT_MS / tempo) });
    }
    // What waits on these beats goes at their 90% (`../motion.ts`'s `UNLOCK_AT`); the result screen waits for them all.
    const view = drawing(parts, stage);
    if (view.endsInMs > 0) stage?.track(view, { root: canvas });
    if (firstLifeLand !== null && prevView !== null) stage?.cue(CUE.life, prevView.seq, wall(firstLifeLand));
    if (diff.pt.length > 0) host.report?.({ what: 'pt', resolved: item?.id ?? -1, changes: diff.pt.length, staggered: ptStaggered, motion: !reduced() });
    if (beat > 0 || bolt > 0 || reveal !== null || diff.departures.length > 0 || (combat?.rams.length ?? 0) > 0) {
      host.report?.({
        what: 'beats',
        resolved: item?.id ?? -1,
        source: item?.sourceCardId ?? -1,
        // How fast this instance was drawn (`./tempo.ts`); `from` says whether a reveal went first.
        tempo,
        revealWaitMs: Math.round(startMs),
        from: reveal !== null ? 'reveal' : origin === null ? 'none' : 'source',
        hits: bolt,
        forgeHits: diff.hits.length,
        rams: combat?.rams.length ?? 0,
        ramsDrawn,
        attackLeadMs: Math.round(attackLeadMs),
        arrivals: diff.arrivals.length,
        fromMaker,
        departures: diff.departures.length,
        totalMs: Math.round(view.endsInMs),
        motion: !reduced(),
      });
    }
  }

  /** What the next view's diff reads of this one's stack: when each item was first drawn, and where. */
  function noteStack(view: BoardView): void {
    const now = Date.now();
    const ids = new Set(view.stack.map((item) => item.id));
    for (const id of ids) if (!firstSeen.has(id)) firstSeen.set(id, now);
    for (const id of [...firstSeen.keys()]) if (!ids.has(id)) firstSeen.delete(id);
    stackCards.clear();
    for (const el of canvas.querySelectorAll('[data-placed-spell]:not([data-placed-leaving])')) {
      const id = Number(el.getAttribute('data-placed-spell'));
      if (Number.isFinite(id)) stackCards.set(id, el);
    }
  }

  return {
    notify(view: BoardView, revealed?: Revealed) {
      if (!live) return;
      const before = prevView;
      const all = diffViews(before, view);
      // A card a seat played lands by its play's own trip (`gestures/cast.ts`'s `landCastGhost`), never twice.
      const diff = host.landingDrawn === undefined ? all : { ...all, arrivals: all.arrivals.filter((a) => !host.landingDrawn!(a.cardId)) };
      prevView = view;
      const mills = millsOf(before, view, setAside);
      setAside = setAsideAfter(before, view, setAside);
      // What a reveal belongs to resolves next: the top of the stack drawn before this view, at the tempo it will resolve at.
      const top = before?.stack[0];
      const revealTempo = top === undefined ? 1 : nextTempo(tempoCount, `resolve:${itemKey(top)}`, view.turn);
      // The instance this view draws, and which of its kind this turn it is (`./tempo.ts`).
      const key = before === null ? null : instanceKey(diff, mills, view);
      const tempo = tempoOf(key === null ? 0 : countInstance(tempoCount, key, view.turn));
      timed('effects', () => apply(diff, before, revealed, mills, tempo));
      markReveal(revealed, revealTempo);
      noteStack(view);
      noteTempoStack(view);
      const attacking = new Set(view.players.flatMap((p) => p.battlefield.filter((c) => c.attacking).map((c) => c.id)));
      for (const id of attackingSince.keys()) if (!attacking.has(id)) attackingSince.delete(id);
      for (const id of attacking) if (!attackingSince.has(id)) attackingSince.set(id, Date.now());
    },
    noteStack(view: BoardView) {
      if (live) noteStack(view);
    },
    dispose() {
      live = false;
      timers.clear();
      mill.dispose();
      for (const view of [...views]) view.cancel();
      for (const cancel of rams) cancel();
      rams.clear();
      for (const cancel of shakes) cancel();
      shakes.clear();
      overlay()
        ?.querySelectorAll('.board-number')
        .forEach((el) => el.remove());
      // The colour sits on the seat bar's own life span, outside the overlay —
      // the one piece of this module that reaches into markup it does not own.
      canvas.querySelectorAll<HTMLElement>('[data-testid="life"][data-number-life-colour], [data-testid="life"][data-life-landed]').forEach((el) => {
        delete el.dataset.numberLifeColour;
        delete el.dataset.lifeLanded;
      });
      overlay()
        ?.querySelectorAll('.effect-hit, .effect-trail, .effect-impact')
        .forEach((el) => el.remove());
      for (const el of marked) {
        el.removeAttribute('data-hit-flash');
        el.removeAttribute(ARRIVING_ATTR);
        el.removeAttribute(REVEAL_BEAT_ATTR);
      }
      canvas.querySelectorAll(`[${PT_IMPACT_ATTR}]`).forEach(clearImpact);
      overlay()
        ?.querySelectorAll(`.${PT_GLINT_CLASS}`)
        .forEach((el) => el.remove());
      marked.clear();
    },
  };
}
