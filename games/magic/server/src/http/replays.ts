/**
 * `/api/replays` for Magic: game-server's replays route (`@hadoku/game-server/play/recording/replays`),
 * which lists, pages, caches, withholds and serves every recording, with what is Magic's own.
 *
 * - A replay's body carries the `v:2` header the client reads (`replay/transport.ts`), whatever version
 *   the file is: the seats as `players` and `ai`, and Magic's `game` (its decks and art) as `decks`
 *   and `art` ({@link servedHeader}).
 * - A list row names two players, each as their holder is named now, and their decks' colours
 *   (`ReplaySummary` in `@hadoku/shared`).
 * - A body asked for as `?v=REPLAY_BODY_VERSION` is kept by the browser for good: bump it in
 *   `@hadoku/shared` whenever what this serves for a recording would differ (v2 laid art on faces
 *   recorded without it).
 */

import type { Router } from 'express';
import { attachReplays as attachGameReplays, type ReplaysDeps } from '@hadoku/game-server/play/recording/replays';
import type { RecordedHeader } from '@hadoku/game-server/play/recording/writer';
import { REPLAY_BODY_VERSION } from '@hadoku/shared';

export { WAIT_GAP_MS, type RebuildResult, type ReplaysDeps } from '@hadoku/game-server/play/recording/replays';

/** Magic's own part of a recording's header: each seat's deck colours, and the art a replay warms. */
type MagicGame = { decks: unknown[]; art?: string[] };

type ServedHeader = { t: 'header'; v: 2; matchId: string; roomId: string | null; players: string[]; ai: boolean[]; decks: unknown[]; art?: string[]; startedAt: string };

function servedHeader(header: RecordedHeader): ServedHeader {
	const game = header.game as MagicGame;
	const { matchId, roomId, startedAt } = header;
	return { t: 'header', v: 2, matchId, roomId, players: header.seats.map((s) => s.name), ai: header.seats.map((s) => s.ai), decks: game.decks, art: game.art, startedAt };
}

/**
 * A list row's `players` and `decks`. A row only an action log names has no decks (its spec holds the
 * raw `.dck` text, which the route never reads out), and two blank players where the log could not
 * tell its seats.
 */
function listedRow(header: RecordedHeader): { players: string[]; decks: unknown[] } {
	const players = header.seats.length === 0 ? ['', ''] : header.seats.map((s) => s.name);
	return { players, decks: header.game === null ? [null, null] : (header.game as MagicGame).decks };
}

export function attachReplays(api: Router, deps: ReplaysDeps): void {
	attachGameReplays(api, { ...deps, served: servedHeader, row: listedRow, bodyVersion: REPLAY_BODY_VERSION });
}
