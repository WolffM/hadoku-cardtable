/*
 * Portrait's top band: the two seat chips and the stack chip between them. In portrait `Board.tsx` draws no
 * seat column, so these are the seats' furniture there, drawn from the same pieces (`seat.tsx`).
 */

import type { ReactNode } from 'react';

import type { BoardCard, BoardPlayer } from './board-view.ts';
import { untucked } from './arrangement.ts';
import type { BoardInteraction } from './interaction.ts';
import { ExileArt, GraveyardArt, HandArt, InitiativeArt, MonarchArt } from './marks.tsx';
import { compactCount } from './portrait.ts';
import { CommanderMarks, commanderTaxes, LibraryCount, ManaPool, PlayerCounters, PlayerFace, PoisonMark, type SeatCounters } from './seat.tsx';
import type { PileZone } from './zones.tsx';

/** What a chip's pile buttons open: the board's pile viewer. */
type OpenPile = (playerId: number, zone: PileZone) => void;

/** A chip's library count, drawn as one of its zone buttons. */
const CHIP_LIBRARY = { open: 'seat-chip__zone', flat: 'seat-chip__zone seat-chip__zone--flat', art: 'seat-chip__zone-art' } as const;

/**
 * Portrait's seat chip (test-id contract: `seat-chip-<me|opp>`), in the top band, as two lines beside a
 * 36px avatar (the operator, 2026-11-05: "A two lines looks best"): life and name, then the graveyard,
 * exile and library buttons in that order on both chips, and a Command zone button after them while
 * that zone holds a card to show. The hand's count is a badge on the avatar.
 * Poison, the other player counters and the monarch or the initiative hang off the chip's bottom edge
 * in one pill, beside the floating mana. Reuses `PlayerFace` rather than drawing a second avatar/life
 * (Settled 9): `PlayerArea` leaves `.seat__side` out of the tree in portrait, so this is the only place
 * either face is rendered there, and its `.face` stays the tap/target surface Forge's targeting uses.
 *
 * Graveyard, exile and the Command zone open the board's pile viewer, where a card Forge offers (a
 * commander to cast) is played as it is from a graveyard. The library opens your own deck list; the
 * opponent's is a count and nothing more.
 */
function SeatChip({
  player,
  side,
  interaction,
  counted,
  onOpenPile,
  onOpenDeck,
}: {
  player: BoardPlayer;
  side: 'me' | 'opp';
  interaction: BoardInteraction | undefined;
  counted: SeatCounters;
  onOpenPile: OpenPile;
  onOpenDeck: ((from: Element) => void) | undefined;
}) {
  const handCount = player.isViewer && player.hand !== null ? player.hand.length : player.handCount;
  const { poison } = counted;
  const designations = designationsOf(player);
  const marks = poison > 0 || counted.others.length > 0 || designations.length > 0 || (player.commanderDamage ?? []).length > 0;
  const pool = (player.manaPool ?? []).length > 0;
  const command = commandShown(player);
  /*
   * The tax on the commanders waiting in the zone (`commanderTaxes`), as a badge on the button's corner, since
   * the board draws no command-zone cards here to carry it (the operator, 2026-12-30: *"show the tax on the
   * phone's command zone button too"*). Partners with different taxes read `+2/+4`.
   */
  const taxes = commanderTaxes(player);
  const tax = [...new Set(command.flatMap((c) => taxes.get(c.id) ?? []))].sort((a, b) => a - b);
  const pile = (zone: PileZone, count: number, art: ReactNode) => (
    <button
      type="button"
      className="seat-chip__zone"
      data-count={zone}
      data-owner={side === 'me' ? 'you' : 'them'}
      data-can-act={(zone === 'command' && command.some((c) => interaction?.actionable?.has(c.id) === true)) || undefined}
      aria-label={zone === 'command' && tax.length > 0 ? `${zone} ${count}, costs ${tax.join(' or ')} more` : `${zone} ${count}`}
      onClick={() => onOpenPile(player.id, zone)}
    >
      {art}
      <span aria-hidden="true">{compactCount(count)}</span>
      {zone === 'command' && tax.length > 0 && (
        <span className="seat-chip__zone-tax" data-counter="commander-tax" aria-hidden="true">
          {tax.map((n) => `+${n}`).join('/')}
        </span>
      )}
    </button>
  );
  return (
    <div
      className="seat-chip"
      data-testid={`seat-chip-${side}`}
      data-active={player.isActive || undefined}
      /* `face.css`'s priority ring is scoped to `.seat[data-priority] .seat__ring`; the chip carries
         the same fact itself (`portrait.css` restyles the ring from here instead), since in portrait
         `PlayerFace` is no longer inside a `.seat` at all (Settled 9's note above). */
      data-priority={player.hasPriority || undefined}
    >
      <PlayerFace player={player} interaction={interaction} />
      <span className="seat-chip__hand" data-count="hand" aria-label={`hand ${handCount}`}>
        <HandArt className="seat-chip__hand-art" />
        <span aria-hidden="true">{compactCount(handCount)}</span>
      </span>
      <span className="seat-chip__zones">
        {pile('graveyard', player.graveyard.length, <GraveyardArt className="seat-chip__zone-art" />)}
        {pile('exile', untucked(player.exile).length, <ExileArt className="seat-chip__zone-art" />)}
        <LibraryCount player={player} onOpenDeck={onOpenDeck} look={CHIP_LIBRARY} shown={compactCount(player.libraryCount)} data-count="library" />
        {command.length > 0 && pile('command', command.length, <i className="ms ms-commander seat-chip__zone-glyph" aria-hidden="true" />)}
      </span>
      {(marks || pool) && (
        <span className="seat-chip__hang">
          {marks && (
            <span className="seat-chip__marks">
              {poison > 0 && <PoisonMark count={poison} />}
              <PlayerCounters counters={counted.others} />
              <CommanderMarks player={player} />
              {designations.map((d) => (
                <span key={d} className="seat-chip__designation" data-designation={d} data-tip={DESIGNATION_WORD[d]} role="img" aria-label={DESIGNATION_WORD[d]}>
                  {d === 'monarch' ? <MonarchArt /> : <InitiativeArt />}
                </span>
              ))}
            </span>
          )}
          {pool && <ManaPool player={player} interaction={interaction} />}
        </span>
      )}
    </div>
  );
}

