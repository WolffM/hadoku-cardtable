# paths-client: refactor findings

Scope: every way a board or match reaches a person, client side (`games/magic/ui/src` play/, play/live/,
replay/, front/, screens/, components/; `packages/game-ui`; `apps/ui` routes). Read-only, in the scan checkout
`.claude/worktrees/refactor-scan-2` (e0b1c4dae). Paths are relative to `games/magic/ui/src/` unless they start
with `packages/`, `apps/`, `e2e/` or `games/magic/server/`. Nothing was built or run.

**Headline: the board pipeline is already a single parameterised path.** There is one `<Board>` mount
(play/live/LiveBoard.tsx:3347) and one `LiveMatch` model. One frame applier, `deliverFrame`
(play/live/match.ts:1660), serves the live stream and replay playback, and one perspective function,
`viewerPlayerIdOf` (match.ts:2019), decides which side is at the bottom. Every surface (seat, watcher,
replay, front-page card, embed, tournament watch) mounts the same `LiveBoard` over a `LiveMatch` fed by a
different transport. So the "slight variations" the operator suspects are not two board stacks. They are
at the **edges**:

- three ways *into* a match, warm or cold;
- a front-page card that joins as whoever is looking;
- a replay that never hears one of the four streams a watcher hears;
- three boolean flags for one three-valued role;
- three reset recipes.

Those are the findings.

## The pathways (entry → data source → chain to pixels)

