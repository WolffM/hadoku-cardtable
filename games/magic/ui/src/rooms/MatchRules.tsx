/*
 * A room's rules, behind a Room settings button on the title row beside Close (the operator,
 * 2026-10-22, on the bar's rule buttons: "they all feel kind of clunky and disorganized"; and
 * 2026-11-02: "create a room settings button and put it on the same row as the 'Close' button").
 * It is Close's own button family, never a chip, and names no rule: the popover does.
 *
 * Every room type opens this one popover — a constructed room's mode rules and a draft room's pick
 * timer and bots alike (the operator, 2026-11-07: "unify room settings to properly use the same UI
 * modal regardless of room type"). It holds the switches (`ActionButton` + `.ct-toggle`) and the
 * choices (`RadioCards`: a tournament's deck policy, the pick timer's speed, the bots). A rule that
 * does not apply to the room is not drawn: a room shows one rule for its decks between matches, a
 * draft room's Deck edits between matches or a Constructed tournament's Tournament decks. The leader edits; everybody else opens the same popover
 * and reads it, disabled.
 *
 * ## Built from the platform's panel (`@hadoku/game-ui/components/RoomSettings.tsx`)
 *
 * The popover, its rows and its controls are the kit's, the same any game's settings get. The
 * settings the declaration can draw (`ROOM_SETTINGS`: hand smoothing, the bots, the tournament's
 * decks) are its `SettingControl`s; the rows it cannot are Magic's own, from the same pieces: Lock
 * decks (not a setting at all), the clock (`auto` reads as a switch) and the pick timer
 * (a switch with its speed beside it, the speeds the field declares). Every switch keeps the app's own
 * pressed fill (`.ct-toggle`).
 *
 * The room's rules (`settings.ruleset`) are a row with one button that opens the ruleset editor
 * (`RulesetFields.tsx`): the leader's to change until the event starts, everybody else's to read.
 */

import { useState } from 'react';
import type { ClockStart, DraftBots, PickTimer, Ruleset, TournamentDecks } from '@hadoku/shared';
import { ROOM_SETTINGS } from '@hadoku/shared';

import { RadioCards, type RadioCard } from '@hadoku/game-ui/components/RadioCards.tsx';
import { RoomSettingsPopover, SettingControl, SettingRow, SettingToggle } from '@hadoku/game-ui/components/RoomSettings.tsx';
import { RulesetDialog } from './RulesetFields.tsx';
import './CloseRoom.css';

/** A rule that is on or off. */
export interface RuleSwitch {
  on: boolean;
  onToggle: () => void;
  /** Fixed for now, whoever is asking: a rule the room's seats have already been dealt under. */
  locked?: boolean;
}

/** The draft rope's speeds over MTR Appendix B's times, as the field declares them. */
export const SPEED_CARDS: readonly RadioCard<string>[] = ROOM_SETTINGS.fields.pickTimer.speeds.map((s) => ({ value: String(s), label: s === 0.5 ? '½×' : `${s}×` }));

/** A rule with a value of its own rather than on/off. */
export interface RuleChoice<T> {
  value: T;
  onChange: (next: T) => void;
}

