/**
 * A seat's position: the folded board it is looking at, over its own raw bridge
 * lines so far — the board digests a recording's `end` line carries and a rebuild
 * is checked against.
 *
 * ## Why a digest, not the board itself
 *
 * The recorded `board` field is a sha-256 of the normalised, default-stripped,
 * sorted fold (`normalisedBoard`) — not the fold itself. A real match's board
 * is a few hundred objects; hashing it keeps every `cmd` line a fixed, small
 * size no matter how big the game gets, and two positions are still "the same"
 * exactly when their digests match (sha-256, not a guess).
 *
 * ## Why `createSeatPosition` exists
 *
 * `boardDigest`/`normalisedBoard` fold a seat's WHOLE history every time they
 * are called — fine for the proof above (a few hundred commands, read once
 * each) but wrong for the recorder: a long human game is thousands of lines,
 * and refolding all of them for every command sent would make the recorder
 * `O(lines²)`. `createSeatPosition` instead keeps one running fold per seat and
 * folds each new line into it in place with {@link foldFrame} — the very step
 * {@link foldFrames} takes per frame, so it is the same fold `boardDigest`
 * computes over the whole history, without visiting any line twice and in
 * `O(line size)`, not `O(board size)`: the board is never copied.
 */

import { createHash } from 'node:crypto';

import { DELTA_TYPE, deltaKeyType } from '@hadoku/forge-wire';

import type { BridgeLine } from '../bridge-protocol.js';
import { foldFrame, foldFrames, type StateFrame, type WireObj } from '../visibility.js';

/** The three state-carrying bridge methods a seat's board folds from. */
export const STATE_METHODS: ReadonlySet<string> = new Set(['setGameView', 'applyDelta', 'openView']);

/** Is this line one of the three state-carrying frames (for the given seat, if named)? */
export function isStateLine(line: BridgeLine, seat?: number): line is Extract<BridgeLine, { t: 'frame' }> {
	return line.t === 'frame' && (seat === undefined || line.seat === seat) && STATE_METHODS.has((line.frame as { method?: string }).method ?? '');
}

/**
 * A property at its default may be sent or omitted depending on how Forge
 * batched the packet (`Mana: []`, `Loyalty: "0"`) — not the game, so it is
 * dropped before anything is compared or hashed.
 */
function isDefault(x: unknown): boolean {
	if (typeof x !== 'object' || x === null || !('t' in x)) return false;
	const v = (x as { v?: unknown }).v;
	return v === undefined || v === null || v === false || v === 0 || v === '' || v === '0' || (Array.isArray(v) && v.length === 0);
}

/**
 * A player's name is who sat there, not the game: the action log keeps each human as `Player N` (R12,
 * `recorder.ts`'s `anonymousSpec`), so a game rebuilt from it names its players differently from the live
 * one on the very same board. A player's own two name properties are left out, and the name anywhere else
 * Forge writes it, as a whole word in any text (the game's title and winner, a spell's "A reveals their
 * hand"), reads as that player's key before anything is compared.
 */
const NAME_PROPS: ReadonlySet<string> = new Set(['Name', 'LobbyPlayerName']);

const isPlayer = (key: string): boolean => deltaKeyType(Number(key)) === DELTA_TYPE.player;

/** Every player's names in `state`, each with what it reads as: the player's own key. */
function playerNames(state: ReadonlyMap<string, WireObj>): Map<string, string> {
	const names = new Map<string, string>();
	for (const [key, o] of state) {
		if (!isPlayer(key)) continue;
		for (const prop of NAME_PROPS) {
			const v = (o[prop] as { v?: unknown } | undefined)?.v;
			if (typeof v === 'string' && v !== '') names.set(v, `<player ${key}>`);
		}
	}
	return names;
}

/** Each name as a whole word in any text, never inside a longer one; the longest first, so "Player 12" is never read as "Player 1". */
function unnamer(names: ReadonlyMap<string, string>): (x: unknown) => unknown {
	if (names.size === 0) return (x) => x;
	const alternatives = [...names.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
	const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`, 'gu');
	const unnamed = (x: unknown): unknown => {
		if (typeof x === 'string') return x.replace(pattern, (name) => names.get(name)!);
		if (Array.isArray(x)) return x.map(unnamed);
		if (typeof x === 'object' && x !== null) return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, unnamed(y)]));
		return x;
	};
	return unnamed;
}

/** `state`, with every default-valued property and every player's name dropped or read as its key, and both levels sorted — a stable string for the same board. */
function normalise(state: ReadonlyMap<string, WireObj>): string {
	const unnamed = unnamer(playerNames(state));
	const normal = [...state.entries()].map(([k, o]) => {
		const props = Object.entries(o).filter(([p, x]) => !isDefault(x) && !(isPlayer(k) && NAME_PROPS.has(p)));
		return [k, Object.fromEntries(props.map(([p, x]) => [p, unnamed(x)] as const).sort(([a], [b]) => a.localeCompare(b)))] as const;
	});
	return JSON.stringify(normal.sort(([a], [b]) => a.localeCompare(b)));
}

function sha256(text: string): string {
	return createHash('sha256').update(text).digest('hex');
}

/** The seat's board as a sorted, default-stripped string — for diagnostics (the digest is what is recorded/compared). */
export function normalisedBoard(lines: readonly BridgeLine[], seat: number): string {
	const frames = lines.filter((l) => isStateLine(l, seat)).map((l) => l.frame as StateFrame);
	return normalise(foldFrames(frames));
}

/** What differs between two {@link normalisedBoard}s, for a refused rebuild's message: each object only one side has, and each property whose value differs. */
export function boardDiff(live: string, rebuilt: string): string {
	const objects = (board: string) => new Map(JSON.parse(board) as [string, Record<string, unknown>][]);
	const a = objects(live);
	const b = objects(rebuilt);
	const out: string[] = [];
	for (const key of new Set([...a.keys(), ...b.keys()])) {
		const x = a.get(key);
		const y = b.get(key);
		if (x === undefined || y === undefined) {
			out.push(`${key} only ${x === undefined ? 'rebuilt' : 'live'}`);
			continue;
		}
		for (const prop of new Set([...Object.keys(x), ...Object.keys(y)])) {
			if (JSON.stringify(x[prop]) !== JSON.stringify(y[prop])) out.push(`${key}.${prop}: live ${JSON.stringify(x[prop])} rebuilt ${JSON.stringify(y[prop])}`);
		}
	}
	return out.length === 0 ? 'same' : out.slice(0, 20).join('; ') + (out.length > 20 ? `; …${out.length - 20} more` : '');
}

/** The seat's board, folded from scratch over every line so far, as a sha-256. See the module header for why this is a hash. */
export function boardDigest(lines: readonly BridgeLine[], seat: number): string {
	return sha256(normalisedBoard(lines, seat));
}

/** One seat's running position, updated one line at a time. See the module header. */
export interface SeatPosition {
	/** Feed the next line from the bridge. A no-op for a line that is not this seat's, or carries no state. */
	push(line: BridgeLine): void;
	/** The current board's digest — {@link boardDigest} over every line pushed so far, without refolding them. */
	digest(): string;
}

export function createSeatPosition(seat: number): SeatPosition {
	const state = new Map<string, WireObj>();
	return {
		push(line) {
			if (isStateLine(line, seat)) foldFrame(state, line.frame as StateFrame);
		},
		digest: () => sha256(normalise(state)),
	};
}
