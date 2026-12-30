/*
 * What a card on the board wears beyond its printed tile: its P/T or loyalty badge, its corner marks, its
 * counters, its tag rail, a held card's cost now, the type pill, the cards a permanent holds, and the holds
 * context that draws a number from before a hit still on its way. `CardOnBoard.tsx` draws the card and puts
 * each of these on it.
 *
 * ## P/T on the board is the board's badge, not the tile's stat
 *
 * A creature on a battlefield wears `3 / 1` — the current power and what is LEFT of the toughness — in a
 * badge this file draws (`PowerToughness`), because the art covers `CardTile`'s printed `.card__stat`.
 * `board-view.ts`'s `boardPT` decides what the numbers mean; this decides what they look like. Buffed is
 * blue, hurt is red, and **colour is never the only signal**: each state also carries a marker glyph, a
 * heavier weight, and the whole thing in words in the badge's accessible name. A card with no printed base
 * draws plain, which is the honest answer and never a guessed buff.
 */

import { createContext, useContext, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';

import { CardTile } from '../components/CardTile.tsx';
import { CardBack } from '../components/CardBack.tsx';
import { colorWordToken, ManaPip } from '../components/ManaPip.tsx';
import { boardPT, type BoardCard, type BoardCardChoice, type BoardCardState, type BoardCardWaiting, type PTState } from './board-view.ts';
import { counterGlyph, keywordGlyph, keywordTags } from './card-words.ts';
import { CornerMark, copyTip, type StateMark } from './copyMark.tsx';
import type { HeldTags } from './interaction.ts';
import type { Held } from './live/damage-hold.ts';
import type { PT } from './live/pt-impact.ts';
import { StormArt } from './marks.tsx';
import { useRailFit } from './tag-rail.ts';
import { choiceTip, keywordTip, MARK_TIP, SEEN_TIP, stateTip, waitingTip } from './tip/words.ts';

/**
 * A planeswalker's loyalty or a battle's defense, drawn the way a creature's power and toughness
 * are: the same badge `PowerToughness` draws below, reusing its classes
 * wholesale (`.board-card__pt`, `.board-card__pt-n`) rather than a new one.
 *
 * `adapter.ts`'s `toBoardCard` already keeps `card.loyalty` and `card.defense` CURRENT — the
 * counter when the battlefield has one, the printed value before it
 * ever does — so there is nothing to compute here. One number, not two, and
 * no `data-pt-state` (plain): neither comes with a printed base to compare the
 * current number against (only `card.power`/`toughness` get a `printed` baseline), so
 * "changing" here means only that the number on the board updates when
 * Forge's own counter does, not that it is coloured by how.
 */
function Counted({ kind, value }: { kind: 'loyalty' | 'defense'; value: string }) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const label = kind === 'loyalty' ? 'Loyalty' : 'Defense';
  return (
    <span className="board-card__pt" data-pt={kind} aria-label={`${kind} ${n}`} data-tip={`${label} ${n}`}>
      <span className="board-card__pt-n" data-pt-of={kind}>
        {n}
      </span>
    </span>
  );
}

/**
 * A creature's power and toughness, `3 / 1` in the buffed and hurt inks: the
 * current power, and what is LEFT of the toughness. Damage is drawn here and
 * nowhere else: a 4/5 Tarmogoyf dealt 3 reads `4/2`, the 2 in the danger ink
 * with no marker, and its accessible name says the toughness and the damage.
 *
 * `board-view.ts`'s `boardPT` decides what the numbers mean; this draws them. It
 * is the board's own badge rather than the tile's `.card__stat`, because the art
 * covers the tile and the printed stat with it, and because `CardTile` is not
 * this lane's file.
 *
 * A card with no printed base draws PLAIN — no ink, no marker — and never
 * claims a buff it cannot know about.
 *
 * A planeswalker or a battle draws its {@link Counted} number instead — and both, when it is a
 * creature too (Gideon on his own turn): `adapter.ts` sets `card.power` off
 * Forge's current type line, so the badges follow the effect that made it one.
 */
