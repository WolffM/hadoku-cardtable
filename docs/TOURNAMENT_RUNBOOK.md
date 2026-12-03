# Tournament runbook (Sunday 2026-11-29)

Who can fix things: the room's **leader**, and anyone the edge names **wife** or **admin** (an
*operator*), in any room, without being its leader, a player or even a member. Friend and member
cannot. Everything below is the **⋯ on a live match** in the room's bracket (`#/room/<id>`), or a
**seat chip's button** in the lobby before the seats lock. Every press, done or refused, is an
`admin-act` server event naming who did it and their tier (a seat chip's only when an operator
presses it, as `seats-remove`, `seats-bot`, …):

```sh
K=$(node -p "require('./.devvault.local.json').key")
curl -s -A "Mozilla/5.0 hadoku-agent" -H "X-User-Key: $K" -H "X-Hadoku-Install: $(cat ~/.config/hadoku/install-id 2>/dev/null)" \
  "https://hadoku.me/health/api/service-events?service=cardtable&since=2026-11-29T00:00:00Z" | grep admin-act
```

An operator who is not in the room joins it first (open the link). **In the lobby, entering seats
you: press the open slot in the spectator row (labelled "Spectate")** before anyone readies, or you
lock in as an entrant.

## Before the pod

- **A few minutes before Start draft, open the pod room's settings and choose its pool** (or choose it
  again). That runs the pool's card check in the pool JVM, which pages it back in. Cheap insurance:
  a pool JVM with over a gigabyte swapped out still dealt 8 boosters in under half a second
  (measured 2026-11-28), and since that day's fix an idle pool JVM keeps its live set paged in and a
  deal waits out a JVM still working on it, up to 90 s. Within a minute of a restart, the pool JVM
  is still booting and walking every set: wait for it.
- **Start draft answers "could not deal the realistic round(s)…"**: press it again. Nothing was
  dealt. Then read `grep -h -E 'pool-(call-slow|spawned|stderr)|sets-warm' ~/.pm2/logs/cardtable-out.log | tail`.

## Read a match first: softlock or slow player?

⋯ on the match opens on how it stands: **Turn N**, one row a seat (the seat whose turn it is bold;
a name in the danger colour has left), what Forge waits on that seat for (`declareBlockers`,
`chooseCards`…) with how long it has waited, that seat's **⏱ clock**, and **↻** how long since the
table last moved.

- **Slow player:** the wait is on a seat that is here, and its ⏱ is running down. Leave it: at
  zero the clock loses them the game by itself.
- **Softlock:** a long wait, ↻ climbing, and the player says they cannot act (nothing to click,
  or clicks do nothing). Go to *Softlock*.
- The server log has the rest: `grep <matchId> ~/.pm2/logs/cardtable-out*.log | grep -E 'openAsks|ask-forwarded|act-unanswered'`.

## The emergencies