| # | pathway | entry (file:line) | data source | chain |
|---|---|---|---|---|
| 1 | live seat | apps/ui/src/screens/Screen.tsx:115 `#/match/<id>` → screens/MatchScreen.tsx:100 | socket.io, `pacedMatchTransport(socketIoMatchTransport())` (MatchScreen.tsx:85) | `openMatch` → `startMatch` (match.ts:1431) → `fetchSnapshot('join')` (3543) → `adoptSnapshot` (3678) / `ingest` (3893) → `deliverFrame` (1660) → `applyFrame` → `redraw` (3832, `adaptView`) → `LiveBoard` (LiveBoard.tsx:2087) → `Board` (3347) |
| 2 | live watcher / spectator | same route; the server's `claim` says `match-full`, so the seat is `WATCHER_SEAT` (games/magic/server/src/play/socket.ts:1087-1092) | the watcher channel; `forge:role watcher` → `adoptRole` (match.ts:1991) sets `spectator`+`watcher` | as 1, plus `WatcherStatus`/`WatcherLeave` (LiveBoard.tsx:3315,3476); hands face up via `adaptView({watcher})` (adapter.ts:2257-2260) |
| 3 | seat taken by a newer window | same route, `forge:role elsewhere` | — | `liveStatus` → `'elsewhere'` (LiveBoard.tsx:950) → the gone page with Play here (3195-3235); `onPlayHere` → MatchScreen re-opens (MatchScreen.tsx:104,149) |
| 4 | rejoin after reload / reconnect | same route; the join carries `tabId` (match.ts:3571) | socket | `connect` → `fetchSnapshot('join')` (1502-1512) → `adoptSnapshot` |
| 5 | restart turn / undo / JVM-loss restore | `restartTurn` (match.ts:2610) from LiveBoard.tsx:3566,3579,3888 | the server `registry.restore` gives a new epoch (games/magic/server/src/play/match.ts:707-709,775-829) | `ingest` sees `epoch-change` (match.ts:3926) → `discardLocal` (4426) → resync → `adoptSnapshot` |
| 6 | server restart (adopt, same epoch) | — | socket drop | `watchRestart` (1491) → `rejoin` → `adoptSnapshot` |
| 7 | hand-off from a room (Ready, pairing, Rematch, bot, room list) | `followMatchOnce`/`openNewMatch` (play/live/matchStart.ts:27,36) → `enter` (152) | the warm handle, `matchOpener.open` = `openMatch` (MatchScreen.tsx:92) | the board is opened before the route changes; `takeWarmMatch` (MatchScreen.tsx:108) adopts it |
| 8 | practice vs AI | `startVsBot` (screens/tables.ts) → `openNewMatch` (magic-room-ui.tsx:3158) | as 7 | as 1 |
| 9 | Reset game (leader) | `useFollowReplacedGame` (screens/matchFollow.ts:30) → `navigate(next, {replace})` (:43) | **cold**: a new `openMatch` on the route | as 1. Not through `enter`: **PC-2** |
| 10 | table door: Return / Watch, tournament watch | screens/tableDoor.ts:62-69 (`doorGo`), PodBracket.tsx:187-192, TablePage.tsx:140 | Enter goes warm (`openNewMatch`); Return and Watch are a plain `href` (**cold**) | as 1 or 2 |
| 11 | replay page | Screen.tsx:117 `#/replay/<id>` → replay/ReplayScreen.tsx:192 | recording, `fetchReplay` → `readyPlayer` (replay/load.ts:541) → `createReplayPlayer` (replay/player.ts:262) → `replayMatch` (match.ts:4518), `NO_SERVER` transport | clock tick → `fold(…,'here')` → `deliverFrame`; seek → `fold(…,'start')` (`discardLocal`+`foldFrames(history)`) → `ReplayBoard` (`key={seeks}`, replay/ReplayBoard.tsx:16) → `LiveBoard` → `Board`; `TransportBar` |
| 12 | replay cursor / held card / table layout | replay/player.ts:299-352 | `data.presence`, `data.relays` delivered through the replay match's `on` | presence.ts `onEcho` (1481), `REPLAY_HELD_EVENT` (presence.ts:884-893), arrangement-sync / placed listeners |
| 13 | front-page card, live | front/LiveSlot.tsx:74 → front/FeaturedMatch.tsx:209 | `startMatch({followTurn:true, transport: heldTransport(socket)})` (FeaturedMatch.tsx:253-255); **the join is an ordinary one: PC-1** | `LiveBoard roomId={null}` inside an `inert` frame (312); camera follows `viewerPlayerIdOf` |
| 14 | front-page card, replay | FeaturedMatch.tsx:262-283 | `featuredReplay` → `readyPlayer(data,{loop,followTurn,skipIdle})` | `ReplayBoard` (312) |
| 15 | game over / result | LiveBoard.tsx:3902-3903 | `useGameEnded` + `useAfterTheBoard` (2117) | `GameResultScreen` (play/live/series/GameResultScreen.tsx:590) or `MatchEndedNotice` (:522); both use `useMatchExits` (:492). Drawn for seats, watchers, replays and the front card |
| 16 | sideboard between games | magic-room-ui.tsx:2857-2866 `TableSideboard` | room tables API | the same `SeriesSideboardPanel`/`SeriesEnterNext` the result screen draws (GameResultScreen.tsx:393,442) |
| 17 | embed (inside watchparty) | apps/ui/src/embed/EmbedApp.tsx:94 → `Screen` | as 1/2/11 | the same switch |
| 18 | draft watch | components/DraftScreen.tsx:567-568 | draft socket; `view.viewer.kind` ∈ seat/watcher/spectator | `PackView`/`PoolView`, `SpectatorNotice` (765). Already a tagged union |
| 19 | tables page live summary | screens/TableCard.tsx:93-115 | `TableGameLive` (turn, life, hand) from the room body | not a board |
| 20 | room link preview | games/magic/server/src/http/preview.ts | server SVG→PNG | faces only, no board |
| 21 | stats "Watch" | stats/magic.tsx:37-45 | `#/replay/<id>` | = 11 |
| 22 | test drivers | play/live/game-driver.ts:71, jvm-harness.ts, replay-server.ts (test only); e2e/promo drives real seats | — | the same `LiveBoard` |

The old fixture harness pages are gone (MU-21 done; `apps/ui/src/play/` no longer exists).

