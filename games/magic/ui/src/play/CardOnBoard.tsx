/*
 * One card on the board, and when it is the bottom of a pile everything stacked on it (`CardOnBoard`), with
 * the state a printed card does not have drawn on it: its P/T badge, its marks, counters and tags, a held
 * card's cost now, a Room's doors. `Board.tsx` lays the cards out; this draws one.
 *
 * ## Cards are `CardTile`
 *
 * Every card on the board is the draft's own `CardTile`, unchanged — our layout, our pips, and art through
 * the art resolver (`draft/cardImage.ts` → `@hadoku/carddata/art`) from the Scryfall id the adapter looked
 * up. No host is named here. A card with no id is the text tile, which is a whole card on its own. The
 * board adds only the state a printed card doesn't have (damage, counters, tapped, attacking, blocking,
 * summoning sickness), and it DRAWS that state rather than writing it: see "a card's state is drawn" below.
 *
 * ## P/T on the board is the board's badge, not the tile's stat
 *
 * A creature on a battlefield wears `3 / 1` — the current power and what is LEFT of the toughness — in a
 * badge this file draws (`PowerToughness`), because the art covers `CardTile`'s printed `.card__stat`.
 * `board-view.ts`'s `boardPT` decides what the numbers mean; this decides what they look like. Buffed is
 * blue, hurt is red, and **colour is never the only signal**: each state also carries a marker glyph, a
 * heavier weight, and the whole thing in words in the badge's accessible name. A card with no printed base
 * draws plain, which is the honest answer and never a guessed buff.
 *
 * ## Tapped is turned sideways, and so is an attacker
 *
 * A tapped card is rotated a quarter turn inside a landscape box of the same width (`card-badges.css`), so it
 * reads as tapped at a glance and still takes no more room than its column. That is the WHOLE of "tapped"
 * here, and an ATTACKING creature is drawn the same way (the operator: *"creatures should tap when they
 * are attacking"*). `data-tapped` and `data-attacking` stay two attributes, because they are two facts;
 * only the drawing is shared — and not for a creature with vigilance (`data-vigilant`), which attacks
 * without tapping.
 */

