/**
 * The watcher channel: ONE projection as every player at once (`EVERY_PLAYER`: every hand face up, a library card only
 * where some player was shown it), its own cursor and history, on `forge-session.ts`'s `WATCHER_SEAT`. Its state is the
 * first human seat's stream: Forge sends every seat the whole state. The operator, 2026-10-28: *"the spectator
 * impersonates the view of the active player … with the small added benefit of seeing the hidden cards"*: a watcher is
 * told what the player whose turn it is is told, the log in their words and the reveals, dice, coins and announcements,
 * never an input. Everyone not playing gets the same bytes. Live play (`ForgeSession`) and a replay's rebuild
 * (`../recording/rebuild.ts`) feed it the same inputs, so a rebuilt replay is told what a live watcher was.
 */

import type { GameLogLine, ServerFrame } from '@hadoku/forge-wire';
import type { ServerEnvelope, WireCursor } from '@hadoku/shared';

import type { ArtIds } from '../art-ids.js';
import type { BridgeLine } from '../bridge-protocol.js';
import { createStateHistory } from '../history.js';
import { createProjector, EVERY_PLAYER, type SeatProjector, type StateFrame } from '../visibility.js';
import { SAYS_KEPT } from './forge-frames.js';

export const isWatcherState = (frame: { method: string }): boolean => frame.method === 'setGameView' || frame.method === 'applyDelta';

/** The game's end, or the match's: the table's news, never one seat's input. */
export const endsTheTable = (frame: { method: string }): boolean => frame.method === 'finishGame' || (frame.method === 'showErrorDialog' && (frame as { matchEnded?: unknown }).matchEnded === true);

/** What the channel hears of the first human seat's stream, in order: `openView`, then any state that came before it, then every state frame; the game's end and the match-ended notice once each; nothing else. */
export function createWatcherGate<T>(frameOf: (item: T) => { method: string }): (item: T) => T[] {
	let opened = false;
	const early: T[] = [];
	const ended = new Set<string>();
	return (item) => {
		const frame = frameOf(item);
		if (frame.method === 'openView') {
			opened = true;
			return [item, ...early.splice(0)];
		}
		if (!opened) {
			if (isWatcherState(frame)) early.push(item);
			return [];
		}
		if (isWatcherState(frame)) return [item];
		if (!endsTheTable(frame) || ended.has(frame.method)) return [];
		ended.add(frame.method);
		return [item];
	};
}

/** Lines of Forge's game log waiting for a channel's board to show the cards they name, oldest first, and the timer that sends them anyway. */
export type LogHold = { lines: { text: string; log: GameLogLine }[]; timer: NodeJS.Timeout | null };
/** How long a held line may wait, and whether it may still go then. */
export type HoldLimit = { ms: number; open: () => boolean };

/**
 * Hold `line` in `player`'s words, if that player is told it, and `release` what the board already shows; `limit` arms
 * the timer that releases the rest.
 */
export function holdLog(h: LogHold, line: Extract<BridgeLine, { t: 'log' }>, player: number | null, n: number, release: (all: boolean) => void, limit?: HoldLimit): void {
	const theirs = line.players.find((p) => p.player === player);
	if (theirs === undefined || theirs.text === null || theirs.text === '') return;
	h.lines.push({ text: theirs.text, log: { type: line.type, cards: theirs.cards, ...line.meta, n } });
	release(false);
	if (limit === undefined || h.lines.length === 0 || h.timer !== null) return;
	h.timer = setTimeout(() => {
		h.timer = null;
		if (limit.open()) release(true);
	}, limit.ms);
	h.timer.unref();
}

/** `say` the held lines, oldest first, up to the first that names a card `projector`'s board does not show yet (all of them when `all`). */
export function releaseLog(h: LogHold, projector: SeatProjector, all: boolean, say: (text: string, log: GameLogLine) => void): void {
	while (h.lines.length > 0) {
		const next = h.lines[0]!;
		if (!all && next.log.cards.some((c) => projector.visibilityOf(c.id) === 'hidden')) break;
		h.lines.shift();
		say(next.text, next.log);
	}
	if (h.lines.length > 0 || h.timer === null) return;
	clearTimeout(h.timer);
	h.timer = null;
}

/** The held lines an undo did not take back (`logCut`: every line from `keep` on goes). */
export const keptBy = (keep: number) => (log: GameLogLine | undefined): boolean => log?.n === undefined || log.n < keep;

/** A seat as the channel reads it: whether Forge's AI plays it, and its Forge player once its `openView` named it. */
export type WatchedSeat = { readonly ai: boolean; readonly playerId: number | null };
/** A reveal, as the seat it was shown to was sent it. */
export type RevealMark = { displayOnly: true; forceNotice?: true };
export type WatcherChannel = ReturnType<typeof createWatcherChannel>;

