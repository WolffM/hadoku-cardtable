/*
 * A seat's furniture, as `Board.tsx`'s seat column and portrait's seat chip both draw it: the player's face
 * (avatar, life, poison, emblems, the ring of the seat Forge is waiting on), the seat's status chips, its
 * floating mana, its player counters and its library count. Where each sits is the seat's (`Board.tsx`'s
 * `PlayerArea`, `PortraitHud.tsx`'s `SeatChip`); this draws them.
 *
 * ## A seat's furniture is a vertical bar at its side
 *
 * Horizontal space is precious, so the avatar, the life on it, the name, the mana pool and the library
 * count stack in ONE narrow column at the seat's left edge (`seat.css`, `--who-w`), and the width a
 * header strip would spend goes to the battlefield.
 *
 * Ours still reads as ours: an avatar and a number alone do not say whose they are. Two things carry
 * that, and both are load-bearing:
 *
 *   - the AVATAR BLOCK sits in the outer track of the bar: the first for the opponent (the top of the
 *     board) and the last for the viewer (the bottom). The two faces are as far apart as the canvas
 *     allows, which is what `e2e/table-fit.spec.ts` measures;
 *   - the viewer's seat says so in `data-viewer`, on the seat and on the face, and in its section's
 *     accessible name.
 *
 * The counts are the other track, so a flag arriving mid-game ("their turn", "priority") grows the
 * track that has room rather than moving the face.
 */

import { useState } from 'react';
import { COLOR_NAMES } from '@hadoku/shared';
import { Avatar } from '@hadoku/game-ui/components/Avatar.tsx';
import { PlayerName } from '@hadoku/game-ui/room/look.tsx';

import { ManaPip } from '../components/ManaPip.tsx';
import { cardImageUrl } from '../draft/cardImage.ts';
import type { BoardEmblem, BoardPlayer, PoolColor } from './board-view.ts';
import type { BoardInteraction } from './interaction.ts';
import { AbilityChip } from './live/AbilityChip.tsx';
import { MatchClock } from './live/Clock.tsx';
import { ExtraTurnArt, LibraryArt, StormArt } from './marks.tsx';

/** A seat's player counters as its furniture draws them: poison on its own, and every other kind that is not nought. */
export interface SeatCounters {
  readonly poison: number;
  readonly others: readonly { readonly name: string; readonly count: number }[];
}

/**
 * A player, as a thing you can point at: our own drawn mark with their life on
 * it. Arena's affordance, none of its art — shapes in an inline `<svg>`, no
 * image, no asset, and no WotC mark anywhere near it.
 *
 * It is a `<button>` exactly when Forge says the player may be selected, the
 * same rule the cards follow, and it carries `data-player-face` so the
 * interaction lane can anchor an arrow on it without reading this file.
 *
 * It sits at the OUTER end of its seat's vertical bar — the top of the board
 * for the opponent, the bottom for the viewer (`seat.css`) — because the
 * operator could not tell the two apart when both were in the centre band.
 *
 * The badge on the mark is the seat's one life total: `data-testid="life"` is
 * here and nowhere else, so the number a seat shows is the number the avatar
 * shows. `e2e/play.spec.ts` reads it inside `[data-testid="player"]` and
 * compares it to the view, so its text is the number and nothing else.
 *
 * Poison is drawn beside it, and nowhere else (the operator, 2026-10-15: *"show
 * poison counters next to the life total when they happen … center justified
 * within two split columns … instead of P can we show a skull and bones
 * icon?"*): while the seat has any, `.face__vitals` splits into two equal
 * columns, life then `PoisonMark`, each centred in its own; with none, life is
 * alone and centred under the mark as before.
 *
 * ## The ring: who Forge is waiting on
 *
 * `.seat__ring` is the ring itself — an element that exists on every face,
 * always, drawn over the avatar's own box, lit by `face.css` exactly while
 * its ANCESTOR `<section data-testid="player">` (`Board.tsx`'s `PlayerArea`) carries
 * `data-priority`: the seat Forge is waiting on to act (the operator,
 * 2026-10-13: *"the circle around the avatar should indicate priority"*).
 * Whose turn it is is the seat's own edge light and the other side's shade
 * (`data-active`, `seat.css`), never a ring. Both hooks are the section's, so an e2e spec
 * selects them without reaching into this component's own markup.
 */
