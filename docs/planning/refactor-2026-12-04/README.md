# Refactor sweep III, 2026-12-04

Seven read-only scans of origin/main 6e4b63310, briefed in `BRIEF.md`. They ran after the 2026-12-04 pre-tournament e2e pass, which was green.

The operator asked for this sweep: "make sure that cardtable can be used as a generic tool to build new games, and to host new games … animations, networking, rooms and other generic capabilities can easily be plugged together … additionally, look at dead code, duplicate code and large code files".

| report | rows | area |
| --- | --- | --- |
| `new-game-server.md` | 9 | NS: what a second game gets on the server, and what it would copy out of Magic |
| `new-game-client.md` | 13 | NU: the same for the client (room screen, networking, motion, sound, settings) |
| `hosting.md` | 5 | HG: hosting a game that is not Magic (relay, own server, bundles, the game list) |
| `dead-code.md` | 16 | DC: knip's 202 leads re-checked, plus files, routes, fields, flags, CSS, scripts and generated files |
| `duplicates.md` | 34 | DU: jscpd's 481 clones re-checked, plus renamed copies jscpd can't see |
| `large-server.md` | 20 | LS: every server, engine and package file over 1,000 lines |
| `large-ui.md` | 16 | LU: every UI and CSS file over 1,000 lines |

113 findings. Each report lists, with its status on the board, what sweeps I and II already cover.

## What the sweep found, in short

**Hosting a new game is already configuration.**
- A game is one `EXTERNAL_GAMES` entry plus a `manifest.json` beside its bundle. Its match runs on cardtable's relay or on the game's own server (bomberman has done so since 11-30).
- Nothing in boot, build, deploy or PM2 is Magic-only.
- Bomberman rooms in prod need one flag in hadoku_site's wrapper.
- The remaining gaps:
  - the game list is a TS array in a published MIT UI package rather than data (HG-1);
  - creating a hosted room lives in Magic's room list, behind Magic's Experimental pref (HG-2);
  - the relay plugin sits in Magic's plugin set (HG-4, NS-3);
  - an own-server game's room has two seat lists (HG-3).

**Building a new game: a browser-run game gets nearly everything; a server-run game does not.**
- `startRelayGame` gave bomberman rooms, sockets, seats, ready, chat, results and stats. Its whole server is 857 lines.
- A game whose rules run on the server gets the match shell but no socket or registry. About 1,000 generic lines of `play/socket.ts` and `match.ts` exist only as Forge's (NS-1), and that is the single biggest seam.
- On the client:
  - there is no game module: `apps/ui` imports Magic by name, 49 import lines in 9 files (NU-9);
  - the platform room screen has one caller, Magic's room screen, so every room loads Magic's chunk first (NU-1);
  - the effects the operator named are DOM effects with no card in them, yet live in Magic's tree: flights, impacts, shakes, arrows, floating numbers, presence, and the drag and input primitives (NU-5, LU-4, LU-5, LU-8, LU-9, LU-10);
  - frame-rate reporting is ~950 lines in Magic's tree, of which 16 are about Magic's board (NU-3).

**The licence ruling is the gate.** Nearly every "move it to the platform" row moves code we wrote, with no Forge and no Magic content, from GPL (`games/magic`, `packages/shared`, `@hadoku/draft`) to MIT. That ruling has been open on the board since sweep II: BL-16, GS-8, CS-1, PS-9 and BT-7 are held on it. Sweep III adds NS-1, NU-3, NU-5, NU-6, LU-1, LU-4, LU-5, LU-7, LU-8, LU-10 and DU-6. One caveat for whoever moves a file: code an outside contributor wrote under GPL can't be relicensed without them, so each moved file's `git log` authors are checked first.

**Bugs the sweep found along the way:**
- NU-2: a hosted room's leader is offered Reset, which always answers 404.
- NS-2: a hosted round of one person against a bot moves ratings.
- DU-2: cardtable rooms have no chat, reaction or rename rate limit; watchparty's limit is 3 per second.
- DU-3: one shared 30-a-minute limit on replay reports, so one broken tab silences every viewer.
- DU-5: "not the leader" is 403 in some routes and 409 in others.
- DU-8: room join floods never reach telemetry.
- DU-10, LS-2: a relay seat can be driven from two tabs at once.
- DU-13: 59.6 s reads 1:00 in standings and 0:59 elsewhere.
- LS-9: the cube-rankings generator writes to a directory that moved on 11-12.
- NU-12: an import cycle in the motion kit.

**Dead code is thin; the big win is shape.**
- Live non-test dead code is about 120 lines verified, and about 500 if the operator deletes the unused features below.
- Writing the four format-history tables one row per line removes ~158,000 generated lines (2.7 MB) with no runtime change (DC-1, LS-1).
- LU-7's ~270 KB of deck tables ride in the main game chunk (DC-12, LU-7): measure on a claw before acting.

