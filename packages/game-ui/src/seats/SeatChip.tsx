/*
 * The seat chip, shared: one seat's own avatar, name, ready ring, leader crown and actions (sit,
 * bot on/off, close/open). Platform: knows nothing of a draft pod, a Magic match or any other
 * game's own seat semantics — the caller classifies each seat into a `SeatOccupant` first (Magic's
 * `PodSeats.tsx` does, reading `isPodAi`/`CLOSED_SEAT` from `@hadoku/shared`; another game
 * classifies its own seats the same way, into the same four shapes).
 *
 * The markup's class names and `data-testid`s — `pod-seats`, `pod-seats__seat`, `pod-seat-<n>`, …
 * — are a contract: cardtable's CSS (`PodSeats.css`), its DOM tests (`PodSeats.test.ts`) and the
 * e2e helpers (`e2e/podSeats.ts`) key off them. An open seat says so with `data-seat-open`. A
 * table that draws its seats its own way passes slots (`openAction`, `mineAction`, `className`)
 * rather than a copy of this strip.
 * Its paint is `./SeatChip.css`, after `.ct-action`'s: a game drawing the seats at its own scale
 * (bomberman's overlay, over its board) sets that file's custom properties, never a copy of it.
 */

import { useRef, type ReactNode } from 'react';

import { ActionButton } from '../components/ActionButton.tsx';
import { useEdgeCue } from '../components/edgeCue.ts';
import { Avatar } from '../components/Avatar.tsx';
import { PlayerName } from '../room/look.tsx';
import { StatusPill } from '../components/StatusPill.tsx';
import type { Look } from '@hadoku/platform-wire/look';
import '../components/Button.css';
import './SeatChip.css';

/** The same crown `magic-room-ui.tsx` draws for its own direct uses — duplicated, not imported, so this file pulls in nothing of Magic's. */
export const SEAT_CROWN_PATH = 'M2 9V3.5l2.2 2L6 2.6l1.8 2.9L10 3.5V9Z';

/**
 * What one seat holds, already classified by the caller: nobody (open), the room's leader closed
 * it, the game's own bot, or a real member. A caller with no bot or close concept at all simply
 * never produces those two kinds.
 */
export type SeatOccupant =
  | { kind: 'open' }
  | { kind: 'closed' }
  | { kind: 'bot'; name: string; avatarId?: string }
  | { kind: 'member'; id: string; name: string; avatarId?: string; look?: Look; ready: boolean; leader: boolean; mine: boolean };

export interface SeatSlot {
  seat: number;
  occupant: SeatOccupant;
}

export interface SeatListProps {
  slots: readonly SeatSlot[];
  /**
   * Whether the viewer leads the room: gates every seat-shaping control — AI/Remove-AI on an open
   * or bot-held seat, Close/Open, and Remove/Bot on a member's seat — and an open seat's Close
   * past `realSeatCount`. A non-leader sees none of them: the server would refuse each, and a
   * control nobody but the leader can use is not drawn for anyone else.
   */
  iLead: boolean;
  /** An event's room before its seats open: nobody sits, nor gives a seat to the bot. */
  shut?: boolean;
  /** `false` for a game with no Ready step (its Start is a press): no seat draws a ready pill or ring. */
  readiness?: boolean;
  /** A fixed field (a Challenge's): no seat is grown, given to the bot, taken from it or closed. */
  fieldFixed?: boolean;
  /** How many of `slots` are seats the room has today — the rest are one caller-grown "+1" slot. An open seat at or past this index offers Sit to nobody already seated, and Close to nobody at all. */
  realSeatCount: number;
  /** The viewer's own seat index, or null before they sit. */
  mySeat: number | null;
  onSit?: (seat: number) => void;
  onBotOn?: (seat: number) => void;
  onBotOff?: (seat: number) => void;
  onCloseSeat?: (seat: number) => void;
  onOpenSeat?: (seat: number) => void;
  /**
   * The leader removes a SEATED human (never a bot — that is `onBotOff`), landing them a
   * spectator (`rooms-protocol`'s seat op). Absent: no Remove button is drawn on anyone's seat.
   * Gated on `iLead` same as Close/Open, and never offered on the viewer's own seat
   * (`occupant.mine`): standing is `onSit` elsewhere, not a self-removal.
   */
  onRemoveMember?: (seat: number, memberId: string) => void;
  /**
   * The leader puts the bot in a SEATED human's place, in one action — the generic `seats/bot`
   * op, addressed by seat; distinct from `onBotOn`, which only ever offers the bot an OPEN seat.
   * Absent: no Bot
   * button is drawn on a member's seat. Gated on `iLead`, never offered on the viewer's own seat.
   */
  onBotReplace?: (seat: number, memberId: string) => void;
  /** The leader hands the room to a seated member. Absent: no Lead button. Gated on `iLead`, never on the viewer's own seat. */
  onMakeLeader?: (memberId: string) => void;
  /**
   * An open seat's own action, drawn for anyone in place of the leader's AI and Close: a table whose
   * empty seat starts a game against the AI, say. Null where the seat offers nothing. Absent: the
   * leader's AI and Close.
   */
  openAction?: (seat: number) => ReactNode;
  /** The viewer's own seat's control, drawn in place of its ready pill (a ready button). Absent: the pill. */
  mineAction?: ReactNode;
  /** More classes on the strip, for a caller that lays it out its own way. */
  className?: string;
}

