# Workstreams — hadoku-cardtable

**The tracker owns this file.** Managers and sub-agents report; the tracker records. Every row carries
the evidence it was checked against.

**Reset 2026-12-09.** Everything this file held from 2026-09-14 to 2026-12-09 (every wave row, queue row,
verification ledger and play-test section) is in `docs/planning/archive/workstreams-2026-09-14-to-2026-12-09.md`,
unchanged. The open items it held were re-checked against main 86b05fbab on 2026-12-09, with the playtest
ledger, the Draft Major #1 list, prod's logs and telemetry: most were already fixed. What is still open is below.

## How an item gets here (operator, 2026-12-09)

Every finding is one class, with evidence. **Only P and R make a wave.**

| class | what | where it goes |
| --- | --- | --- |
| **P** | a player hit it (report, telemetry, prod log) | the queue |
| **R** | main or prod red because of it (recurred, or blocked a land) | the queue |
| **D** | only the operator can decide it | the operator's list |
| **W** | seen once, never in prod | the watch list: promoted at 3× in 14 days or once in prod; deleted 2027-01-08 if not |
| **H** | hygiene: a stale comment, a slow test, a leftover | rides along with a lane already in that file; deleted 2027-01-08 if not |
| record | a run result, a release, an outage | the closing note or the archive, not here |

When the queue is empty, no wave runs. A refactor sweep runs only when the operator asks, with a wave
budget fixed up front.

## Now

- **The next tournament:** date not set here yet. Prep: the next `/cutrelease` (prod is 128 commits and 12
  pending notes behind main, and the Forge pin moves to 524828d56), then one full Forge run and a fire
  drill on the release sha.
- **Waves:** w185 closed 12-09 (notes 7784d2ece; PPE 1ebdc8926). Players got: a finished pod's tab leaves a room that is gone; a restarted match keeps its earlier game's replay; a card turns when it taps and untaps; the draft no longer re-reads a finished pod in a loop. Settled by it: X-L10, X-L11, L-W13 done; B-Q61 → W; B-M4, X-L2–X-L4 → records. No wave is queued: the queue holds one repro (R-PAL) and one measurement waiting on the next event (X-L12). **R-PAL closed 12-09** as a single session (be8373788, spec f092f0f42): not the checkbox, a layout bug: a long card's effect line had no bound, so the Choose sheet's answers were clipped to 0 px (`prompts.css:92-99`); the effect line now keeps 4 lines for every ask, and the driver presses the row; RED 48435622131, GREEN 48436028749, mutation red 48436888034, 18 choice-heavy specs 50/50 on the new driver. **R-FLY closed 12-10** as a single session (b529f3108): the post-w185 run's `fly-jump.spec.ts:254` red (both browsers, both attempts) was w185 C's untap turning the face while the tap turned the art (`card-badges.css:1240`); only the art turns now; 48453796420 23/23, the fix reverted reds 4/4. Prod never had the jump.
- **Awaiting the operator's ✅:** 1020 landed rows of `docs/planning/playtest-ledger.md` and the Draft
  Major #1 list. They are on main; the ✅ is the operator's.

## Tournament runbook (fleet-manager, 12-09; what held on 11-29: zero claw heartbeat losses 11-29 11:30Z → 11-30 08:00Z)

- Before the event: `fleet drain claw-8 --kind lease --reason …` (and claw-9, claw-10) planned over the event plus a margin. One
  hold keeps CI (cardtable's own forge-e2e included) off the claws hosting matches, and the reboot cycle never picks a claw with
  a planned drain. Kind **lease**, never maintenance (about 15 gates treat a maintenance node as expected-down).
- During it: no bare `fleet drain <node> --undo` (it cancels planned drains); no CI-heavy cardtable push (its jobs queue for the
  held claws and pile onto claw-4/5/6). No wave runs.
- The tunnel: hadoku-fleet-manager#260 gives cloudflared its own cgroup with a memory floor (the 11-29 outage was the shared
  pm2-hadoku cgroup under MemoryHigh); confirm it landed before the event.

## Queue: P and R