/**
 * `seats` names each seat as it stands; `emit` sends one envelope to every watcher. `hold` is how long a log line may
 * wait for the board to show its cards, and whether it may still go then; with none, what is held goes at `release`.
 */
export function createWatcherChannel(deps: { matchId: string; epoch: string; art: ArtIds; seats: () => readonly WatchedSeat[]; emit: (envelope: ServerEnvelope) => void; hold?: HoldLimit }) {
	const projector = createProjector(EVERY_PLAYER, deps.art);
	const history = createStateHistory(SAYS_KEPT);
	const gate = createWatcherGate((frame: ServerFrame) => frame);
	let seq = 0;
	let logLines = 0;
	const held: LogHold = { lines: [], timer: null };
	let openReveal: (ServerFrame & { kind: 'ask' }) | null = null;

	const source = () => deps.seats().find((s) => !s.ai);
	/** The seat the watchers are told what it is told: the player whose turn it is, or the first human seat on a turn the server holds no stream for. */
	const watched = () => deps.seats().find((s) => !s.ai && s.playerId !== null && s.playerId === projector.activePlayer()) ?? source();

	/** One frame to every watcher, kept for the next one's snapshot unless `kept` is false: what a player was told in the moment is not replayed to a late joiner. */
	const post = (frame: ServerFrame, kept = true, mark: RevealMark | { revealOver: string } | null = null): void => {
		if (kept) history.push(frame);
		if (mark !== null && 'displayOnly' in mark && frame.kind === 'ask') openReveal = frame;
		seq += 1;
		deps.emit({ matchId: deps.matchId, cursor: { epoch: deps.epoch, seq }, frame, ...(mark ?? {}) });
	};

	const release = (all: boolean): void => releaseLog(held, projector, all, (message, log) => post({ kind: 'notify', method: 'message', message, title: '', log } as ServerFrame));

	return {
		projector,
		/** The board the channel's history folds to. */
		board: history.board,
		/**
		 * A frame seat `seat` was told: the first human seat's `openView`, state and endings through the gate; the watched
		 * seat's reveals (`mark`) and non-log messages, not kept for a snapshot; nothing else. True when state went out.
		 */
		tell(seat: number, frame: ServerFrame, mark: RevealMark | null = null): boolean {
			const from = deps.seats()[seat];
			if (frame.method === 'openView' || isWatcherState(frame) || endsTheTable(frame)) {
				if (from === undefined || from !== source()) return false;
				const frames = gate(frame);
				for (const f of frames) post(isWatcherState(f) ? (projector.project(f as unknown as StateFrame) as unknown as ServerFrame) : f);
				if (!frames.some(isWatcherState)) return false;
				release(false);
				return true;
			}
			if (from !== watched()) return false;
			if (mark !== null || (frame.kind === 'notify' && frame.method === 'message' && frame.log === undefined)) post(frame, false, mark);
			return false;
		},
		/** Seat `seat` was shown these cards (an ask): the watchers know them from now on. */
		shown(seat: number, cardIds: readonly number[]): void {
			const learner = deps.seats()[seat]?.playerId ?? null;
			const learned = learner === null || cardIds.length === 0 ? null : (projector.learn(cardIds, learner) as unknown as ServerFrame | null);
			if (learned === null) return;
			post(learned);
			release(false);
		},
		/** One line of Forge's game log, in the watched player's words, held until the board shows the cards it names. Returns its `n`. */
		log(line: Extract<BridgeLine, { t: 'log' }>): number {
			const n = logLines++;
			holdLog(held, line, projector.activePlayer() ?? source()?.playerId ?? null, n, release, deps.hold);
			return n;
		},
		/** An undo took back the log lines from `keep` on: the held ones go, and the watchers are told to drop them. */
		cut(keep: number): void {
			logLines = keep;
			held.lines = held.lines.filter((h) => keptBy(keep)(h.log));
			post({ kind: 'notify', method: 'message', message: '', title: '', logCut: keep } as unknown as ServerFrame);
		},
		/** The reveal `callId` is over: its own frame again, marked as the carrier of that news. */
		revealOver(callId: string): void {
			const open = openReveal;
			if (open === null || open.callId !== callId) return;
			openReveal = null;
			post(open, false, { revealOver: callId });
		},
		/** Every held log line, now. */
		release: () => release(true),
		snapshot: (): { cursor: WireCursor | null; frames: ServerFrame[] } => ({ cursor: seq === 0 ? null : { epoch: deps.epoch, seq }, frames: history.frames() }),
	};
}