export function MatchRules({
  leader,
  disabled,
  handSmoothing,
  lockDecks,
  tournamentDecks,
  clock,
  clockStart,
  pickTimer,
  draftBots,
  botsPlay,
  deckEdits,
  ruleset,
}: {
  /** Only the leader moves a rule; everybody else reads them. */
  leader: boolean;
  /** A start is in flight or a match is live. */
  disabled: boolean;
  /** Classic's and Free play's: absent in a mode it does not apply to. */
  handSmoothing?: RuleSwitch;
  /** All Random's: on, a table plays its first deal every series; off, every new series deals fresh. */
  lockDecks?: RuleSwitch;
  /** A tournament's deck policy: absent when the room is not a tournament. */
  tournamentDecks?: { value: TournamentDecks; locked: boolean; onChange: (decks: TournamentDecks) => void };
  /** The chess clock: 20 minutes a player for a series, on by itself in a tournament. */
  clock?: RuleSwitch;
  /** When the chess clock may first run (`settings.clockStart`): drawn only while the clock is on. */
  clockStart?: RuleChoice<ClockStart>;
  /** A draft room's rope (`settings.pickTimer`): on or off, and its speed while on. */
  pickTimer?: RuleChoice<PickTimer>;
  /** What a draft room's bots pick with (`settings.draftBots`). */
  draftBots?: RuleChoice<DraftBots>;
  /** Whether a draft room's bots play its Swiss, or only draft and leave an odd human the bye (`settings.botsPlay`). */
  botsPlay?: RuleSwitch;
  /** A draft room's: whether a drafter may edit and resubmit their deck before each of their matches (`settings.deckEdits`). */
  deckEdits?: RuleSwitch;
  /**
   * The room's own rules (`settings.ruleset`); `locked` once the event has started. `commandZone`: whether
   * the room's decks are the players' own (a draft's, Classic's, Free play's), the only decks a command
   * zone can be built into; a room that deals library decks (All Random, a Gauntlet) offers none.
   */
  ruleset?: RuleChoice<Ruleset | null> & { locked: boolean; commandZone: boolean };
}) {
  const [editing, setEditing] = useState(false);
  const off = !leader || disabled;
  if ([handSmoothing, lockDecks, tournamentDecks, clock, pickTimer, draftBots, botsPlay, deckEdits, ruleset].every((rule) => rule === undefined)) return null;
  const speed = pickTimer === undefined ? null : (SPEED_CARDS.find((s) => Number(s.value) === pickTimer.value.speed)?.value ?? null);
  const { fields } = ROOM_SETTINGS;
  return (
    <>
      <RoomSettingsPopover testId="match-rules" triggerClassName="room-close ct-action">
        {(close) => (
          <>
            {handSmoothing !== undefined && (
              // The opening hand nearer the deck's land ratio, each mulligan weighted toward it.
              <SettingRow label={fields.handSmoothing.label}>
                <SettingControl
                  field={fields.handSmoothing}
                  name="handSmoothing"
                  value={handSmoothing.on}
                  disabled={off || handSmoothing.locked === true}
                  onChange={handSmoothing.onToggle}
                  testId="hand-smoothing"
                  toggleClassName="ct-toggle"
                />
              </SettingRow>
            )}
            {lockDecks !== undefined && (
              <SettingRow label="Lock decks">
                <SettingToggle on={lockDecks.on} onPress={lockDecks.onToggle} disabled={off || lockDecks.locked === true} testId="random-lock" className="ct-toggle" actions={{ on: 'random-lock', off: 'random-unlock' }} />
              </SettingRow>
            )}
            {clock !== undefined && (
              <SettingRow label={fields.clock.label}>
                <SettingToggle on={clock.on} onPress={clock.onToggle} disabled={off || clock.locked === true} testId="chess-clock" className="ct-toggle" actions={{ on: 'clock-on', off: 'clock-off' }} />
              </SettingRow>
            )}
            {clock?.on === true && clockStart !== undefined && (
              <SettingRow label={fields.clockStart.label}>
                <SettingControl field={fields.clockStart} name="clock-start" value={clockStart.value} disabled={off || clock.locked === true} onChange={(v) => clockStart.onChange(v as ClockStart)} testId="clock-start" />
              </SettingRow>
            )}
            {pickTimer !== undefined && (
              <SettingRow label={fields.pickTimer.label}>
                <div className="room-settings__switch room-settings__pair">
                  <SettingToggle on={pickTimer.value.on} onPress={() => pickTimer.onChange({ ...pickTimer.value, on: !pickTimer.value.on })} disabled={off} testId="pick-timer" className="ct-toggle" />
                  {pickTimer.value.on && (
                    <RadioCards
                      name="pick-timer-speed"
                      label="Pick timer speed"
                      options={SPEED_CARDS}
                      value={speed}
                      disabled={off}
                      onChange={(value) => pickTimer.onChange({ ...pickTimer.value, speed: Number(value) })}
                      testId="pick-timer-speed"
                    />
                  )}
                </div>
              </SettingRow>
            )}
            {draftBots !== undefined && (
              <SettingRow label={fields.draftBots.label}>
                <SettingControl field={fields.draftBots} name="draft-bots" value={draftBots.value} disabled={off} onChange={(v) => draftBots.onChange(v as DraftBots)} testId="draft-bots" />
              </SettingRow>
            )}
            {botsPlay !== undefined && (
              <SettingRow label={fields.botsPlay.label}>
                <SettingControl
                  field={fields.botsPlay}
                  name="bots-play"
                  value={botsPlay.on}
                  disabled={off || botsPlay.locked === true}
                  onChange={botsPlay.onToggle}
                  testId="bots-play"
                  toggleClassName="ct-toggle"
                />
              </SettingRow>
            )}
            {deckEdits !== undefined && (
              <SettingRow label={fields.deckEdits.label}>
                <SettingControl
                  field={fields.deckEdits}
                  name="deck-edits"
                  value={deckEdits.on}
                  disabled={off || deckEdits.locked === true}
                  onChange={deckEdits.onToggle}
                  testId="deck-edits"
                  toggleClassName="ct-toggle"
                />
              </SettingRow>
            )}
            {ruleset !== undefined && (
              <SettingRow label={fields.ruleset.label} locked={ruleset.locked}>
                <button
                  type="button"
                  className="room-settings__switch ct-action"
                  data-testid="room-ruleset"
                  onClick={() => {
                    close();
                    setEditing(true);
                  }}
                >
                  <span className="ct-action__label">{off || ruleset.locked ? 'View' : 'Edit'}</span>
                </button>
              </SettingRow>
            )}
            {tournamentDecks !== undefined && (
              <SettingRow label={fields.tournamentDecks.label}>
                <SettingControl
                  field={fields.tournamentDecks}
                  name="tournament-decks"
                  value={tournamentDecks.value}
                  disabled={off || tournamentDecks.locked}
                  onChange={(v) => tournamentDecks.onChange(v as TournamentDecks)}
                  testId="tournament-decks"
                />
              </SettingRow>
            )}
          </>
        )}
      </RoomSettingsPopover>
      {ruleset !== undefined && editing && (
        // Outside the popover, which the Edit press has closed: the dialog is the only thing over the room.
        <RulesetDialog
          title={fields.ruleset.label}
          testId="room-rules"
          initial={ruleset.value}
          commandZone={ruleset.commandZone}
          disabled={off || ruleset.locked}
          onSave={(next) => {
            ruleset.onChange(next);
            setEditing(false);
          }}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
}