## Findings

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
|---|---|---|---|---|---|---|---|---|
| PC-1 | truth (bug) | front/FeaturedMatch.tsx:5-12,253-255; play/live/match.ts:3571; packages/shared/src/match-wire.ts:198-201; games/magic/server/src/play/socket.ts:1087-1123 | The front card joins the featured match with an ordinary `forge:join`: matchId and this tab's id, nothing that says "watch". The header's premise ("a socket with no seat lands on WATCHER_SEAT by construction … nothing here that claims one") holds only for a non-participant. When the viewer plays in the featured match, `match.claim(participantId)` returns their own seat. In the **same tab** (they went to the lobby mid-game), the card becomes the seat (`tab-rejoined`, role `player`): its `LiveBoard` then auto-answers asks (LiveBoard.tsx:2175-2185), sends stop preferences (2995-2997) and draws prompts inside the inert card, and the seat reads as present to the opponent. In **another tab**, the join is refused with `session-elsewhere` and the card shows a refusal. Neither case renders the watcher view the card was built for. | featured.ts filters AI and testing rooms, not the viewer (games/magic/server/src/play/featured.ts:66-76); LiveSlot passes the pick unchanged (LiveSlot.tsx:74). e2e/fp-featured.spec.ts tests only a third visitor (carol). | One parameter: `MatchRequest.watch?: true`. `LiveMatchOptions.watch` puts it on the join; the server seats `WATCHER_SEAT` without `claim` when it is set; FeaturedMatch passes it. Add a spec in which alice opens `/` while she plays the featured match. | +8 | low | likely (by reading; not reproduced) |
| PC-2 | paths (bug) | screens/matchFollow.ts:43; play/live/matchStart.ts:19,27-33,152-195; screens/magic-room-ui.tsx:1926-1931; screens/tableDoor.ts:67-69; front/FeaturedMatch.tsx:300 | `enter` (matchStart.ts:152) is documented as how "every way into a new match … walk[s] the same way": warm handle, room pre-asked, `followed` marked. The Reset path skips it: `useFollowReplacedGame` calls `navigate({kind:'match'})` itself. So (a) the reset game opens **cold**, the "Connecting…" shell `enter` was written to remove. (b) The new match id never enters `followed`, so in a plain room a player who presses Back to room after a reset of game 1 is carried straight back in: the room computes `firstGame` (series.games still empty) and `followMatchOnce(new, false)` finds it unfollowed. The original game 1 does not do this. (c) No `g.match-start` for a game that "restarts from scratch". The table door's Return and Watch, and the front card's Watch link, are also plain `href`s, so they are cold too. | read all five sites; a pod is not affected, because `firstGameToFollow` reads the server's `entered` (tableDoor.ts:42) | One entry: `enterMatch(matchId, { sound, replace })` in matchStart.ts. matchFollow calls it (sound: operator's call). Doors keep their `href` for a new tab and gain `onPress` (TableCard already supports `onPress`, TableCard.tsx:68). Add a spec: reset game 1, press Back to room, expect to stay. | +4 | low | likely |
| PC-3 | paths (divergence) | play/live/match.ts:1431-1528 (startMatch's listeners) vs 4518-4555 (replayMatch); 4470-4485 (`ReplayFaces`); replay/player.ts:238-253 (`replayFaces`), 299-321; games/magic/server/src/play/recording/recorder.ts:113,268-280; packages/shared/src/relayed.ts:15-19 | A live watcher hears four streams: frames, `forge:seats`, `forge:role` and art. A replay hears frames and the three relayed table events, but **never `forge:seats`**. The recorder keeps only the final roster (recorder.ts:268-280). Everything `adoptSeats` sets is therefore missing from every replay and from the front card's replay: the **coin toss** (LiveBoard.tsx:3739,3874), the **chess clocks** (adapter.ts:2265 → Board.tsx:3660), the **"Waiting for X…" line** (LiveBoard.tsx:3285-3298) and **away** marks (827). A watcher sees them all. The roster itself is rebuilt by a second, hand-written path: `ReplayFaces` → `restoreSeats` instead of `adoptSeats`. | `RELAYED_ECHO_SCHEMAS` holds placement, arrangement and placed only; `replayMatch` registers no seats listener | Record each watcher-safe `forge:seats` emission as a timed line, as relays are. The player delivers it through the replay match's `on`, as it delivers relays (player.ts:303-310). Extract startMatch's watcher-relevant listeners into `listen(match)`, shared by both. `replayFaces` stays only as the "faces as they are now" override (`people`). Old recordings keep today's behaviour. | +15 (server +10, client +5) | med (recording format; old files) | verified (divergence) |
| PC-4 | param / truth | play/live/match.ts:1037-1074 (three fields), 1382-1386, 2001-2007, 4533-4534; LiveBoard.tsx: 70 lines read `spectator`, 15 `watcher`, 3 `followsTurn`; dead conditions at 3533, 3543, 3564, 3577, 3599; 2282 (`tells`) | One wire value, `forge:role` ∈ player/elsewhere/watcher, is stored as three booleans that must agree: `spectator = role !== 'player'`, `elsewhere`, `watcher`. So `spectator ≡ watcher ∨ elsewhere` everywhere (adoptRole 2001-2003; replayMatch sets two of them). `elsewhere` never draws a board (early return at 3195), so **inside every drawn board `spectator ≡ watcher`**. The five `disabled={spectator …}` inside `{!watcher && …}` blocks (control box 3533-3599) can never be true. Two surfaces have no name at all. A replay is "watcher + `NO_SERVER` + `stats.snapshots === 0`" (`tells`' `seated`, 2281-2282, is what keeps it silent). The front card is "watcher + `followsTurn`", and its chrome (WatcherStatus, WatcherLeave, tells) is decided by reading the data model's `followsTurn`. match.ts gates on `.watcher` (1608, 2494, 2523, 3999) while LiveBoard gates the same intent on `spectator`. | read adoptRole, replayMatch, liveStatus and both `!watcher` blocks | `match.role: MatchRole['role']` (the wire's own type) plus `match.source: 'socket' \| 'recording'`, set by `replayMatch`. The 70 `spectator` reads become `!acts` (`role !== 'player'`), and `tells` reads `source`. Drop the five dead conditions. `followsTurn` stays: it is perspective, not chrome. The draft side already models this as one union (`DraftView['viewer'].kind`, draft/table.ts:101-104). | −20 | med (watcher e2e: room-hub, turnover, w131c-watcher-arrows; 31 test sites) | verified |
| PC-5 | dup | play/live/match.ts:3698-3718 (adoptSnapshot), 4426-4453 (discardLocal), 4538-4551 (replay seek) | Three hand-written "board from scratch" recipes. `adoptSnapshot` and `discardLocal` each re-list the same 12 resets (says, rolls, flips, hits, faceHits, over, finished, ended, losers, lost, endedBy, `unspend`). The `foldSay` loop over a history is written twice (3718, 4547). The seek's `match.reveal = null; match.revealed = null;` (4542-4543) are dead: `discardLocal` → `dropOpenInput` → `dropForgeInput` already nulls both (4394-4395). | read all three; MU-4 (the dropOpenInput half) landed in 28246a63a, and this is the rest | `forgetGame(match)` holds the 12 shared resets, called by both. `foldHistory(match, frames)` = `foldFrames(…,'history')` + the says loop, used by the snapshot and the seek. Delete 4542-4543. | −16 | low | verified |
| PC-6 | dup | replay/ReplayScreen.tsx:206-239; front/FeaturedMatch.tsx:262-283,285-290; replay/load.ts:541 | The replay lifecycle is written twice: fetch → `readyPlayer` → if unmounted, `closeMatch`+`clock.dispose` → `play()` → set state; cleanup closes and disposes. They have already diverged: ReplayScreen `.catch`es a failure and reports `load-failed` (227-231). FeaturedMatch's `void featuredReplay(…).then(async …)` has no catch around `readyPlayer`, so a throw becomes an unhandled rejection. `settle` is then never called, and the slot keeps its skeleton for the page's life: `drawn` stays null (LiveSlot.tsx:57-65). | read both; `featuredReplay` catches only the fetch (load.ts:573) | `useReplayPlayer(load, options)` → `{ player, error }`, owning open, close and the report; both screens call it. FeaturedMatch's effect splits into this and its live half. | −18 | low | verified (dup); suspect (that a recording that throws reaches it) |
| PC-7 | truth (operator decision) | play/live/LiveBoard.tsx:1877-1888 (`gameOutcome`), 3902; play/live/series/GameResultScreen.tsx:590-623,895-918; e2e/turnover.spec.ts:55-61 | The result screen is the seat's, shown unchanged to watchers, replays and the front card. Its title is Victory/Defeat **for whoever is at the bottom**: for a watcher that is the side they flipped to, and for a replay seat 0's side or the remembered one. Rematch is drawn disabled for a watcher (pinned by turnover.spec.ts:61) and also for a replay (no room). A watcher's result screen also starts the room/table polling loop (`roomFeed().follow`, 734) for a table it has no seat at. | read `gameOutcome`, `rematchOf` (179-190) and the effect | If watchers should read "<name> wins": one `watcher` branch (title from `lostPlayers`, exits only, no table follow). Otherwise leave it, and note in the code that it is deliberate. | +6 / 0 | low | verified (behaviour); the intent is the operator's |
| PC-8 | truth | screens/magic-room-ui.tsx:2738-2741, 2756; screens/tables.ts:200-206 (`RoomPlayer` has no member id); packages/shared/src/room-view.ts:121-126 (`seats`: member ids by seat); screens/pod/PodLobby.tsx:152, pod/PodSpectators.tsx:31, packages/game-ui/src/seats/platform.ts:91 | Who is a spectator, and whose face and crown a seat draws, are decided **by display name** in the 1v1 room. The face (2738), the crown (2739), Make leader (2740-2741) and the spectator list (2756) all join a seat to a member with `m.name === player.name`. Every pod path and the platform join by member id. Two members with the same name: one vanishes from Spectators, a seat shows the other's face, and Make leader can go to the wrong member. Players auto-get "Player NNNNN" and can rename. | read the four sites; `RoomView.seats[player.seat]` is the member id, and it is already on that screen (`view`) | `memberAt(player.seat)` via `view.seats`, and filter spectators by `!view.seats.includes(m.id)`, as PodLobby does | 0 | low | likely (the bug needs a name collision) |
| PC-9 | param | play/live/LiveBoard.tsx:3226-3233 (the gone page: room, else lobby); play/live/series/GameResultScreen.tsx:492-516 (`useMatchExits`: Back to room plus Main menu, which leaves the room); play/live/WatcherStatus.tsx:77-79 (`leaveTo`: `cameFrom`, else room, else lobby) | Three rules for "off this match". A watcher whose match ends sees `useMatchExits`; a watcher whose match is *gone* gets the gone page's link, which ignores `cameFrom`; a watcher mid-game gets `leaveTo`, which honours it. | read all three | one `matchExit(roomId)` = `leaveTo`, used by the gone page and by Back to room for a watcher | −5 | low | verified |

## PC-1: the front card is a join, not a watch

The card opens a real `LiveMatch` the way `#/match/<id>` does (FeaturedMatch.tsx:253-255). That is
the right reuse. But the join is the *seat* join, and the server decides the role from who you are:

1. A non-participant gets `match-full` and so `WATCHER_SEAT` (socket.ts:1087-1092).
2. A participant gets their own seat (`claim` → `seatOf`). Through the session gate
   (socket.ts:1095, packages/game-server/src/room/session.ts:71-74) this ends one of two ways:
   - same tab: `tab-rejoined`, and the card is the seat;
   - another live tab holding the room: `session-elsewhere`.

So the card works for every viewer except the two players of the game it shows, who are the likeliest
people to have it open. The fix is a parameter the protocol lacks: "I am here to watch". It is a
one-field schema change on a `.strict()` object (match-wire.ts:198-200), so client and server must ship
together. A server that receives an unknown key refuses the join as malformed, so the server goes
first. Server-side and out of this area, but adjacent: `claim` hands any durable identity the first
unowned human seat (packages/game-server/src/play/match/shell.ts:455-457). A featured match with an
unclaimed seat would seat the visitor even with this fix, unless `watch` skips `claim` entirely, as
proposed.

## PC-2: one way into a match

`matchStart.ts` already is the parameterised "walk into a match". Four callers go around it:

| caller | file:line | route |
|---|---|---|
| Reset follow | screens/matchFollow.ts:43 | `navigate(next, { replace: true })` |
| door Return | screens/tableDoor.ts:67 | `href` |
| door Watch | screens/tableDoor.ts:67 | `href` |
| front card Watch | front/FeaturedMatch.tsx:300 | `href` |

All four are cold. Only the Reset follow also skips `followed`, and that is the part that changes
behaviour. The rule "whoever goes back to the room from it stays there" (matchStart.ts:21-25) holds
for every game except one that was reset. A spec should come first: reset game 1 in a plain 1v1 room
(e2e/w83c-leader-tools.spec.ts already performs the reset at :155-165), then press Back to room, and
expect no navigation.

## PC-3: what a replay cannot show

The replay path is a faithful watcher in every respect except the seats stream. The player already
has the right shape for it: every non-frame event reaches the board through
`replayMatch(…, { pointers: { on } })`, and relays come due by time (player.ts:346-352). Adding
`forge:seats` as one more timed line would turn on the clocks, the coin toss and the waiting line in
replays without touching LiveBoard. It needs an operator ruling first: should a replay show the
chess clock and the coin toss? It grows the tree. That is justified only if the answer is yes.

## PC-4: name the role

Today a reader has to prove `spectator ≡ watcher` inside the board from three files
(match.ts:2001-2007, 4533-4534; LiveBoard.tsx:950, 3195), and to know that a replay is silent because
it never completes a snapshot. Storing the wire's own role, plus where the frames come from, removes
both proofs. It deletes the five conditions that can never fire and shrinks the three doc blocks to
one. It is a rename across about 70 sites in LiveBoard.tsx and 31 test sites. The line count is small;
the gain is clarity, and replay becomes a named mode rather than an emergent one.

## Checked and NOT a finding

- **One board mount, one applier, one perspective.** `<Board` appears only at LiveBoard.tsx:3347.
  `LiveBoard` is mounted by MatchScreen.tsx:149, ReplayBoard.tsx:16 (which FeaturedMatch.tsx:312 also
  uses) and game-driver.ts:71 (test only). Live `ingest` and replay `fold('here')` both end in
  `deliverFrame` (match.ts:1660). `viewerPlayerIdOf` (2019) feeds `redraw`, the presence host
  (LiveBoard.tsx:3064) and the front camera (FeaturedMatch.tsx:129-133).
- **Hidden information on the client** is one rule: adapter.ts:2257-2260 (`watcher || shownTo`), with a
  replay built as a watcher (match.ts:4534). `draft/hiddenInfo.ts` is a test-side audit of draft
  payloads, not a second rule.
- **Reconnect, reload, restart turn, JVM restore, server restart, hand-off, practice vs AI, tournament
  watch, embed** all reach the board through `startMatch` → `fetchSnapshot` → `adoptSnapshot` and the same
  route switch (apps/ui/src/screens/Screen.tsx:114-117; EmbedApp.tsx:94). A restart turn is an epoch
  change on the client (match.ts:3926-3931), the same path as a JVM restore.
- **Result surfaces:** `GameResultScreen`, `MatchEndedNotice` and `TableSideboard` already share
  `useMatchExits`, `SeriesSideboardPanel` and `SeriesEnterNext` (GameResultScreen.tsx:393-516).
  `GauntletResult` is a series summary, not a game result.
- **Two filters for whose pointer is drawn:** replay/player.ts:325 and presence.ts:1129-1132 encode the
  same rule. The replay's copy also gates the held-card channel (`hearHeld`, player.ts:327), so it is
  not removable. One line each.
- **Two transport decorators** (front/held.ts pause buffer; play/live/pace.ts pacer) do different jobs.
  The front card is deliberately unpaced.
- **MatchScreen and ReplayScreen shells** (`useChromeShell('match')` + `.shell--match` div) are one
  line each.
- **The front card's live path passes no `report` and no `staleBuild`** (FeaturedMatch.tsx:255), unlike
  MatchScreen.tsx:83-88. Read as deliberate: a front-page visitor is not a player in trouble, and a
  reload of the lobby for a newer server is not wanted there. Worth a comment, not a change.
- **Draft spectators** already use a tagged union (`viewer.kind` seat/watcher/spectator). The pod's
  spectator derivation `membersHere(…).filter(!podPlayers(pod).has(m.id))` appears twice
  (PodLobby.tsx:152, PodSpectators.tsx:31), one line each, feeding two different visuals the operator
  asked for (a quiet line vs an avatar row).
- **Tables page, room link preview, stats Watch:** a summary from `TableGameLive`, a server-rendered
  face card, and a link to `#/replay`. None draws a board.
- **Covered elsewhere:** the server's watcher-frame copy in the rebuild (MS-31); the replay rebuild
  itself (MS-1); replay tick scan cost (PF-25); `REPLAYS_ON` (MU-19); the harness pages (MU-21, done);
  the snapshot/dropOpenInput reset (MU-4, done in 28246a63a; PC-5 is the remainder).

## Count

truth 4 (PC-1, PC-7, PC-8, plus the truth half of PC-4) · paths 2 (PC-2, PC-3) · param 2 (PC-4, PC-9) ·
dup 2 (PC-5, PC-6). Net if all are taken: about −20 lines (PC-3 and PC-1 grow; PC-4, PC-5 and PC-6 shrink).
The value is in the four behaviour divergences (PC-1, PC-2, PC-3, PC-6's missing catch), not in lines:
the client has no second board pipeline to delete.
