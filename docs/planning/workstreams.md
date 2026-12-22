# Workstreams — hadoku-cardtable

**The tracker owns this file.** Managers and sub-agents report; the tracker records. Every row carries
the evidence it was checked against. One exception: `scripts/board/sync.sh` rewrites rows from their
GitHub issues (below).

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

**`key` and `match`** (Queue, Jar queue, Watch, Hygiene). `key` is the row's ci-autofix key,
`<repo>/<workflow-stem-or-job>/<slug>`: a row born from CI carries it, and it is the join to GitHub, never
an issue number (the newest issue whose body has the exact line `ci-autofix-key: <key>` is the row's
issue). `match` is the test files, job names, source paths or error words a CI red or a fix would name,
in backticks, globs allowed. `node scripts/board/board.ts match --text "<path | job | error line>"` and
`riders <paths…>` read them (ci-autofix uses both, hadoku_site#837); `node scripts/board/board.ts sync`
moves a row whose issue was dispatched to the queue as R, removes a row whose issue closed or that
expired unseen, and renews one whose issue was sighted; it prints every change and writes only with
`--write` (`packages/devkit/README.md`, "The board").

When the queue is empty, no wave runs. A refactor sweep runs only when the operator asks, with a wave
budget fixed up front.

## Now

- **w187 closed 12-17** (A 92f0f2bb9, C c07e970c4, B 76ec5d785, D cce684cab; notes 0ecb065ef; PPE on cce684cab, main CI 50211397780 + Forge 50211397760 green; 1 h 25 min, four lanes in parallel throughout): AF751–AF754 landed, each red on base then green (A 50201633215 → 50203877687, C 50201572275 → 50204452471, B 50201260591 → 50205714634, D 50201606049 → 50209501380), **awaiting the operator's ✅ on PPE**. Players got: a planeswalker's trigger opens no menu; a token nobody printed wears its maker's art; a permanent shows what its ability costs now; a play that appears between your own triggers gets its window (`new-play`). Not checked by anyone: C's look shots (run 50204452471's videos), and D on the exact prod board (the opponent's combat-damage step, eight on the stack).
- **The next tournament:** prod is on v0.94.0 with a green full run behind it. Before the event: the tournament runbook below.
- **R-CHLB closed 12-10** (57bb457ba, 0b2b9e045, 85a4bd73d; CI 48708044631 green; PPE on 85a4bd73d): Canadian Highlander in the deck builder, AF750 awaits ✅ on PPE; two pending release notes. The 12-10 rulings (332228e23) reached main mid-flight and took a second land.
- **R-AGENTFSYNC closed 12-10** (0ce287d36, f0e3af218; CI 48692141911 green): the agent's run records are unflushed and written off the loop, the manifest flushed off it (a kernel-stack sample showed the wait in the temp file's create, not only the fsync). Deployed on claw-8/9/10 01:42–01:43Z, no agent-lost. #342 closed 12-14 on fleet-manager's re-measure (0 stalls >= 8 s, none under natural load; was 21 and 282 >= 2 s); its 12-17 02:07Z re-run reopens it if they return.
- **R-VERIFYQ closed 12-10** (52bbe1d77, #37 closed): main waited behind FULL runs, not verify lanes (12-03..12-10: full dispatches held 2.28 of 6 jdk21 slots in main's waits, the nightly 1.77, verify/* 0.30); forge-e2e max-parallel 3, forge-jvm 1. **Check the 12-11 10:00Z nightly never runs more than 3 forge-e2e shards at once;** re-measure ci:queue-health ticks naming cardtable on 12-17 (baseline 111 failing).
- **R-PPEPOST closed 12-10** (dbae89e25, 79619bd49, 797862037; #32 closed): one notion of prod from the base prefix; off prod the ArchiveBot secret is withheld (announce, credits, calendar, snapshot off), match reports off, alerts logged only; PPE boot 23:29:57Z logged `archivebot-off`. R-VERIFYQ dispatched.
- **Board ↔ ci-autofix (12-10):** `node scripts/board/board.ts match|riders|sync|expire` (387d4f7ab, 438ffa227); ci-autofix calls match/riders (hadoku_site#837); `sync` runs daily 15:30 host time from the PPE tree, log-only until **12-17, when the tracker adds `--write`** to the crontab line. The 26 open issues are on the board (5 closed as done).
- **Release v0.94.0 on prod 12-10** (dfa26ace7; Discord notes + credits posted). Post-w186 full Forge run 48631009049 green on 54f1148be (all 11 e2e + 4 jvm shards). `MyDeck.inTournament` deleted (edb9b38f6).
- **Waves:** R-GC982 closed 12-10 (f99d02259, 51e359790: `untilMatch`/`deliver` wait for the frame the board owes; red 2/20 unmodified on a claw, 0/40 after; land check 48635277747). w186 closed 12-10 (notes 54f1148be; PPE 68b8d858f; R-HOSTED held: true already for bomberman). Players got: a reset puts both players back in the lobby; a guest joining a tournament is asked to sign in; the 2025-12 Vintage Cube is back (540 cards); End Turn's glow on the compositor; overlays turn with the card; a phone's dim keeps picks and attackers bright. w185 closed 12-09 (notes 7784d2ece; PPE 1ebdc8926). Players got: a finished pod's tab leaves a room that is gone; a restarted match keeps its earlier game's replay; a card turns when it taps and untaps; the draft no longer re-reads a finished pod in a loop. Settled by it: X-L10, X-L11, L-W13 done; B-Q61 → W; B-M4, X-L2–X-L4 → records. No wave is queued: the queue holds one repro (R-PAL) and one measurement waiting on the next event (X-L12). **R-PAL closed 12-09** as a single session (be8373788, spec f092f0f42): not the checkbox, a layout bug: a long card's effect line had no bound, so the Choose sheet's answers were clipped to 0 px (`prompts.css:92-99`); the effect line now keeps 4 lines for every ask, and the driver presses the row; RED 48435622131, GREEN 48436028749, mutation red 48436888034, 18 choice-heavy specs 50/50 on the new driver. **R-FLY closed 12-10** as a single session (b529f3108): the post-w185 run's `fly-jump.spec.ts:254` red (both browsers, both attempts) was w185 C's untap turning the face while the tap turned the art (`card-badges.css:1240`); only the art turns now; 48453796420 23/23, the fix reverted reds 4/4. Prod never had the jump.
- **Awaiting the operator's ✅:** seven player fixes kept out of the bulk ✅ of 12-10 (AF738, AF739, AF743, AF744, AF745, AF747, AF748): play them.

## Tournament runbook (fleet-manager, 12-09; what held on 11-29: zero claw heartbeat losses 11-29 11:30Z → 11-30 08:00Z)

- Before the event: `fleet drain claw-8 --kind lease --reason …` (and claw-9, claw-10) planned over the event plus a margin. One
  hold keeps CI (cardtable's own forge-e2e included) off the claws hosting matches, and the reboot cycle never picks a claw with
  a planned drain. Kind **lease**, never maintenance (about 15 gates treat a maintenance node as expected-down).
  **Stagger the three holds by 30 min or more at both ends** (fleet-manager#265, 8c88863): `fleet drain` now refuses a second
  cardtable claw out at once, and "out" is a drain starting or ending within 30 min (a lease body does not count), so the
  11-29 shape (all three starting and ending together) is refused at the second claw. E.g. claw-8 from T-90 to E+30, claw-9
  T-60 to E+60, claw-10 T-30 to E+90 (T start, E end); `--force` only knowingly. Live once hadoku_site bumps fleet-manager
  and mgmt-api redeploys. An agent install rolls one claw at a time: `fleet drain claw-8 claw-9 claw-10 --kind lease --for 20m
  --reason … --each './install.sh "$FLEET_NODE"'`.
- During it: no bare `fleet drain <node> --undo` (it cancels planned drains); no CI-heavy cardtable push (its jobs queue for the
  held claws and pile onto claw-4/5/6). No wave runs.
- The tunnel: hadoku-fleet-manager#260 gives cloudflared its own cgroup with a memory floor (the 11-29 outage was the shared
  pm2-hadoku cgroup under MemoryHigh); confirm it landed before the event.

## Queue: P and R

| id | what | from | status | size | jar | key | match |
| --- | --- | --- | --- | --- | --- | --- | --- |
| X-L12 | the frame rate on weak machines (a Firefox 56 Hz session held 175 of 175 slow minutes on 12-03; L-AF638 folded in) | telemetry | w185 D: a page with no turns now reports every 5 min (b7947d71a), so the next event's numbers are per window; no single cause; the featured-card fix is parked on `verify/w185-d-fix` | M | no | — | — |
| P-TOKENART | tokens nobody printed get pictures of their own (AF??? of 12-21): 145 from promptsmith's MOSS lane into `~/.local/share/cardtable/token-art/incoming/`, each batch framed, uploaded and committed with `scripts/art/token-art.sh` | operator 12-21 | maker fallback removed (token-art branch); MOSS session `%40` probing a style, then the operator picks | M | no | — | `games/magic/server/src/play/art-manifest.json`, `scripts/art/token-art.sh` |
| R-HOSTED | a game hosted in cardtable gets the start countdown and room settings it has standalone (NS-3b) | operator ruling 12-10 | held 12-10: bomberman's embed has Start, countdown and settings since bomberman f718436; only the unused relay path lacks them; back to the operator | M | no | — | — |
| R-BUNDLE | every game is a bundle the site loads: no `@hadoku/magic-ui` imports in `apps/ui`, the route list leaves the platform (NU-9, GU-2) | operator ruling 12-10 | programme, after the next wave | L | no | — | — |
| R-SEAT | one seat path: the room's seats, the table's rules (Gauntlet hold, deck state, table lock) as hooks (LS-15) | operator ruling 12-10 | programme, after the next wave | L | no | — | — |

## Elsewhere: another repo owns it

| id | what | owner |
| --- | --- | --- |
| L-AE11 | a renamed member keeps the old name in chat and the roster (reproduced, RED pin on `verify/w185-b-names`) | hadoku-watchparty#215 (rooms-server `memberOf`) |
| L-M31 | room chat unstyled on Firefox < 146 (`@scope`) | hadoku-watchparty#214 |
| X-L5 | claws lose the heartbeat: claw-9's own CI starves its agent (diagnosed 12-09) | fleet-manager (its operator); the tournament runbook below covers an event |
| TUN | the tunnel shares the apps' memory group; `main/memory.min=max` makes prod's cache unreclaimable | fleet-manager#260, fixed in 0.34.594; the operator's one sudo install, hadoku_site#822 |

## The operator's decisions (D)

Ruled 2026-12-10 (the decision page): cut the release; bulk ✅ (858fef6b1; seven player fixes stay for a game); merge
all four Major #1 guests; nudge guests on joining a tournament; a bye stays a free win; reset → lobby; no AI before a
deck stays as designed; compositor glow; scrim spares offered/attacking cards; overlays turn with the art; 2025-12 cube
returns; every game a bundle; one seat path; hosted rooms get countdown + settings; the tunnel install runs; the gateway
is fixed (skip); the Postgres chores are the operator's; D1 tables retire after the count check is shown; upstream Forge
reports are not filed (kept below). The code rulings are R-* rows in the queue.

| id | what | state |
| --- | --- | --- |
| L-M45, L-M46, L-M47 | merge three Major #1 guests into their named accounts (ids in the tracker's Major #1 notes, not here); the fourth was done 11-30 (the old account merged into the event one, edge log) | operator: command-station → Account → Guests (or Auth Keys if verified) → Merge into…; needs the admin session |
| D-PPESTATS | prod stats holds one PPE match (2026-11-20, an unrated draft game vs the AI, in a PPE room); two constructed matches of 11-05 cannot be traced to an instance. PPE reports nothing since 797862037 | ruled 12-10: delete m-6fe387d0ee4f only; hadoku_site's #826 session deletes it from D1 and Postgres (asked 12-10) |
| TUN | the tunnel's memory install, hadoku_site#822 | operator: one sudo command |
| B-HP1 | the Postgres host's fstab line and monitoring/watchdog entry | operator |
| B-HP6 | retire the D1 game tables | **not safe (hadoku_site count check 12-10): D1 is still the live store**, 270 matches only in D1 (238 cardtable); prefs-client still points at prefs-api, the switch to /game-stats (plan step 6) never ran. Order: switch, re-copy, count again, retire; hadoku_site takes it to the operator. Cardtable's half: the prefs-client bump at the switch |
| L-AF148 | attack impact sound: g.charge / g.crash takes in #/sounds | operator picks |
| B-X13 | bomberman's prod check | unanswered 12-10 |
| L-AF738…748 | the seven player fixes kept out of the bulk ✅ | operator plays them |

**Kept, not filed (operator 12-10):** two Forge bugs that belong upstream: `withDiceAtZero`, and the even-odds case
(#13111). If upstream fixes either, the next fork sync takes it; nothing here waits on them.

## Jar queue (W until a player hits one; the next pin move takes them together)

| id | what | size | expires | key | match |
| --- | --- | --- | --- | --- | --- |
| B-J1 | AI payments lead with a {5},{T} ability | M | 2027-01-08 | — | `**/ComputerUtilMana.java` |
| B-J2 | Auto pay declines AI-declined sources | M | 2027-01-08 | — | `**/InputPayMana.java` |
| B-J3 | snapshot rollback restores life through setLife | S | 2027-01-08 | — | `**/GameSnapshot.java` |
| B-J4 | Food Chain under Auto pay | S | 2027-01-08 | — | — |
| B-J5 | X spells' max X priced by the AI payer | S | 2027-01-08 | — | `**/ComputerUtilMana.java` `games/magic/server/src/play/bridge/SeatGui.java` |
| B-J6 | scenario start: earlier seat's replacement changes a later seat's board | M | 2027-01-08 | — | `**/GameState.java` |
| I-248 | restore brings back a remembered/imprinted card that left the game as null: `GameState.java` handleRememberedEntities unguarded at the pin; never seen in a restore diff (#248) | M | 2027-01-09 | `hadoku-cardtable/forge-jvm/restore-remembered-null` | `**/GameState.java` |

## Watch (W): promoted at 3× in 14 days or once in prod

| id | what | from | expires | key | match |
| W-NEWPLAY | `new-play` over-stops in real play (a Vehicle crewable once an ETB creature enters; an ability affordable once an own trigger adds mana): count `new-play` holds the seat passed without acting vs used, prod log, first week after the release | w187 D | 2027-01-16 |  | `games/magic/server/src/play/auto.ts`, `new-play` |
| W-ABILITYCOSTS | `abilityCostsJson` copies every activated ability on the battlefield each state frame, per seat, while any non-spell cost static is out; frame cost unmeasured on a big board; promote on a `frames` DEGRADED line for `match` or a capacity p95 rise | w187 C | 2027-01-16 |  | `games/magic/server/src/play/bridge/BoardFacts.java`, `abilityCosts` |
| W-ARTROWRED | a new scenario card reddens ci.yml (`build-art-ids.test.ts`) on a verify branch until land.sh's art hook adds its row: 2 sightings in w187 (50204456242 C, 50205007755 D); promote at a third wave | w187 | 2027-01-16 |  | `scripts/art/build-art-ids.test.ts` |
| --- | --- | --- | --- | --- | --- |
| W-AGENTTMP | apps/agent/src/agent.test.ts manifest-off-the-loop case failed ENOTEMPTY on runner-tmp once (ci.yml 48701140671 unit 3/4, jit-claw-4), green on the next three runs | R-CHLB | 2027-01-09 | `hadoku-cardtable/unit/agent-manifest-enotempty` | `apps/agent/src/agent.test.ts` |
| W-JVMOUTDISK | the Forge JVM appends out.jsonl to the same saturated ext4 root as CI; its writes may block the game thread, unmeasured | R-AGENTFSYNC | 2027-01-09 |  |  |
| W-LAUNCHSTAGE | the agent's launch staging (mkdir, symlinks, fifo, jvm.json) still runs on its loop: one journal wait per JVM boot on a saturated claw disk | R-AGENTFSYNC | 2027-01-09 |  |  |
| W-CANARYFIT | after an agent-lost the retired JVM still counts in the claw's slice, so the canary is refused "does not fit" and the claw stays out a cycle longer (claw-9 12-03 20:46Z) | R-AGENTFSYNC | 2027-01-09 |  |  |
| W-HOSTFSYNC | hokon's server writes its JVM records (host.ts writeRecord, local-jvm.ts launch.json) on its event loop; create+rename can wait on a journal commit as on claw-9 (hokon logs host-stall), unmeasured | R-AGENTFSYNC | 2027-01-09 |  |  |
| W-GUESTSEAT | a guest who signs in from a tournament lobby (the new ask) may leave their guest seat filled: `releaseAbandonedSeats` frees only table seats (read, not measured) | w186 A | 2027-01-08 | — | `games/magic/server/src/room/lobby.ts` `games/magic/server/src/room/draftRooms.ts` |
| W-FRAGE2E | rooms route by path, so an e2e check that reads only the fragment passes vacuously (A fixed its own; other specs not audited) | w186 A | 2027-01-08 | — | — |
| W-PHONEDISCARD | on a phone the cleanup discard's prompt panel covers the hand and the battlefield (forge.yml 48612929426) | w186 C | 2027-01-08 | — | — |
| W-OUTLINESNAP | grounded attackers' outline, the blocking outline and block focus still snap on a turn (an operator look) | w186 C | 2027-01-08 | — | — |
| W-FDRAW | `forced-draw.jvm.test.ts` "in a main phase, between two people": seat 0 told `finishGame` without `endedBy: time-limit` once (48434603355 attempt 1, claw-8), green on the re-run | post-w185 run | 2027-01-08 | `hadoku-cardtable/forge/forced-draw-time-limit-endedby` | `games/magic/server/src/play/forced-draw.jvm.test.ts` |
| W-DLGLONG | Forge's own message and title in a dialog prompt are still unbounded (`DialogPrompts.tsx:30,63,113`); a very long Forge question could crowd its answers | R-PAL | 2027-01-08 | — | `games/magic/ui/src/play/prompts/DialogPrompts.tsx` |
| B-Q61 | a drafter's reconnects at Major #1 were after the last pick (watch-and-return navigation), not inside the picks | w185 A | 2027-01-08 | — | — |
| W-PROBE | the frame probe's featured-on Firefox p95 swings between claws (66 vs 17) | w185 D | 2027-01-08 | — | `e2e/perf/front.spec.ts` `games/magic/ui/src/front/FeaturedMatch.tsx` |
| W-STACK | every untapped board face is now its own stacking context (identity transform at rest); a door mark could sit under it, by reading | w185 C | 2027-01-08 | — | — |
| L-AF15 | Clue not clickable until lands tapped | ledger (re-classed w185: not reproduced) | 2027-01-08 | — | — |
| L-M35 | Browser Back from a spectated match lands on the front page: not reproduced, guard spec only | ledger (re-classed w185: not reproduced) | 2027-01-08 | — | — |
| L-M27 | Can't hover cards on the stack: not reproduced; likely the old decision window covering the stack | ledger (re-classed w185: not reproduced) | 2027-01-08 | — | — |
| B-Q5 | claw-9 memory pressure / claw-8 hangs under concurrent forge jobs | old board | 2027-01-08 | — | — |
| B-Q7 | recording: possible false refusal on a name that is a card word | old board | 2027-01-08 | — | — |
| B-Q9 | match.test 'never hands a frame for one seat to the other' 22 vs 20 once | old board | 2027-01-08 | `hadoku-cardtable/ci/match-test-frame-for-other-seat` | `games/magic/server/src/play/match.test.ts` |
| B-Q22 | af68-unpayable-offer flaky once | old board | 2027-01-08 | `hadoku-cardtable/forge/af68-unpayable-offer-flake` | `e2e/af68-unpayable-offer.spec.ts` |
| B-Q31 | picked tokens may not list with an empty search | old board | 2027-01-08 | — | — |
| B-Q58 | unit shard hang at 25 min | old board | 2027-01-08 | `hadoku-cardtable/ci/unit-shard-hang` | — |
| B-Q59 | claw-2 /tmp tmpfs full | old board | 2027-01-08 | `hadoku-cardtable/ci/claw-tmp-full` | `ENOSPC` |
| B-M3 | server memory growth during an event | old board | 2027-01-08 | — | — |
| B-W11 | token-art countered-Fodder path | old board | 2027-01-08 | — | `games/magic/server/src/play/token-art.ts` |
| B-W13 | presence cursor settle flake | old board | 2027-01-08 | `hadoku-cardtable/forge/presence-cursor-settle` | `e2e/presence.spec.ts` |
| B-W16 | tucked Hideaway hover opens no inspector (unnamed) | old board | 2027-01-08 | `hadoku-cardtable/forge/w69-hidden-hover-inspector-missing` | `e2e/w69-hidden.spec.ts` |
| B-W17 | relay-fixture GC error once | old board | 2027-01-08 | `hadoku-cardtable/forge/relay-fixture-promise-gc` | `e2e/relay-fixture.spec.ts` |
| B-W18 | two single-sighting e2e flakes | old board | 2027-01-08 | `hadoku-cardtable/forge/table-fit-no-alchemy-flakes` | `e2e/table-fit.spec.ts` `e2e/no-alchemy.spec.ts` |
| B-W23 | monkey JVM heap row | old board | 2027-01-08 | `hadoku-cardtable/forge-monkey/jvm-exit-code-3` | `games/magic/server/src/play/monkey/**` |
| B-W24 | late finishGame race | old board | 2027-01-08 | — | — |
| B-W28 | several-card confirm UI | old board | 2027-01-08 | — | — |
| B-W29 | prod stale-click drops after the fix | old board | 2027-01-08 | — | — |
| B-L2 | L8 members-lookup flake | old board | 2027-01-08 | `hadoku-cardtable/forge/w72-pod-members-lookup` | `e2e/w72-pod.spec.ts` |
| B-X1 | embed.test cold-import flake | old board | 2027-01-08 | `hadoku-cardtable/ci/embed-test-cold-import` | `apps/ui/src/embed/embed.test.ts` |
| B-X5 | three old motion findings | old board | 2027-01-08 | — | `games/magic/ui/src/play/Board.tsx` `e2e/w67-counter*.spec.ts` |
| B-X15 | chip-shape art-wait race | old board | 2027-01-08 | `hadoku-cardtable/forge/w69-chip-shape-art-wait` | `e2e/w69-chip-shape.spec.ts` |
| B-X17 | five old named flakes | old board | 2027-01-08 | — | `e2e/draft.spec.ts` `e2e/w83b-draft-rope.spec.ts` `games/magic/server/src/play/wait-names.jvm.test.ts` `e2e/challenge.spec.ts` |
| L-M19 | Forge Tracker off-game-thread follow-up: surface the warning in telemetry (crash already fixed) (#116) | ledger | 2027-01-09 | `hadoku-cardtable/forge-jvm/tracker-off-thread-writes` | `**/Tracker.java` |
| L-M49 | Server memory growth during an event: watch next long event | ledger | 2027-01-08 | — | — |
| L-M50 | One daily telemetry run failed and a short 502/530 burst unexplained | ledger | 2027-01-08 | — | `packages/devkit/src/telemetry/**` |
| L-M51 | One drafter's connection churned during a pick | ledger | 2027-01-08 | — | — |
| L-AF661 | claw fatal loses the JVM stderr | ledger | 2027-01-08 | — | `apps/agent/src/jvm.ts` |
| X-L15 | Unpayable own casts auto-cancelled; watch after the release | prod logs / telemetry | 2027-01-08 | — | `games/magic/server/src/play/match/autopilot.ts` |
| X-L16 | A press that changed nothing gets its bar back | prod logs / telemetry | 2027-01-08 | — | `games/magic/server/src/play/match/forge-session.ts` |
| X-L18 | Boot booster warm requests unsupported cards in TRK/FRA/CMM | prod logs / telemetry | 2027-01-08 | — | `could not find this card in the Database` |
| X-L19 | Periodic seal refusals on health paths | prod logs / telemetry | 2027-01-08 | — | `seal-refused` |
| X-C2 | Nightly monkey reds, already in w182 | prod logs / telemetry | 2027-01-08 | `hadoku-cardtable/forge-monkey/crashed-without-reason` | `games/magic/server/src/play/monkey/**` |
| X-C5 | Two specs flaked 3x in 14 days; watch | prod logs / telemetry | 2027-01-08 | `hadoku-cardtable/forge/chips-clickable-lg-gamelog-flakes` | `e2e/chips-clickable.spec.ts` `e2e/lg-gamelog.spec.ts` |
| I-346 | the replays list waits 6–10 s after a restart while the index rebuilds from every recording (measured on PPE boots only; promote on a prod /api/replays wait in telemetry) | #346 | 2027-01-09 | `hadoku-cardtable/server/replay-index-rebuild-at-boot` | `packages/game-server/src/play/recording/replays.ts` |
| I-340 | `tourney-blb.spec.ts` 9p leavers: a stand-in taken down by the safety clock once (47857128558, 12-07) | #340 | 2027-01-09 | `hadoku-cardtable/forge/tourney-blb-9p-standin-safety-clock` | `e2e/tourney-blb.spec.ts` |
| I-101 | a relay game's result is refused when a seat left mid-round: the roster is read at report, not at start (2 refusals ever, both a perf-fleet teardown; R-SEAT adjacent) | #101 | 2027-01-09 | `hadoku-cardtable/game-server/relay-results-frozen-at-report` | `packages/game-server/src/stats/relay-results.ts` |
| I-43 | `yield.jvm` second Bolt did not hit (1 in 9 under load, 11-07; a `yield-cancel.jvm` sighting 11-09), undiagnosed | #43 | 2027-01-09 | `hadoku-cardtable/forge-jvm/yield-bolt-missed` | `games/magic/server/src/play/yield.jvm.test.ts` `games/magic/server/src/play/yield-cancel.jvm.test.ts` |
| I-41 | monkey no-finish: a seat repeating on one turn until the cap (11-07 undiagnosed; 11-18 likely #124's shape, fixed 6070b71a0; none 12-03..12-10) | #41 | 2027-01-09 | `hadoku-cardtable/forge-monkey/no-finish-turn-loop` | `games/magic/server/src/play/monkey/**` `no-finish` |

## Hygiene (H): rides along only

| id | what | size | expires | key | match |
| H-OWNSPELLDOC | `match.ts:205` still says a seat's own spell "is passed as own-spell always" (w187 D added `new-play`) |  | 2027-01-16 |  | `games/magic/server/src/play/match.ts` |
| H-COSTDUP | `match.ts` `heldChange` and `adapter.ts` `changedCost` compute less/more the same way |  | 2027-01-16 |  | `games/magic/server/src/play/match.ts`, `games/magic/ui/src/play/adapter.ts` |
| H-W187DOCS | `scenarios/README.md` has no rows for the w187a–d scenarios; `scripts/ci/e2e-seconds.json` none for the four new specs; `docs/guide/features.md` no line for changed costs; `art-ids.json`'s `makers` section was written by a scratch call of the build script's functions, not a full rebuild (`build-art-ids.ts --forge-res` on a claw, then diff) |  | 2027-01-16 |  | `scripts/art/build-art-ids.ts`, `scripts/ci/e2e-seconds.json` |
| --- | --- | --- | --- | --- | --- |
| H-CHLE2E | no real-browser e2e drives the CHL builder (jsdom only) |  | 2027-01-09 |  | `e2e/w125-new-deck.spec.ts` |
| H-CHLNAMES | a CHL built deck is judged locally, so a misspelt card name goes unchecked until a room seats it (/api/tables/check already takes {kind:free, deck}) |  | 2027-01-09 |  | `games/magic/ui/src/deck/build.ts` |
| H-FLYFACE | `fly-jump.spec.ts` sees a face turned in both boxes only as a frame swap at the untap: mutation b7ae0f377 stayed green (48620538259) | S | 2027-01-08 | — | `e2e/fly-jump.spec.ts` |
| H-CUBEREPORT | `carddata/reports/cube-resolution.json` still lists the six Omenpaths names unresolved, and resolve.test's report block expects 8; re-run `resolve-cubes` | S | 2027-01-08 | — | `games/magic/packages/carddata/reports/cube-resolution.json` `games/magic/packages/carddata/src/resolve.test.ts` |
| H-SHORTLIST | `plan.test.ts` pins the cube shortlist count outside the cube files; a lane adding a cube owns it | S | 2027-01-08 | — | `games/magic/server/src/room/plan.test.ts` `cubes/**` |
| H-W136A | `e2e/w136a-choices.spec.ts:53` still force-clicks the hidden `prompt-choice` input (the driver now presses the row) | S | 2027-01-08 | — | `e2e/w136a-choices.spec.ts` |
| H-CLIPTEL | no telemetry marks a prompt sheet whose answers are clipped, so prod exposure to the R-PAL layout bug is unmeasured | S | 2027-01-08 | — | `games/magic/ui/src/play/prompts/**` |
| H-POD1 | every room view's `podPhaseOf` reads a whole draft snapshot (~400 KB) to learn "complete" (`table-hooks.ts:90`); the index could answer it | S | 2027-01-08 | — | `games/magic/server/src/http/table-hooks.ts` |
| H-POD2 | `PodScreen` joins and takes a full snapshot on every mount in rounds | S | 2027-01-08 | — | `games/magic/ui/src/screens/PodScreen.tsx` |
| H-ROOMLIST | `RoomList.tsx:153`'s comment says the front summarises only as it closes; it now also does every 5 min | S | 2027-01-08 | — | `games/magic/ui/src/rooms/RoomList.tsx` |
| B-Q1 | PL-39: claw agent stages its run dir twice; needs fleet-manager rollout | M | 2027-01-08 | — | `apps/agent/src/jvm.ts` `packages/game-server/src/play/remote/**` |
| B-Q2 | PL-4 rest: game-server still reads CARDTABLE_* env | M | 2027-01-08 | — | `packages/game-server/src/kernel.ts` `packages/game-server/src/edge-auth.ts` |
| B-Q3 | w140 leftovers, about half gone | S | 2027-01-08 | — | — |
| B-Q8 | MP-5 RSS measurement left after MP-10 | S | 2027-01-08 | — | — |
| B-Q10 | w142 leftovers tail | S | 2027-01-08 | — | `e2e/play/pool.ts` |
| B-Q12 | w143 leftovers: PS-3 rest, PS-8, PC-3 | M | 2027-01-08 | — | `games/magic/server/src/play/match/seat-state.ts` |
| B-Q16 | w144 leftovers tail | S | 2027-01-08 | — | `e2e/w67-shimmer.spec.ts` |
| B-Q39 | freePort regression test + draftbot pick-then-bind | S | 2027-01-08 | — | `games/magic/server/src/play/bridge/PlayBridge.java` `apps/agent/src/draftbot.ts` |
| B-Q52 | w155 queue: CS-11/CS-12 tail | S | 2027-01-08 | — | `games/magic/ui/src/**/*.css` |
| B-Q54 | w151 queue tail | S | 2027-01-08 | — | `games/magic/ui/src/components/DraftScreen.tsx` |
| B-W5 | DU-1/DU-34 shared room code | M | 2027-01-08 | — | — |
| B-W6 | Vintage format history drift | S | 2027-01-08 | — | — |
| B-W7 | w161/w162 measurement and test gaps | S | 2027-01-08 | — | — |
| B-W8 | w161 sweep III remnants | M | 2027-01-08 | — | — |
| B-W9 | w166 small leftovers | S | 2027-01-08 | — | `games/magic/ui/src/play/live/gestures/arrow.ts` |
| B-W10 | three e2e lint guards to error | S | 2027-01-08 | — | `eslint.config.js` |
| B-W12 | selector over-selection via board.ts span | S | 2027-01-08 | — | `e2e/play/board.ts` |
| B-W14 | layer fence skips test files | S | 2027-01-08 | — | `scripts/layers/scan.ts` |
| B-W15 | phantom queued runs from the 12-07 outage | S | 2027-01-08 | — | — |
| B-W19 | scenario-picker leftovers | S | 2027-01-08 | — | — |
| B-W20 | kernel publish gate to enforce | S | 2027-01-08 | — | `.github/workflows/publish-kernel.yml` |
| B-W25 | live-game random source | S | 2027-01-08 | — | — |
| B-W30 | production ids in test titles | S | 2027-01-08 | — | — |
| B-HP2 | game-stats service cutover | — | 2027-01-08 | — | — |
| B-HP3 | declare game-stats-report access | S | 2027-01-08 | — | — |
| B-HP4 | wire room-history events | M | 2027-01-08 | — | — |
| B-HP5 | prefs-client bump at cutover | S | 2027-01-08 | — | — |
| B-L3 | L9 site-wide button unification (operator ask 11-23) | M | 2027-01-08 | — | — |
| B-X9 | e2e can start real containers | S | 2027-01-08 | — | — |
| B-X11 | w99 leftovers | S | 2027-01-08 | — | — |
| B-X14 | main checkout's forge away from pin | S | 2027-01-08 | — | — |
| B-X19 | devkit not published | S | 2027-01-08 | — | `packages/devkit/package.json` |
| B-X20 | bm1/s3 carried items | M | 2027-01-08 | — | — |
| L-AA17 | doc points at deleted /tmp evidence | S | 2027-01-08 | — | `docs/planning/wave35-evidence/s3-thoughtseize.md` |
| X-L17 | External-game manifest 404 floods the prod log | S | 2027-01-08 | — | `packages/game-server/src/external-game-manifests.ts` `apps/server/src/plugins/external-games.ts` |
| I-320 | duplicated `serve()` setup in two JVM socket suites (vibeCheck, deferred 12-08) (#320) | S | 2027-01-09 | `hadoku-cardtable/vibecheck/dup-socket-suite-serve` | `games/magic/server/src/play/socket-thoughtseize.jvm.test.ts` `games/magic/server/src/play/socket-two-mana-pass.jvm.test.ts` |
| I-319 | duplicated `openAlice()` in two w133d lock specs (vibeCheck, deferred 12-08) (#319) | S | 2027-01-09 | `hadoku-cardtable/vibecheck/dup-w133d-open-alice` | `e2e/w133d-rules-row-lock.spec.ts` `e2e/w133d-ruleset-lock.spec.ts` |
| I-318 | duplicated `fakeFetch()` in two test files (vibeCheck, deferred 12-08) (#318) | S | 2027-01-09 | `hadoku-cardtable/vibecheck/dup-fake-fetch` | `apps/server/src/bindings.test.ts` `packages/service-kernel/src/telemetry/telemetry.test.ts` |
| I-188 | duplicated frame-parse battery in the forge-wire tier tests (vibeCheck, deferred 12-06) (#188) | S | 2027-01-09 | `hadoku-cardtable/vibecheck/dup-tier-test-battery` | `games/magic/packages/forge-wire/src/tier-a.test.ts` `games/magic/packages/forge-wire/src/tier-b.test.ts` |
| I-311 | `played.test.ts` last-played stamp polls a wall clock (flaked twice 12-06; mitigated 75579b2ee, the wait-on-completion fix not done) (#311) | S | 2027-01-09 | `hadoku-cardtable/ci/played-test-last-played-waitfor` | `games/magic/server/src/stats/played.test.ts` |
| I-310 | import cycle `deckChooser.tsx` ↔ `DeckTile.tsx` through DeckArt (#310) | S | 2027-01-09 | `hadoku-cardtable/ui/deckchooser-decktile-cycle` | `games/magic/ui/src/screens/deckChooser.tsx` `games/magic/ui/src/screens/DeckTile.tsx` |
| I-65 | `docs/ARCHITECTURE.md:101,120,138` still say friend tier (the floor is guest since 11-18) (#65) | S | 2027-01-09 | `hadoku-cardtable/docs/architecture-friend-tier` | `docs/ARCHITECTURE.md` |
| I-30 | the stale user-local JDK: code fixed (bd2651d65); `~/.local/opt/jdk-21*` still on hokon and `scripts/spike/stream/run.sh:148` still picks it (#30) | S | 2027-01-09 | `hadoku-cardtable/host/stale-user-local-jdk` | `scripts/spike/stream/run.sh` |
| I-6 | `forge-bundle.sh` takes the pin only from `git ls-tree`; the ask (a pin from env for fleet pre-builds) predates the repo going public (#6) | S | 2027-01-09 | `hadoku-cardtable/forge/bundle-pin-from-env` | `scripts/forge-bundle.sh` |
| I-4 | the 2026-10-02 hokon-migration checklist: most landed, never ticked; a Forge check in /health not seen (#4) | S | 2027-01-09 | `hadoku-cardtable/host/hokon-migration-checklist` | `packages/game-server/src/config.ts` |