| Emergency | Fix |
| --- | --- |
| **A player's screen shows nothing to do, but the game doesn't move** (seen after a server restart: Forge waits on a question the screen never got) | ⋯ → **Re-send asks**: Forge sends every question it is waiting on again, and the server sends each seat everything it holds for it. Nothing in the game changes. Open ⋯ again: a question Forge waited on that the server had never sent the seat is named on that seat's row in the danger colour, so you can see that was the cause. Nothing named does not mean nothing was lost: a question the server sent but the page dropped is not named, and Re-send asks fixes it all the same. Still stuck: **Restart turn** below. |
| **Softlock** (a game will not move) | ⋯ → **Restart turn**: the game goes back to the start of the current turn on a new JVM, same match, nobody's clock rewound. The board is back once that JVM has booted: about 10 s, up to a minute on a busy host (the server's own bound on a start). Refused when that turn cannot be restored exactly (it names what, e.g. `token`): then **Reset game** (the same game again from its start, the series score stands) or, if the players agree who would have won, **Game to ‹player›**. The game before a restart is kept as its own replay, linked under the state rows (`#/replay/<matchId>-e1`). |
| **No-show before the lock** (sat down, never readies, so the field never locks) | The seat chip's **Bot** (the AI takes the seat; the field is fixed once everyone left is ready) or **Remove** (seat freed for someone else). An empty seat: **Close** it. |
| **A drafter stops picking mid-draft** (closed the tab; the pod waits on them) | Someone who **leaves the room** is picked for by the draft bot at once. Still in the room but gone: from the console below, `api('draft/pick-for', { memberId: ID })`: the draft bot picks for their seat now and at every pick until they reconnect to the draft (or `{ memberId: ID, on: false }`). Or turn the pick timer on for everyone: `api('draft/timer', { on: true, speed: 1 })` (speed 0.25–4; higher is faster), and a gone seat's pick falls to the bot when its time runs out. |
| **No-show after the lock** | ⋯ → **Match to ‹opponent›** (this match only; they are paired again next round), or **DQ ‹player›** (this match lost and every later pairing of theirs a bye for its opponent; they stay in the standings, marked). |
| **Disconnect mid-match** | Wait out the rejoin grace (their name turns the danger colour when they are gone). Back: they reopen the table link and press **Return to game**. Not back: **Match to ‹opponent›**, or **DQ** if they are gone for the day. |
| **Wrong result, this round still playing** | ⋯ → **Match to ‹right player›**: a finished match of the current round is corrected in place; the standings follow. It is scored as a forfeit, as the confirm shows: 2 games to them, the other keeping a game they won (a wrong 0–2 becomes 2–1). The match points are right; for the exact games, `set` them after the event (next row). One game wrong in a match still going: **Game to ‹player›** for the game in play, or **Replay match** (0–0 again, no result). |
| **Wrong result, round already paired past** | Refused in the room ("that round is over"). After the event: `npx tsx games/magic/server/src/cli/tournaments.ts show <id> --site prod`, then `set …` without `--write` (dry run), check it, then again with `--write`. Never hand-edit `tournaments.json`. |
| **A match crashed** (board says the game ended, the table still says playing) | ⋯ → **Restart turn** (failover from the turn's snapshot); no snapshot: it restarts the game. Nothing in play: **Reset game** and the players re-enter from the table page. |
| **A player lost clock time to a crash, a failover or a ruling** | ⋯ → **+3 min ‹player›**: three more minutes on that player's clock, at once, no confirm (press again for more). **Pause clock** stops both clocks while you sort something out; **Resume clock** lets them run again. A paused clock draws pause bars on both boards and in the ⋯ rows (⏸). A pause survives Restart turn and a failover; a server restart forgets it, so pause again after one. |
| **A player has not come to their match** | With Room settings → **Clock start** on *Clock starts when both players are at the table* (the default), neither clock runs until both players have opened the game, so nobody loses time waiting; give the absent player a game loss yourself (⋯ → **Game to ‹player›**). With *Clock starts when the match is ready*, the clock runs a minute after the round starts whether they came or not. Set it before the round: it is frozen while a game is in play. |
| **The event should end early** (late, people leaving, nothing left to decide) | **End after this round**, beside *Round N of M* on the hub (the leader's or an operator's), then confirm. The round in play becomes the last: nothing in play stops, and the podium and standings come as soon as its last match ends, as after a planned last round. Mind a round that would have been a final: two undefeated players crowned on tiebreakers never met. It cannot be taken back. |
| **The leader left** | An operator's seat chip **Make leader** on someone in the room; until then an operator has every leader tool anyway. |
| **Server restart** (pm2 restart, a deploy) | **Restart only between rounds, and if you can wait, once the round's last game has been over for 10 minutes.** A restart freezes every board for about 1 s per 4,500 recorded lines of the games live or finished in the last 10 minutes: on Sunday about 5–6 s. Right after most of a round's games have ended it can run 15–20 s, because finished games still in their grace are taken back first. Measured on PPE 2026-11-28: 26 matches, 93k lines, 18.3 s, with the 6 live ones alone about 5 s; 18 matches, 8.3 s; 42 under soak load, 26.3 s. On the page it is short: in one claw match, the server was back at 1.25 s and the seat's ask was offered again at 2.0 s. Then each game resumes exactly where it was; rooms and brackets persist. A game that could not be adopted lets its table go with no result: the players reopen the table link and the same game starts again, the score standing. Prod changes only through `release.yml`; do not cut a release mid-event. |
| **Whole room wrong** (not a tournament yet) | The leader's **Reset** beside Close in the room (an operator: `api('tables/reset', {})` below). A tournament under way can only be closed. |

## A claw fails mid-match (failover)

Matches run on the claws (claw-8, claw-9, then claw-10; hokon only in an emergency). When one stops
answering, its matches move by themselves. Nobody needs to press anything for the common cases.
Measured on scratch claws, 2026-11-28 (`scripts/stress/hosting/failover.spec.ts` and tourney-blb's
`12p claws` field):

| What broke | Discord says | How long the board is frozen | Where the game comes back |
| --- | --- | --- | --- |
| A claw's agent dies or its link goes silent | 🚨 **Failover: claw-N** — moved K: m-… → claw-M (restored at the start of turn T) | ~9 s (the 10 s heartbeat window) | the **start of the current turn**, on another claw |
| A match's JVM dies | 🚨 **Failover** as above | under 1 s | start of the current turn, another claw |
| The server froze for >90 s (hokon busy) | 🔁 **Fenced: claw-N** — "this server was silent, not the claw" | as long as the freeze, plus <1 s | start of the current turn, usually the same claw |
| The server restarted (deploy, pm2) or crashed | nothing, or the deploy | a few seconds; "Reconnecting…" | **exactly where it was** (nothing is rewound) |
| A claw's disk filled | nothing | none | the game goes on |

**What a player sees.** The board stops answering for those seconds, then comes back by itself
**without reloading the page**: the same match, the same opponent, the clock where it was. After a
failover or a fence the game is **back at the start of the turn** it was in: a land played this turn
is back in hand, a spell cast this turn is back in hand and its mana untapped, an attack is undone,
and whoever was active draws the same card again. The page does not say so: tell the players at that
table, if they ask, *"the server moved your game; it went back to the start of the turn, play the
turn again."* Nothing is lost from earlier turns (life, counters, tokens, Auras and Equipment,
graveyards, exile, library order).

