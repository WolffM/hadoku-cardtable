# Refactor sweep II, 2026-12-01

Eleven read-only scans of origin/main e0b1c4dae, briefed in `BRIEF.md`. The operator asked for three things, plus a fourth afterwards:

1. separate Magic from the generic platform, so a second game can be built on it;
2. scrutinise every file over 1,000 lines for dead code, duplicates and splits;
3. find display pathways (spectator, replay, restart…) that differ slightly and could be one parameterised path;
4. check that every animation goes through one animation layer.

183 findings. Each report lists what the first sweep (`../refactor-2026-11-30/`) and the queued waves w139–w142 already cover.

| report | rows | area |
| --- | --- | --- |
| `generic-server.md` | 14 | GS: server seams, the game contract |
| `generic-ui.md` | 11 | GU: client seams, the room screen |
| `big-ui-components.md` | 28 | BC: Board.tsx, LiveBoard.tsx, magic-room-ui.tsx, adapter.ts, DraftScreen.tsx |
| `big-ui-live.md` | 22 | BL: play/live match, gestures, placed, presence, numbers, pace |
| `big-css.md` | 15 | CS: live.css, card.css, board.css, screens.css |
| `big-server-engine.md` | 15 | BE: PlayBridge.java, forge-session.ts, visibility.ts, auto.ts, tier-b.ts |
| `big-server-rooms.md` | 30 | BR: lobbies, routes, socket, draft rooms, host, coordinator, catalog, scripts |
| `big-tests.md` | 16 | BT: the 31 test files over 1,000 lines |
| `paths-client.md` | 9 | PC: every way a board reaches a screen |
| `paths-server.md` | 11 | PS: every server path that shows a match |
| `motion.md` | 12 | MO: every visible effect, against `packages/ui-shell/src/motion` |

## What the sweep found, in short

- **The board is already one path.** Seat, watcher, replay, front card, embed and tournament watch run through one board, one frame applier and one perspective rule (PC). The duplication is at the edges, and it is mostly behaviour drift, not lines.
- **Restart and replay paths drift from live play.** A server restart forgets reveals (PS-4) and loses the recording before the handover (PS-6). The three restart paths carry different state (PS-5). A rebuilt replay would have no game log (PS-2).
- **Motion is mostly unified.** 30 of 85 effects are on the kit, 41 are rightly plain CSS, and 15 are piecemeal. One piecemeal path is a reduced-motion bug: the hand reorder and ordering-prompt FLIP slides ignore Card motion off (MO-2).
- **A second game's biggest gaps:**
  - No platform room screen. Join, password, leader and leave live in Magic's room UI (GU-1), and the platform `RoomShell`'s CSS lives in Magic's sheet (CS-1).
  - Room hosting is wired twice (GS-1). `hostedRoomType` lives in Magic (GS-4).
  - There is no events, preview or replay seam and no single `GameModule` (GS contract).
- **Large dead or derivable blocks:**
  - the Tier C spike, −2,037 (BR-1);
  - `catalog.ts`, ≈ −1,200 (BR-3);
  - the jar-suite skip guards, ≈ −640 (BT-4);
  - the route refusal boilerplate, ≈ −300 (BR-4).
- **CI:** `LiveBoard.test.ts` is nearly all of the slower unit shard that every deploy waits on (BT-1).

## Landed or running as single sessions (not waved)

- PL alerts BR-2: fenced-claw and hokon incidents never resolve, so later losses go silent.
- BT-1(a): `LiveBoard.test.ts` mounts after the fixture replay.
- PS-4: a server restart forgets what reveals showed.

## Tracker's calls

The operator is away; each call is recorded here and can be reopened.

- **Product calls:**
  - MO-2: fix it; reduced-motion players stop seeing the slides, and the change gets a release note.
  - PC-3: replays get the seats stream (clock, coin toss, waiting line).
  - PC-7: a watcher's result screen names the winner.
  - PC-2: a reset game plays the start sound like any game start.
  - BC-1 + GU-5: wire one connection status into the draft; don't delete its guard.
- **Protocol and contract calls:**
  - BE-2: forge-wire narrows to what we carry, and never-sent shapes go.
  - MO-11: `cardMotion` keeps its name, since no preference migration is worth it.
  - GS-9: the recording header waits until a second game needs replays.
  - BC-14: the carried-cast store stays as a declared test hook.
  - BR-17: `/api/play/hosts` stays as a diagnostic.
- **Engine and house style:**
  - BE-10: a phase-A mechanical PlayBridge split goes in its own engine wave. BE-14 (Forge fork accessors) waits for a jar wave.
  - CS-9: comments say the present-tense reason and history lives in git. Lanes rewrite the comments in the files they touch.
- **Open for the operator:**
  - **Relicensing.** Moving code we wrote, with no Forge-derived and no Magic content, from GPL to MIT so other games can use it: BL-16 (shared-hands drag model), GS-8 (Swiss pairing), CS-1 (RoomShell CSS), PS-9 (replay route), BT-7 (host tests). Until ruled, these items stay queued and nothing moves across the fence.
  - **BR-6.** The leader add/remove-table routes never had a UI. Keep them as a feature, or delete them (≈ −98)?

## Proposed waves (after w142, before TE-1)

Each row is a hypothesis until its drafter re-measures it on the main of the day.

| wave | theme | items |
| --- | --- | --- |
| w143 | restart and replay parity | PS-5/6 (carry object, recording across a restart), PS-2 + PS-3 (one watcher channel), PS-1, PS-7 spec, PC-1 (`watch: true`), PC-2 (`enterMatch`), PC-4/5/6 (role + source) |
| w144 | motion edges | MO-2, MO-1 (+ BL-7/8 helpers), MO-4, MO-9, BL-4, End Turn's drop-shadow nudge; MO-3 as the long pole under M3's proof |
| w145 | platform room screen | GU-1, GU-3, GU-4, BC-28, BC-8, GU-5 + BC-1, GS-4; CS-1 once relicensing is ruled |
| w146 | server dedupe | BR-1, BR-3, BR-4, BR-5/7, BR-13/14, BE-3, BE-4, BE-12 |
| w147 | server platform seams | GS-1, GS-3, GS-5, BR-24, BR-25a, BR-28, PS-9 once ruled |
| w148 | UI splits | BC-3 (Board.tsx), BC-5/6, BC-2, BC-4, BL-1/2/3/6, CS-2..6 |
| w149 | engine (own wave) | BE-1/5/6 + BE-10 phase A, BE-2 |
| w150 | tests before TE-1 | BT-4 (`forgeDescribe`), BT-5, BT-1b/2/3 splits, BT-6, BT-8 |