export function PlayerFace({
  player,
  interaction,
  poison = 0,
}: {
  player: BoardPlayer;
  interaction: BoardInteraction | undefined;
  /** The poison drawn beside the life; a portrait chip hangs it under the chip with the other marks instead. */
  poison?: number;
}) {
  const selectable = interaction !== undefined && interaction.selectablePlayers.has(player.id);
  const emblems = player.emblems ?? [];
  const mark = (
    <>
      {/* The watchparty character, or our mark: a seat with no face is worse than a generic face. */}
      <Avatar id={player.avatarId} look={player.look} fallback="mark" className="face__art face__avatar" data-testid="seat-avatar" />
      {/*
       * The ring itself: always in the markup, over the avatar's own box, drawn
       * only while `face.css` sees a `data-priority` ancestor. Decorative —
       * the fact is said in words on the seat's own `aria-label`/section, not
       * here — so it is `aria-hidden` and `pointer-events: none`.
       */}
      <span className="seat__ring" aria-hidden="true" />
      <span className="face__vitals" data-poisoned={poison > 0 || undefined}>
        <span className="face__life" data-testid="life">
          {player.life}
        </span>
        {poison > 0 && <PoisonMark count={poison} />}
      </span>
      {player.clock !== undefined && <MatchClock clock={player.clock} grace={player.clock.grace === true} />}
    </>
  );
  return (
    <div
      className="face"
      data-player-face=""
      data-avatar={player.avatarId === undefined ? undefined : player.avatarId}
      data-player-id={player.id}
      data-viewer={player.isViewer || undefined}
      data-lost={player.hasLost || undefined}
      data-selectable={selectable || undefined}
    >
      {selectable ? (
        <button
          type="button"
          className="face__hit"
          aria-label={`Select ${player.name}`}
          onClick={() => interaction.onSelectPlayer(player.id)}
        >
          {mark}
        </button>
      ) : (
        <div className="face__hit">{mark}</div>
      )}
      {emblems.length === 0 ? null : <SeatEmblems emblems={emblems} />}
      <PlayerName name={player.name} className="face__name" />
    </div>
  );
}

/**
 * A seat's poison, beside its life: a skull and crossbones we draw, as geometry like the hand and
 * library marks, and the count. The words are in the tip and the accessible name.
 */
export function PoisonMark({ count }: { count: number }) {
  const said = `${count} poison`;
  return (
    <span className="face__poison" data-testid="poison" data-tip={said} role="img" aria-label={said}>
      <svg className="face__poison-art" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path
          fillRule="evenodd"
          d="M8 1C5.5 1 3.6 2.8 3.6 5.2c0 1.4.6 2.5 1.6 3.2v1.5h5.6V8.4c1-.7 1.6-1.8 1.6-3.2C12.4 2.8 10.5 1 8 1ZM6.2 4.4a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Zm3.6 0a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4ZM8 6.9l.7 1.2H7.3Z"
        />
        <path d="m2.4 10.9.5-1.2 10.7 4.2-.5 1.2Z" />
        <path d="m13.6 10.9-.5-1.2-10.7 4.2.5 1.2Z" />
        <circle cx="2.2" cy="10.4" r="1" />
        <circle cx="13.8" cy="10.4" r="1" />
        <circle cx="2.2" cy="15" r="1" />
        <circle cx="13.8" cy="15" r="1" />
      </svg>
      <span aria-hidden="true">{count}</span>
    </span>
  );
}

/** One medallion: its source's art, or the drawn mark when there is none or it fails to load. */
function EmblemMedallion({ emblem, slot }: { emblem: BoardEmblem; slot: number }) {
  const [broken, setBroken] = useState(false);
  const art = cardImageUrl(emblem.scryfallId);
  return (
    <span className="face__emblem" data-emblem={emblem.id} data-slot={slot}>
      {art === null || broken ? (
        <svg className="face__emblem-mark" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M8 1.5 9.6 6.4 14.5 8 9.6 9.6 8 14.5 6.4 9.6 1.5 8 6.4 6.4Z" />
        </svg>
      ) : (
        <img className="face__emblem-art" src={art} alt="" aria-hidden="true" onError={() => setBroken(true)} />
      )}
    </span>
  );
}

/** The medallions one avatar has room for around it (`face.css`'s `.face__emblem` slots). */
const EMBLEM_SLOTS = 4;