| id | what | from | status | size | jar |
| --- | --- | --- | --- | --- | --- |
| X-L12 | the frame rate on weak machines (a Firefox 56 Hz session held 175 of 175 slow minutes on 12-03; L-AF638 folded in) | telemetry | w185 D: a page with no turns now reports every 5 min (b7947d71a), so the next event's numbers are per window; no single cause; the featured-card fix is parked on `verify/w185-d-fix` | M | no |

## Elsewhere: another repo owns it

| id | what | owner |
| --- | --- | --- |
| L-AE11 | a renamed member keeps the old name in chat and the roster (reproduced, RED pin on `verify/w185-b-names`) | hadoku-watchparty#215 (rooms-server `memberOf`) |
| L-M31 | room chat unstyled on Firefox < 146 (`@scope`) | hadoku-watchparty#214 |
| X-L5 | claws lose the heartbeat: claw-9's own CI starves its agent (diagnosed 12-09) | fleet-manager (its operator); the tournament runbook below covers an event |
| TUN | the tunnel shares the apps' memory group; `main/memory.min=max` makes prod's cache unreclaimable | fleet-manager#260, fixed in 0.34.594; the operator's one sudo install, hadoku_site#822 |

## The operator's decisions (D)

| id | what | from |
| --- | --- | --- |
| B-Q13 | plain-room reset leaves both players on a table page with no door | old board |
| B-Q17 | End Turn swell: keep style pass or take the compositor glow | old board |
| B-Q30 | player saw no AI opponent before choosing a deck (as designed) | old board |
| B-Q42 | phone focus scrim dims offered cards | old board |
| B-M1 | guest-to-account merges | old board |
| B-M2 | guest accounts fragile before events | old board |
| B-W1 | operator ✅ outstanding on landed player fixes | old board |
| B-W2 | NU-9/GU-2 bundle ruling | old board |
| B-W3 | LS-15 design row | old board |
| B-W4 | NS-3b | old board |
| B-W21 | home gateway reservation table | old board |
| B-W27 | upstream Forge reports | old board |
| B-HP1 | managed Postgres host chores | old board |
| B-HP6 | retire D1 game tables | old board |
| B-X7 | AI opponent for a tournament bye | old board |
| B-X13 | bomberman prod check | old board |
| L-M45 | Merge a finalist's guest account into their named account | ledger |
| L-M46 | Merge a second player's guest account into their named account | ledger |
| L-M47 | Two optional guest→named account merges | ledger |
| L-M48 | Guest accounts are fragile (top places played on cookie-only guests) | ledger |
| L-AF148 | attack impact needs more sound | ledger |
| L-AF314 | six OM1 cards never reach a pool | ledger |

## Jar queue (W until a player hits one; the next pin move takes them together)

| id | what | size | expires |
| --- | --- | --- | --- |
| B-J1 | AI payments lead with a {5},{T} ability | M | 2027-01-08 |
| B-J2 | Auto pay declines AI-declined sources | M | 2027-01-08 |
| B-J3 | snapshot rollback restores life through setLife | S | 2027-01-08 |
| B-J4 | Food Chain under Auto pay | S | 2027-01-08 |
| B-J5 | X spells' max X priced by the AI payer | S | 2027-01-08 |
| B-J6 | scenario start: earlier seat's replacement changes a later seat's board | M | 2027-01-08 |

## Watch (W): promoted at 3× in 14 days or once in prod