export function PowerToughness({ entry }: { entry: BoardCard }) {
  const { loyalty, defense } = entry.card;
  if (loyalty === undefined && defense === undefined) return <CreaturePT entry={entry} />;
  return (
    <>
      {loyalty !== undefined && <Counted kind="loyalty" value={loyalty} />}
      {defense !== undefined && <Counted kind="defense" value={defense} />}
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
  // it: a 15/15 Wurmcoil Engine's "Power 15, toughness 15" tells a sighted
  // hoverer nothing new. Buffed, hurt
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
 * No state is written on a card as words: `tapped`, `summoning sick`,
 * `attacking`, `blocking`, `3 damage`, `1 +1/+1` as strings on a ~70px tile
 * over real art are unreadable. Every one of them is a treatment — and a token
 * wears nothing at all, because an indicator for it is noise — and each
 * treatment is in a DIFFERENT CHANNEL, which is the constraint that makes this
 * a design problem rather than a CSS one:
 *
 * | state | channel | why not something else |
 * | --- | --- | --- |
 * | tapped, attacking | a quarter turn (`card-badges.css`) | the convention, and Forge's own. An attacker reads as tapped because it is about to be: Forge taps it a moment later anyway |
 * | attacking, blocking | an outline in the theme's danger or success (`card-badges.css`) and the combat arrow from it (`live/gestures/install.ts`), nothing in the corner | the arrow already says what it attacks or blocks, which a chip never could |
 * | damage | the P/T badge's own ink (`PowerToughness`) | the number that matters is what is LEFT, and the badge already holds it |
 * | counters | a numbered badge per kind, bottom-left | `+1/+1` is the compact `+3`; a kind the Mana font draws is its glyph, anything else falls back to its name; hovering names it |
 * | summoning sick | a corner mark, a drawn crescent, and nothing over the art, which is the card's | a mark is a shape, so it cannot be confused with any outline |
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
 * its left edge, each the held card's own face, small, so a glance says what an Agatha's Soul
 * Cauldron or a Mimic Vat holds. A chip is a tile like any other, so hovering it enlarges that card in
 * the one inspector (`inspect/index.ts`); a card this seat may not see is a back. Inside the face, so
 * it turns with a tapped card and a press on it is a press on the card.
 */
export function HeldCards({ entry }: { entry: BoardCard }) {
  const holds = entry.holds ?? [];
  if (holds.length === 0) return null;
  return (
    <span className="board-card__held" aria-label={`${entry.card.name} holds`}>
      {holds.map((h) => (
        <span key={h.id} className="board-card__held-card" data-held={h.id}>
          {h.card === null ? <CardBack faceDown /> : <CardTile card={h.card} />}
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
export function StateMarks({ entry }: { entry: BoardCard }) {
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
 * A counter is a badge with a number, not `1 +1/+1`: `+1/+1` is the common case and gets the
 * compact form, so the two P/T counters are a signed number (`+3`, `−1`). A creature wearing
 * several kinds has a different marker for each, and hovering one says what it is. So a kind the Mana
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

export function Counters({
  entry,
  timeFirst = false,
}: {
  entry: BoardCard;
  /**
   * In exile, a suspended card's `Time` counter is the one fact that answers
   * "how long is left" (an Ancestral Vision's), so it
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
 *   - Held changes (`BoardInteraction.held`): whatever modifies a card in hand
 *     shows on it in the overlay tags. A granted keyword (a flash,
 *     a storm the card would be cast with) is a tag here; the changed cost is `CostNow`,
 *     over the printed one.
 *
 *   - Choices: a card that chose a colour, or made any decision that stays a
 *     fact about it on the battlefield, wears it. `adapter.ts`'s
 *     `choices` — every choice property Forge tracks on the card
 *     (`CHOICE_PROPS`) — one tag each; a colour is its mana symbol, anything
 *     else its words.
 *   - States: a Class card shows its current level as a pip. `adapter.ts`'s `states` (`STATE_PROPS`), one
 *     tag each: a pip per step when Forge's card names the top, the reached
 *     ones filled, else the number in the same count a collapsed mark wears.
 *   - Keywords: a tag on a creature for a keyword it gained, flying
 *     included (`keywordTags`).
 *   - Seen: an eye pill, as a changed cost is a pill, on a card the opponent
 *     was shown (`BoardCard.seenByOpponent`), in your hand or your library's
 *     revealed top.
 *
 * Every tag says on hover (`data-tip`, the board's one tooltip) what it is. A
 * keyword is a glyph chip (`KeywordChip`). The row never wraps, so it can never
 * reach the badge below it; what does not fit the card's width folds into a "+N"
 * chip at its end that says on hover what it holds.
 */
export function CardTags({
  entry,
  choices,
  states,
  waiting,
  costs = [],
  grants = [],
  seen = false,
}: {
  entry: BoardCard;
  /** What the permanent's activated abilities cost now (`BoardCard.abilityCosts`), each drawn by {@link CostNow}. */
  costs?: NonNullable<BoardCard['abilityCosts']>;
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
    ...costs.map((cost, i) => {
      const key = `cost:${i}:${cost.tokens.join(' ')}`;
      return { key, said: cost.tip, chip: <CostNow key={key} entry={entry} cost={cost} rail /> };
    }),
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
 * What a cost is NOW, as pips. A held card's (`HeldTags.cost`) is drawn over the cost printed at the
 * top of the card, where a cost is read, at least as
 * wide as the printed cost (`--printed-pips`, `card-badges.css`), so none of it shows beside the one that replaced it.
 * A permanent's activated ability's (`BoardCard.abilityCosts`, `rail`) is a chip of the tag rail
 * (`CardTags`): the card's own printed cost is not the ability's, so nothing is covered.
 */
export function CostNow({ entry, cost, rail = false }: { entry: BoardCard; cost: NonNullable<HeldTags['cost']>; rail?: boolean }) {
  const Chip = rail ? 'li' : 'span';
  return (
    <Chip
      className="board-card__cost"
      data-cost={cost.tokens.join(' ')}
      data-cost-change={cost.change}
      data-tip={cost.tip}
      aria-label={`${entry.card.name}${rail ? ': an ability' : ''} costs ${cost.tokens.join(' ')}`}
      style={rail ? undefined : ({ '--printed-pips': entry.card.manaCost.length } as CSSProperties)}
    >
      {/* The capsule already carries its own `data-tip` (why the cost changed);
          a native tooltip on one pip would only repeat the glyph it sits on. */}
      {cost.tokens.map((token, i) => (
        <ManaPip key={`${token}-${i}`} token={token} titled={false} />
      ))}
    </Chip>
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
 * A mark said more than once is drawn once with a count beside it, never stacked down the card.
 * Marks that draw the same (`key`) are one group, in the order each first appears, so the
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

/** A chosen colour: the Mana font's own symbol, or the word when it names none. */
function ChoiceWord({ word }: { word: string }) {
  const token = colorWordToken(word);
  // The enclosing tag already carries the choice in words as its own `data-tip`.
  return token === null ? <>{word}</> : <ManaPip token={token} titled={false} />;
}

/**
 * A card whose types an effect changed (a Magus of the Moon, an Urborg, Tomb of
 * Yawgmoth) says so in one of the overlay pills, over the type bar.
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
export function TypePill({ entry }: { entry: BoardCard }) {
  const changed = entry.changedFrom;
  if (changed == null) return null;
  return (
    <span className="board-card__type-pill" data-tip={`Printed as ${changed.printed}`}>
      {changed.current}
    </span>
  );
}