/** The emblems that get a medallion of their own: all of them while they fit, else all but the slot that counts the rest. */
function medallionsOf(emblems: readonly BoardEmblem[]): readonly BoardEmblem[] {
  return emblems.length > EMBLEM_SLOTS ? emblems.slice(0, EMBLEM_SLOTS - 1) : emblems;
}

/**
 * A player's emblems, as medallions around their avatar — the operator, 2026-10-14: *"i need a
 * visual for emblems. let's make it so they go around the player's avatar and hovering the players
 * avatar shows all their emblems."* One medallion per emblem in fixed slots outside the priority
 * ring (`face.css`), so an emblem arriving moves nothing; past the slots, the last one counts the
 * rest. A medallion shows its source's art cropped to the illustration, else a drawn emblem mark.
 *
 * Hovering the avatar (a medallion is part of it) enlarges every emblem as its trigger's own chip
 * (`AbilityChip`) — the operator, 2026-10-21: *"we already have the emblem card chip for the
 * trigger, we can just use that. and when hovering over the player, then we display the card
 * chips."* The chips are drawn here, hidden, for the inspector to enlarge (`inspect/`'s
 * `EMBLEM_CHIPS`): the one expanded view, as a stack item's chip is.
 */
function SeatEmblems({ emblems }: { emblems: readonly BoardEmblem[] }) {
  const shown = medallionsOf(emblems);
  const rest = emblems.length - shown.length;
  return (
    <>
      <span className="face__emblems" role="img" aria-label={emblems.map((e) => `${e.card.name}: ${e.text}`).join('\n')}>
        {shown.map((e, slot) => (
          <EmblemMedallion key={e.id} emblem={e} slot={slot} />
        ))}
        {rest === 0 ? null : (
          <span className="face__emblem face__emblem--more" data-emblem-more="" data-slot={EMBLEM_SLOTS - 1}>
            +{rest}
          </span>
        )}
      </span>
      <div hidden data-emblem-chips="">
        {emblems.map((e) => (
          <AbilityChip key={e.id} source={e.card} name={e.card.name} text={e.text} />
        ))}
      </div>
    </>
  );
}

/**
 * The seat's STATUS zone, between its name and its library mark — the operator, 2026-10-19: *"when a
 * player has extra turns, this kind of thing should be visible somewhere around their portrait.
 * let's make a special zone between their name and the deck symbol for this type of information. by
 * default that zone is empty, but when things like storm counters are being tracked or extra turns,
 * then it'd be good to show it there."* What the game is tracking about this player right now, one
 * chip each: a drawn mark and a number, the words in the tip and the accessible name.
 *
 * It takes no room while it is empty (the operator, 2026-10-22: "reclaim the other space if its not
 * used"), so the deck mark sits under the name; a chip arriving moves the counts and the graveyard's
 * top down a line, never a face (`seat.css`'s `.seat__who`). The tracks it holds:
 *
 *   - the storm count (`BoardPlayer.storm`): your own seat only, only while your hand holds a Storm
 *     card, printed or given (the operator, 2026-10-14; Ral, Crackling Wit's emblem, 2026-11-28) — it was the last medallion round the avatar until this zone;
 *   - the extra turns to come (`extraTurns`), on any seat: a Time Walk resolving is public;
 *   - the mark that this turn IS an extra one (`extraTurn`), on the seat whose turn it is.
 */
export function SeatStatus({ player }: { player: BoardPlayer }) {
  const { storm, extraTurns, extraTurn } = player;
  const turns = (n: number): string => `${n} extra ${n === 1 ? 'turn' : 'turns'}`;
  const items = [storm !== undefined, extraTurn === true, extraTurns !== undefined].filter(Boolean).length;
  return (
    <div className="seat__status" data-seat-status="" data-items={items}>
      {extraTurn === true && (
        <span className="seat__chip seat__chip--now" data-testid="extra-turn-now" data-tip="Extra turn" role="img" aria-label="Extra turn">
          <ExtraTurnArt />
        </span>
      )}
      {extraTurns !== undefined && (
        <span className="seat__chip" data-testid="extra-turns" data-extra-turns={extraTurns} data-tip={turns(extraTurns)} role="img" aria-label={turns(extraTurns)}>
          <ExtraTurnArt />
          <span aria-hidden="true">{extraTurns}</span>
        </span>
      )}
      {storm !== undefined && (
        <span className="seat__chip" data-testid="storm-count" data-storm={storm} data-tip={`Storm ${storm}`} role="img" aria-label={`Storm ${storm}`}>
          <StormArt className="seat__chip-art" />
          <span aria-hidden="true">{storm}</span>
        </span>
      )}
    </div>
  );
}