| id | what | from | expires |
| --- | --- | --- | --- |
| W-FDRAW | `forced-draw.jvm.test.ts` "in a main phase, between two people": seat 0 told `finishGame` without `endedBy: time-limit` once (48434603355 attempt 1, claw-8), green on the re-run | post-w185 run | 2027-01-08 |
| W-OVERLAY | on untap the overlays inside the face (protection layer, cast-forbidden veil, an attacker's ring, the fly shadow) snap upright while the art turns, as they snap on tap | R-FLY | 2027-01-08 |
| W-DLGLONG | Forge's own message and title in a dialog prompt are still unbounded (`DialogPrompts.tsx:30,63,113`); a very long Forge question could crowd its answers | R-PAL | 2027-01-08 |
| B-Q61 | a drafter's reconnects at Major #1 were after the last pick (watch-and-return navigation), not inside the picks | w185 A | 2027-01-08 |
| W-GC982 | `gestures-combat.test.ts:982` (`data-aiming` still true after the phase delta) red once in a land check, green on retry | w185 D | 2027-01-08 |
| W-PROBE | the frame probe's featured-on Firefox p95 swings between claws (66 vs 17) | w185 D | 2027-01-08 |
| W-STACK | every untapped board face is now its own stacking context (identity transform at rest); a door mark could sit under it, by reading | w185 C | 2027-01-08 |
| L-AF15 | Clue not clickable until lands tapped | ledger (re-classed w185: not reproduced) | 2027-01-08 |
| L-M35 | Browser Back from a spectated match lands on the front page: not reproduced, guard spec only | ledger (re-classed w185: not reproduced) | 2027-01-08 |
| L-M27 | Can't hover cards on the stack: not reproduced; likely the old decision window covering the stack | ledger (re-classed w185: not reproduced) | 2027-01-08 |
| B-Q5 | claw-9 memory pressure / claw-8 hangs under concurrent forge jobs | old board | 2027-01-08 |
| B-Q7 | recording: possible false refusal on a name that is a card word | old board | 2027-01-08 |
| B-Q9 | match.test 'never hands a frame for one seat to the other' 22 vs 20 once | old board | 2027-01-08 |
| B-Q22 | af68-unpayable-offer flaky once | old board | 2027-01-08 |
| B-Q31 | picked tokens may not list with an empty search | old board | 2027-01-08 |
| B-Q58 | unit shard hang at 25 min | old board | 2027-01-08 |
| B-Q59 | claw-2 /tmp tmpfs full | old board | 2027-01-08 |
| B-M3 | server memory growth during an event | old board | 2027-01-08 |
| B-W11 | token-art countered-Fodder path | old board | 2027-01-08 |
| B-W13 | presence cursor settle flake | old board | 2027-01-08 |
| B-W16 | tucked Hideaway hover opens no inspector (unnamed) | old board | 2027-01-08 |
| B-W17 | relay-fixture GC error once | old board | 2027-01-08 |
| B-W18 | two single-sighting e2e flakes | old board | 2027-01-08 |
| B-W23 | monkey JVM heap row | old board | 2027-01-08 |
| B-W24 | late finishGame race | old board | 2027-01-08 |
| B-W28 | several-card confirm UI | old board | 2027-01-08 |
| B-W29 | prod stale-click drops after the fix | old board | 2027-01-08 |
| B-L2 | L8 members-lookup flake | old board | 2027-01-08 |
| B-X1 | embed.test cold-import flake | old board | 2027-01-08 |
| B-X5 | three old motion findings | old board | 2027-01-08 |
| B-X15 | chip-shape art-wait race | old board | 2027-01-08 |
| B-X17 | five old named flakes | old board | 2027-01-08 |
| L-M19 | Forge Tracker off-game-thread follow-up: surface the warning in telemetry (crash already fixed) | ledger | 2027-01-08 |
| L-M49 | Server memory growth during an event: watch next long event | ledger | 2027-01-08 |
| L-M50 | One daily telemetry run failed and a short 502/530 burst unexplained | ledger | 2027-01-08 |
| L-M51 | One drafter's connection churned during a pick | ledger | 2027-01-08 |
| L-AF661 | claw fatal loses the JVM stderr | ledger | 2027-01-08 |
| X-L15 | Unpayable own casts auto-cancelled; watch after the release | prod logs / telemetry | 2027-01-08 |
| X-L16 | A press that changed nothing gets its bar back | prod logs / telemetry | 2027-01-08 |
| X-L18 | Boot booster warm requests unsupported cards in TRK/FRA/CMM | prod logs / telemetry | 2027-01-08 |
| X-L19 | Periodic seal refusals on health paths | prod logs / telemetry | 2027-01-08 |
| X-C2 | Nightly monkey reds, already in w182 | prod logs / telemetry | 2027-01-08 |
| X-C5 | Two specs flaked 3x in 14 days; watch | prod logs / telemetry | 2027-01-08 |

## Hygiene (H): rides along only

| id | what | size | expires |
| --- | --- | --- | --- |
| H-TURNSPEC | a change to what turns on tap must run `fly-jump.spec.ts` in both browsers (w185 C skipped it on a reading) | S | 2027-01-08 |
| H-W136A | `e2e/w136a-choices.spec.ts:53` still force-clicks the hidden `prompt-choice` input (the driver now presses the row) | S | 2027-01-08 |
| H-CLIPTEL | no telemetry marks a prompt sheet whose answers are clipped, so prod exposure to the R-PAL layout bug is unmeasured | S | 2027-01-08 |
| H-POD1 | every room view's `podPhaseOf` reads a whole draft snapshot (~400 KB) to learn "complete" (`table-hooks.ts:90`); the index could answer it | S | 2027-01-08 |
| H-POD2 | `PodScreen` joins and takes a full snapshot on every mount in rounds | S | 2027-01-08 |
| H-ROOMLIST | `RoomList.tsx:153`'s comment says the front summarises only as it closes; it now also does every 5 min | S | 2027-01-08 |
| B-Q1 | PL-39: claw agent stages its run dir twice; needs fleet-manager rollout | M | 2027-01-08 |
| B-Q2 | PL-4 rest: game-server still reads CARDTABLE_* env | M | 2027-01-08 |
| B-Q3 | w140 leftovers, about half gone | S | 2027-01-08 |
| B-Q8 | MP-5 RSS measurement left after MP-10 | S | 2027-01-08 |
| B-Q10 | w142 leftovers tail | S | 2027-01-08 |
| B-Q12 | w143 leftovers: PS-3 rest, PS-8, PC-3 | M | 2027-01-08 |
| B-Q16 | w144 leftovers tail | S | 2027-01-08 |
| B-Q39 | freePort regression test + draftbot pick-then-bind | S | 2027-01-08 |
| B-Q52 | w155 queue: CS-11/CS-12 tail | S | 2027-01-08 |
| B-Q54 | w151 queue tail | S | 2027-01-08 |
| B-W5 | DU-1/DU-34 shared room code | M | 2027-01-08 |
| B-W6 | Vintage format history drift | S | 2027-01-08 |
| B-W7 | w161/w162 measurement and test gaps | S | 2027-01-08 |
| B-W8 | w161 sweep III remnants | M | 2027-01-08 |
| B-W9 | w166 small leftovers | S | 2027-01-08 |
| B-W10 | three e2e lint guards to error | S | 2027-01-08 |
| B-W12 | selector over-selection via board.ts span | S | 2027-01-08 |
| B-W14 | layer fence skips test files | S | 2027-01-08 |
| B-W15 | phantom queued runs from the 12-07 outage | S | 2027-01-08 |
| B-W19 | scenario-picker leftovers | S | 2027-01-08 |
| B-W20 | kernel publish gate to enforce | S | 2027-01-08 |
| B-W25 | live-game random source | S | 2027-01-08 |
| B-W26 | MyDeck.inTournament drop | S | 2027-01-08 |
| B-W30 | production ids in test titles | S | 2027-01-08 |
| B-HP2 | game-stats service cutover | — | 2027-01-08 |
| B-HP3 | declare game-stats-report access | S | 2027-01-08 |
| B-HP4 | wire room-history events | M | 2027-01-08 |
| B-HP5 | prefs-client bump at cutover | S | 2027-01-08 |
| B-L3 | L9 site-wide button unification (operator ask 11-23) | M | 2027-01-08 |
| B-X9 | e2e can start real containers | S | 2027-01-08 |
| B-X11 | w99 leftovers | S | 2027-01-08 |
| B-X14 | main checkout's forge away from pin | S | 2027-01-08 |
| B-X19 | devkit not published | S | 2027-01-08 |
| B-X20 | bm1/s3 carried items | M | 2027-01-08 |
| L-AA17 | doc points at deleted /tmp evidence | S | 2027-01-08 |
| X-L17 | External-game manifest 404 floods the prod log | S | 2027-01-08 |
