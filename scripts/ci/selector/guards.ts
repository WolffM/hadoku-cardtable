/**
 * The hot-path table `select-forge-tests.ts` reads: each hot module's guard family, the specs and jvm
 * suites that always run when it changes (the selection's tier 1). `css-ownership.test.ts` derives the
 * shared stylesheets' entry from the import graph and holds this one to it.
 */

export interface Guard {
  name: string;
  /** The hot-path modules, by repo path. */
  paths: RegExp;
  /** Spec basenames. */
  specs: string[];
  /** jvm suite repo paths. */
  jvm: string[];
}

/**
 * The hot paths: modules every match runs through, whose regressions surface far
 * from anything they render. A change to one always runs its guard family — the
 * specs and suites that pin its behaviour — on a push as on a dispatch. A server
 * play module one import below a hot module inherits its family. Names are
 * checked against the tree by the selector's test, so a renamed or merged spec
 * reds `check` until this table follows it.
 */
export const GUARDS: Guard[] = [
  {
    name: 'the engine',
    paths: /^(forge|games\/magic\/server\/src\/play\/bridge\/.*)$/,
    specs: ['play.spec.ts', 'w68-untap.spec.ts', 'modal-arrows.spec.ts', 'w70-valakut.spec.ts', 'tt-cryptic.spec.ts', 'ee-thicket.spec.ts'],
    jvm: ['games/magic/server/src/play/match-frames.jvm.test.ts', 'games/magic/server/src/play/mana-sources.jvm.test.ts'],
  },
  {
    name: 'the server match',
    paths: /^games\/magic\/server\/src\/play\/match\.ts$/,
    specs: ['w68-untap.spec.ts', 'dead-bar.spec.ts', 'waiting.spec.ts', 'lg-gamelog.spec.ts', 'w62-bounce.spec.ts', 'played-card.spec.ts'],
    jvm: ['games/magic/server/src/play/mana-sources.jvm.test.ts', 'games/magic/server/src/play/priority.jvm.test.ts'],
  },
  {
    name: 'auto-pass and auto-pay',
    paths: /^games\/magic\/server\/src\/play\/auto\.ts$/,
    specs: ['w68-untap.spec.ts', 'w52-mana.spec.ts', 'unless-cost.spec.ts', 'w67-reveal.spec.ts', 'land-abilities.spec.ts'],
    jvm: ['games/magic/server/src/play/auto.jvm.test.ts', 'games/magic/server/src/play/auto-pass-land.jvm.test.ts', 'games/magic/server/src/play/mana-sources.jvm.test.ts'],
  },
  {
    name: 'pacing',
    paths: /^games\/magic\/ui\/src\/play\/live\/pace\.ts$/,
    specs: ['w47-pace.spec.ts', 'w71-tap-reveal.spec.ts', 'dead-bar.spec.ts', 'lg-gamelog.spec.ts', 'w67-shaman.spec.ts'],
    jvm: [],
  },
  {
    name: 'the client match state',
    paths: /^games\/magic\/ui\/src\/play\/live\/match\.ts$/,
    specs: ['dead-bar.spec.ts', 'w60-waiting.spec.ts', 'w55-withheld.spec.ts', 'w32.spec.ts', 'w54-blockers.spec.ts'],
    jvm: [],
  },
  {
    name: 'placement and gestures',
    paths: /^games\/magic\/ui\/src\/play\/live\/((presence|presence-anchor|placed|stack-registry|stack-relays|presses)\.ts|gestures\/.*)$/,
    specs: ['presence.spec.ts', 'played-card.spec.ts', 'w62-parked.spec.ts', 'w67-shaman.spec.ts', 'w70-tapped-drag.spec.ts', 'w71-tap-reveal.spec.ts'],
    jvm: [],
  },
  {
    // Magic's wrapper and the platform's route it calls: what a replay lists, serves and rebuilds.
    name: 'the replays route',
    paths: /^(games\/magic\/server\/src\/http\/replays|packages\/game-server\/src\/play\/recording\/replays)\.ts$/,
    specs: ['w81-replay.spec.ts', 'replay-cursor.spec.ts', 'replay-art.spec.ts', 'fp-replay.spec.ts'],
    jvm: [],
  },
  {
    // Every sheet is global, so a rule in a sheet more than one component tree reads can move the board
    // whatever classes it names (a pod's `.seat` rule can collapse every match board). `css-ownership.test.ts`
    // derives this list from the import graph and fails until it matches.
    name: 'the shared stylesheets',
    // `chrome.css`/`trim.css` live in `packages/ui-shell/src/chrome/`, a root of their own, not under
    // `games/magic/ui/src/chrome/`.
    // `pod/PodSeats.css` is not one: `packages/game-ui/src/seats/{SeatChip,SpectatorRow}.tsx` draw its
    // block too, but that tree imports no CSS of its own — `screens/pod/PodSeats.tsx` imports the
    // generic tree directly, so the two sides are connected (rule B) and the sheet has one importer.
    // `packages/game-ui/src/components/Button.css`: the small bordered action's one
    // look (`.ct-action`/`.ct-action--danger`), imported directly by every screen that draws it —
    // Reset/Close, a deck's rename/delete, an inventory action, a pod seat's own action, a table's
    // scorekeeping buttons — because those trees do not otherwise import each other (`ct-action` is
    // in `css-ownership.test.ts`'s `SHARED`, like `button`).
    // `play/live/placed.css`: read by the board's tree (`placed.ts`, the stack) and the seat's
    // (`AbilityChip.tsx`, the emblem chips `seat.tsx` draws).
    // `packages/game-ui/src/front/front-card.css`: the front card, read by `PatchNotesCard.tsx` and
    // `Gallery.tsx`, two trees, so a game mounting either one gets the card painted.
    paths: /^(games\/magic\/ui\/src\/(styles|screens\/(screens|LibraryScreen|SoundBuilder)|components\/(spectate|card-back)|rooms\/CloseRoom|play\/live\/placed)|packages\/(ui-shell\/src\/chrome\/(chrome|trim)|game-ui\/src\/(components\/Button|front\/front-card)))\.css$/,
    specs: ['table-fit.spec.ts'],
    jvm: [],
  },
];