**What the admin does:**

1. **Nothing, if the table is moving again.** Open ⋯ on the match: **Turn N** and ↻ ticking over
   means it recovered. The pairing's result is recorded when the game ends, as usual.
2. **A player says their screen is stuck after the move:** ⋯ → **Re-send asks** first, then
   **Restart turn** (see *The emergencies*). The page never needs a reload; if a player reloaded
   anyway, they reopen the table link and press **Return to game**.
3. **🚨 Match lost** (no claw and no backstop could take it), or the board says the game ended while
   the table still says playing: ⋯ → **Restart turn**; refused or no snapshot → **Reset game** (the same
   game from its start, the series score stands). Never award a result nobody played out unless both
   players agree (**Game to ‹player›**).
4. **A player sees "Play here instead?" on the only tab they have open** (seen once, right after a
   server restart, on a player whose game had been re-attached): they press **Yes**; it takes the room
   back to that tab and nothing is lost.
5. **The same claw keeps failing:** it is already quarantined (no new matches) until it passes a
   canary. Nothing to do on Sunday; note the alert times for the operator.
6. **One `count:short` page in Discord** ("fleet-manager serves 3 of the 4 units we asked for"). On
   Sunday claw-8/9/10 and hokon are held out of CI (lease drain). If every claw is unable to take a
   match and hokon is the backstop, the server asks fleet-manager for a 4th claw, which the hold
   refuses; after 5 min Discord gets this one page. If every table is playing, ignore it. If a table is
   waiting for a host, award or reset it as in the *Softlock* and *A match crashed* rows: ⋯ → **Game
   to ‹player›** or **Reset game**.

**What can be lost in a turn-start restore**, in Bloomburrow terms: this turn's plays (above), an
"until end of turn" effect, and anything on the stack. ⚠ On pin 706507109 an **Offspring token copy**
comes back as a plain 1/1 body without the copied creature's abilities (the turn's snapshot names it
`token`); fixed by fork 83886be5 once that pin is deployed. Until then, if a failover hits a table
with an Offspring token on the board, the players may agree to treat the token as having its
abilities, or use **Reset game**. ⚠ Also until a release carries fork pin c2f7baaf: a **stolen
creature or token** restored by Restart turn or a failover may come back summoning sick for the turn:
award the game or reset it if that mattered. Both ⚠ lines go once the operator's release has the pins.

