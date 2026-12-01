# big-ui-live: refactor findings

Scope: the six files over 1,000 lines in `games/magic/ui/src/play/live/`, read in the scan checkout
(`.claude/worktrees/refactor-scan-2`, origin/main e0b1c4dae). All paths below are relative to
`games/magic/ui/src/play/` unless they start with `packages/`. Everything was read-only: grep, git grep,
wc and reading files. No tool runs (jscpd, knip, tsc) were used, so every "dup" was confirmed by reading
both copies.

I checked M3 (aceb14951, `~/.cache/cardtable-manager/m3-motion-closing.md`) first. It already deleted
BEAT_KEYFRAMES, isBeat, defaultStage and frame-phases.ts, added `timerSet`/`nextFrame`, and decided
against seq/par/stagger. Nothing below proposes any of those again. BL-4 and BL-8 add kit helpers in the
same spirit; neither is in M3's list.

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| BL-1 | truth | live/match.ts:1307-1421 (`newMatch`), 4392-4410 (`dropForgeInput`), 4360-4385 (`dropOpenInput`), 4426-4453 (`discardLocal`), 3696-3716 (`adoptSnapshot`) | Each `LiveMatch` input field's starting value is written twice: once in `newMatch` and again in the drop function that resets it. The game-record reset (`says`, `rolls`, `flips`, `over`, `finished`, `ended`, `losers`, `lost`, `endedBy`, `unspend`, `hits`, `faceHits`) is also written twice, in `adoptSnapshot` 3699-3716 and `discardLocal` 4434-4452. A field added to `newMatch` but missed in a drop survives a resync. That is the bug class MU-4 found. | MU-4's own disagreement is fixed (`dropForgeInput` split). What is new: the 17 `dropForgeInput` fields, the 23 `dropOpenInput` fields and the 12 record fields each repeat a literal from `newMatch` 1317-1406, and the record block is in two places. | Add three factories, `forgeInputDefaults()`, `openInputDefaults()` and `recordDefaults()`. `newMatch` spreads them, and each drop becomes `Object.assign(match, …())`. The shared record reset is one call in `adoptSnapshot` and `discardLocal`. | about −40 | med (resync and end paths; the match.test reconnect cases cover it) | verified |
| BL-2 | dup | live/match.ts:2833,3199,3278,3293,3358,3443; live/numbers.ts:1119,1154,1172-1187,1329; live/placed.ts:1200; live/gestures/install.ts:414-418,479; live/gestures/cast.ts:303; live/tempo.ts:74; Board.tsx:5232,5410,5467; live/mistakes.ts:56 | "Which battlefield holds card id X" is hand-written about 18 times as `view.players.some(p => p.battlefield.some(c => c.id === X))` or its `find` form. Four of the sites also check `isViewer`. | read every site; adapter.ts has `seatOfCard` (:915, any zone) but no battlefield-only lookup | Add `battlefieldEntry(view, id): { player, card } \| undefined` and `onOwnBattlefield(view, id)` to adapter.ts, and use them at every site. numbers.ts's `controllerOf`/`cardOn` closures (16 lines) go away. | about −15 | low | verified |
| BL-3 | dup/truth | live/match.ts:4340 (`SHOWS_INPUT`), 4342-4350 (`INPUT_FRAMES`), 4338 (orphaned doc); live/pace.ts:377-385 (`INPUT_NOTIFY_METHODS`), 48-50 and 376 (stale rationale) | `SHOWS_INPUT` is the same four methods as forge-wire's `WINDOW_FRAMES` (truths.ts:9), which match.ts already imports (:254, used :1672). That makes it a third copy, which MS-20/w137-c missed. pace.ts copies `INPUT_FRAMES` (7 methods) word for word. Its comment says it does so because match.ts "is not exported, and this file does not touch match.ts", but pace.ts:207 imports from match.ts, and the wire truths now live in forge-wire. The doc at match.ts:4338 belongs to `INPUT_FRAMES`. | read both pairs | Use `WINDOW_FRAMES` at match.ts:4138. Export `INPUT_FRAMES` from forge-wire truths.ts and import it in match.ts and pace.ts. Fix the comments. | about −13 | low | verified |
| BL-4 | generic | live/numbers.ts:741-747, 764-781, 789-801; live/placed.ts:1566-1585, 1709-1722; live/pt-impact.ts:110-124; live/match.ts:4311-4337 | "Restart a CSS mark" is hand-coded at 6 sites. Each one removes the attribute, forces a reflow with `void el.offsetWidth`, sets the attribute again, and clears it after a timeout guarded by a generation or seq kept in a WeakMap (or a counter). match.ts `refuse`/`setMistake` use the same seq-guarded clear. | read all six | Add `restartMark(el, attr, value, ms, onEnd?)` to `@hadoku/ui-shell/motion`, next to `timerSet`. Any game's UI can use it. | about −18 | low | verified |
| BL-5 | dup | live/presence.ts:875-882 (`faceCopy`), 969-973 (inline copy in `drawArranging`); live/gestures/cast.ts:250-255 (`parkedGhost`); canonical: live/departures.ts:434-442 (`copyOfCard`) | A card face is cloned and its identifying attributes stripped by hand three times. `copyOfCard` already strips a superset of those attributes (`id`, data-board-card, data-card-id, data-testid, data-arrange-card, data-selectable, tabindex). | read all four | Call `copyOfCard` at all three sites. The clones then also lose `data-selectable`/`data-board-card`, which is safer, because a copy can never be clicked or hit-tested as the card. | about −15 | low (check one e2e that selects a ghost by attribute) | likely |
| BL-6 | dup | live/match.ts:3734-3735 (`heldFold`), 3850-3861 (`redraw`); fold.ts:44-108 | After PF-19 landed, the 13 fold side tables (`stackTargetSpells` … `conditionMet`) are spread flat onto `LiveMatch` and listed by name again in `heldFold`, again in `redraw`'s `toBoardView` options, and a fourth time in `emptyFold`. The adapter spells one of them differently: `printedPTs` against `printedPT`. | nothing outside match.ts reads `match.<sideTable>`: git grep finds 0 outside, 1 inside, for each of the 13 | In fold.ts add `sideTables(fold)` (or a `SIDE_TABLE_KEYS` tuple) and rename AdaptOptions `printedPTs` to `printedPT`. `heldFold` becomes `{ ...sideTables(match), state: new Map(match.state), seq, skippedDeltas: 0 }` and `redraw` spreads the same helper. A 14th table is then added in one place. | about −22 | low | verified |
| BL-7 | dup | live/presence.ts:607-616 (pointer `sendSoon`), 1542-1568 (`placedDue`), 1579-1596 (`offeredDue`); timer clear repeated at 568-571, 600-603, 640-643, 1642-1643 | Three leading-edge throttles in one file. Each sends at most once per `PRESENCE_SEND_MS` and coalesces the latest value, with its own timer variable and its own clear-and-null block. | read all three | One `throttle(ms, send)` returning `{ push, flush, cancel }`. It goes in game-ui so watchparty and a second game's presence can use it (the operator wants room logic shared). | about −15 | low | verified |
| BL-8 | dup/generic | live/gestures/install.ts:587-604 (`previewAt`), 620-641 (`scheduleHandIndicator`), 861-868 (`paintSoon`); lift cleanup 1093-1096, 1445-1449, 2076-2079, 2214-2223 | Three hand-written "latest value, once per frame" schedulers on raw `requestAnimationFrame`, all counted by M3's rAF ratchet (19). The four-step lift cleanup (`handPressIndex = null; scheduleHandIndicator(null); clearDropCues(canvas); previewAt(null)`) is repeated 4 times. | read | Add `perFrame(fn)` to the motion kit (built on `nextFrame`) and a local `dropLift()`. The ratchet falls by 3. | about −12 | low | verified |
| BL-9 | dup | live/gestures/install.ts:1161-1183 (`resolveLift`, caster); live/presence.ts:1450-1478 (`onPlacement`, receiver) | The stand-in's glide into its stack gap is built twice. On the next frame both call `expectedGapBox(canvas, side)`, move `at` to the gap centre, write left/top, call `holdSpell` and then `afterGlide(…, GLIDE_MS)`. The receiver also retries for up to `GAP_FRAMES`. The operator wants both screens to look the same, and two copies drift. | read both | One `glideIntoGap(el, cardId, side, done)` in placed.ts (which owns the gaps), with the retry for both sides. | about −15 | med (both screens' cast motion; prove with the placement e2e on a claw) | likely |
| BL-10 | truth | live/numbers.ts:1588,1597 (`notify` sets `prevView = view` then calls `apply`); reads at 1154-1155, 1163, 1173, 1180, 1399, 1407, 1530-1532, 1543 | Inside `apply()`, `prevView` is already the NEW view. Every read of `prevView.seq` and `prevView.deathCauses` in `apply` reads the current view under a name that says the opposite. | read `notify` and every read | Pass `view` into `apply` and read that, and keep `prevView` for the diff only. | 0 | none; lowers misreading risk on a 465-line function | verified |
| BL-11 | dup | live/numbers.ts:1025-1027, 1035-1037, 1055-1057, 1080-1082 (`arrive` mark triple); 1437, 1444, 1466 ("departure copy else row card"); 794 and 942-943 (leaving-gap → piece); dispose's three `overlay()?.querySelectorAll` | Small repeats inside `installNumbers`. | read | Use local helpers: `markArriving(el)`, `pieceOf(id)` and `gapPiece(id)`. | about −10 | low | verified |
| BL-12 | dup | live/presence.ts:804-807 (`drawnCentre`), 673-678 (`liftedCentre`); live/handover-report.ts:47-51 (`drawnCentreOf`, already imported at presence.ts:88) | Same function twice in the same import graph. | read both | Use `drawnCentreOf` at :1175, :1243 and :1442, and build `liftedCentre` on it. | about −5 | none | verified |
| BL-13 | dup | live/gestures/install.ts:1398-1403, 1509-1512 | The parked ghost's re-attach (set `CAST_LIFT_ATTR='parked'`, left and top, append to `.board`) is written twice. | read | `attachParked(ghost, at)` | −4 | none | verified |
| BL-14 | dead | live/gestures/install.ts:2391 (`export type { Rect }`); orphaned docs at install.ts:382-387, 659-669, 1006-1024 and match.ts:4338; double blanks install.ts:681-682, numbers.ts:398-399 | `Rect` is re-exported to nobody: gestures/index.ts re-exports only `installGestures` and the types in types.ts, and git grep finds no other importer of `gestures/install` (src, e2e, scripts). The first three docs sit above the wrong declaration: ParkEnd's doc is above `CancelInput`, a stale "[data-placed-spell][data-mine]" doc is above `placedDrag`'s real one, and claim's 19-line doc is above `swallowClick`'s. | git grep | Delete the export, move each doc to its declaration and drop the stale one. | about −14 | none | verified |
| BL-15 | split | live/numbers.ts:220-478 (pure diff: `diffViews`, `planRams`, `ramEnd`, `battlefieldDamage`), 488-541 (`stackLayout`, `lifeChunks`, `lifeColour`, `formatDelta`); `apply()` 1102-1566 | numbers.ts mixes a pure, unit-tested diff with a 1,045-line DOM installer whose `apply()` is a single 465-line function. tempo.ts imports `ViewDiff` from it. | map | Move lines 220-541 into `view-diff.ts` (about 320 lines, pure, tests move with it). Split `apply()` into per-change functions (`applyLife`, `applyPT`, `applyArrivals`, `applyRams`, `applyDeaths`) over one context object. numbers.ts ends near 1,320 lines. | about 0 (+10 for imports) | low | verified |
| BL-16 | split | live/placed.ts:601-922 (pure stack geometry), 194-600 (module registry and shared-hands model) | placed.ts is three things: a pure geometry section (it says it is unit-tested directly), a module-level registry plus the hands drag model (`Hand`, `legMs`, `handAt`, `handsPoint`, `handMoving`, `drawnPoint`; nothing Magic in it), and the `installPlaced` renderer (1083-2080). | map | Move lines 601-922 into `stack-layout.ts` (about 320 lines) and lines 194-600 into `stack-registry.ts` (about 400). The hands model inside the registry is generic (eased shared pointers, any game's shared drag) and could go to `packages/game-ui`; see the decision below. placed.ts ends near 1,340 lines. | about 0 | low | verified |
| BL-17 | split | live/presence.ts:200-463 (pure anchor geometry), 1531-1602 (stack relays) | Pure geometry (`spotOf`, `slotsOf`, `anchorOf`, `placeAnchor`, `placeSpot`, `placePoint`, `tailOf`, `arrangingOf`, `handsOf`) sits inside the 1,170-line installer file. The two stack relays are a separate job. | map | Move lines 200-463 into `presence-anchor.ts` (about 265 lines; `spotOf` is already imported by install.ts) and the relays into `presence-relays.ts` (about 75 lines, which is where BL-7's throttle lands). | about 0 | low | verified |
| BL-18 | split | live/gestures/install.ts:405-480 (park helpers), 1258-1542 (park lifecycle), 643-656 and 1549-1607 (tap sweep), 1609-1940 (`onPointerDown`, 330 lines) | `installGestures` is one closure of 1,866 lines (517-2383). The park lifecycle (`endGlide`, `endPark`, `onParkUnanswered`, `syncStackStandIn`, `showOnStack`, `syncParkedGhost`, `releaseParked`, `cancelLive`, `settleParkedIfResolved`) and the tap sweep each have clear seams. | map | Move the park lifecycle into `park.ts` (about 350 lines, a `createPark(ctx)` factory over the closure's shared refs) and the tap sweep into `tap-sweep.ts` (about 80). install.ts ends near 1,950. | about +15 (context plumbing) | med (closure state threading) | likely |
| BL-19 | split | live/match.ts:404-447 (socket transport and `received` WeakMap), 449-1189 (types: `LiveMatch` is 600 lines), 1197-1242 and 1605-1626 and 3616-3676 (reports and stale-build), 2614-3485 (combat and payment queries), 4455-4557 (replay) | match.ts (4,557 lines, 44 source and 27 test importers) is a store, a transport, a reporter, a combat rules reader and a replay driver. | map | Move `socketIoMatchTransport` into the existing transport.ts (about +50 there). Move the types into `match-types.ts` (about 740 lines), re-exported from match.ts so the 71 importers don't change. Move the reporting (`watchHidden`, `connectionFacts`, `reportAskTiming`, `reportRejoin`, `invalidFacts`, the reload pair) into `match-reports.ts` (about 150 lines). Combat and replay need `send`, `notify`, `redraw`, `foldFrames` and `deliverFrame` exported internally first, so do them last or not at all. match.ts ends near 3,600 after the first three moves. | about +10 | low for the first three, med for combat | verified |
| BL-20 | split | live/pace.ts:211-551 (classify), 1-198 (header comment) | `classify`, `ownAct`, `packetObjects`, `inTheAir` and `changedProperties` are pure and tested directly. The wrapper is 640-1016. | map | `pace-classify.ts` (about 340 lines). This is marginal: 198 of the file's lines are prose, so its code is about 820 lines. | about 0 | low | verified |
| BL-21 | perf | live/placed.ts:495-559 (`gripStackItem`), 297-300 (`register`), 2057 (the repaint hook calls `render()` synchronously); called per pointermove from install.ts:2009 | Each pointermove of a stack drag renders the whole stack synchronously, with no frame coalescing. On the first grab, `register` repaints and then line 558 repaints again, so that move renders twice. `drawArrows` runs one `querySelector` per arrow per render (:1769). | read | Make the hook `nextFrame`-coalesced, using the `frameDue` pattern already at 2048-2052, and look the arrows' targets up once per render. MU-12 covers the Board geometry per move; this is the stack renderer, which is separate. | about −2 | low (a drag's point must still be drawn the same frame) | likely |
| BL-22 | perf | live/numbers.ts:1163 (`creatures` set built every view), `noteStack` `querySelectorAll('[data-placed-spell]…')` every view and again from Board; live/pace.ts:425 and 505 (`packetObjects` walked twice per frame) | Per-view work that could be skipped. | read | Build `creatures` only when the diff has hits. Pass `packetObjects` once from `ownAct` into `classify`. Small; do it alongside BL-15 and BL-20. | about 0 | none | likely |

## BL-1: the starting values and the resets are one list written five times

MU-4's dangerous half is fixed. `adoptSnapshot` now calls `dropForgeInput`, and its comment explains which
fields it keeps on purpose. The shape that produced MU-4 is still there:

- `newMatch` (110 lines) is the only place that says what an empty board looks like.
- `dropForgeInput`, `dropOpenInput` and `discardLocal` each say part of it again, field by field, as
  literals.
- `adoptSnapshot` 3699-3716 and `discardLocal` 4434-4452 share a 12-assignment game-record block
  word for word.

A factory per group (`forgeInputDefaults`, `openInputDefaults`, `recordDefaults`, plus the fold, already
`emptyFold`) makes the empty board one definition and each reset an `Object.assign`. It is the same move a
second game's store would make, so it also sets the pattern.

## BL-6: fold side tables

After PF-19, `heldFold` and `redraw` both list 13 names. A 14th side table now has to be added in five
places: the `FoldResult` type, `emptyFold`, `applyPacket`, `heldFold` and `redraw`. Only `applyPacket`
needs per-table logic. The adapter's `printedPTs` against the fold's `printedPT` is the one rename that
lets `redraw` spread the tables.

## Operator decisions

1. **Where the shared-hands drag model goes (BL-16)**, meaning `Hand`, `legMs`, `handAt`, `handsPoint` and
   `drawnPoint`. It is Magic-free easing of several players' pointers on one object. Moving it to
   `packages/game-ui` (MIT) makes it available to bomberman and watchparty. Keeping it under games/magic
   keeps it GPL. Its comments cite Magic e2e runs, and those comments move with it.
2. **Kit additions (BL-4 `restartMark`, BL-8 `perFrame`, BL-7 `throttle`)** grow the platform packages.
   M3 rejected seq/par/stagger as API growth. These three replace hand-written code at 6, 3 and 3 sites,
   so they should clear the same bar, but it is the operator's kit.

## Checked and NOT a finding

- **Exports with no outside source importer** (match.ts: `AttackAssignment`, `CastForbidden`,
  `KeywordGrant`, `SocketIoMatchOptions`, `AttackIntent`, `MulliganSoFar`, `ReplayFold`, `RevealAsk`,
  `LiveMatchOptions`, `ROLLS_KEPT`, `HeldChange`; placed.ts: `PlacedHandle`, `PlacedHost`,
  `STACK_JITTER`, `CHIP_ART_WAIT_MS`; presence.ts: `PresenceHandle`; pace.ts: `Actor`, `ActMemory`,
  `PaceOptions`, `BoardHoldCapped`, `PacedMatchTransport`, `PaceMemory`, `CHAIN_INPUT_SETTLES_MS`,
  `InputHeld`). Every one is used in its own file or is part of an exported signature. Dropping the
  `export` keyword saves no lines. The test-only exports (`defenderChoices`, `MARK_WAIT_MS`,
  `NO_SNAPSHOT_REPORT_MS`, `REFUSED_MS`, `attackersLeft`, `MAX_RESYNCS_WITHOUT_PROGRESS`, `placeAnchor`,
  `placeSpot`, `CLEARED_GRACE_MS`, `PARKED_RESTATE_MS`, `lifeChunks`, `planRams`, `ramEnd`, `stackLayout`,
  `formatDelta`, `lifeColour`, `classify`, `actMemory`, `PACE_DELAYS_MS`, `PARK_UNANSWERED_MS`) are test
  seams, as the first sweep's "not a finding" list already says.
- **presence.ts `transport.on` listeners are never removed.** `MatchTransport` has no `off`
  (match.ts:319-325), but every handler is guarded by `live` and the transport belongs to one match. The
  remount happens only when `[match, spectator]` changes (LiveBoard.tsx:3046-3080).
  arrangement-sync.ts:109 uses the same pattern.
- **Three seeded RNGs** (placed.ts:687 xorshift, projectile.ts:79 FNV+fmix, ui-shell sound/queue.ts
  mulberry32). They differ on purpose: unifying them would visibly reshuffle chip layouts and sound picks.
- **inspect/index.ts:497 `enlarged` clone.** It keeps `data-faces` for a different job, so it is not
  BL-5's copy.
- **presence.ts `spotOf` inline bounds check** against the `inside` helper (:245 against :264). Trivial.
- **pace.ts:855 uses `Date.now()` instead of the injected `now()`** for `lastBeatMs`. It is inconsistent
  with the clock seam, but no test depends on it and no line is saved.
- **match.ts `refuseInput`/`otherMatch` (MU-15) and the presence `messageAt` (MU-28).** Both have landed;
  covered.
- **MS-20 (`WINDOW_FRAMES`, `CHECKED_ACTS` in forge-wire).** Landed by w137-c. BL-3 is only the third
  copy and the pace.ts copy it missed.
- **PF-19 (refold from nothing).** Landed (`heldFold` + `applyPacket`). BL-6 is the name-listing it left.
- **PF-20 (redraw on non-state frames)** and **MU-12 (Board geometry per pointermove).** Covered.
  BL-21 is the stack renderer, which neither touches.
- **ST-10 and ST-17 (mistake timing, `DEFAULT_ACK_TIMEOUT_MS`).** Landed by w139-d; covered.
- **match.ts `boardInteraction`'s long doc (2086-2126).** It is the rule's own explanation. It is not
  dead and should stay.