/**
 * A seat's FLOATING MANA, beside its own portrait. The operator's report: *"if i tap the lands first then add
 * mana to my pool, that should also work to pay for the spell"*. It does work —
 * Forge owns the pool and applies it before asking for the rest — so what was
 * broken was that a player could not SEE what they were holding.
 *
 * It is read off `PlayerView.Mana` by `adapter.ts` (which owns the byte→colour
 * mapping and the reason it is not the obvious one) and drawn for EVERY seat,
 * because a mana pool is public information in Magic — unlike a hand, there is
 * nothing to hide here.
 *
 * Each entry is the Mana font's symbol and a count, on a chip that carries no
 * colour of its own (`seat.css`). Colour is never the only signal: `data-mana`
 * carries the letter, the symbol is the colour's own glyph, and the whole pool
 * is in the list's accessible name in words.
 *
 * Its track is a FIXED one (`--mana-h`, `seat.css`), so mana arriving mid-turn
 * cannot move the portrait above it — the same rule every other track here
 * obeys. An empty pool draws an empty list in that same box.
 */
const MANA_WORD: Readonly<Record<PoolColor, string>> = { ...COLOR_NAMES, C: 'colourless' };

export function ManaPool({ player, interaction }: { player: BoardPlayer; interaction?: BoardInteraction }) {
  const pool = player.manaPool ?? [];
  const total = pool.reduce((n, m) => n + m.count, 0);
  const said = pool.map((m) => `${m.count} ${MANA_WORD[m.color]}`).join(', ');
  // Mana that pays the open payment is the player's to press (operator, 2026-10-22); when the pool
  // pays it more than one way the pool wears the can-act outline too (operator, 2026-10-21).
  const pays = player.isViewer ? (interaction?.poolPays ?? []) : [];
  const choice = player.isViewer && interaction?.poolChoice === true;
  return (
    <ul
      className="seat__mana"
      data-mana-pool=""
      data-mana-total={total}
      data-pool-pays={choice ? '' : undefined}
      aria-label={total === 0 ? `${player.name} mana pool` : `${player.name} mana pool: ${said}`}
    >
      {pool.map((m) => {
        const pressable = pays.includes(m.color);
        return (
          <li
            key={m.color}
            className="seat__mana-pip"
            data-mana={m.color}
            data-mana-count={m.count}
            data-pool-pay={pressable ? '' : undefined}
            role={pressable ? 'button' : undefined}
            tabIndex={pressable ? 0 : undefined}
            aria-label={pressable ? `Pay with ${MANA_WORD[m.color]}` : undefined}
            onClick={pressable ? () => interaction?.onPayFromPool?.(m.color) : undefined}
          >
            {/* The Mana font's own symbol (D20), never the letter (operator,
                2026-10-06: "instead of showing 'U1' can we show the actual mana
                symbol"). The list's own label already says it in words. */}
            <span className="seat__mana-symbol" aria-hidden="true">
              <ManaPip token={m.color} />
            </span>
            <span aria-hidden="true">
              {m.count}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The known player-counter names abbreviate to a short, DISTINCT glyph — never
 * the same first letter twice — so a seat shows them on the one line
 * `--counts-h` has room for without widening the track (see `PlayerCounters`).
 * "XP" for experience is the common-usage shorthand. Poison is not here: it is
 * drawn beside the life total (`PoisonMark`).
 */
const PLAYER_COUNTER_ABBREV: Readonly<Record<string, string>> = {
  Energy: 'E',
  Experience: 'XP',
};

/** Any OTHER name Forge ever puts on a player falls back to its own initial, capitalised. */
function playerCounterAbbrev(name: string): string {
  return PLAYER_COUNTER_ABBREV[name] ?? name.slice(0, 1).toUpperCase();
}

/**
 * Player-level counters — energy, experience, and anything else Forge tracks on
 * the PLAYER rather than a card — except poison, which is
 * drawn beside the life total (`PoisonMark`).
 *
 * Read off `BoardPlayer.counters`, which `adapter.ts` fills from the SAME wire
 * property a card's own counters use (`GameEntityView.Counters`, shared by
 * `PlayerView` and `CardView`). Drawn beside the seat's hand/library counts —
 * the same track, the same size — and only when non-zero: a seat with none of
 * these shows nothing here, the same contract every other optional mark on
 * this board keeps.
 *
 * The glyph is a short abbreviation (`E7`, `XP2`), not the
 * word (`7 energy`). `e2e/table-fit.spec.ts`'s Q9/Q2 column check measures
 * the gap between the HAND/LIBRARY marks' own rendered box and the graveyard
 * — so a longer word, taking a line of its own, moved the graveyard
 * (measured: 46.3px of "nothing but a pile's own margin", GAP_MAX 32). The
 * word, in full, is still here: in `data-tip` for a pointer and `aria-label` for
 * everything else — nothing about the counter's MEANING is abbreviated, only
 * its glyph.
 */
export function PlayerCounters({ counters }: { counters: SeatCounters['others'] }) {
  return (
    <>
      {counters.map((c) => (
        <span
          key={c.name}
          className="seat__counter"
          data-counter={c.name.toLowerCase()}
          data-tip={`${c.count} ${c.name.toLowerCase()}`}
          aria-label={`${c.count} ${c.name.toLowerCase()}`}
        >
          {playerCounterAbbrev(c.name)}
          {c.count}
        </span>
      ))}
    </>
  );
}

/** What one cast of a commander adds to its next (CR 903.8): {2}. */
const COMMANDER_TAX = 2;

/**
 * What casting this commander costs more than its printed cost, by its id: `+2` a cast before. It is drawn
 * on the commander's own card where it waits in the command zone (`CardOnBoard`'s `commanderTax`), not in
 * the seat's counter track (the operator, 2026-12-30: *"it should show that marker on the card, not next
 * to the current deck size"*). Empty in a game without commanders, or before one is cast.
 */
export function commanderTaxes(player: BoardPlayer): ReadonlyMap<number, number> {
  return new Map((player.commanderCasts ?? []).map((c) => [c.cardId, c.casts * COMMANDER_TAX]));
}

/**
 * The commander damage this player has taken, in the counters' track and their manner (the glyph, then the
 * number; the words in `data-tip` and `aria-label`): a mark for each commander that has dealt any (21 from
 * one loses). Nothing in a game without it.
 */
export function CommanderMarks({ player }: { player: BoardPlayer }) {
  return (
    <>
      {(player.commanderDamage ?? []).map((d) => (
        <span key={`d${d.cardId}`} className="seat__counter" data-counter="commander-damage" data-tip={`${d.damage} commander damage from ${d.name}`} aria-label={`${d.damage} commander damage from ${d.name}`}>
          <i className="ms ms-commander" aria-hidden="true" />
          {d.damage}
        </span>
      ))}
    </>
  );
}

/**
 * A seat's library count, as a MARK rather than a word (item 10: *"can we get symbols to display hand/deck
 * size instead of words?"*): a stacked deck (`marks.tsx`'s `LibraryArt`) and the number. Your own opens your deck list (the
 * operator, 2026-10-17: "Clicking on deck icon should let you open your deck list"); anyone else's is a count
 * and nothing more. The words are its accessible name: the mark is for the eye, the label for everything else.
 */
export function LibraryCount({
  player,
  onOpenDeck,
  look,
  shown,
  ...hook
}: {
  player: BoardPlayer;
  onOpenDeck: ((from: Element) => void) | undefined;
  /** The classes it is drawn with where it sits: as a control, as a plain count, and its mark's. */
  look: { readonly open: string; readonly flat: string; readonly art: string };
  /** The number as the place it sits in writes it. */
  shown: string | number;
  'data-testid'?: string;
  'data-count'?: string;
}) {
  const mark = (
    <>
      <LibraryArt className={look.art} />
      <span aria-hidden="true">{shown}</span>
    </>
  );
  return player.isViewer && onOpenDeck !== undefined ? (
    <button type="button" className={look.open} {...hook} aria-label={`library ${player.libraryCount}`} aria-haspopup="dialog" onClick={(event) => onOpenDeck(event.currentTarget)}>
      {mark}
    </button>
  ) : (
    <span className={look.flat} {...hook} aria-label={`library ${player.libraryCount}`}>
      {mark}
    </span>
  );
}