import { createContext, memo, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { restartMark } from '@hadoku/ui-shell/motion';

import { CardTile } from '../components/CardTile.tsx';
import type { TileCard } from '../components/faceCrop.ts';
import { colorWordToken, ManaPip } from '../components/ManaPip.tsx';
import {
  boardPT,
  type BoardCard,
  type BoardCardChoice,
  type BoardCardState,
  type BoardCardWaiting,
  type BoardDoor,
  type PTState,
} from './board-view.ts';
import { counterGlyph, hasKeyword, keywordGlyph, keywordTags } from './card-words.ts';
import { copiesIn, permanentType, type ArrangeSlot, type Pile } from './arrangement.ts';
import { CornerMark, copyTip, type StateMark } from './copyMark.tsx';
import { HiddenCard } from './HiddenCard.tsx';
import { doomedMark, type BoardInteraction, type HeldTags } from './interaction.ts';
import type { Held } from './live/damage-hold.ts';
import type { PT } from './live/pt-impact.ts';
import { CheckMark, StormArt } from './marks.tsx';
import { loopPhase, UNLOCK_BEAT_MS } from './motion.ts';
import { Relations } from './Relations.tsx';
import { useRailFit } from './tag-rail.ts';
import { choiceTip, keywordTip, MARK_TIP, SEEN_TIP, stateTip, waitingTip } from './tip/words.ts';

/**
 * A planeswalker's loyalty, drawn the way a creature's power and toughness
 * are: the same badge `PowerToughness` draws below, reusing its classes
 * wholesale (`.board-card__pt`, `.board-card__pt-n`) rather than a new one.
 *
 * `adapter.ts`'s `toBoardCard` already keeps `card.loyalty` CURRENT — a
 * loyalty counter when the battlefield has one, the printed value before it
 * ever does — so there is nothing to compute here. One number, not two, and
 * no `data-pt-state` (plain): a planeswalker comes with no printed base for
 * its loyalty (only `card.power`/`toughness` get a `printed` baseline), so
 * there is nothing to compare the current number against — unlike a creature's buffed/hurt
 * ink, "changing" here means only that the number on the board updates when
 * Forge's own counter does, not that it is coloured by how.
 */
function Loyalty({ entry }: { entry: BoardCard }) {
  const loyalty = Number(entry.card.loyalty);
  if (!Number.isFinite(loyalty)) return null;
  return (
    <span className="board-card__pt" data-pt="loyalty" aria-label={`loyalty ${loyalty}`} data-tip={`Loyalty ${loyalty}`}>
      <span className="board-card__pt-n" data-pt-of="loyalty">
        {loyalty}
      </span>
    </span>
  );
}

/**
 * A creature's power and toughness, as the operator asked for them (#12, #18):
 * *"3 (blue) / 1 (red)"* — the current power, and what is LEFT of the toughness.
 * Damage is drawn here and nowhere else: a 4/5 Tarmogoyf dealt 3 reads `4/2`,
 * the 2 in the danger ink with no marker (the operator, 2026-10-11, *"just show
 * 4/2(red)"*), and its accessible name says the toughness and the damage.
 *
 * `board-view.ts`'s `boardPT` decides what the numbers mean; this draws them. It
 * is the board's own badge rather than the tile's `.card__stat`, because the art
 * covers the tile and the printed stat with it, and because `CardTile` is not
 * this lane's file.
 *
 * A card with no printed base draws PLAIN — no ink, no marker — and never
 * claims a buff it cannot know about.
 *
 * A planeswalker draws its {@link Loyalty} instead — and both, when it is a
 * creature too (Gideon on his own turn): `adapter.ts` sets `card.power` off
 * Forge's current type line, so the badges follow the effect that made it one.
 */
function PowerToughness({ entry }: { entry: BoardCard }) {
  if (entry.card.loyalty === undefined) return <CreaturePT entry={entry} />;
  return (
    <>
      <Loyalty entry={entry} />
      {entry.card.power !== undefined && <CreaturePT entry={entry} />}
    </>
  );
}

/** A creature's damage, and its power and toughness, while a hit that changes them is still on its way to it (`./live/damage-hold.ts`). */
export interface BoardHolds {
  readonly damage: Held<number>;
  readonly pt: Held<PT>;
}
export const HoldsContext = createContext<BoardHolds | null>(null);
const NO_HOLD = (): (() => void) => () => undefined;

/** What `entry` is drawn with: its damage and its numbers from before a hit still in the air, else Forge's (`./live/damage-hold.ts`). */
function useShown(entry: BoardCard): BoardCard {
  const holds = useContext(HoldsContext);
  const damage = (): number | undefined => holds?.damage.shown(entry.id);
  const pt = (): PT | undefined => holds?.pt.shown(entry.id);
  const heldDamage = useSyncExternalStore(holds?.damage.subscribe ?? NO_HOLD, damage, damage);
  const heldPT = useSyncExternalStore(holds?.pt.subscribe ?? NO_HOLD, pt, pt);
  if (heldDamage === undefined && heldPT === undefined) return entry;
  return {
    ...entry,
    damage: heldDamage ?? entry.damage,
    card: heldPT === undefined ? entry.card : { ...entry.card, power: String(heldPT.power), toughness: String(heldPT.toughness) },
  };
}

function CreaturePT({ entry: forge }: { entry: BoardCard }) {
  const entry = useShown(forge);
  const pt = boardPT(entry);
  /*
   * What each number read before it last changed: a P/T impact rolls that digit out as the new one rolls in, one
   * strip (`card-badges.css`'s `data-pt-was`), so the badge is never empty mid-roll. Kept from the previous render (state
   * set while rendering, React's own pattern for it), so it is the number that was on screen, held ones included.
   */
  const [seen, setSeen] = useState<{ power?: number; toughness?: number; was: { power?: number; toughness?: number } }>(() => ({
    power: pt?.power,
    toughness: pt?.toughness,
    was: {},
  }));
  if (seen.power !== pt?.power || seen.toughness !== pt?.toughness) {
    setSeen({ power: pt?.power, toughness: pt?.toughness, was: { power: seen.power, toughness: seen.toughness } });
  }
  /*
   * No P/T and damage marked anyway — a planeswalker, a damaged non-creature,
   * or a card with no printed base. Damage is red on the P/T badge, never
   * `3 damage` beside it: the number goes in the badge's own box, in the badge's
   * own hurt ink and marker.
   */
  if (pt === null) {
    if (entry.damage <= 0) return null;
    return (
      <span
        className="board-card__pt"
        data-pt=""
        data-damage={entry.damage}
        aria-label={`${entry.damage} damage marked`}
        data-tip={`${entry.damage} damage marked`}
      >
        <span className="board-card__pt-n" data-pt-state="hurt" data-pt-of="damage">
          {entry.damage}
        </span>
      </span>
    );
  }
  const say = (what: string, value: number, state: PTState): string =>
    state === 'buffed'
      ? `${what} ${value}, up from ${what === 'power' ? pt.printed?.power : pt.printed?.toughness}`
      : state === 'hurt'
        ? `${what} ${value}, down`
        : state === 'damaged'
          ? `${what} ${value + pt.damage}, ${pt.damage} damage marked`
          : `${what} ${value}`;
  // Keyed by its value: a new number is a new element, so a P/T impact's roll (`card-badges.css`) starts on its first frame.
  const number = (value: number, state: PTState, which: 'power' | 'toughness') => (
    <span
      key={`${which}:${value}`}
      className="board-card__pt-n"
      data-pt-state={state === 'plain' ? undefined : state}
      data-pt-of={which}
      data-pt-was={seen.was[which] !== undefined && seen.was[which] !== value ? seen.was[which] : undefined}
    >
      {value}
    </span>
  );
  const said = `${say('power', pt.power, pt.powerState)}, ${say('toughness', pt.toughness, pt.toughnessState)}`;
  // A plain/plain badge's tip would only read back the two numbers already on
  // it — the operator, 2026-10-27, on exactly that: a 15/15 Wurmcoil Engine's
  // "Power 15, toughness 15" told a sighted hoverer nothing new. Buffed, hurt
  // and damaged all add a fact the badge's ink alone does not carry (what it
  // was before, or how much damage is marked), so those keep the tip.
  const tipped = pt.powerState !== 'plain' || pt.toughnessState !== 'plain';
  return (
    <span
      className="board-card__pt"
      data-pt=""
      /* Damage, on the badge that carries it — the badge itself reads hurt, so a
         damaged creature is visible before anyone reads the two numbers. */
      data-damage={pt.damage > 0 ? pt.damage : undefined}
      aria-label={said}
      data-tip={tipped ? said.charAt(0).toUpperCase() + said.slice(1) : undefined}
    >
      {number(pt.power, pt.powerState, 'power')}
      <span aria-hidden="true">/</span>
      {number(pt.toughness, pt.toughnessState, 'toughness')}
    </span>
  );
}

/*
 * ── a card's state is DRAWN ──────────────────────────────────────────────
 *
 * The operator, 2026-09-28: *"+1/+1 looks really ugly, we need a better way to
 * show that. actually all the text you have written on the card looks
 * ugly, we need to find a way to handle all of that with effects."*
 *
 * What was here was one function that turned seven states into STRINGS and
 * dropped them on a ~70px tile over real art: `tapped`, `summoning sick`,
 * `attacking`, `blocking`, `3 damage`, `token`, `1 +1/+1`. Every one of them is
 * now a treatment — or, for `token`, nothing at all (the operator, 2026-10-14:
 * "let's just get rid of the token indicator, its noise") — and each treatment
 * is in a DIFFERENT CHANNEL, which is the constraint that made this a design
 * problem rather than a CSS one:
 *
 * | state | channel | why not something else |
 * | --- | --- | --- |
 * | tapped, attacking | a quarter turn (`card-badges.css`) | the convention, and Forge's own. An attacker reads as tapped because that is what the operator asked for in item 6 and because Forge taps it a moment later anyway |
 * | attacking, blocking | an outline in the theme's danger or success (`card-badges.css`) and the combat arrow from it (`live/gestures/install.ts`), nothing in the corner (the operator, 2026-11-18: "just remove the extra attacking and blocking chips. we'll just use the arrows for now") | the arrow already says what it attacks or blocks, which a chip never could |
 * | damage | the P/T badge's own ink (`PowerToughness`) | the number that matters is what is LEFT, and the badge already holds it |
 * | counters | a numbered badge per kind, bottom-left | `+1/+1` is the compact `+3`; a kind the Mana font draws is its glyph, anything else falls back to its name; hovering names it |
 * | summoning sick | a corner mark, a drawn crescent, and nothing over the art (the operator, 2026-10-15: "let's drop the dashed summoning sickness on the art, not needed") | a mark is a shape, so it cannot be confused with any outline |
 *
 * **The three outlines already on a card are not ours to add a fourth to.** The
 * gestures lane draws a solid accent ring for "Forge is offering this"
 * (`card.css`'s `button.board-card__face`) and a dashed accent outline for "you
 * pointed at this as an attacker" (`live/gestures/gestures.css`). So nothing
 * here is an outline and nothing here is drawn in the accent: a player can tell
 * "Forge is offering this" from "this is sick" because the two are not the same
 * KIND of mark, never mind the same hue.
 *
 * **Every treatment has to read over ART, not against a flat tile.** Card art
 * renders in the deployed app; the artless screenshots are an artefact of
 * `e2e/play/browser.ts` aborting off-loopback requests. So the marks sit in
 * opaque capsules on the card's own chrome rather than relying on the tile's
 * background.
 */

/**
 * What a permanent holds (`adapter.ts`'s `holds`: a card exiled with it, an imprint), as chips down
 * its left edge, each the held card's own face, small (Draft Major #1: "show what Agatha's Soul
 * Cauldron and Mimic Vat hold"). A chip is a tile like any other, so hovering it enlarges that card in
 * the one inspector (`inspect/index.ts`); a card this seat may not see is a back. Inside the face, so
 * it turns with a tapped card and a press on it is a press on the card.
 */
function HeldCards({ entry }: { entry: BoardCard }) {
  const holds = entry.holds ?? [];
  if (holds.length === 0) return null;
  return (
    <span className="board-card__held" aria-label={`${entry.card.name} holds`}>
      {holds.map((h) => (
        <span key={h.id} className="board-card__held-card" data-held={h.id}>
          {h.card === null ? <span className="card-back" data-card-back="" aria-hidden="true" /> : <CardTile card={h.card} />}
        </span>
      ))}
    </span>
  );
}

/**
 * The marks a card wears, in a fixed order so two cards in a row read the same
 * way. The word rides along visually hidden (`card-badges.css`): the picture is for
 * the player and the word is for anything that cannot see it, which is the same
 * split the P/T badge makes between its marker glyph and its accessible name.
 * Each is `copyMark.tsx`'s `CornerMark`, the one a copy's tile in a prompt wears too.
 *
 * A card whose types an effect changed wears no mark here: `TypePill` says it, over the type bar,
 * one signal for one fact.
 */
function StateMarks({ entry }: { entry: BoardCard }) {
  const marks: StateMark[] = [];
  if (entry.summoningSick) marks.push('sick');
  if (entry.cantBlock === true) marks.push('cantBlock');
  if (entry.copyOf !== undefined) marks.push('copy');
  if (marks.length === 0) return null;
  return (
    <ul className="board-card__marks" aria-label={`${entry.card.name} status`}>
      {marks.map((mark) => (
        <CornerMark key={mark} mark={mark} tip={mark === 'copy' ? copyTip(entry.copyOf!) : MARK_TIP[mark]} />
      ))}
    </ul>
  );
}

/**
 * What one counter says on a 70px card: a marker per kind, never one for two.
 *
 * The operator: *"Counters are a badge with a number, not `1 +1/+1`. `+1/+1` is the common case
 * and deserves the compact form; a named counter falls back to its name."* So the two P/T counters
 * are a signed number (`+3`, `−1`). The operator, 2026-11-30, on a card wearing several kinds:
 * *"make sure that a creature with multiple different kinds of counters on it has different
 * markers for each of them"*, and *"hovering the counter tells you what it is"*. So a kind the Mana
 * font draws (`card-words.ts`'s `counterGlyph`: charge, time, shield, stun, lore …) is its glyph and
 * its count, and any other kind its count and its name, clipped by the stylesheet. The tip
 * (`counterTip`) and the list's accessible name say each in full.
 */
function CounterFace({ counter }: { counter: { name: string; count: number } }) {
  if (counter.name === '+1/+1') return <span aria-hidden="true">{`+${counter.count}`}</span>;
  if (counter.name === '-1/-1') return <span aria-hidden="true">{`−${counter.count}`}</span>;
  const glyph = counterGlyph(counter.name);
  if (glyph === undefined) return <span aria-hidden="true">{`${counter.count} ${counter.name}`}</span>;
  return (
    <>
      <i className={`ms ms-counter-${glyph} board-card__counter-glyph`} aria-hidden="true" />
      <span aria-hidden="true">{counter.count}</span>
    </>
  );
}

/** What hovering a counter says: its kind as Forge names it, and how many when more than one. */
function counterTip(counter: { name: string; count: number }): string {
  return `${counter.name} counter${counter.count === 1 ? '' : ` ×${counter.count}`}`;
}

const counterKind = (name: string): string => (name === '+1/+1' ? 'plus' : name === '-1/-1' ? 'minus' : 'named');

function Counters({
  entry,
  timeFirst = false,
}: {
  entry: BoardCard;
  /**
   * In exile, a suspended card's `Time` counter is the one fact that answers
   * "how long is left" — the operator's own case (Ancestral Vision) — so it
   * leads whatever else is on the card there. `Array.prototype.sort` is
   * stable, so this only moves `Time` counters forward and leaves every other
   * pair in the order Forge sent them.
   */
  timeFirst?: boolean;
}) {
  const counters = entry.counters.filter((c) => c.count !== 0);
  if (counters.length === 0) return null;
  const ordered = timeFirst
    ? [...counters].sort((a, b) => Number(b.name === 'Time') - Number(a.name === 'Time'))
    : counters;
  return (
    <ul
      className="board-card__counters"
      aria-label={`${entry.card.name} counters: ${ordered.map((c) => `${c.count} ${c.name}`).join(', ')}`}
    >
      {ordered.map((c) => (
        <li
          key={c.name}
          className="board-card__counter"
          data-counter={counterKind(c.name)}
          data-kind={c.name}
          data-count={c.count}
          data-tip={counterTip(c)}
        >
          <CounterFace counter={c} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The card's tag rail (`tag-rail.ts`): one row, right-aligned directly above the
 * P/T badge, the first tag nearest the corner, in this order: what a resolved ability left
 * waiting, the state Forge tracks a permanent is in,
 * what was chosen for a permanent, the keywords an effect gives a held card, an eye
 * on a held card the opponent was shown, then each evergreen keyword the card
 * has NOW and was not printed with.
 *
 *   - Held changes (`BoardInteraction.held`), the operator: *"can we display
 *     modified costs on cards in hand using our applied overlay tags? should
 *     apply to anything that modifies anything in hand"*. A granted keyword (a flash,
 *     a storm the card would be cast with) is a tag here; the changed cost is `CostNow`,
 *     over the printed one.
 *
 *   - Choices, the operator, 2026-10-12: *"any card that selects a color or
 *     makes a decision that becomes a permanent thing about it on the
 *     battlefield should recieve a visual indicator."* `adapter.ts`'s
 *     `choices` — every choice property Forge tracks on the card
 *     (`CHOICE_PROPS`) — one tag each; a colour is its mana symbol, anything
 *     else its words.
 *   - States, the operator, 2026-10-21: *"class cards should show their
 *     current level as a pip"*. `adapter.ts`'s `states` (`STATE_PROPS`), one
 *     tag each: a pip per step when Forge's card names the top, the reached
 *     ones filled, else the number in the same count a collapsed mark wears.
 *   - Keywords, the operator: *"a tag on the creature when they gain
 *     flying."* (`keywordTags`).
 *   - Seen, the operator, 2026-10-15: *"much like how we created a pill for
 *     cost reduction in hand, let's also create an 'eye' pill for cards that
 *     have been revealed to your opponent"* (`BoardCard.seenByOpponent`), on a
 *     card in your hand or your library's revealed top.
 *
 * Every tag says on hover (`data-tip`, the board's one tooltip) what it is. A
 * keyword is a glyph chip (`KeywordChip`). The row never wraps, so it can never
 * reach the badge below it; what does not fit the card's width folds into a "+N"
 * chip at its end that says on hover what it holds.
 */
function CardTags({
  entry,
  choices,
  states,
  waiting,
  grants = [],
  seen = false,
}: {
  entry: BoardCard;
  choices: readonly BoardCardChoice[];
  /** What Forge tracks the permanent is in (`BoardCard.states`). */
  states: readonly BoardCardState[];
  waiting: readonly BoardCardWaiting[];
  /** The keywords an effect gives a held card (`HeldTags.grants`), each with its tip. */
  grants?: readonly { readonly word: string; readonly tip: string }[];
  /** Draw the eye: a card of the viewer's the opponent was shown (`BoardCard.seenByOpponent`). */
  seen?: boolean;
}) {
  const keywords = keywordTags(entry.keywords, entry.card.oracleText);
  const waits = sameMarks(waiting, (w) => w.kind).map((group) => ({ kind: group[0]!.kind, count: group.length, tip: listed(group.map(waitingTip)) }));
  /** Each tag: its key, what the "+N" chip says for it, and its chip. */
  const tags: { key: string; said: string; chip: ReactNode }[] = [
    ...waits.map((w) => ({
      key: `effect:${w.kind}`,
      said: w.tip,
      chip: (
        <li key={`effect:${w.kind}`} className="board-card__tag" data-effect={w.kind} data-count={w.count > 1 ? w.count : undefined} data-tip={w.tip}>
          <svg className="board-card__effect-glyph" viewBox="0 0 16 16" focusable="false" aria-hidden="true">
            <path d="M4 1h8v1.5c0 2-1.4 3.6-3 4.5v2c1.6.9 3 2.5 3 4.5V15H4v-1.5c0-2 1.4-3.6 3-4.5V7C5.4 6.1 4 4.5 4 2.5Z" />
          </svg>
          {w.count > 1 && (
            <span className="board-card__tag-count" aria-hidden="true">
              {w.count}
            </span>
          )}
        </li>
      ),
    })),
    ...states.map((state) => ({
      key: `state:${state.kind}`,
      said: stateTip(state),
      chip: (
        <li key={`state:${state.kind}`} className="board-card__tag" data-state={state.kind} data-value={state.value} data-max={state.max} data-tip={stateTip(state)}>
          {state.max === undefined || state.value > state.max ? (
            <span className="board-card__tag-count">{state.value}</span>
          ) : (
            Array.from({ length: state.max }, (_, i) => <span key={i} className="board-card__state-pip" data-filled={i < state.value ? '' : undefined} aria-hidden="true" />)
          )}
        </li>
      ),
    })),
    ...choices.map((choice, i) => ({
      key: `choice:${choice.kind}:${i}`,
      said: choiceTip(choice),
      chip: (
        <li key={`choice:${choice.kind}:${i}`} className="board-card__tag" data-choice={choice.kind} data-tip={choiceTip(choice)}>
          {choice.kind === 'color' ? choice.values.map((word) => <ChoiceWord key={word} word={word} />) : choice.values.join(', ')}
        </li>
      ),
    })),
    ...grants.map((g) => ({ key: `keyword:${g.word}`, said: g.word, chip: <KeywordChip key={`keyword:${g.word}`} word={g.word} tip={g.tip} /> })),
    ...(seen
      ? [
          {
            key: 'seen',
            said: SEEN_TIP,
            chip: (
              <li key="seen" className="board-card__tag" data-seen data-tip={SEEN_TIP}>
                <svg className="board-card__seen-glyph" viewBox="0 0 16 16" focusable="false" aria-hidden="true">
                  <path
                    fillRule="evenodd"
                    d="M8 3C4.4 3 1.6 5.4.5 8c1.1 2.6 3.9 5 7.5 5s6.4-2.4 7.5-5C14.4 5.4 11.6 3 8 3Zm0 1.9a3.1 3.1 0 1 0 0 6.2 3.1 3.1 0 0 0 0-6.2Zm0 1.7a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8Z"
                  />
                </svg>
              </li>
            ),
          },
        ]
      : []),
    ...keywords.map((word) => ({ key: `keyword:${word}`, said: word, chip: <KeywordChip key={`keyword:${word}`} word={word} tip={keywordTip(word, entry.grantedBy?.[word.toLowerCase()])} /> })),
  ];
  const rail = useRef<HTMLUListElement>(null);
  const shown = useRailFit(
    rail,
    tags.map((t) => t.key).join('|'),
  );
  if (tags.length === 0) return null;
  const hidden = shown === null ? [] : tags.slice(Math.max(0, shown));
  return (
    <ul ref={rail} className="board-card__tags" aria-label={`${entry.card.name}: ${tags.map((t) => t.said).join('; ')}`}>
      {(shown === null ? tags : tags.slice(0, Math.max(0, shown))).map((t) => t.chip)}
      {hidden.length > 0 && shown !== -1 && (
        <li className="board-card__tag" data-more={hidden.length} data-tip={hidden.map((t) => t.said).join(', ')}>
          +{hidden.length}
        </li>
      )}
    </ul>
  );
}

/**
 * What a held card costs NOW (`HeldTags.cost`), as pips over the cost printed at the top of the card:
 * the operator, 2026-11-19, *"it should be on top of the manacost at the top of the card"*. At least as
 * wide as the printed cost (`--printed-pips`, `card-badges.css`), so none of it shows beside the one that replaced it.
 */
function CostNow({ entry, cost }: { entry: BoardCard; cost: NonNullable<HeldTags['cost']> }) {
  return (
    <span
      className="board-card__cost"
      data-cost={cost.tokens.join(' ')}
      data-cost-change={cost.change}
      data-tip={cost.tip}
      aria-label={`${entry.card.name} costs ${cost.tokens.join(' ')}`}
      style={{ '--printed-pips': entry.card.manaCost.length } as CSSProperties}
    >
      {/* The capsule already carries its own `data-tip` (why the cost changed);
          a native tooltip on one pip would only repeat the glyph it sits on. */}
      {cost.tokens.map((token, i) => (
        <ManaPip key={`${token}-${i}`} token={token} titled={false} />
      ))}
    </span>
  );
}

/**
 * A keyword tag: its Mana ability glyph in a round chip (`card-words.ts`'s `keywordGlyph`), our own
 * mark where the board already draws one for it (storm, the seat status's), or its first two
 * letters where neither is. The word itself is the tip's and the rail's label's.
 */
function KeywordChip({ word, tip }: { word: string; tip: string }) {
  const glyph = keywordGlyph(word);
  const name = word.toLowerCase();
  return (
    <li className="board-card__tag" data-keyword={name} data-tip={tip}>
      {glyph !== undefined ? (
        <i className={`ms ms-ability-${glyph}`} aria-hidden="true" />
      ) : name === 'storm' ? (
        <StormArt className="board-card__keyword-art" />
      ) : (
        <span aria-hidden="true">{word.slice(0, 2)}</span>
      )}
    </li>
  );
}

/**
 * The operator, 2026-10-20: *"once the white hourglass happens more than once, let's just display it
 * once and show a number next to it that we increment rather than continuing to stack the icon
 * lower."* Marks that draw the same (`key`) are one group, in the order each first appears, so the
 * card wears one mark per kind and a count beside it; Kappa Cannoneer's third "can't be blocked this
 * turn" is a 3, not a third hourglass down the card.
 */
function sameMarks<T>(marks: readonly T[], key: (mark: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const mark of marks) groups.set(key(mark), [...(groups.get(key(mark)) ?? []), mark]);
  return [...groups.values()];
}

/** One line per distinct line, with how many times it was said: what a collapsed mark's tip lists. */
function listed(lines: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([line, n]) => (n > 1 ? `${line} (×${n})` : line)).join('\n');
}

/** A chosen colour: the Mana font's own symbol (D20), or the word when it names none. */
function ChoiceWord({ word }: { word: string }) {
  const token = colorWordToken(word);
  // The enclosing tag already carries the choice in words as its own `data-tip`.
  return token === null ? <>{word}</> : <ManaPip token={token} titled={false} />;
}

/**
 * The operator: *"cards like 'Magus of the moon'
 * and 'Urborg tomb of yawgmoth' change the types of cards. i need this to be
 * visually indicated by a tag of some kind … put one of our overlay pills
 * over the type bar."*
 *
 * `entry.changedFrom` is `adapter.ts`'s own comparison — the wire's CURRENT
 * `Type` against the PRINTED type line Forge names for it (`BoardFacts.java`'s
 * `printedTypes`) — set only when they disagree, a token's line led by `Token` on either side. The
 * pill's own visible text is the CURRENT type line — Forge's words, read live — so a glance says
 * what the permanent IS now, a token copy drawn with its card's art included;
 * hovering it (its `data-tip`, the board's one tooltip, `tip/index.ts`) says
 * what it was PRINTED as.
 *
 * Positioned over the type bar — roughly where `CardTile`'s own `.card__type`
 * sits, just under the name row — rather than in a free corner: the marks
 * (top-left), the counters (bottom-left) and the P/T badge (bottom-right)
 * with the tag rail above it all stay exactly where they were.
 */
function TypePill({ entry }: { entry: BoardCard }) {
  const changed = entry.changedFrom;
  if (changed == null) return null;
  return (
    <span className="board-card__type-pill" data-tip={`Printed as ${changed.printed}`}>
      {changed.current}
    </span>
  );
}

/**
 * One card, and — when it is the bottom of a pile — everything stacked on it.
 *
 * The pile's own `<li>` IS the bottom card, and the cards above it are a nested
 * list inside it. That shape is load-bearing in two directions:
 *
 *   - a battlefield row still answers `:scope > ul.zone__cards > li.board-card`
 *     with one element per VISUAL column, which is what `e2e/table-fit.spec.ts`
 *     measures a card's width from and what `e2e/play.spec.ts` walks;
 *   - every card keeps its own `data-card-id` at its own depth, unique across
 *     the board, which is what the other three lanes read.
 *
 * A lone card renders exactly the markup it rendered before piles existed: no
 * wrapper, no nested list, no extra attribute. Only a pile of two or more is
 * different, and only inside its own box (`card.css` fans and offsets within
 * one card's width — nothing about a pile changes the slot it is in).
 *
 * **Every card in the pile gets the SAME `--pile-fan`, set inline, from the
 * pile's own size.** `card.css`'s own comment next to
 * `.board-card[data-pile-size]` says every card in a pile is narrowed by the
 * whole fan, but its `:has()` selectors only ever reach the BASE card: the
 * default rule `.board-card { --pile-fan: 0px }` matches every nested pile
 * member too and wins there — custom properties are per-element, and a
 * selector matching the element itself always beats an ancestor's inherited
 * value. Left to that cascade, a fanned member draws at its full,
 * un-narrowed width and runs past the pile's own box. Computing the fan once
 * here and setting it as an inline style on every `<li>` of the pile sidesteps
 * the cascade entirely — inline always wins over a class rule for the same
 * element — so `card.css` needs no change for this.
 */
interface CardOnBoardProps {
  entry: BoardCard;
  interaction: BoardInteraction | undefined;
  /**
   * On the viewer's own side, where a card may be picked up and moved (`useArrangeDrag.ts`). Nothing here runs the
   * drag: the markup only says which cards are pick-up-able (`data-arrange-card`, never a hand card — see
   * `arrangeable`).
   */
  arranging?: boolean;
  /**
   * Which arrangeable slot this card is in: a battlefield row, or `hand`. Absent
   * in a graveyard, in an exile pile and on the opponent's hidden hand — the
   * zones no gesture of this lane starts in.
   */
  slot?: ArrangeSlot;
  /** The whole pile, on its bottom card. Absent for a lone card and for members. */
  pile?: Pile;
  /** How many cards the whole pile holds, base included. Absent for a lone card. */
  pileSize?: number;
  /** 0 for the bottom of a pile, 1 for the card on it, and so on. */
  depth?: number;
  /**
   * This card sits in an exile pile. The operator: *"ancestral visions is a
   * card placed into exile with suspend counters. we need a way to visualize
   * cards in exile with counters on them."* Exile is not a battlefield, so
   * none of the other state marks (summoning sick, attacking, blocking) mean
   * anything there — only the counters do, because a suspended card's time
   * counters are the one fact about it a player needs to see without opening
   * the inspector.
   */
  inExile?: boolean;
  /** The library's top card, drawn under its owner's avatar while the seat may see it — not a permanent. */
  libraryTop?: boolean;
}

/**
 * Everything `CardOnBoard` draws of the interaction for one card: its own facts, and the callbacks it hands on.
 * A board-wide interaction object is new on every commit, and most of what it says is about other cards, so a
 * card compares only this. Anything `CardOnBoard` reads off `interaction` must be in this list, or the card
 * would keep drawing what it said before.
 */
function cardFacts(interaction: BoardInteraction | undefined, id: number): readonly unknown[] {
  if (interaction === undefined) return [];
  return [
    interaction.selectable.has(id),
    interaction.highlighted?.has(id) ?? false,
    interaction.doomAsk?.candidates.has(id) ?? false,
    doomedMark(id, interaction.doomAsk, interaction.doomHover ?? null),
    interaction.damagePreview?.get(id) ?? 0,
    interaction.selectionOpen === true,
    interaction.declaringAttackers === true,
    interaction.castForbidden?.get(id),
    interaction.blockFocus === id,
    interaction.combatReady?.has(id) ?? false,
    interaction.actionable?.has(id) ?? false,
    interaction.refused?.card === id ? interaction.refused.seq : -1,
    JSON.stringify(interaction.held?.get(id) ?? null),
    interaction.onSelectCard,
    interaction.onRefusedCard,
    interaction.onDoomHover,
  ];
}

const sameFacts = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/**
 * `CardOnBoard`'s memo: a card draws again only when something it draws changed. Its card objects are kept across
 * views when unchanged (`adapter.ts`'s `keepUnchangedCards`), so the cards compare by identity; a pile is a new array
 * every render, so it compares card by card. The interaction is the live board's same object while it says the same
 * (`LiveBoard.tsx`'s `useSame`), and then no card reads its facts at all.
 */
function sameCardProps(a: CardOnBoardProps, b: CardOnBoardProps): boolean {
  const pa = a.pile ?? [a.entry];
  const pb = b.pile ?? [b.entry];
  return (
    a.entry === b.entry &&
    a.arranging === b.arranging &&
    a.slot === b.slot &&
    a.pileSize === b.pileSize &&
    a.depth === b.depth &&
    a.inExile === b.inExile &&
    a.libraryTop === b.libraryTop &&
    (a.pile === undefined) === (b.pile === undefined) &&
    pa.length === pb.length &&
    pa.every((c, i) => c === pb[i]) &&
    (a.interaction === b.interaction || pa.every((c) => sameFacts(cardFacts(a.interaction, c.id), cardFacts(b.interaction, c.id))))
  );
}

/** `card.css`'s `--stack-step` on `.board-card[data-pile-size]`. Keep the two in sync. */
const STACK_STEP = 8;
/** Forge's `UI_MAX_STACK_DEPTH` (4 cards total), less the base card itself. */
const MAX_FAN_DEPTH = 3;


export const CardOnBoard = memo(function CardOnBoard({
  entry,
  interaction,
  arranging,
  slot,
  pile,
  /** How many cards the WHOLE pile holds, base included. Absent for a lone card. */
  pileSize,
  depth = 0,
  inExile = false,
  libraryTop = false,
}: CardOnBoardProps) {
  const selectable = interaction !== undefined && interaction.selectable.has(entry.id);
  /** This card is one Forge already marked picked, not merely offered — see `BoardInteraction.highlighted`. */
  const picked = interaction !== undefined && (interaction.highlighted?.has(entry.id) ?? false);
  /** This card is one the open choice could take — see `BoardInteraction.doomAsk`. */
  const doomCandidate = interaction?.doomAsk?.candidates.has(entry.id) ?? false;
  const doomed = doomedMark(entry.id, interaction?.doomAsk, interaction?.doomHover ?? null);
  const previewed = interaction?.damagePreview?.get(entry.id) ?? 0;
  /*
   * A card Forge is ASKING ABOUT belongs to Forge, and that — not "actionable" —
   * is what the arrangement stands down on.
   *
   * Why it has to stand down at all: the two gestures on this board are not
   * exclusive on their own. The interaction lane starts its targeter drag on
   * `pointerdown` over a card in `interaction.selectable`
   * (`live/gestures/install.ts`), and `useArrangeDrag` ALSO starts from the
   * same press on a `data-arrange-card` — so one press would both rearrange
   * the board and send a `selectCard` on release.
   *
   * Why the condition is `selectionOpen && selectable` and not `selectable`:
   * `selectable` also carries Forge's ACTIONABLE set (`setWeaklySelectable`),
   * which on your own turn is most of your own lands and creatures. Gating on
   * that made the board unarrangeable for most of a game — the opposite of
   * *"i dont want these snapping zones… put cards wherever they want"*, and
   * `e2e/table-fit.spec.ts` red on it: a permanent it dragged between rows was
   * not arrangeable, so the drag never started and the card did not move. An
   * actionable highlight is Forge saying "you could", not "I am asking".
   *
   * So: arranging is what you do with a card Forge is not asking about. Both
   * gestures keep working, and neither has to guess what the other is doing —
   * the attribute the browser reads is the same fact the pointer lane tests.
   */
  const inOpenSelection = selectable && interaction?.selectionOpen === true;
  /*
   * The other lane's gesture that starts on a card of your own: the attack
   * declaration. Forge publishes no open selection for it, so `selectionOpen`
   * cannot cover this and the fact is carried separately — see the field.
   */
  /** A card drawn under its keeper (`withTucked`) is in exile, not a permanent: no battlefield marks. */
  const onBattlefield = slot !== undefined && slot !== 'hand' && entry.tuckedUnder === undefined;
  /** What continuous effects change about this card while it is held (`BoardInteraction.held`). */
  const held = slot === 'hand' ? interaction?.held?.get(entry.id) : undefined;
  /** The one piece of the state layer that also reads off the battlefield — see `inExile`. */
  const showCounters = onBattlefield || inExile;
  const itsAttackToDeclare =
    interaction?.declaringAttackers === true && onBattlefield && permanentType(entry) === 'creatures';
  /**
   * Whether this card may be PICKED UP. Whether a card may be DROPPED ON is a
   * different question and needs no markup: the snap reads every pile's box in the
   * slot, pinned cards included, so a card the player cannot pick up is still a
   * place they can put one.
   *
   * Never a hand card: dragging one out of hand onto the battlefield is how a
   * land or a spell is played, and a press on it — Forge-offered or not — is
   * `live/gestures/install.ts`'s own gesture now, never this component's. A
   * hand card still arranges (the header's "The hand is arranged too" has the
   * argument), just not through this attribute.
   */
  const arrangeable = arranging === true && slot !== undefined && slot !== 'hand' && !inOpenSelection && !itsAttackToDeclare;
  const above = pile === undefined ? [] : pile.slice(1);
  /*
   * The fan every card in the pile is narrowed by, computed ONCE from the
   * pile's own size and set inline on every card of it — base and fanned
   * alike — so `card.css`'s `--pile-fan` cascade (which only ever reached the
   * base card; see this function's own header) cannot leave a member at its
   * full, un-narrowed width. `STACK_STEP`/`MAX_FAN_DEPTH` mirror `card.css`'s
   * `--stack-step: 8px` and Forge's `UI_MAX_STACK_DEPTH` (4 cards: the base
   * plus 3 fanned) exactly — if either changes there, it must change here too.
   */
  const pileFan = pileSize === undefined || pileSize <= 1 ? 0 : Math.min(pileSize - 1, MAX_FAN_DEPTH) * STACK_STEP;
  const copies = pile === undefined ? null : copiesIn(pile);
  const flying = onBattlefield && hasKeyword(entry.keywords, 'flying');
  /** Where in its loop a flyer is (`card-badges.css`'s `--fly-phase`). */
  const flyPhase = flying ? loopPhase(entry.id) : undefined;
  const protection = onBattlefield && entry.hidden !== true ? protectionOf(entry.keywords) : undefined;
  /** An effect forbids casting this held card (`BoardInteraction.castForbidden`): drawn greyed, and its tip says why. */
  const forbidden = onBattlefield ? undefined : interaction?.castForbidden?.get(entry.id);
  /** A Room on the battlefield is drawn as its doors — see `RoomDoors`. */
  const doors = onBattlefield && entry.hidden !== true ? roomDoors(entry) : null;
  const refusal = interaction?.refused?.card === entry.id ? interaction.refused.seq : undefined;
  const card = useRef<HTMLLIElement>(null);
  // Each refusal shakes the card from the start. The mark is never ended here: its ring lasts while the card is refused.
  useLayoutEffect(() => {
    if (refusal !== undefined && card.current !== null) restartMark(card.current, 'data-refused', { ms: 0, after: () => undefined });
  }, [refusal]);

  return (
    <li
      ref={card}
      className="board-card"
      style={
        pileFan > 0 || flyPhase !== undefined || protection !== undefined
          ? ({
              ...(pileFan > 0 && { '--pile-fan': `${pileFan}px` }),
              ...(flyPhase !== undefined && { '--fly-phase': flyPhase.toFixed(4) }),
              ...(protection !== undefined && { '--protection-phase': loopPhase(entry.id).toFixed(4) }),
            } as CSSProperties)
          : undefined
      }
      /*
       * Forge's own `Tapped`, unchanged and still its alone. `data-attacking` is
       * beside it rather than folded into it (item 6: *"creatures should tap when
       * they are attacking"*) because the two are different facts and only the
       * DRAWING is shared — `card-badges.css` turns a card on either, and the gestures
       * lane's `data-attack-intent` still means the third thing, "you pointed at
       * this", which is neither.
       */
      data-tapped={entry.tapped || undefined}
      data-attacking={entry.attacking || undefined}
      /* Attacking does not tap it, so `card-badges.css` does not turn it for attacking. */
      data-vigilant={hasKeyword(entry.keywords, 'vigilance') || undefined}
      /* Loops on the wing (`card-badges.css`): a flyer, by Forge's current keywords. */
      data-flying={flying || undefined}
      data-protection={protection}
      data-blocking={entry.blocking || undefined}
      data-board-card={entry.id}
      data-card-id={entry.id}
      data-selectable={selectable || undefined}
      /* A picked card keeps `data-selectable` too — see `BoardInteraction.highlighted`'s own note. */
      data-picked={picked || undefined}
      data-block-focus={(interaction?.blockFocus === entry.id) || undefined}
      data-combat-ready={(onBattlefield && (interaction?.combatReady?.has(entry.id) ?? false)) || undefined}
      /* Item 16 — see `BoardInteraction.actionable`'s own note. */
      data-can-act={(interaction?.actionable?.has(entry.id) ?? false) || undefined}
      data-library-top={libraryTop || undefined}
      data-only-viewer={(libraryTop && entry.onlyViewer === true) || undefined}
      data-cast-forbidden={forbidden === undefined ? undefined : ''}
      data-tip={forbidden}
      data-refused={refusal === undefined ? undefined : ''}
      /* Forge says this card is attached to something: not the player's doing. */
      data-attached={(entry.attachedToId ?? null) !== null || undefined}
      data-tucked={entry.tuckedUnder}
      data-pile-size={above.length > 0 ? pile!.length : undefined}
      data-pile-depth={depth > 0 ? depth : undefined}
      /*
       * The slot the card is in, on exactly the presses `useArrangeDrag` owns;
       * the gestures layer stands down on it (`live/gestures/install.ts`'s
       * `arrangeable`).
       */
      data-arrange-card={arrangeable ? slot : undefined}
      data-room={doors !== null || undefined}
      data-doomed={doomed}
      /* A candidate's own board draws `doom.css`'s look from where the seat points — nothing on the wire. */
      onPointerEnter={doomCandidate ? () => interaction?.onDoomHover?.(entry.id) : undefined}
      onPointerLeave={doomCandidate ? () => interaction?.onDoomHover?.(null) : undefined}
    >
      {/*
       * Always a `<button>`, never a `<div>` when unselectable. `selectable` folds in `declaredAttackers`
       * (`live/match.ts`), which only counts a just-declared attacker once
       * Forge's `buttons` update shows "Call Back" — a SEPARATE signal from the
       * view's own `Attacking` flag, so there is a real window, between the two
       * arriving, where a creature is `attacking` but not yet (again) selectable.
       * Switching DOM element type (`button` → `div` → `button`) across that
       * window unmounts this whole subtree each time — a fresh `<img>` with
       * nothing painted over the text underneath it for a frame, which is
       * exactly "a flicker of 'Creature' and rules text when a creature taps to
       * attack." One element always, so the window in the data cannot cause a
       * window in the DOM; the selectable-only styling is
       * `.board-card[data-selectable] > .board-card__face` (`card-badges.css`).
       *
       * NOT `disabled`: a real browser never
       * dispatches pointer events to, or bubbles them past, a `disabled` form
       * control — the HTML spec's own behaviour, which jsdom does not
       * reproduce (every unit test here fired `pointerdown` directly on the
       * element and jsdom delivered it regardless), so this shipped a second
       * regression the first one's own tests could not see: a disabled card's
       * arrange-drag could never START on a real mouse, because
       * `useArrangeDrag`'s board-level listener never saw the press at all.
       * `tabIndex={-1}` keeps the same accessibility outcome (out of the tab
       * order) without touching whether the browser delivers pointer events.
       * An unoffered card's click sends nothing either way: it reaches only
       * `onRefusedCard`, which logs it and says a summoning-sick creature's line.
       */}
      <button
        type="button"
        className="board-card__face"
        tabIndex={selectable ? undefined : -1}
        aria-label={
          selectable
            ? `${picked ? 'Picked, ' : 'Select '}${entry.card.name}${entry.tapped ? ', tapped' : ''}`
            : undefined
        }
        /* The same fact the drawing says, for anything that cannot see the mark. */
        aria-pressed={selectable ? picked : undefined}
        onClick={
          selectable
            ? () => interaction.onSelectCard(entry.id)
            : interaction?.onRefusedCard === undefined
              ? undefined
              : () => interaction.onRefusedCard!(entry.id)
        }
      >
        {/*
         * `liveText`: Forge's live `AbilityText` (`adapter.ts`), shown in
         * place of the printed oracle text when it says something the
         * printed text does not (a Haunt-granted keyword). The inspector
         * clones this exact tile, so this is also the inspector's own text
         * source — nothing else to change there.
         */}
        {entry.hidden === true ? (
          <HiddenCard card={entry.card} />
        ) : doors !== null ? (
          <RoomDoors doors={doors} state={entry.doors!} />
        ) : (
          <CardTile card={entry.card} liveText={entry.abilityText} conditionMet={entry.conditionMet === true} />
        )}
        {/* Over the art, inside the face so it turns with a tapped card (`card-badges.css`). */}
        {protection !== undefined && <span className="board-card__protection" aria-hidden="true" />}
        {onBattlefield && <HeldCards entry={entry} />}
      </button>
      {picked && (
        <span className="board-card__picked" aria-hidden="true" data-tip="Picked">
          <CheckMark className="board-card__picked-art" />
        </span>
      )}
      {onBattlefield && <PowerToughness entry={entry} />}
      {onBattlefield && previewed > 0 && (
        <span className="board-card__damage-preview" data-damage-preview={previewed} aria-label={`${previewed} damage to be dealt`}>
          {previewed}
        </span>
      )}
      {onBattlefield && <StateMarks entry={entry} />}
      {showCounters && <Counters entry={entry} timeFirst={inExile} />}
      {(onBattlefield || slot === 'hand' || (libraryTop && entry.seenByOpponent === true)) && (
        <CardTags
          entry={entry}
          choices={onBattlefield ? (entry.choices ?? []) : []}
          states={onBattlefield ? (entry.states ?? []) : []}
          waiting={onBattlefield ? (entry.waiting ?? []) : []}
          grants={held?.grants}
          seen={(slot === 'hand' || libraryTop) && entry.seenByOpponent === true}
        />
      )}
      {held?.cost !== undefined && <CostNow entry={entry} cost={held.cost} />}
      {onBattlefield && <TypePill entry={entry} />}
      {/*
       * NOT gated on `onBattlefield`: the haunting card's own pill reads on
       * the card itself while it sits in EXILE (Haunt's own zone after it
       * resolves), not on the creature it haunts. `Relations` draws nothing
       * for the common case (no relation at all).
       */}
      <Relations entry={entry} />
      {copies !== null && (
        <span className="board-card__copies" data-tip={`${copies} copies of ${entry.card.name}`}>
          ×{copies}
        </span>
      )}
      {above.length > 0 && (
        <ul className="board-card__pile" aria-label={`Stacked on ${entry.card.name}`}>
          {above.map((c, i) => (
            <CardOnBoard
              key={c.id}
              entry={c}
              interaction={interaction}
              arranging={arranging}
              slot={slot}
              pileSize={pileSize}
              depth={i + 1}
            />
          ))}
        </ul>
      )}
    </li>
  );
}, sameCardProps);

/**
 * The protection effect a permanent wears (`card-badges.css`'s `[data-protection]`), by Forge's current
 * keywords: one a card, the widest it has — shroud covers hexproof, hexproof covers ward.
 */
function protectionOf(keywords: readonly string[] | undefined): 'shroud' | 'hexproof' | 'ward' | undefined {
  return (['shroud', 'hexproof', 'ward'] as const).find((k) => hasKeyword(keywords, k));
}

/**
 * A Room's two doors as the tiles to draw, left then right — its faces, each cropped to its half of
 * the card and marked with its state (`board-view.ts`'s `BoardCard.doors`). Null for any other card.
 */
function roomDoors(entry: BoardCard): readonly [TileCard, TileCard] | null {
  if (entry.doors === undefined) return null;
  const faces = entry.card.faces ?? [];
  // Each door is a tile of its own, and the other door is the face its wheel turns to.
  const tile = (door: BoardDoor): TileCard | undefined => {
    const face = faces.find((f) => f.name === door.name && f.door !== undefined);
    return face === undefined ? undefined : { ...face, cardId: entry.card.cardId, faces: faces.filter((f) => f !== face) };
  };
  const left = tile(entry.doors[0]);
  const right = tile(entry.doors[1]);
  return left === undefined || right === undefined ? null : [left, right];
}

/**
 * The operator, 2026-10-19: *"cards like 'Walk-In Closet' it's hard to tell whats actually going on.
 * which room was played, which room is active? has the door been unlocked?"* A Room on the battlefield
 * is drawn turned, as its printed card reads: its two doors upright side by side, each its own half of
 * the card's image. A locked door is dimmed under a padlock, an unlocked one full strength under an
 * open door (`CardTile`'s `DoorMark`, so the inspector's enlargement shows the same). A press on the
 * Room is Forge's offer of the card, its unlocks among it, and a choice between two is drawn as these
 * same doors (`prompts/ChoicePrompts.tsx`'s `facedAbilities`).
 *
 * A door that unlocks while drawn plays a beat (`data-unlocking`, `card.css`) for
 * {@link UNLOCK_BEAT_MS}, which the sheet reads as `--unlock-ms`. A door already open when the Room arrives does not: the cast is its own beat.
 */
function RoomDoors({ doors, state }: { doors: readonly [TileCard, TileCard]; state: readonly [BoardDoor, BoardDoor] }) {
  const opening = useUnlockBeat(state);
  return (
    <span className="board-card__doors" style={{ '--unlock-ms': `${UNLOCK_BEAT_MS}ms` } as CSSProperties}>
      {doors.map((door, i) => (
        <span key={door.name} className="board-card__door" data-door-side={i === 0 ? 'left' : 'right'} data-unlocking={opening.has(door.name) || undefined}>
          <CardTile card={door} />
        </span>
      ))}
    </span>
  );
}

/** The doors of `doors` that unlocked since the last draw, for {@link UNLOCK_BEAT_MS}. */
function useUnlockBeat(doors: readonly BoardDoor[]): ReadonlySet<string> {
  const shown = useRef<string | null>(null);
  const [opening, setOpening] = useState<ReadonlySet<string>>(NO_DOORS);
  const key = doors.map((d) => `${d.name}:${d.unlocked ? 1 : 0}`).join('|');
  useEffect(() => {
    const before = shown.current;
    shown.current = key;
    if (before === null) return undefined;
    const was = new Set(before.split('|'));
    const opened = key
      .split('|')
      .filter((door) => door.endsWith(':1') && was.has(`${door.slice(0, -2)}:0`))
      .map((door) => door.slice(0, -2));
    if (opened.length === 0) return undefined;
    setOpening(new Set(opened));
    const timer = window.setTimeout(() => setOpening(NO_DOORS), UNLOCK_BEAT_MS);
    return () => window.clearTimeout(timer);
  }, [key]);
  return opening;
}

const NO_DOORS: ReadonlySet<string> = new Set();