**Some turns cannot be restarted.** When the game holds something the turn's save cannot keep (on
PPE's Bloomburrow soak, about 1 match in 7: a token copy on the board), a player's **Restart turn** is
not offered, and an admin's ⋯ → **Restart turn** answers "this turn cannot be restored exactly"
with what it is. Then use **Reset game**, or **Game to ‹player›** if both players agree. A failover
on such a turn still restores the board, without that token's abilities: look at the board with both
players, and award the game if it mattered.

## The server itself stalls (hokon busy): every table freezes at once

hokon runs the site and talks to every claw. When hokon stalls (its disk or memory is overloaded),
**every table freezes at the same moment**, the draft and lobby too. On 2026-11-27/28 it happened
about a dozen times, for 3 to 40 s each. Since 2026-11-28 (pre-hostguard, 1a2758d07, on
claw-8/9/10 with a 90 s fence), a stall under 90 s costs nothing but the wait; only a longer one is
the **Fenced** row in the failover table.

| How long hokon stalls | What players see | Where the game comes back | Discord |
| --- | --- | --- | --- |
| under 75 s (every stall seen so far) | the board stops answering ("Waiting for …"); if the server itself froze, "Reconnecting…" from ~22 s | **exactly where it was**: nothing rewound, nothing lost, same claw | nothing |
| 75–90 s, hokon's network silent | as above | the claws fail over as in *A claw fails mid-match*: start of the turn | 🚨 Failover, one per claw |
| over 90 s | as above | each game restored at the start of its turn when hokon is back | 🔁 Fenced |

Measured on scratch claws (6 live BLB tables, 12 players, 2026-11-28): the claws cut off from the
server for 30 s, every table re-attached and every screen was live again at 36 s; the server frozen
30 s, live at 36 s; frozen 60 s, live at 66 s. Nothing restored, nothing rewound, no page reload, open
choices still open, no game lost. For comparison, one claw really dying: its 3 games restored at
the start of their turn on another claw in 9 s, screens live at 12 s.

**What a player sees.** Everything stops answering at once, theirs and their opponent's alike. If the
server itself froze, past about 20 s the page shows "Reconnecting…". It comes back by itself **without reloading**, at the
same point in the same turn, and a choice they were halfway through is still open. Tell them:
*"the server hiccupped; nothing was lost, carry on."*

**What the admin does:**

1. **Everyone frozen at once means hokon, not a claw.** Wait up to 90 s. Do **not** press
   **Restart turn**, **Reset game** or restart the server while it is frozen: the games are intact
   on the claws and come back on their own. Restarting would only rewind them.
2. **To confirm it was the host** (afterwards, from a terminal on hokon):
   `grep '"evt":"host-stall"' ~/.pm2/logs/cardtable-out.log | tail -5`: `kind: loop` means the server's
   own process froze, `kind: network` means it could not hear any claw. Each line carries
   `hostPressure` (fleet-manager's verdict: `warn` with its reasons, `ok`, or `unknown` when it could
   not tell). `cat /run/user/1000/fleet/host-pressure.json` shows the pressure now.
3. **Past 90 s, or 🚨 Failover / 🔁 Fenced alerts arrive:** follow *A claw fails mid-match*. Games
   are back at the start of the turn; nothing from earlier turns is lost.
4. **Stalls keep coming (several in an hour):** note the times for the operator. Don't start a new
   round while one is under way: a match started during a stall waits for the claws, and does not
   go onto hokon.

## Find the tool from what you see

| What you see | Tool |
| --- | --- |
| The draft is dealt and nobody's pick has a timer (the leader forgot **Pick timer**) | console: **pick timer on** (below) |
| A drafter's tab closed mid-draft and the table waits on their pack | console: **the bot picks for them** (below); it stops by itself when they come back |
| A player sat down but never readies, and the field has not locked | their seat chip → **Bot** (the AI takes it) or **Remove** |
| A seat is empty and nobody is coming | the seat chip → **AI**, or **Close** |
| Every table freezes at the same moment (the lobby and draft too) | nothing: wait up to 90 s (*The server itself stalls*) |
| A screen shows nothing to do, but the game doesn't move | ⋯ → **Re-send asks** |
| A game will not move, and Re-send asks did not help | ⋯ → **Restart turn** |
| Restart turn is refused, or the game itself is wrong from the start | ⋯ → **Reset game** |
| A player lost time to a crash or a ruling | ⋯ → **+3 min ‹player›** |
| Everything has to stop for a moment (a ruling, a crash being looked at) | ⋯ → **Pause clock**, then **Resume clock** |
| The players agree who won a game the table cannot finish | ⋯ → **Game to ‹player›** |
| A player is gone for the rest of the match, and their opponent should have it | ⋯ → **Match to ‹player›** |
| A match should be played again from 0–0 | ⋯ → **Replay match** |
| A player must leave the tournament (cheating, gone for good) | ⋯ → **DQ** (their match is conceded, byes after) |
| The event should finish with the round in play | the hub's **End after this round** |
| A past round's result is wrong | `npx tsx games/magic/server/src/cli/tournaments.ts`, never ⋯ |

