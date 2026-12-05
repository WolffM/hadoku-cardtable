/**
 * What fits `rules.ts`'s toy game under the match shell, as `ForgeSession` fits Forge: how a line
 * reads (`classify`), its session, the spec a checkpoint resumes, a concede and a notice. Nothing
 * here runs the game (that is `rules.ts`'s `playToy`, through `runtimes/in-process.ts`): this is only
 * the translation `ToyMatch` needs to let a `HostedMatch` run it.
 */

import type { ClassifiedLine, GameSession } from '../../game-adapter.js';
import type { MatchSpec } from '../../match-host.js';
import { type ToyCheckpoint, type ToyCmd, type ToyLine } from './rules.js';

/** What a seat or a watcher is shown. The toy game's whole vocabulary: a score moved, or a line of text. */
export type ToyFrame =
	| { kind: 'score'; score: [number, number] }
	| { kind: 'notify'; text: string };

export const toyAdapter = {
	seats: (spec: MatchSpec): { ai: boolean; name: string }[] => spec.seats.map((s) => ({ ai: s.ai, name: s.name })),

	classify: (line: ToyLine): ClassifiedLine<ToyCheckpoint> => {
		switch (line.t) {
			case 'ready':
				return { t: 'ready' };
			case 'scored':
				// Addressed to no seat in particular — both read the same running score — but `seat`
				// still names who scored, for the host's own log.
				return { t: 'seat', seat: line.seat, raw: line };
			case 'checkpoint':
				return { t: 'checkpoint', cp: { score: line.score } };
			case 'over': {
				const loser = line.winner === 0 ? 1 : 0;
				return { t: 'over', winners: [line.winner], losers: [loser], drawn: false };
			}
		}
	},

	session: (out: { toSeat(seat: number, f: ToyFrame): void; toWatchers(f: ToyFrame): void; command(c: ToyCmd): void }): GameSession<ToyLine, ToyCmd> => ({
		onLine(line) {
			// The shell keeps 'ready'/'over'/'checkpoint' for itself (see `classify`, above); only
			// 'scored' is ever handed to a session, but the full union is what the interface promises.
			if (line.t !== 'scored') return;
			const frame: ToyFrame = { kind: 'score', score: line.score };
			out.toSeat(0, frame);
			out.toSeat(1, frame);
			out.toWatchers(frame);
		},
		command: (c) => out.command(c),
		// Either seat may score at any moment: there is no turn to wait on, so both seats' chess
		// clocks run the whole game through, like a race's.
		waitedOn: () => true,
		// The toy game carries no identity of its own — the shell's own roster (seat holders, the
		// clock) goes out through its own channel regardless of what this does.
		tellRoster: () => {},
		// No turn structure: nothing here is "the Nth turn" of anything.
		turn: () => null,
		activeSeat: () => null,
		// No ask is ever open.
		openAsks: () => 0,
		// No ask to close on a replay: implemented anyway, to prove the hook fits a game with none.
		replayed: () => {},
		// Nothing kept undecided through a replay, so nothing goes live after one.
		resumed: () => {},
		// Nothing per-seat to sweep at the end: implemented anyway, for the same reason.
		ended: () => {},
		// Nothing of its own to say either; implemented anyway, to prove the hook fits.
		notice: () => {},
	}),

	// `cp` is `rules.ts`'s whole state (the running score): write it into `.resumeData` as JSON, the
	// field `playToy` reads it back from. Forge's own `scenario`/`skipOpening`/`chooser` are Magic's
	// `ForgeMatchSpec` now (w120 §K) and go unread here regardless.
	restoreSpec: (spec: MatchSpec, cp: ToyCheckpoint): MatchSpec => ({ ...spec, resumeData: JSON.stringify(cp) }),
	// The shell names a seat as a plain `number` (a game may have more than two); `seats()` above
	// always answers exactly two, so this is never called with anything but 0 or 1.
	concede: (seat: number): ToyCmd => ({ t: 'concede', seat: seat as 0 | 1 }),
	notice: (text: string): ToyFrame => ({ kind: 'notify', text }),
};
