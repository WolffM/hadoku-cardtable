/**
 * Forge's own game log, to every seat in the words the bridge chose for that seat's player, each
 * line held until the seat's board shows the cards it names; the lines an undo took back, cut
 * from every seat and the watchers.
 */

import type { GameLogLine, ServerFrame } from '@hadoku/forge-wire';
import type { MatchShell } from '@hadoku/game-server/play/match/shell';

import type { BridgeCommand, BridgeLine } from '../bridge-protocol.js';
import { LOG_HOLD_MAX_MS, SAYS_KEPT } from './forge-frames.js';
import type { SeatState } from './seat-state.js';
import { holdLog, keptBy, releaseLog, type WatcherChannel } from './watcher-channel.js';

/** What the game log reads and moves of its game: the seats it tells, the watchers, whether the game is still on. */
export interface GameLogSession {
	readonly seats: readonly SeatState[];
	readonly watcher: Pick<WatcherChannel, 'log' | 'cut'>;
	readonly shell: Pick<MatchShell<BridgeLine, BridgeCommand>, 'status'>;
	send(s: SeatState, frame: ServerFrame): void;
}

export class GameLog {
	constructor(private readonly session: GameLogSession) {}

	/**
	 * One observable line to a seat. **A synthesised Forge frame** — nothing
	 * downstream can tell it from one Forge sent — so a line added here is a line
	 * every client folds. `log` marks a line of Forge's own game log
	 * ({@link onGameLog}); the one line without it is the seat's own
	 * `full control on`/`off`.
	 */
	say(s: SeatState, message: string, log?: GameLogLine): void {
		const frame = { kind: 'notify', method: 'message', message, title: '', ...(log === undefined ? {} : { log }) } as unknown as ServerFrame;
		s.says.push(frame);
		if (s.says.length > SAYS_KEPT) s.says.shift();
		this.session.send(s, frame);
	}

	/**
	 * One entry of Forge's own game log, to every seat, in the words the bridge
	 * chose for that seat's player (`BridgeGui.GameLogForward`).
	 *
	 * The operator, 2026-10-12: *"the log still sucks. there are tons of game
	 * actions it still doesn't track."* The log was this repo's own lines — what a
	 * payment tapped, a trigger arriving on the stack, a client-side `played …` —
	 * re-derived from state, and nothing else. Forge already writes the whole
	 * game's log (`GameLog`, the panel of its own desktop client); the bridge
	 * forwards each entry as it is written.
	 *
	 * **Hidden information is settled in the bridge, not here**: it holds the live
	 * game, checks every card a line names against Forge's own `canBeShownTo` for
	 * each player at the moment the line was written, and sends each player their
	 * own wording (`text: null` when a line cannot be worded for them). This only
	 * hands each seat the copy meant for its player.
	 *
	 * The watchers get the line in the words of the player whose turn it is — the
	 * player they watch as — held, as a seat's is, until their board shows the
	 * cards it names ({@link WatcherChannel.log}). A line that player is not
	 * told is not the watchers' either.
	 */
	onGameLog(line: Extract<BridgeLine, { t: 'log' }>): void {
		const n = this.session.watcher.log(line);
		for (const s of this.session.seats) if (!s.ai && s.playerId !== null) holdLog(s.logHold, line, s.playerId, n, (all) => this.releaseLog(s, all), this.logLimit);
	}

	/** How long a held log line waits ({@link LOG_HOLD_MAX_MS}): it goes then while the game runs or has just ended. */
	readonly logLimit = { ms: LOG_HOLD_MAX_MS, open: () => this.session.shell.status === 'running' || this.session.shell.status === 'over' };

	/**
	 * Send this seat's held log lines, oldest first, up to the first that names a
	 * card its board does not show yet (all of them when `all`).
	 *
	 * Forge writes a log entry while it acts, and the delta that shows the act is
	 * sent after: a cast's `STACK_ADD` is written as the spell joins the stack,
	 * and the delta that puts it there reaches the other seat only once
	 * `playAbility` has committed (`cast-hidden.jvm.test.ts`). Sent as it came,
	 * the line named the card on the opponent's screen before its board did.
	 */
	releaseLog(s: SeatState, all: boolean): void {
		// What Forge wrote after a held reveal waits for it too, like every frame behind it.
		if (!all && s.pendingReveal !== null) return;
		releaseLog(s.logHold, s.projector, all, (text, log) => this.say(s, text, log));
	}

	/**
	 * An undo took back the game's log lines from `keep` on (the bridge's `log-truncated`): they go from every seat's
	 * held and kept lines, so a resync agrees, and every screen is told to drop them (`logCut`).
	 */
	cutLog(keep: number): void {
		const cut = { kind: 'notify', method: 'message', message: '', title: '', logCut: keep } as unknown as ServerFrame;
		const kept = keptBy(keep);
		for (const s of this.session.seats) {
			if (s.ai || s.playerId === null) continue;
			s.logHold.lines = s.logHold.lines.filter((h) => kept(h.log));
			s.says = s.says.filter((f) => kept((f as { log?: GameLogLine }).log));
			this.session.send(s, cut);
		}
		this.session.watcher.cut(keep);
	}
}