## The two console-only tools

Open the room on `hadoku.me/cardtable/`, signed in as the leader or as a wife/admin account, and open
the browser console (F12). The room id is the end of the address: `…#/room/<ROOM>`. The page's own
sign-in carries the call: no key is needed, and none should be pasted.

**Pick timer on, mid-draft** (the likeliest slip: dealt with the timer off). It starts at once on
every human seat, and every screen shows it.

```js
const ROOM = 'r-xxxxxxxxxxxx';
await fetch(`/cardtable/api/rooms/${ROOM}/draft/timer`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: true, speed: 1 }) }).then(async (r) => [r.status, await r.json()]);
// → [200, { ok: true }]     speed: 1 is the normal clock; 0.25 (slowest) … 4 (fastest)
// → [403, { error: 'only the room leader can do that' }]  not the leader, and not wife/admin
```

**The bot picks for a drafter until they're back.** First find their member id by name:

```js
const ROOM = 'r-xxxxxxxxxxxx';
(await fetch(`/cardtable/api/rooms/${ROOM}`, { credentials: 'include' }).then((r) => r.json())).members.map((m) => `${m.name}  ${m.id}`).join('\n');
```

then:

```js
const ID = 'fk:xxxxxxxxxxxxxxxx';
await fetch(`/cardtable/api/rooms/${ROOM}/draft/pick-for`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ memberId: ID }) }).then(async (r) => [r.status, await r.json()]);
// → [200, { ok: true }]      it stops by itself when they reconnect; { memberId: ID, on: false } stops it sooner
// → [409, { error: 'there is no draft running in this room' }]
// → [404, { error: 'that player is not drafting here' }]  wrong id, or someone else now sits in their seat
```

A drafter who **left the room** needs neither: the bot already picks for them. A server restart
forgets a pick-for, so send it again after one.

## API equivalents (when the page will not load)

From the browser console on `hadoku.me/cardtable/`, signed in as an operator:

```js
const api = (p, body) => fetch(`/cardtable/api/rooms/${ROOM}/${p}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => r.json());
await api('admin/live');                                  // every match of the round, as it stands
await api(`tables/${TABLE}/unstick`, {});                 // Re-send asks: { seats: [{ seat, forge: [what Forge waits on], shown: [what the seat had] }] }
await api(`tables/${TABLE}/restore`, {});                 // Restart turn
await api(`tables/${TABLE}/reset`, {});                   // Reset game
await api(`tables/${TABLE}/award`, { seat: 0 });          // Game to table seat 0
await api(`tables/${TABLE}/award`, { seat: 1, match: true }); // Match to table seat 1
await api(`tables/${TABLE}/replay`, {});                  // Replay match
await api(`tables/${TABLE}/clock/add`, { seat: 1, ms: 180000 }); // +3 min to table seat 1
await api(`tables/${TABLE}/clock/pause`, { paused: true });     // Pause clock ({ paused: false }: Resume clock)
await api('pod/dq', { memberId: ID });                    // DQ
await api('pod/end-after-round', {});                     // End after this round
await api('draft/pick-for', { memberId: ID });            // mid-draft: the bot picks for them until they're back
await api('draft/timer', { on: true, speed: 1 });         // mid-draft: the pick timer on
await api('tables/reset', {});                            // Reset room (no tournament under way)
await api('seats/bot', { seat: 3 });                      // before the lock: the AI takes seat 3
await api('seats/remove', { memberId: ID });              // before the lock: stand them up
```

`seat` is the **table** seat (`admin/live`'s `players` order), not the pairing's.
