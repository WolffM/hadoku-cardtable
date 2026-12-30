/*
 * @hadoku/draft — the pure cube-draft engine.
 *
 * Transport-free by construction: nothing here opens a socket, knows about a
 * room, or imports `@wolffm/rooms-server`. It consumes `@wolffm/rooms-protocol`
 * for seating, which is dependency-free data, and produces the `@hadoku/shared`
 * envelope. Wiring it to a transport is a later wave's work and should be
 * wiring, not a rewrite.
 *
 * The guarantee to hold on to: the same seed produces the same draft. Tests
 * lean on it, a bug report can carry it, and a restore can rebuild from it.
 */

export {
  hashSeed,
  mulberry32,
  rngFromSeed,
  shuffle,
  derive,
  type Rng,
} from './rng.ts';

export {
  createDraft,
  pick,
  waitingOn,
  packOf,
  queueDepth,
  pickNumberOf,
  picksPerRound,
  roundSize,
  seatDone,
  stepOf,
  podPickNumber,
  usesOf,
  asksOf,
  answer,
  answerDefaults,
  useNow,
  isBlind,
  decisionSize,
  decisionKey,
  withDraftDefaults,
  receiverOf,
  fromLockstep,
  botSeatAcross,
  directionFor,
  isBotSeat,
  botRng,
  type DraftConfig,
  type DraftState,
  type DraftPickEntry,
  type DraftStatus,
  type DraftEvent,
  type PickResult,
  type PickRejection,
  type PickOptions,
  type PackMeta,
  type SeatStep,
  type BotSeat,
  type HumanSeat,
  type LockstepState,
} from './engine.ts';

export { actionsOf, draftActionCards, type CardActions, type DraftAsk } from './actions/index.ts';

export { deal, dealSpares, planPool, poolShortfall, type DealRound, type Spares, type RealisticPacks, type SourceCards } from './deal.ts';

export { formatFor, formatRoundsOf, type FormatRound } from './format.ts';

export {
  runBots,
  botTurn,
  botsOwe,
  choosePick,
  chooseBurn,
  chooseAct,
  scoreCard,
  committedColours,
} from './bot.ts';

export { cardQuality } from './ranking.ts';

export { buildLimitedDeck, LIMITED_DECK_SIZE, type LimitedBuild } from './deckbuild.ts';

export { pickSeconds, pickTimeMs, timeoutPick } from './pick-timer.ts';

export { viewFor, spectatorView, watcherView, viewsForAllSeats } from './view.ts';

export {
  pairRound,
  rankedStandings,
  rankStandings,
  roundsFor,
  roundsOf,
  standings,
  structureOk,
  isPowerOfTwo,
  cutSurvivors,
  type PodPlayer,
  type PodStructure,
  type MatchResult,
  type RankedStandingsRow,
  type StandingsRow,
} from './pairing.ts';