/** The two designations a chip draws, by the Command-zone card Forge keeps for each (`Player.java`'s `createMonarchEffect`, `createInitiativeEffect`). */
type Designation = 'monarch' | 'initiative';
const DESIGNATION_CARD: Readonly<Record<string, Designation>> = { 'The Monarch': 'monarch', 'The Initiative': 'initiative' };
const DESIGNATION_WORD: Readonly<Record<Designation, string>> = { monarch: 'The monarch', initiative: 'The initiative' };

/** The Command zone's cards a chip's button counts: every one the board draws there but the two a chip draws as a mark. */
function commandShown(player: BoardPlayer): readonly BoardCard[] {
  return (player.command ?? []).filter((c) => DESIGNATION_CARD[c.card.name] === undefined);
}

/** Which of the two this player holds, monarch first. */
function designationsOf(player: BoardPlayer): Designation[] {
  const held = new Set((player.command ?? []).flatMap((c) => DESIGNATION_CARD[c.card.name] ?? []));
  return (['monarch', 'initiative'] as const).filter((d) => held.has(d));
}

/**
 * Portrait's top band (test-id contract: `portrait-hud`): both chips in one row, the stack chip
 * between them while the stack holds anything (Settled 2). The live table's phase rail
 * (`.live__phases`) lands in the second row this band reserves (`--portrait-phase-h`, `portrait.css`);
 * nothing here renders it.
 *
 * The stack chip is a button: tapping it opens `stack-view.tsx`'s `StackSheet`, the board's own overlay panel.
 */
export function PortraitHud({
  opponent,
  viewer,
  interaction,
  counted,
  stackCount,
  stackOpen,
  onToggleStack,
  onOpenPile,
  onOpenDeck,
}: {
  opponent: BoardPlayer;
  viewer: BoardPlayer;
  interaction: BoardInteraction | undefined;
  /** Each chip's player counters (`Board.tsx`'s `playerCounters`). */
  counted: { readonly opp: SeatCounters; readonly me: SeatCounters };
  stackCount: number;
  stackOpen: boolean;
  onToggleStack: () => void;
  onOpenPile: OpenPile;
  onOpenDeck: ((from: Element) => void) | undefined;
}) {
  return (
    <header className="portrait-hud" data-testid="portrait-hud">
      <div className="portrait-hud__row">
        <SeatChip player={opponent} side="opp" interaction={interaction} counted={counted.opp} onOpenPile={onOpenPile} onOpenDeck={undefined} />
        {stackCount > 0 && (
          <button
            type="button"
            className="portrait-hud__stack"
            data-testid="stack-chip"
            aria-haspopup="true"
            aria-expanded={stackOpen}
            aria-label={`Stack, ${stackCount}`}
            onClick={onToggleStack}
          >
            {stackCount}
          </button>
        )}
        <SeatChip player={viewer} side="me" interaction={interaction} counted={counted.me} onOpenPile={onOpenPile} onOpenDeck={onOpenDeck} />
      </div>
    </header>
  );
}
