/**
 * The match server. `attachPlay` is the one call `src/index.ts` makes; see
 * `README.md` for the edit, the HTTP and socket contract, and how to run a
 * real match locally.
 */

export { attachPlay, type PlayDeps, type PlayHandle, type PlayLog } from './socket.js';
export { MAX_CONCURRENT_MATCHES, jvmHostFactory, type JvmHostFactory, type JvmPoolOptions } from '@hadoku/game-server/play/host';
export type { MatchHostFactory } from '@hadoku/game-server/play/match-host';
export { jvmHostConfig, liveJvmCount } from '@hadoku/game-server/play/local-jvm';
export { coldStartsFrom } from '@hadoku/game-server/play/start-queue';
export { roomFormatNames } from './names.js';
export { roomDeckCosts } from './deck-colors.js';
export { createFeatured, featuredCandidates } from './featured.js';
export { spellCopierLookup } from './spell-copiers.js';