/** A strip of seats, one `<li>` each: dashed-open / "×"-closed / the bot's own look / a member's avatar, a label underneath, every action its own always-visible button. */
export function SeatList({ slots, iLead, shut = false, readiness = true, fieldFixed = false, realSeatCount, mySeat, onSit, onBotOn, onBotOff, onCloseSeat, onOpenSeat, onRemoveMember, onBotReplace, onMakeLeader, openAction, mineAction, className }: SeatListProps) {
  // Below 560px the strip scrolls sideways: its edges say which way more seats are.
  const strip = useRef<HTMLUListElement>(null);
  useEdgeCue(strip);
  return (
    <ul className={className === undefined ? 'pod-seats edge-cue' : `pod-seats edge-cue ${className}`} data-testid="pod-seats" ref={strip}>
      {slots.map(({ seat, occupant }) => {
        if (occupant.kind === 'open') {
          const own = openAction?.(seat);
          return (
            <li key={seat} className="pod-seats__seat" data-testid={`pod-seat-${seat}`} data-seat-open="">
              <ActionButton
                action="sit"
                className="pod-seats__avatar pod-seats__avatar--open"
                data-testid="pod-seat-sit"
                data-seat={seat}
                aria-label={`Sit in seat ${seat + 1}`}
                disabled={shut || (mySeat !== null && seat >= realSeatCount)}
                onPress={() => onSit?.(seat)}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </ActionButton>
              <span className="pod-seats__label">Open</span>
              {openAction === undefined && !fieldFixed && iLead && (
                <span className="pod-seats__actions">
                  <ActionButton action="ai" className="pod-seats__action ct-action" data-testid="pod-seat-ai" data-seat={seat} aria-label={`Fill seat ${seat + 1} with AI`} disabled={shut} onPress={() => onBotOn?.(seat)}>
                    <span className="ct-action__label">AI</span>
                  </ActionButton>
                  {seat < realSeatCount && (
                    <ActionButton action="close" className="pod-seats__action ct-action" data-testid="pod-seat-close" data-seat={seat} aria-label={`Close seat ${seat + 1}`} onPress={() => onCloseSeat?.(seat)}>
                      <span className="ct-action__label">Close</span>
                    </ActionButton>
                  )}
                </span>
              )}
              {own !== undefined && own !== null && own !== false && <span className="pod-seats__actions">{own}</span>}
            </li>
          );
        }
        if (occupant.kind === 'closed') {
          return (
            <li key={seat} className="pod-seats__seat" data-testid={`pod-seat-${seat}`} data-closed="">
              <span className="pod-seats__avatar pod-seats__avatar--closed" aria-hidden="true">
                ×
              </span>
              <span className="pod-seats__label">Closed</span>
              {iLead && (
                <span className="pod-seats__actions">
                  <ActionButton action="open" className="pod-seats__action ct-action" data-testid="pod-seat-open" data-seat={seat} aria-label={`Open seat ${seat + 1}`} onPress={() => onOpenSeat?.(seat)}>
                    <span className="ct-action__label">Open</span>
                  </ActionButton>
                </span>
              )}
            </li>
          );
        }
        if (occupant.kind === 'bot') {
          return (
            <li key={seat} className="pod-seats__seat" data-testid={`pod-seat-${seat}`} data-ai="">
              <span className="pod-seats__avatar pod-seats__avatar--ai">
                {/* The seat's own character; the mark only for a server that sends none. */}
                <Avatar id={occupant.avatarId} fallback="mark" className="pod-seats__avatar-img" fallbackClassName="pod-seats__avatar-fallback" />
              </span>
              <span className="pod-seats__label">{occupant.name}</span>
              {!fieldFixed && iLead && (
                <span className="pod-seats__actions">
                  <ActionButton action="ai-remove" className="pod-seats__action ct-action" data-testid="pod-seat-ai-remove" data-seat={seat} aria-label={`Remove AI from seat ${seat + 1}`} onPress={() => onBotOff?.(seat)}>
                    <span className="ct-action__label">Remove</span>
                  </ActionButton>
                </span>
              )}
            </li>
          );
        }
        const { id, name, avatarId, look, ready, leader, mine } = occupant;
        const face = { id: avatarId ?? null, look };
        return (
          <li key={seat} className="pod-seats__seat" data-testid={`pod-seat-${seat}`} data-mine={mine ? '' : undefined}>
            <span className="pod-seats__avatar-wrap">
              <span className="pod-seats__avatar" data-ready={readiness ? (ready ? 'true' : 'false') : undefined}>
                <Avatar {...face} fallback="initial" name={name} className="pod-seats__avatar-img" fallbackClassName="pod-seats__avatar-fallback" />
              </span>
              {leader && (
                <svg className="pod-seats__crown" data-testid={`pod-seat-${seat}-leader`} viewBox="0 0 12 12" role="img" aria-label="Room owner">
                  <title>Room owner</title>
                  <path d={SEAT_CROWN_PATH} />
                </svg>
              )}
            </span>
            <PlayerName name={name} className="pod-seats__label" />
            {mine && mineAction !== undefined
              ? mineAction
              : readiness && <StatusPill testId={`pod-seat-${seat}-ready`} state={ready ? 'yes' : 'no'} mark={ready ? 'tick' : 'ring'} label={ready ? 'ready' : 'not ready'} />}
            {iLead && !mine && (onRemoveMember !== undefined || onBotReplace !== undefined || onMakeLeader !== undefined) && (
              <span className="pod-seats__actions">
                {onRemoveMember !== undefined && (
                  <ActionButton action="remove" className="pod-seats__action ct-action" data-testid="pod-seat-remove" data-seat={seat} aria-label={`Remove ${name} from the table`} onPress={() => onRemoveMember(seat, id)}>
                    <span className="ct-action__label">Remove</span>
                  </ActionButton>
                )}
                {onBotReplace !== undefined && (
                  <ActionButton action="bot-replace" className="pod-seats__action ct-action" data-testid="pod-seat-bot-replace" data-seat={seat} aria-label={`Put the bot in ${name}'s seat`} onPress={() => onBotReplace(seat, id)}>
                    <span className="ct-action__label">Bot</span>
                  </ActionButton>
                )}
                {onMakeLeader !== undefined && (
                  <ActionButton action="make-leader" className="pod-seats__action ct-action" data-testid="pod-seat-make-leader" data-seat={seat} aria-label={`Make ${name} the room leader`} onPress={() => onMakeLeader(id)}>
                    <svg className="pod-seats__action-icon" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d={SEAT_CROWN_PATH} /></svg>
                  </ActionButton>
                )}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