**Duplicates are renamed, not copied.**
- jscpd's 4,499 lines are 90% tests.
- The product copies that matter are written differently and already disagree: two session watches (DU-1), two seat-socket models (LS-2), two join loops (LU-1), three leader rules (DU-11), five refusal maps (DU-5), six promise queues (DU-12), two atomic writers (DU-7), and room bodies written twice with drifted limits (NS-4, NS-5).
- The test copies are ~2,200 lines (DU-18 to DU-33, LS-4, LU-12).

**Large files: about 40% of the biggest UI files is prose.**
- The splits that still pay are:
  - `routes.ts`'s 1,705-line `attachTables` closure (LS-3, BR-23);
  - `match.ts`: types, transport, reports, combat, payment (LU-2);
  - `RoomTableScreen`, 1,678 lines in one component (LU-7, BC-9);
  - `LiveBoard`'s ~60 hooks (LU-6).
- The server's large TS files never got CS-9's present-tense comment pass: `auto.ts` is 1,103 comment lines to 577 code lines (LS-5, ≈ −400).

**CI.** The deploy gate waits on unit shard 1, which runs on a 4-core claw with 2 workers (410–527 s). Shard packing ignores worker count (LU-3).

## Proposed waves

Each row is a hypothesis until its drafter re-measures it on the day's main. One wave at a time, at most 4 lanes, 3 h target.

| wave | theme | lanes | gated on |
| --- | --- | --- | --- |
| w159 | bugs, dead code, shape | A the format histories as one row per line + LS-9 + LS-6/DC-3 catalog exports · B room correctness: NU-2, DU-2's chat limit, DU-8, DU-3, DU-5, HG-5, DU-13 · C dead batch: DC-2, DC-10, LS-12, DC-16, NU-12, DU-7, DU-12 · D the CI gate: LU-3 shard packing by workers + LS-4/DU-4 `plainAnswer` | nothing |
| w160 | hosting is data | A HG-1 game list as JSON + `/api/external-games` · B HG-4 + NS-3 relay plugin into `apps/server`, standalone parity · C NS-4/NS-5 room bodies and the room-view schema in platform-wire, DU-9 · D NS-6/7/8 the relay kit's store, telemetry and room context, NS-2's rated rule | NS-2's rule |
| w161 | the platform room screen | A NU-1 one site `RoomRoute` · B HG-2 hosted create form in `RoomFront`, NU-8, NU-7 bundle switches · C NU-4 reconnect status for relay and the one reconnect loop · D LU-7/BC-9 `RoomTableScreen` split | NU-7 |
| w162 | splits | A LS-3 `routes.ts` · B LU-2 `match.ts` · C LU-6 `LiveBoard` · D LS-5 server comments + the code-history guard | nothing |
| w163 | server-run games (engine-sized, its own wave) | A NS-1 match socket + registry into game-server · B LS-2/DU-10 one seat-socket model · C DU-6 hash/PRNG to platform-wire | licence; one-tab rule |
| w164 | motion and input kit | A NU-5 effects + LU-4 `Box` · B LU-5 input primitives + LU-8 tile layout (BL-16) · C NU-3 frame watch + LU-10 presence · D NU-6/CS-1 platform CSS | licence |
| w165 | tests | DU-18…33, LU-12, LS-14, LS-13 | nothing |

Sweep II rows still open and on no wave (BR-8/10/11/15/16/18/19/20/22/26/27/29/30, BL-5/9–15/17–22, GU-2/6/7/8/10/11, MO-11's code half) fold into the wave that owns their file.

## For the operator

The tracker's recommendation is the first option in each.

1. **Licence:** may code we wrote, with no Forge-derived and no Magic content, move from GPL to MIT platform packages? Recommend yes, as one standing rule, file by file, after an authorship check. This unblocks w163 and w164 and the five sweep II rows.
2. **Release first:** cut prod from PPE's 7a0f94426 (after one match there) before any refactor wave lands, so the tournament runs on the code the e2e pass proved.
3. **Rated (NS-2):** a round moves ratings only with two or more signed-in people and no test accounts, the same for every game.
4. **One tab drives a seat (LS-2, DU-10):** Magic's rule for every game (the newest tab takes the seat; the old one is told). This changes bomberman.
5. **Leader (DU-11):** keep cardtable's rule (the lead stays with its holder) as a `keepLeader` option on the shared record.
6. **Hosted bundles honour Card motion / Screen shake / Ambient and sound (NU-7):** yes, per the 11-21 ruling.
7. **Own-server games' seats (HG-3):** cardtable seats nobody for a game that runs its own room (≈ +3), rather than a three-repo protocol change.
8. **Hosted games in prod, and the Experimental gate (HG-2):** the prod flag is hadoku_site's one line. Recommend keeping it behind Experimental until bomberman's page serves.
9. **Chat (DU-2):** the rate limit goes in regardless. Recommend no "joined/left" lines, and watchparty's timings.
10. **Built decks (DC-8):** add a Delete control (the route and the 200 cap exist).
11. **Keep or delete:**
    - delete: the leader add/remove-table routes (BR-6, −110), the stop-policy env override (DC-4), the number-type room setting (DC-6), the music-review list route (DC-7), the stress soak scripts (DC-14), the undelivered trim kit (DU-14, −868 docs);
    - keep: the Challenge room (DC-5), if prod's wrapper sets it.
