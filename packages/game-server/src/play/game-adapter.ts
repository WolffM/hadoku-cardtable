/**
 * What a game supplies under the match shell: its session ({@link GameSession}), the half of a match
 * that talks to its engine, and how it reads one engine line ({@link ClassifiedLine}). `play/match.ts`'s
 * `Match` runs a `ForgeSession`; `fixtures/toy-game/match.ts`'s `ToyMatch` runs the toy's.
 */

/**
 * What one engine line means to the shell: the engine is `ready`, a line for one seat's game, the game
 * is `over` (`winners`/`losers` name seats; `drawn` when the rules named no winner), a `checkpoint` a
 * restore starts from, a `fatal` line the match fails on, or `info` the shell need not act on.
 */
export type ClassifiedLine<Checkpoint> =
	| { t: 'ready' }
	| { t: 'seat'; seat: number; raw: unknown }
	| { t: 'over'; winners: number[]; losers: number[]; drawn: boolean }
	| { t: 'checkpoint'; cp: Checkpoint }
	| { t: 'fatal'; why: string }
	| { t: 'info' };

/**
 * What the platform shell (`play/match/shell.ts`'s `MatchShell`) asks of the game it runs:
 * Forge's is `play/match/forge-session.ts`'s `ForgeSession`. The shell owns the match's lifecycle,
 * its seats' holders, its clock and its restart ask; everything it needs to know about the game
 * itself it asks through these, and nothing else of the game is reachable from it.
 */
export interface GameSession<Line, Cmd> {
	/** One engine line the shell does not read itself: everything but the game's end, a fatal line and a checkpoint. */
	onLine(line: Line): void;
	/** Send the engine one command: the concede a seat's flag or an unanswered concede sends. */
	command(command: Cmd): void;
	/** The game waits on this seat's own decision now: its chess clock runs exactly then. */
	waitedOn(seat: number): boolean;
	/** Tell every seat the roster again: a clock, a holder's presence or a face moved. */
	tellRoster(): void;
	/** The turn the game is in, or null before the engine has dealt: what a restart ask is about. */
	turn(): number | null;
	/** The seat whose turn it is, with its engine player; null when no seat's is (before the deal, an AI's turn). */
	activeSeat(): { seat: number; playerId: number } | null;
	/** How many of this seat's questions are open: logged when its holder leaves and when they come back. */
	openAsks(seat: number): number;
	/**
	 * A command the EARLIER server had already sent, met again during a replay (`MatchHost.attach`):
	 * closes whatever open ask it was answering (Forge's `reply`/`abort`; `ForgeSession.replayed`).
	 * Nothing the engine's own line stream says records that an ask was answered, so without this a
	 * seat coming back after a restart would be re-shown a modal it had already dismissed. A session
	 * with no asks of its own (the toy game's) still implements it, trivially, to prove the hook fits.
	 */
	replayed(command: Cmd): void;
	/**
	 * The replay is over and the host is attached: whatever the session kept undecided while replaying
	 * (`ForgeSession`'s asks the earlier server never answered) goes live now. A session that decides
	 * nothing during a replay implements it as nothing.
	 */
	resumed(): void;
	/**
	 * The match is ending for good — stopped on purpose, failed, or its host exited — and this is
	 * the session's one chance to sweep: `ForgeSession.ended` is `logFrames`/`closeAllAsks`/
	 * `tellSeatsItEnded`/`probes`. `reason` is the failure's or exit's message; null for a stop,
	 * which has none.
	 */
	ended(reason: string | null): void;
	/**
	 * The notice hook: the shell has words for a seat with no game state behind them — today
	 * only `'server-stopping'` (`Match.serverStopping`'s `message`, said as Forge's own
	 * `endNotice` always has — `ForgeSession.notice` is a one-line call to it). `RelaySession`'s
	 * tells every seat the same message as a relayed line; the toy game implements it trivially,
	 * to prove it fits a session with nothing of its own to say.
	 */
	notice(kind: 'server-stopping', message: string): void;
	/**
	 * What this seat could take back now (`docs/planning/undo-plan.md`): `can`, its last action, and `version`, the
	 * history that would rewind, which moves with every action and with whatever ends the history. Null or absent:
	 * the game has no undo.
	 */
	takeBack?(seat: number): { can: boolean; version: number } | null;
	/** Take back this seat's last action, if its history is still at `version`: what the other seat allowed. */
	rewind?(seat: number, version: number): void;
}
