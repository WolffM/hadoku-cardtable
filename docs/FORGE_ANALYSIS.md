# Forge analysis

Read against a real clone: `Card-Forge/forge` @ `master`, shallow, 811 MB, cloned
2026-09-11 into `forge/`. Every claim below was checked in source. Where I did
not check something, it says so.

**Counts.** The current Forge counts (protocol methods, view properties, ApiType
constants, cubes and recipes) live in one place, AGENTS.md's "Where things are in
Forge" table, with the commands that produce them. The headline below quotes them at
the pin `147a3cd` (2026-11-30). Counts in the body are the September clone's,
kept with their derivations, and are dated where they are given.

## Headline

**Forge's network layer is far more separable than its reputation suggests.**
The entire client↔server protocol is one closed enum of 56 methods, and the
entire transport seam is a 3-method interface. The game logic never learns that
a player is remote.

| Question | Answer | Evidence |
| --- | --- | --- |
| Is the protocol a closed set? | **Yes — 56 methods**, 40 server→client, 15 client→server, 1 client macro call | `net/ProtocolMethod.java` |
| How wide is the transport seam? | **3 methods** | `net/IRemote.java` |
| Is the view layer a closed type space? | **Yes — 216 typed properties** | `trackable/TrackableProperty.java` |
| Does the net stack need a GUI toolkit? | **No.** `FServerManager` imports zero Swing/AWT/libGDX | `net/server/FServerManager.java` |
| Can Forge run headless? | **Yes, and it's regression-tested** | `HeadlessStartupTest.java` |
| Is hidden information handled per-client? | **Yes, already** | `DeltaSyncManager`, `TrackableObject.hasConsumer` |
| Is cube draft supported? | **Yes, first-class** — 97 cube lists, 96 draft recipes | `res/cube/`, `res/draft/` |
| Is there a dedicated-server mode? | **Stubbed, not implemented** | `Main.java:111` |

### How the protocol counts were derived — verified 2026-09-14

At the September clone, before Forge split the client macro calls out as
`Mode.MACRO`. The same commands at today's pin are AGENTS.md's.

These numbers were wrong in this document for two waves because they were copied
rather than counted, so the commands are here beside them. Run from the repo
root; `forge/` is gitignored until the fork exists.

```sh
P=forge/forge-gui/src/main/java/forge/gamemodes/net/ProtocolMethod.java
grep -cE '^ *[A-Za-z][A-Za-z0-9_]* *\(Mode\.SERVER' $P   # 45
grep -cE '^ *[A-Za-z][A-Za-z0-9_]* *\(Mode\.CLIENT' $P   # 15
```

45 + 15 = **60**, and the enum body (lines 35–101) has one constant per line, so
matching lines and enum constants are the same thing *for this anchored regex*.

**The old "62" was an unanchored grep.** `grep -c 'Mode\.'` on the same file
returns **61**: the extra hit is `if (mode == Mode.SERVER …)` inside `getMethod()`
at `ProtocolMethod.java:136`, which is a use, not a declaration. Where 62 rather
than 61 came from is no longer recoverable; 60 is what the file contains.

Splitting the 45 server→client methods by whether they return a value — which is
what forces `sendAndWait` — uses the second constructor argument:

```sh
grep -E '^ *[A-Za-z][A-Za-z0-9_]* *\(Mode\.SERVER' $P \
  | grep -cE '\(Mode\.SERVER, *Void\.TYPE'    # 30 fire-and-forget
grep -E '^ *[A-Za-z][A-Za-z0-9_]* *\(Mode\.SERVER' $P \
  | grep -cvE '\(Mode\.SERVER, *Void\.TYPE'   # 15 blocking
```

## The transport seam is three methods

```java
// forge-gui/src/main/java/forge/gamemodes/net/IRemote.java  — verbatim, whole file
public interface IRemote {
    void send(NetEvent event);
    Object sendAndWait(IdentifiableNetEvent event);
    default void write(NetEvent event) { send(event); }
}
```

`IToClient` is `interface IToClient extends IRemote {}` — literally empty. So
"put a browser on the other end of Forge" reduces to: **write one class
implementing three methods against a WebSocket instead of a Netty channel.**

Everything above it is unchanged. `GameProtocolSender` wraps `(method, args)`
into a `GuiGameEvent` and calls `send`/`sendAndWait`; `RemoteClientGuiGame`
(659 lines) implements the GUI interface by delegating every call to that
sender. The rules engine calls the same `IGuiGame` methods it would for a local
player.

### `sendAndWait` is the constraint that shapes everything

45 of the 60 protocol methods are server→client, and **15 of those return a
value**:

```java
showConfirmDialog          (Mode.SERVER, Boolean.TYPE, ...)
getChoices                 (Mode.SERVER, List.class, ...)
order                      (Mode.SERVER, OrderResult.class, ...)
chooseSingleEntityForEffect(Mode.SERVER, GameEntityView.class, ...)
assignCombatDamage         (Mode.SERVER, Map.class, ...)
```

These are **blocking RPCs**. A Forge game thread calls `sendAndWait`, parks on a
future in `ReplyPool` keyed by event id, and the rules engine is stopped
until that specific player answers. (On what kind of future, see the
`ReplyPool` entry in "Facts from the spikes" below — the answer is a trap.) Client→server methods are **almost** all
`void` — 14 of the 15 are; the enum carries a comment saying why:

> *"these should all return void, to avoid awkward situations in which client and
> server wait for one another's response and block the threads that're supposed
> to give that response"*

Note the comment says *should*, and one constant does not comply —
`getActivateDescription (Mode.CLIENT, String.class, CardView.class)`. It is the
single client→server method that returns a value, and it is the reason
`getMethod()` skips the return-type check for `Mode.CLIENT`
(`ProtocolMethod.java:134-137`). Our JSON path must not assume client→server is
fire-and-forget:

```sh
grep -E '^ *[A-Za-z][A-Za-z0-9_]* *\(Mode\.CLIENT' $P \
  | grep -vE '\(Mode\.CLIENT, *Void\.TYPE'   # 1 hit: getActivateDescription
```

**Consequence for us:** a broadcast-relay room server is not sufficient. The room
layer needs first-class **ask/reply with correlation ids, timeouts and
cancellation**. This is requirement #1 in the watchparty request.

## The view layer is a closed, typed property space

`TrackableProperty` is an enum of **214 constants** at the September clone (216 at
the current pin), each declared with its type:

```java
public enum TrackableProperty {
    PreventNextDamage(TrackableTypes.IntegerType),
    AttachedCards(TrackableTypes.CardViewCollectionType),
    Counters(TrackableTypes.CounterMapType),
    ...
}
```

`GameView`, `PlayerView`, `CardView`, `CardStateView` and `StackItemView` are all
`TrackableObject`s over this space. `DeltaPacket` ships
`Map<Integer, Map<TrackableProperty, Object>>` — changed properties only, keyed
by a packed `(type << 28) | id`.

**This is why a JSON encoder is tractable rather than open-ended.** It is a
mechanical mapping over 214 typed properties and 5 object types, not an arbitrary
Java object graph. `TrackableTypes` gives the per-property codec.

### Hidden information is already solved

This was the finding I most expected to go badly, and it doesn't.
`TrackableSerializer.replace()` gates what a given client is told:

```java
boolean receiverKnows = consumerId >= 0
        ? trackable.hasConsumer(consumerId)      // server: has this client been
                                                 // sent this object's properties?
        : tracker != null && tracker.getObj(...) != null;
```

`DeltaSyncManager` (626 lines) tracks, per connected client, which objects that
client has been told about. Your opponent's hand is not "filtered out at render
time" — it is **never placed in that client's delta**. Forge is not a
trust-the-client architecture.

**Consequence for us:** the room layer must support **per-recipient payloads**,
not just room broadcast. Watchparty broadcasts one payload to everyone; that is
structurally wrong for Magic. This is requirement #2.

## Headless: nearly free, and upstream left us the door open

`FServerManager`'s imports are Netty, jUPnP, `java.net`, `java.util`, and
`forge.ai`. **No Swing, no AWT, no libGDX.** Across all of `forge-gui/src/main/java`
only three files touch a GUI toolkit — `AutoUpdater`, `OperatingSystem`,
`JVMOptions` — none on the game or net path.

`HeadlessStartupTest` exists specifically to stop a display dependency creeping
back in, and its javadoc names the three console modes it guards: `sim`, `parse`,
**`server`**. And in `Main.java`:

```java
case "server":
    System.out.println("Dedicated server mode.\nNot implemented.");
```

The headless plumbing is done (`java.awt.headless` is forced for console modes,
and it's regression-tested); the dedicated-server body is an empty slot. Our fork
fills it in. That is also the most obviously upstreamable thing this project
will produce.

Only real wrinkle: `FServerManager` pulls in **jUPnP** to punch a port via UPnP.
We're behind cloudflared and must disable that path, not merely leave it unused.

## Cube draft is first-class, and it changes the plan

- `forge-gui/res/cube/` — **95** bundled cube decklists (`.dck`), and nothing
  else in the directory.
- `forge-gui/res/draft/` — **94** `.draft` definitions (Arena Powered Cube,
  various Pauper/Peasant cubes, Cube Tutor 360/720, …). The directory holds 96
  *entries*: those 94, a `rankings/` **directory**, and `rankings_cubecobra.txt`.
  Neither of the last two is a recipe.

  **95 cubes, 94 recipes** at the September clone (97 and 96 at the current
  pin, AGENTS.md) — `ArabianExtended.dck` has no recipe. Verified 2026-09-14,
  from the repo root:

  ```sh
  find forge/forge-gui/res/cube  -maxdepth 1 -type f -name '*.dck'   -printf '.' | wc -c  # 95
  find forge/forge-gui/res/draft -maxdepth 1 -type f -name '*.draft' -printf '.' | wc -c  # 94
  find forge/forge-gui/res/draft -maxdepth 1 -mindepth 1 ! -name '*.draft' -printf '%y %f\n'
  #   d rankings
  #   f rankings_cubecobra.txt
  ```

  `-type f` is load-bearing: the earlier "96 cubes" counted directory entries in
  `res/draft/` and so counted `rankings/` — a directory — as a draft recipe.
- `forge-gui/src/main/java/forge/gamemodes/limited/` — 6,781 lines:
  `BoosterDraft` (925), `LimitedPlayer` (835), `CustomLimited` (252),
  `CubeImporter` (130), `WinstonDraft` (191), `ThemedChaosDraft` (202),
  `BoosterDraftAI`, `CardRanker`, `LimitedDeckBuilder`.
- `net/draft/BoosterDraftHost.java` (543) — networked draft already exists.
- **Cards that change the draft** (verified 2026-11-19, pin `1a56d057`): 24 card
  scripts carry `Draft:` lines (`grep -rl '^Draft:' forge-gui/res/cardsfolder | wc -l`),
  22 distinct lines between them. `LimitedPlayer.draftCard`
  (`LimitedPlayer.java:123`) acts on each by comparing the line's text, with one
  `handle…` method per card and a bit in `playerFlags`; Canal Dredger's last-card
  pass is in `BoosterDraft.java:705`. What a card notes during the draft reaches
  the match as the deck's `DraftNotes` header (`DeckFileHeader.java:46`,
  `Match.java:361` → `Player.setDraftNotes`), read by card scripts through
  `Count$DraftNotesCount.<name>` and `DraftNotesHighest`
  (`AbilityUtils.java:2460`). Our draft is our own engine, so none of this runs:
  `games/magic/packages/draft/src/actions/` holds each action we have written,
  one family a file (`index.ts` lists them). Forge's Lore Seeker lets its
  drafter choose any edition that makes boosters
  (`LimitedPlayer.addSingleBoosterPack`, `:744`); ours adds a pack the deal
  left unopened. Not checked: whether Forge's AI drafter
  (`LimitedPlayerAI`) uses these cards well.
- **What each of those cards reads in the match, and the note it needs**
  (verified 2026-11-20, pin `1a56d057`, each row proved in real Forge by
  `games/magic/server/src/play/draft-notes.jvm.test.ts`). The deck's header
  line is `DraftNotes=<card>:<notes> | <card>:<notes>`
  (`DeckSerializer.java:90`); the reader splits on `|`, then each pair on its
  first `:`, and trims both (`DeckFileHeader.java:124`), so a note cannot hold
  `|` and a card's notes are one string. `LimitedPlayer.getSerializedDraftNotes`
  (`LimitedPlayer.java:61,89`) joins a card's notes with `;` for Noble
  Banneret, Cogwork Grinder, Aether Searcher and Smuggler Captain, and with `,`
  for every other card. `@hadoku/deck`'s `serializeDraftNotes` writes exactly
  this, and the deck gate stamps it into every drafted deck
  (`games/magic/server/src/http/gate.ts`).

  | Card | Forge reads (file:line) | What one note must be |
  | --- | --- | --- |
  | Lurking Automaton, Pyretic Hunter, Custodi Peacekeeper, Garbage Fire | `Count$DraftNotesHighest.<name>`, `AbilityUtils.java:2460`: `split(",")`, then `Integer.parseInt` of each piece with no trim | digits only (`3`). Anything else throws in the match |
  | Cogwork Grinder | `Count$DraftNotesCount.Cogwork Grinder`, `AbilityUtils.java:2476`: the number of `;`-separated pieces | one note a removed card; its text is never read (Forge writes the card's name) |
  | Paliano, the High City | `AbilityManaPart.java:680`: `split(",")`, each piece through `MagicColor.toShortString`, duplicates dropped | `white,blue,black` in one note (Forge's lower-case colour names; several Palianos' notes join into one longer list) |
  | Regicide | `Creature.NotedColor`, `CardProperty.java:2001`: whether the whole string contains `white`, `blue`, `black`, `red`, `green` | the same `c1,c2,c3` note |
  | Noble Banneret, Aether Searcher, Smuggler Captain | `NotedName…`, `CardProperty.java:2012`, `:2020`, `:2028`: `split(";")`, then `contains(card.getName())` | the card's name exactly as Forge names it in a match. A two-faced card is `Front // Back` in our draft and its front face's name in a Forge match unless it is a split card, so `serializeDraftNotes` writes both for these three |
  | Paliano Vanguard | `Creature.NotedTypes`, `CardProperty.java:2039`: `split(",")`, then a creature type of the card among the pieces | one creature type a note (`Human`, `Soldier`) |
  | Animus of Predation | `FromDraftNotes$`, `StaticAbilityContinuous.java:302`: `split(",")` is the keyword list, untrimmed | `Flying,First Strike` in one note, Forge's own keyword spelling, no space after the comma. Forge itself notes an empty string for a creature with none of the eleven keywords (`LimitedPlayer.java:475`); write nothing instead |
  | Spire Phantasm | `Card.Self+NotedGuessPhantasm`, `CardProperty.java:2036`: any note at all | anything non-empty, only when the guess was right |
  | Cogwork Tracker | `Opponent.NotedDefender`, `PlayerProperty.java:253`: reads the notes of the player being attacked, not the Tracker's controller, and looks for that player's own name (`String.valueOf(player)`, `GameEntity.java:406`) | nothing works: the draft writes the passer's seat number (`LimitedPlayer.java:334`), which is neither a name nor in the right player's notes. In a two-player match there is one player to attack and the card's other line ("attacks each combat if able") holds without any note, so it plays as printed |

  The notes are a `PlayerView` property (`TrackableProperty.java:171`), so Forge
  sends each player's notes to every client, and our projection passes a
  player's properties through: an opponent's browser receives them (the UI
  draws none). Cogwork Grinder's notes are the cards it removed face down, so
  our serialiser writes each as `1` (`packages/deck/src/draft-notes.ts`): Forge
  only counts them.
- `forge-gui/src/main/java/forge/gui/interfaces/IDraftEventHandler.java` — a
  draft-specific event interface, separate from `IGuiGame`.

**This revises the P1 plan in `ARCHITECTURE.md`.** I had assumed P1 would
reimplement pack generation in TypeScript with no Forge dependency. That
assumption was wrong and I'm flagging it rather than quietly keeping it: Forge
already has cube import, pack generation, bot drafters, and a networked draft
host. Reimplementing it buys a Forge-free P1; reusing it buys correctness and
95 ready cubes.

The call is now a real trade-off rather than an obvious one — see "Open
decisions" below. It does not change the *ordering* (draft still first), only
what sits underneath it.

## Scryfall ingest already exists upstream

`forge-gui/src/main/java/forge/gui/download/` has `ScryfallBulkDataSync.java`,
`ScryfallSetSync.java`, and `CdnUuidCache.java`, and `forge-gui` already depends
on **gson**. Card data ingest for P1 is not greenfield. (Card *images* are a
separate matter — see `LICENSING.md`.)

## What the browser UI actually has to implement

`IGuiGame` is ~80 methods, but that is not the UI's obligation. Only the **45
server→client `ProtocolMethod` entries cross the wire**; the rest are served
locally by `NetworkGuiGame` (651 lines) from delta state.

The 45 split **30 / 15** on return type, and that split is the one that matters,
because a non-`void` return is exactly what forces a blocking `sendAndWait`. It
is mechanical, not a judgement — the second constructor argument decides it, and
the two commands in "How the protocol counts were derived" above print 30 and 15.

- **30 return `Void.TYPE`** — fire-and-forget. 24 are view updates
  (`setGameView`, `applyDelta`, `showCombat`, `setCard`, `showManaPool`,
  `setHighlighted`, `updateButtons`, `message`, … mostly "re-render this"), and
  6 are chrome: `flashIncorrectAction`, `alertUser`, `enableOverlay`,
  `disableOverlay`, `showWaitingTimer`, `showErrorDialog`. That 24/6 line is the
  only judgement call here; the 30 is not.
- **15 return a value** — every one is a blocking RPC. Fourteen are player
  prompts: `getAbilityToPlay`, `assignCombatDamage`, `assignGenericAmount`,
  `showConfirmDialog`, `showOptionDialog`, `showInputDialog`, `confirm`,
  `getChoices`, `order`, `sideboard`, `chooseSingleEntityForEffect`,
  `chooseEntitiesForEffect`, `manipulateCardList`, `openZones`. **These are the
  UI.** Ship them one at a time; each one unlocks a class of cards. The
  fifteenth is `tempShowZones`, which returns the zone list it opened — it asks
  the client nothing, but it still blocks the game thread, so the JSON path owes
  it a reply like any other.

Client→server is only 15 methods and they're all small: `selectCard`,
`selectPlayer`, `selectAbility`, `selectButtonOk/Cancel`, `useMana`,
`undoLastAction`, `concede`, `alphaStrike`, `reorderHand`, `requestResync`, …
Fourteen are `void`; `getActivateDescription` is not (see above).

So the realistic UI statement: **a playable browser client is 14 prompt
components plus a board renderer over `CardView`.** That is a real project but a
finite, enumerable one — and it degrades gracefully, because an unimplemented
prompt can fall back to "open this game in Forge desktop".

## Known porting hazards

1. **`FSerializableFunction` crosses the wire.** `getChoices` and `one` take a
   `FSerializableFunction<T, String> display` — a *function* used to label
   choices. You cannot send a closure to a browser. Needs replacing with
   pre-rendered labels on the JSON path. **Not yet investigated in depth.**
2. **`ITriggerEvent`** is passed on `selectCard`/`selectPlayer`/`getAbilityToPlay`
   — a mouse-event abstraction. Needs a JSON shape (button, modifiers).
3. **`FSkinProp`** (icons) appears in dialog signatures — map to icon names.
4. **Java serialization is load-bearing** beyond the protocol: `DeltaPacket`
   carries `List<Object> events` of LZ4-compressed, Java-serialized `GameEvent`s
   (`TrackableSerializer.wrapEvents`). The JSON path needs its own event
   encoding, not just a `DeltaPacket` mapping.
5. **`ReplyPool.get(index)` will NPE** if a reply arrives for an uninitialized
   index, and `complete()` likewise. With an untrusted-ish browser peer sending
   arbitrary correlation ids, that's reachable. Harden on our path.
6. **jUPnP port mapping** must be disabled for a tunneled deployment.
7. **No Maven on the host**, and upstream ships **no `mvnw` wrapper** (only
   `.mvn/maven.config`). Install Maven or vendor a wrapper before building.
8. **Reading a JVM's stdout over a fifo with `fs.createReadStream` deadlocks
   Node.** Not a Forge fact — a Node one, and hazard 6 and 7's neighbour because
   it bites the host, not the port. `fs.read` on a blocking fifo fd parks one of
   libuv's 4 threadpool threads for as long as the fifo is empty; `net.Socket({ fd })`
   puts the same fd in the event loop and costs no thread. Measured in Wave 22 —
   see "Not Forge facts, but they decide whether a match can outlive its server"
   at the end of this document, which also has why the fifo is opened `O_RDWR`.

## Open decisions this analysis surfaces

1. **P1: reuse Forge's draft engine, or write our own in TypeScript?**
   Reusing means P1 already needs the JVM bridge, which was the thing draft-first
   was designed to defer. Writing our own means ~1–2k lines of TS and reimporting
   the `.dck` cube format (which is simple), with no JVM until P2.
   *Leaning: our own for P1, because the whole value of draft-first is being
   able to ship before the bridge exists — but import Forge's 95 cube lists
   verbatim, and steal its pack-generation rules rather than inventing them.*
2. **One JVM per match, or one JVM hosting many?** `FServerManager` is written as
   a single lobby+server. Per-match JVMs bound the blast radius of a rules-engine
   crash; a shared JVM is cheaper. Defer to P3, but it affects the room module's
   "backend attachment" lifecycle (requirement #3).
3. **Do we implement `case "server"` upstream-style and contribute it back?**
   Probably yes — it's a clean contribution and keeps our fork thinner.

---

## Facts from the spikes — Waves 6 and 7

Everything above was read. Everything below was **run**, or read to settle a
question a run raised, and each line names the file it came from. Two spikes
produced these: `docs/spikes/itoclient.md` (Wave 6 lane F, one real `IToClient`
call across a real socket) and Wave 7 lanes B and C
(`docs/spikes/forge-server.md`, `games/magic/packages/forge-wire/`).

Wave 6 lane F ended with a list headed *"Lines owed to `docs/FORGE_ANALYSIS.md`"*
and did not own this file. **They were never placed** — this section is that
debt paid, plus what Wave 7 added. Facts are attributed to whoever verified
them, and re-derivations by the Wave 7 manager are marked.

### The transport seam

- **VERIFIED (W6)** — `IToClient` has **zero consumers**. `grep -rn 'IToClient'`
  over `forge-gui/src/main/java/forge/gamemodes/net/` returns exactly two lines:
  `server/IToClient.java:5` (the declaration) and `server/RemoteClient.java:16`
  (the only implementation). **The substitutable seam D9 assumes does not exist
  yet** — it is a seam in name only.
- **VERIFIED (W6)** — `RemoteClientGuiGame` depends on four `RemoteClient`
  methods that are **not** on `IRemote`: `setGui` (:78), `isLibgdx` (:87),
  `getIndex` (:205), `setCodecTracker` (:301). The last reaches straight into the
  Netty pipeline (`RemoteClient.java:210-215`).
- **VERIFIED (W6)** — `FServerManager` keys its client registry on the Netty
  type: `Map<Channel, RemoteClient> clients` (`FServerManager.java:80`); 45
  `RemoteClient` and 25 `Channel` references in that one file. So "implement
  `IToClient` over a WebSocket and slot it in" is a three-method job that does
  not work.
- **VERIFIED (W6)** — the client dispatches protocol methods on the **Swing
  EDT**: `GameClientHandler` passes `super(true)` (:38) to
  `GameProtocolHandler`'s `runInEdt` (:19). Observed live as `AWT-EventQueue-0`
  under `-Djava.awt.headless=true`. A browser has no EDT;
  `shouldDispatchToGuiThread` is `protected` and overridable
  (`GameProtocolHandler.java:30`), which is reasoned, not run.

### A prompt's show walks the views on the EDT

- **VERIFIED (2026-11-11, fork pin 65ddbd50)** — `InputProxy.update` queues
  `showMessageInitial` onto the EDT (`InputProxy.java:73`), and since upstream
  `ea5fe47050d` that show sends the input's selection through
  `ProtocolGuiGame.setSelection` → `syncAndSend`, a whole walk of the trackable
  graph (`DeltaSyncManager.collectDeltas`), documented game-thread-only.
  `InputSyncronizedBase.stop()` walks it too (its own `setSelection`) on the act's
  thread and then releases the game thread. An act pressed ahead runs the moment
  the game waits on the next input (`ActGate.settle`), so it walked beside the
  show; `InputShowRaceTest` counted 43 overlapping walks in one game, and the
  11-08 match death was one of them. The fork holds one lock per game across the
  show, every act and every stop (`ActGate.withViews`), released while an act
  waits on an input of its own; the same test counts none.
- **VERIFIED (2026-11-11, fork pin e70a36c5)** — the show must also *read* the
  input inside that lock. `InputProxy` read `getInput()` when it queued the show;
  an act that answered that input before the EDT got the lock left the show to
  re-arm a stopped input, and the next press went to the input after it (in
  `selection-burst.jvm.test.ts` the OK cancelled Bolt's targets). The show now
  reads the current input under the lock and skips one whose latch is done
  (`InputSyncronizedBase.isDone`); `InputShowRaceTest` counted 5 such stale shows
  in one game before, none after.
- **VERIFIED (2026-11-21, fork pin 44fb8556)** — an input's *own* re-render
  walks the views too, outside the lock. A mana source's ability resolves inside
  its act (`GameAction.invoke` runs inline on a Game thread), and
  `InputPayMana.onStateChanged` then queues `updateMessage` on the EDT
  (`FThreads.invokeInEdtNowOrLater`), which sends the selection and the prompt
  (`syncAndSend` → `DeltaSyncManager.collectDeltas`). The next source's act holds
  the lock and walks the views at the same moment (a remote seat always asks
  `getAbilityToPlay`, a `syncAndSendAndWait`), and the prune of `registeredByKey`
  (`DeltaSyncManager.java:149`) threw a ConcurrentModificationException:
  m-b1bcfd5382d0, an Island clicked 15 ms after a Creeping Tar Pit's {U}.
  `InputLockUI`'s delayed EDT prompt (`InputLockUI.java:54`) had the same unlocked
  walk. Both now run under `ActGate.withViews` and skip an input that is done.
  `PaymentClickRaceTest` (every land clicked at once on each Divination payment,
  acts on "Game BT" threads as the server's are) counted 25 and 27 overlapping
  walks in two games on the old pin, and none in three games on the new pin;
  `mana-click-race.jvm.test.ts` lost 3 of 6 games to the CME on the old jar and
  none of 18 on the new one.
- **VERIFIED (2026-11-22, fork pin fd5eb2fb)** — a source clicked right after
  another was refused. `InputPayMana.activateManaAbility` sets `locked` and plays
  the ability (inline on the act's thread), and `locked` was cleared only by
  `updateMessage`, the re-render `onStateChanged` queues on the EDT. The next
  source's act runs as soon as the last one returns, usually before that
  re-render, and `activateManaAbility` refused it ("Should wait till previous call
  to playAbility finishes", `InputPayMana.java:226`) with the land left untapped;
  a player who clicked each land once saw the payment stall. This predates the
  views lock: `PaymentClickRaceTest` clicking each land once stalled on both the
  stock pin and 44fb8556. The ability now unlocks in its own `finally` (and the
  Auto button's after its run), and the re-render no longer touches `locked`,
  so a late re-render cannot unlock a newer ability either. `PaymentClickRaceTest`:
  a refusal and a stall on 14894abb, 0 refusals in 18 clicks ×3 on the fix.
- **VERIFIED (2026-11-22)** — the game's `Tracker` is game-thread only, and a
  hand spell's `Card.getAllPossibleAbilities` writes to it. For a spell not on
  the battlefield `GameActionUtil.getAlternativeCosts` (and
  `getOptionalCosts`) takes the CR 601.3e path: `freeze()`,
  `checkStaticAbilities` on an LKI copy, `clearDelayed()`, `unfreeze()`
  (`GameActionUtil.java:106–289`, `:428–531`). A property set on another thread
  inside that window is queued (`TrackableObject.set`, `RespectsFreeze`, the
  default) and then thrown away. The bridge asked this from its channel thread
  for the offered hand cards (`offerFacts`, AF658's Ice tappers) while the game
  thread cast a spell, so the new `StackItemView` never got `ActivatingPlayer`:
  `GameLogFormatter` threw on "null activated" (`GameLogFormatter.java:89`) and
  the server, unable to see the Ice was the seat's own, held priority over it.
  Battlefield cards return before that path (`sa.isSpell() && source.isInPlay()`).
  The hand is now read only in `getActionableCards`, where the game is parked
  on the input.

### A token's `t:` line is a body and its keywords

- **VERIFIED (2026-11-27, fork pin 70650710)** — `GameState` writes a token as
  `t:` + `TokenInfo.toString()`: name, base power and toughness, cost, colour,
  types, keywords and image (`GameState.addCard`), and reads it back with
  `TokenInfo.makeOneToken`, which builds that body and adds those keywords only
  (`TokenInfo.java`). A token script's other abilities (`A:`, `S:`, `T:`, `R:`) were
  lost: a restored Treasure could not be sacrificed for mana, and a Saproling
  Burst token, `PT:*/*` with a characteristic-defining static, came back a 0/0 that
  state-based actions put in the graveyard at once (m-d908b5de0dc2). The texts
  before and after compare equal, so a text round trip cannot see it. A
  scripted token's image key starts with its script (`PaperToken`'s
  `imageFileName`, `c_a_treasure_sac|2X2|22|1`), so `TokenInfo.makeFromScript`
  makes the token from that script when the script's token has the written name,
  and puts the image key back. 183 of the 864 token scripts at the pin hold such
  an ability. A token no script makes (a copy of a card, whose image key is the
  card's) and that holds an ability of its own is named `token` by
  `GameState.unwritten`.

### The tracker's ledger is not thread-safe, and the walk that freezes it is not the game thread's

- **VERIFIED (2026-11-29, fork pin c2f7baaf)** — `Tracker.unfreeze` replays
  `delayedPropChanges`, a plain `ArrayList`, with a for-each
  (`Tracker.java:63-70` at the pin). Two production games died there within four
  hours — 00:44:39Z `m-585c7b865ce2` (turn 15), 04:19:35Z `m-22e7ac6a9d7e`
  (turn 8) — with `NullPointerException: Cannot read field "object" because
  "change" is null` from `GameAction.checkStateEffects` (`GameAction.java:1652`),
  each costing the match everything since the turn began: the restore is to the
  turn's start, so until-end-of-turn effects, the stack and triggers are gone.
  One thread cannot put a null in that list; `ArrayList.clear()` nulls every slot
  before any reader can see `modCount` move (neither field is volatile), so a
  concurrent `clearDelayed()` hands the replay a null element **without** a
  ConcurrentModificationException. `TrackerFreezeRaceTest`
  (`forge-gui-desktop`) reproduces exactly that message in 0.06 s by running the
  CR 601.3e sequence of the entry above beside a replay, and passes 2/2 in 1.4 s
  once every ledger mutation is `synchronized` on the tracker and the replay runs
  over a snapshot.
- **VERIFIED (2026-11-29)** — the writer is the **actionable walk**, and the
  2026-11-22 entry's closing line ("the hand is now read only in
  `getActionableCards`, where the game is parked on the input") is not true of
  that method. `PlayerControllerHuman.getActionableCards`'s non-payment branch
  falls back to `AvailableActions.scan` whenever `cachedActionableCards` is null,
  and the method is called from `InputBase.showSelection` →
  `InputPassPriority.getActionable`, i.e. on the EDT inside
  `showMessageInitial`. The cache is null for every prompt shown while a seat's
  yield is active (`PlayerControllerHuman.java:1781,1797`: the sweep that fills it
  is skipped when `shouldAutoYield()`), which is most prompts in an auto-passing
  game. The game thread is not parked then either: `InputSyncronizedBase.stopNow`
  counts the input's latch down *before* the act and the EDT work it queued have
  finished, so the game thread is already in `mainLoopStep` →
  `checkStateBasedEffects` → `checkStateEffects`, inside its own `freeze()`. The
  second crash came 9 ms after a priority OK in exactly that window.
  `AvailableActions.scan`'s own javadoc ("on the game thread, so a reader
  elsewhere never has to run the AI controller swap itself") and
  `InputPayMana.getAllManaAbilities`' ("UI-thread callers ... must not mutate the
  game while the game thread runs") already stated the rule. The walk is now
  refused off the game thread (`PlayerControllerHuman.walksHere`, logged once per
  thread): the highlights keep the last game-thread walk, the yield sweep
  (`refreshAvailableActionsForPrompt`, which arrives on an ungated channel thread —
  it is not in `GameServerHandler.ACTS`) keeps the value the prompt was built with,
  and an undo widens the cached set with the permanent it untapped instead of
  nulling it. Any other thread that still reaches the ledger is reported once per
  game with its stack (`Tracker.offGameThread`; `-Dforge.tracker.strict=true`
  throws).

### `ReplyPool`'s future is neither of the two things it looks like

- **VERIFIED (W7 manager, correcting both spikes)** — `ReplyPool`'s pool is
  `Map<Integer, CompletableFuture>`, but that `CompletableFuture` is **not**
  `java.util.concurrent.CompletableFuture`. It is a private nested class in the
  same file — `private static final class CompletableFuture extends
  FutureTask<Object>` (`ReplyPool.java:54`) — which shadows the JDK name. The
  file imports `java.util.concurrent.FutureTask` and never imports the JDK
  `CompletableFuture` at all.

  Both spikes got half of this. Wave 6 lane F wrote "`FutureTask`", which is the
  right mechanism and the wrong type name. Wave 7 lane C read the declaration and
  filed a correction to "`CompletableFuture`", which is the right type name and
  invites exactly the wrong semantics — the JDK class completes with
  `complete()` and composes without blocking, whereas this one is
  `FutureTask.set()` behind an override and blocks.

  **The part that matters is unchanged and is verified:** `get(index)` is an
  **untimed** `future.get()` (`ReplyPool.java:29-37`). A blocking ask to a
  browser that closes its tab parks a Forge game thread **forever**. The only
  unblock is `cancelAll()`, called from exactly two places, both in
  `FServerManager` (`:463` on the AFK timeout, `:1231` on convert-to-AI). A
  WebSocket bridge must arm one of those, or its own timeout, on every one of
  the **15** blocking methods.

### The state channel

- **VERIFIED (W6)** — `DeltaPacket` is an id-keyed property diff, not an object
  graph: `Map<Integer, Map<TrackableProperty, Object>>` for both `objectDeltas`
  and `newObjects` (`DeltaPacket.java:28-29`), with `(typeTag, id)` packed into
  one int by `makeDeltaKey` (`DeltaPacket.java:61-70`). **The shape of the state
  channel is already JSON-shaped**; what is unsolved is the value encoding.
- **VERIFIED (W6)** — `TrackableProperty` is **214** constants over **27**
  distinct `TrackableTypes`. 121 are Boolean/Integer/String and need no encoder;
  54 are entity refs; 19 are scalar collections; 7 are enum names; **13 over 9
  types need a hand-written encoder each**. A whole-file anchored grep returns
  **218** — the four extras are `:270`, `:271`, `:274`, `:294`.
- **UNRESOLVED** — whether a real delta stream survives a JSON round trip. That
  is Wave 7 lane A, and its verdict lands in `docs/spikes/tier-c.md`.
  `games/magic/packages/forge-wire/src/tier-c.ts` refuses to model these three methods until
  it does, on purpose.

### Method-shape facts the wire contract turned up (Wave 7 lane C)

Each re-derived by the Wave 7 manager against the vendored tree at the pin.

- **VERIFIED** — `openZones`' `Map<PlayerView, Object>` argument
  (`ProtocolMethod.java:74`) is a **player set, not a map**. Every `.put(` site
  passes `null` — e.g. `TargetSelection.java:180`,
  `playersWithValidTargets.put(PlayerView.get(card.getController()), null)`. So
  the wire carries a list of player refs and no value.
- **VERIFIED** — `sideboard`'s reply is the **new maindeck**, and `null` is
  meaningful: `newMain = Objects.requireNonNullElse(resp, main.toFlatList())`
  (`PlayerControllerHuman.java:276`). A non-nullable reply would force a bridge
  to fabricate the current maindeck just to say "no change".
- **VERIFIED** — **`selectCard` cannot be an ask.** `IGameController.java:36`
  declares `boolean selectCard(...)`, but `ProtocolMethod.java:90` declares it
  `(Mode.CLIENT, Void.TYPE, …)` and CLIENT return values are unchecked
  (`ProtocolMethod.java:134-136`). A bridge that waited for that boolean would
  wait forever.

### The fork (Wave 7 lane B)

- **VERIFIED** — upstream `Main.java` called `Sentry.init` with the Forge
  project's **hardcoded DSN** before reading the mode argument, and re-filled
  that DSN whenever external configuration left it empty. Compiled proof: the
  stock `Main.class` at `2cd497c` carries
  `https://…@sentry.asgardsrealm.net/3` as a class constant. Removed on the fork
  at `1f19a230`; our `Main.class` carries no occurrence of either string.
- **VERIFIED** — `case "server":` is implemented on the fork (`2ad70eb4`) and
  **hosts a lobby headless**: a real `NioServerSocketChannel` bound, a real
  `FGameClient` seated, clean shutdown. It does **not** start a match: seat 0 of
  a `ServerGameLobby` is `LOCAL`, and `FServerManager.getGui(0)` answers a LOCAL
  seat with `GuiBase.getInterface().getNewGuiGame()` — a Swing GUI a headless
  process cannot supply.
- This answers open decision 3 below (*"Do we implement `case "server"`
  upstream-style?"*) in the affirmative for the shape, and leaves the
  contribute-back half open.

### The state channel, measured — Wave 7 lane A

> The code under `scripts/spike/tierc/{src,run.sh}` was deleted on 2026-12-02; it is in commit `149c19b4e`: `git show 149c19b4e:<path>`. Its evidence under `scripts/spike/tierc/out/` stays where this section cites it.

`docs/spikes/tier-c.md` is the full report: two AI players, real matches over a
real socket, every `DeltaPacket` round-tripped through JSON inside `applyDelta`.
These are the lines it owed this file. The manager re-derived the source
citations against the vendored tree; the measurements are the lane's committed
transcripts under `scripts/spike/tierc/out/`.

- **VERIFIED — the delta stream round-trips.** 73,549 of 73,549 property values
  over 658 packets and 12 complete games: 0 unrepresentable, 0 undecodable, 0
  value mismatches, 0 UNSUPPORTED. Reproduced independently by the manager on a
  fresh run (5,864 / 5,864 values, 64 / 64 packets, exit 0). **The week does not
  become a month.**
- **VERIFIED — not one `TrackableObject` reference crosses the wire.**
  `DeltaSyncManager.toNetworkValue` (`DeltaSyncManager.java:356-401`) has already
  flattened every `CardView`/`PlayerView`/`StackItemView`/`CardStateView`/
  `CombatView` to an `Integer`, a `List<Integer>`, an `int[]{typeMarker,id}` or a
  `DeltaPacket.CombatData` before the packet is sent. The value census has zero
  ref rows. **Lane F's "54 entity-ref properties need the id emitted" need no
  encoder at all** — Forge already emitted the id.
- **CORRECTION to lane F's sizing — `forge.card.ColorSet` is an enum**
  (`ColorSet.java:38`, `public enum ColorSet implements Iterable<Color>,
  Serializable`). So `ColorSetType`'s 4 properties are enum names, not bespoke
  encoders, and lane F's "13 bespoke over 9 types" **over-counts by 4**. The live
  surface measured 128 PLAIN / 5 DERIVED (`ManaCost` ×2,
  `KeywordCollectionView`, a `CounterType` multiset, `PaperCard`) / 0
  UNSUPPORTED over 133 (property, class) pairs — 21 Java classes plus `null`.
- **VERIFIED — `CardType.toString()` is not accepted by `CardType.parse()`.**
  `toString` emits `" - "` as the subtype separator (`CardType.java:589-612`) and
  `parse` re-splits on it (`:806-826`), so `"Creature - Wurm"` re-parses to
  `"Creature - - Wurm"`. It broke roughly three quarters of every creature's
  `Type` value until the encoder carried the three token sets explicitly. A trap
  for anything that treats a Forge `toString()` as a wire format.
- **VERIFIED — `useDeltaSync=false` does not stop `applyDelta`, and a packet
  count cannot detect it.** With the flag off the server still sends
  `applyDelta` carrying `DeltaPacket.eventsOnly(...)`
  (`RemoteClientGuiGame.java:607`, `:640`) and falls back to a full
  `setGameView` per update. The packet count barely moves; the *state* arm is
  what went away. This is why the spike asserts "at least one packet carried
  STATE" rather than "packets > 0" — the first version of that mutation did not
  bite, and the non-biting run is committed at
  `scripts/spike/tierc/out/mutation-a-does-not-bite.txt`.
- **VERIFIED — `GameResult.deltaPacketCount` is always 0 on the remote path.**
  `UnifiedNetworkHarness` never collects server-side byte metrics there. Observed
  by the manager in a fresh run: `deltaPacketsReceived = 50` client-side,
  `deltaPacketCount = 0` server-side, same match. **Do not read that zero as "no
  traffic"** — it is a metric that was never wired up.
- **VERIFIED — the events arm is the new long pole, and it is days not
  quarters.** `DeltaPacket.events` carries `record WrappedEvent(byte[] data)`
  (`TrackableSerializer.java:171`) — `GameEvent`s that are *already*
  Java-serialized. Base64 carries the bytes through JSON intact (measured, 0
  failures), but a browser that decodes them holds bytes it cannot read. **36 of
  Forge's 58 `GameEvent` classes fire in a real match**; re-expressing those as
  record schemas is the work lane F did not name. Verified byte-exact, not
  semantically.
- **NOT OBSERVED — 103 of 214 `TrackableProperty` constants** never appeared: a
  match exercises only the cards that turned up. 24 of the 27 declared
  `TrackableTypes` were exercised; **`GenericMapType`, `IntegerMapType` and
  `ObjectType` were not**. `ObjectType` is untyped by construction and is the one
  structural risk left — one property of 214. Settle with
  `run.sh capture -Dtierc.games=40`, or a Commander or planar game.
  `scripts/spike/tierc/out/coverage.tsv` lists all 214.

## Facts from a real match in front of a real player — Wave 22

Same rule as the section above: each line names the file it came from, and every
citation here was re-derived by this lane against the vendored tree in the
deployed checkout (`forge/`, read-only) rather than copied from the lane that
reported it. Where a lane's own wording was wrong, the correction is marked.

### `setHighlighted` is a MARK, not an OFFER, and a London mulligan offers nothing

This is the fact Wave 22 paid for twice: a lane built a clickable set out of
`setHighlighted` on the belief that it was Forge saying "you may click these",
and it is not. What Forge publishes when a London mulligan is open is a
**prompt, two buttons and a boolean** — no selection, no actionable set, nothing
marked. So a client that starts its click loop from what Forge offered starts
nothing, which is why the operator had to press **Auto**. That is Forge's
design, not a bug in our UI.

- **VERIFIED (W22 lane L, re-derived here)** — the method takes
  `GameEntityView`, not `CardView`:
  `void setHighlighted(Iterable<GameEntityView> entities, boolean b)`
  (`IGuiGame.java:265`). It is one of the fire-and-forget server→client methods
  (`ProtocolMethod.java:70`, `Mode.SERVER, Void.TYPE`), so nothing waits on it
  and it can carry no answer.
- **VERIFIED (W22 lane L, re-derived here)** — the frame is **incremental, not a
  replacement**. `AbstractGuiGame.setHighlighted` (`AbstractGuiGame.java:325-337`)
  holds a `Set<GameEntityView> highlighted` (`:322`) and **adds** on `true`,
  **removes** on `false`, redrawing only what changed. There is no "here is the
  whole highlighted set" call, which is on its own enough to say it is not an
  offer: an offer has to be complete to be counted against a min/max.
- **VERIFIED (W22 lane L, re-derived here)** — `InputLondonMulligan.showMessage`
  (`InputLondonMulligan.java:57-70`) is the whole of what a seat is told when the
  mulligan opens: `game.getView().updateIsMulligan(true)` (`:60`),
  `updateButtons(owner, "lblOK", "lblAuto", …)` (`:65`) and the
  `lblReturnForLondon` prose (`:67`). **It highlights nothing and publishes no
  selection.**
- **VERIFIED (W22 lane Q, correcting the brief that sent this lane)** — the brief
  said `setCardHighlight` is called "only inside `onCardSelected`". It has **two**
  call sites in that file: `:123` in `onCardSelected`, and **`:92` in
  `onCancel`** — the handler for the button `showMessage` labels **Auto**, which
  fills the selection itself and then calls `onOk()` (`:100`). The claim that
  actually matters survives unchanged and is stronger for it: **both call sites
  are downstream of input Forge had already accepted**, and neither is reachable
  before the seat has acted. `resetCardHighlights()` (`:104`, in `done()`) is the
  only other highlight traffic.
- **VERIFIED (W22 lane L, re-derived here)** — what `onCardSelected` will accept
  is exactly a card in that player's hand: `player.getZone(ZoneType.Hand).contains(c0)`
  (`InputLondonMulligan.java:113`), with `cardSelectLocked` closing it after OK
  (`:114`). So the affordance our UI needs is *the seat's own hand*, and it is
  derivable without Forge naming it.
- **VERIFIED (W22 lane Q)** — neither "these are selectable" call is ever made by
  the mulligan. `setSelectables` has exactly **2** call sites and
  `setWeaklySelectable` exactly **4**, none of them in `InputLondonMulligan`:

  ```sh
  # from the repo root; the other hits of each name are the declaration in
  # IGuiGame, the impl in AbstractGuiGame and the proxy in RemoteClientGuiGame
  grep -rn 'setSelectables(' forge/forge-gui/src/main/java forge/forge-game/src/main/java
  #   InputSelectEntitiesFromList.java:57, InputSelectTargets.java:68        (2 callers)
  grep -rn 'setWeaklySelectable' forge/forge-gui/src/main/java forge/forge-game/src/main/java
  #   PlayerControllerHuman.java:1590, :1617, :1628, :1646                   (4 callers)
  ```

- **VERIFIED (2026-10-20, match m-e6863c7810f1)** — improvise, convoke and
  Waterbend ask through `InputSelectCardsForConvokeOrImprovise` (built at
  `PlayerControllerHuman.java:2685`, from `CostAdjustment.java:359`), an
  `InputSelectManyBase` that is neither of those two callers: it names its cards
  to no GUI call at all. Its legal picks are its `availableCards` field (`:29`,
  checked in `onCardSelected` at `:76`), min 0 and max
  `min(cmc, untapped)` (`:37`), and it never sends a `clearSelectables`. The
  bridge publishes and withdraws them itself (`PlayBridge.java`'s
  `syncConvokeSelectables`).

- **VERIFIED (W22 lane L, re-derived here)** — the signal that a mulligan IS open
  is a tracked boolean on the game view, not a prompt: `GameView.isMulligan()` /
  `updateIsMulligan(boolean)` (`GameView.java:141-146`) over
  `TrackableProperty.Mulligan` (`TrackableProperty.java:249`, `BooleanType`).
  `updateIsMulligan` has **exactly two call sites in the whole tree**, both in
  `InputLondonMulligan` — set at `:60`, cleared at `:105`
  (`grep -rn 'updateIsMulligan' forge/ --include=*.java` → 3 lines: the
  declaration and those two). Because it is a *property*, it arrives on the state
  channel and survives a resync like any other state; we model it at
  `games/magic/packages/forge-wire/src/tier-c.ts:514`.
- **Consequence, recorded because it is Forge's and not ours:** a seat in a
  London mulligan is offered nothing up front. A client whose click loop is
  driven by what Forge named as clickable therefore cannot start it, and the only
  working button is Auto. Any browser client of Forge has to derive this one
  affordance from `Mulligan` plus the seat's own hand.

### Not Forge facts, but they decide whether a match can outlive its server

Filed here rather than in a spike doc because they are the two things that had to
be true before Wave 22 §E could exist, they were both discovered the expensive
way, and the next person to wire a JVM to a non-Java front end will meet both.
Neither is a claim about Forge's source: the first is about **our** bridge, the
second about **Node**. They are also hazard 8 under "Known porting hazards".

- **VERIFIED (W22 lane E, re-derived here)** — **our bridge exits on stdin EOF,
  and an `O_RDWR` fifo fd is what stops it.** `PlayBridge.readCommands`
  (`games/magic/server/src/play/bridge/PlayBridge.java:1617-1636`) loops on
  `IN.readLine()` and, when that returns null, counts down `STOP` (`:1634-1635`);
  `main` is parked on `STOP.await()` and then `Runtime.getRuntime().halt(0)`
  (`:1587-1593`). A spare does the same before its `start` line (`:1392-1395`).
  So a detached JVM reached over an inherited read-only pipe would end the match
  the moment the server let go. Both ends open the named pipes `O_RDWR`
  (`packages/game-server/src/play/host.ts`, `openJvmIo`), which on Linux succeeds with no
  peer and means neither side ever reads EOF, because each is its own last
  writer.
- **VERIFIED (W22 lane E, measured; not re-run here)** — **`fs.createReadStream`
  on a fifo parks a libuv threadpool thread for as long as the fifo is empty;
  `net.Socket({ fd })` puts the fd in the event loop and costs no thread.** The
  pool is 4 threads by default, and two matches plus a spare is three readers
  waiting on a quiet Forge. Lane E's first version deadlocked `host.test.ts` into
  ~130 s of timeouts, 12 of 14 failing, and could not even `process.exit()`; with
  `net.Socket` the same suite ran in 888 ms, 14/14. The comment is on
  `openJvmIo` in `packages/game-server/src/play/host.ts`. **This lane did not re-run
  either measurement** (lane Q owns no code and no suite); the numbers are lane
  E's, the mechanism is checked in the source.

## Forge's game log — 2026-10-12 (lane LG)

- **VERIFIED (read)** — `forge-game/.../game/GameLog.java` is an `Observable`;
  `GameLogFormatter` (same package) subscribes to the game's event bus and
  writes one `GameLogEntry(type, message, sourceCard)` per event it formats.
  Entry types: `GameLogEntryType.java` (19). Forge's desktop default verbosity
  is `MEDIUM` (`GameLogVerbosity.java`; `ForgePreferences.DEV_LOG_ENTRY_TYPE`),
  which leaves out `PHASE`, `MANA`, `INFORMATION`, `PLAYER_CONTROL`,
  `EFFECT_REPLACED`.
- **VERIFIED (read)** — what Forge's log does NOT record at all: draws, tap /
  untap, counters other than poison and rad, token creation (only the resolving
  spell's own text says "create"), a bounce or a search as a zone change (only
  the resolution text; `GameLogFormatter.visit(GameEventCardChangeZone)` logs
  battlefield → graveyard / exile only), and a countered spell's move.
- **VERIFIED (read)** — card names in log text are `CardView.toString()`,
  `"Name (id)"` (`CardView.java:1215`), except a cast's object, which is
  `getHostCard().getName()` with no id. A face-down card reads
  `"Face-down card (H<hiddenId>)"`. Forge's log is written as a public record:
  a morph cast says "Morph", a discard and a mill name their cards.
- **VERIFIED (measured, `e2e/lg-gamelog.spec.ts` on the CI runners)** — the bridge's
  `GameLogForward` observes the server's `GameLog` and rewords each entry per
  player with `CardView.canBeShownTo` on the card as it stands when the entry
  is written. One consequence is visible: Unsummon's resolution reads "Return a
  card to its owner's hand" to the caster, because the Elves are already in the
  opponent's hand when the line is written.
- **VERIFIED (read)** — the events those actions do fire, all on the game's
  event bus (`Game.subscribeToEvents`): `GameEventCardChangeZone(card, from, to)`
  for every move, from `GameAction.changeZone` (`GameAction.java:582`; a
  token's arrival has `from == null`); a draw is that move, which
  `Player.doDraw` follows with `setDrawnThisTurn(true)` — there is no draw
  event. `GameEventCardTapped(card, tapped)` from `Card.tap`/`untap`
  (`Card.java:4669`, `:4706`) and for a tapped card leaving the battlefield
  (`GameAction.java:537`). `GameEventCardCounters(card, type, old, new)` from
  `Card.java:1788`, `:1917`. `GameEventTokenCreated()` carries no card at all.
  `GameEventSpellResolved` fires AFTER the effect has run
  (`MagicStack.java:660`), so a resolution's own log line comes after the moves
  it made. A mana ability's `MANA` entry is `source + " - " + sp`
  (`MagicStack.java:321`), one per ability, for a human's clicks and the Auto
  payment alike (`ComputerUtilMana.java:776` adds through the same `MagicStack`).
- **VERIFIED (measured, `e2e/lg-gamelog.spec.ts` on the CI runners)** — the bridge's
  `GameLogForward` writes those actions into the same stream, held until the
  next entry Forge writes: one line per draw, payment ("Alice taps Island for
  {U}", replacing the per-ability `MANA` lines), untap step, token batch,
  counter change, and move between library, hand, battlefield, graveyard and
  exile. A held line whose cards the next entry names is dropped; one made
  during a resolution goes only to players it names a card to, and a token
  only if the resolution's line (outside reminder text) does not already name
  its kind.

## A resolving spell is in two places for one delta — 2026-10-14 (lane HO)

- **VERIFIED (read)** — `MagicStack.resolveStack` (`forge-game/.../game/zone/MagicStack.java:593`)
  runs the spell's effect first — a permanent spell's `sa.resolve()` moves its
  card onto the battlefield — and only then `finishResolving` → `remove(si)`
  (`:673`, `:791`), whose `game.updateStackForView()` takes the item off
  `GameView.Stack`. The card's `PlayerView` list and the stack are separate
  view objects, so a delta flushed in between carries the card in both.
- **VERIFIED (measured, `e2e/st-stack-resolve.spec.ts` on the claws, runs 38521280591
  and 38530007159)** — the other seat received those as two `applyDelta`
  frames 30–40 ms apart, and drew Grizzly Bears on the battlefield and on the
  stack at once. `games/magic/ui/src/play/adapter.ts` now drops a spell's stack entry
  once a zone list holds its card.

## A mana X is asked as ten numbers and "Other…" — 2026-10-15 (lane XW)

- **VERIFIED (read)** — `PlayerControllerHuman.announceRequirements`
  (`forge-gui/.../player/PlayerControllerHuman.java:370`) asks X with
  `getGui().getInteger(title, min, max, min + 9)`. For a mana X (`{X}{R}{G}`)
  `max` is `Integer.MAX_VALUE`: `AbilityUtils.getAnnouncementBounds`
  (`forge-game/.../ability/AbilityUtils.java:2987`) caps only by `XMax`/`AnnounceMax`,
  and `Cost.getMaxForNonManaX` only walks non-mana cost parts.
  `AbstractGuiGame.getInteger(…, cutoff)` (`forge-gui/.../match/AbstractGuiGame.java`)
  then lists `min..cutoff` plus `lblOtherInteger`, and asks for anything above
  in a second, free-text dialog.
- **VERIFIED (measured, `e2e/xw-kessig-x.spec.ts` on the claws, run 38859062729)** —
  Kessig Wolf Run with fourteen basics: the ask reached the browser as 0..9 with no
  mark, so X stopped at 9. `getInteger` runs on the server side
  (`RemoteClientGuiGame` is an `AbstractGuiGame`), so the bridge's seat sees only
  the cut-off `getChoices`; it lists on past the cutoff (`PlayBridge.java`'s
  `numberAsk`) and answers a higher pick through Forge's own "Other…" follow-up,
  where Forge still checks it against the true maximum. The fork's
  `PlayerControllerHuman.getAnnouncing()` (pin `ed4d9f60`) names the ability so the
  bridge can try its cost at each X with `ComputerUtilMana.canPayManaCost`.

## Where a card's condition is decided — 2026-10-15 (lane CA)

Forge has no "ability word" concept and no single "is this condition on" call.
A conditional ability is scripted in one of four places, and each has its own
checker. `PlayBridge.java`'s `ConditionsOn` asks each with Forge's own method.

- **VERIFIED (read)** — a static ability's `Condition$` (`Metalcraft`,
  `Threshold`, `Hellbent`, `Delirium`, `Ferocious`, `PlayerTurn` …),
  `CheckSVar$` and `IsPresent$` are decided in `StaticAbility.checkConditions`
  (`forge-game/.../staticability/StaticAbility.java:362`), which first
  requires the host to be in one of its active zones (`zonesCheck`, `:337`).
  Carapace Forger's metalcraft is `Condition$ Metalcraft`.
- **VERIFIED (read)** — a trigger's or a replacement's intervening "if"
  (`Delirium$ True`, `Revolt$ True`, `CheckSVar$`, `IsPresent$`, `LifeTotal$`
  …) is `CardTraitBase.meetsCommonRequirements(Map)` (`CardTraitBase.java:290`,
  protected), which reads the map it is handed, not the trait's own.
- **VERIFIED (read)** — a spell's or sub-ability's `Condition*$` params become a
  `SpellAbilityCondition` (`SpellAbilityCondition.setConditions`, `:73`),
  checked by `areMet(sa)` (`:255`); with no activating player set (a card in
  hand) it falls back to the controller and prints a line. An activated
  ability's `Activation$ Threshold`-style restriction is
  `SpellAbilityRestriction.checkOtherRestrictions` (`:349`), mixed in with
  loyalty and activation limits.
- **VERIFIED (read)** — a branching amount is an SVar, `Count$<Name>.<if>.<else>`
  (Galvanic Blast's `Count$Metalcraft.4.2`, Brimstone Volley's
  `Count$Morbid.5.3`) or `Count$Compare <svar> <cmp>.<if>.<else>`, evaluated in
  `AbilityUtils.xCount` (`:1575`, the branches at `:1614` and `:2251-2283`).
- **VERIFIED (read)** — an "instead" is scripted as two branches, the default one
  negated: Arrow Storm's 4 damage carries `ConditionSVarCompare$ EQ0` on the
  raid count, its 5 damage the default `GE1` (`res/cardsfolder/a/arrow_storm.txt`).
  The two branches compare the same count with comparisons that between them
  take every value exactly once, and the default is the one Forge's own
  `Expressions.compare` meets at 0 — Fiery Impulse's default 2 damage is
  `ConditionSVarCompare$ LT2` beside its spell mastery's `GE2`
  (`res/cardsfolder/f/fiery_impulse.txt`), which a list of "negated"
  comparators (`EQ0`, `LT1`) missed (2026-10-16, lane CF). A lone comparison
  met at 0 is not a default: Bloodghast's `LE10` on the opponent's life is a
  bonus (`res/cardsfolder/b/bloodghast.txt`).
- **VERIFIED (measured, `games/magic/server/src/play/condition-met.jvm.test.ts` on
  the claws, run 38860570475)** — a card with only a keyword (Ornithopter's
  Flying) carries traits with no condition parameter, and a checker that reads
  none answers `true`: "has a condition" must be asked apart from "is it met".

## Filtered hands, and the fork's mulligan half — 2026-10-16 (hand smoothing)

The rooms' hand smoothing setting (`MatchSpec.handSmoothing`) is Forge's own
"Filtered Hands" preference plus one fork commit.

- **VERIFIED (read)** — upstream's switch is a process-global boolean,
  `StaticData.setFilteredHandsEnabled` (`forge-core/.../StaticData.java:867`),
  set from `FPref.FILTERED_HANDS` (default `false`, `ForgePreferences.java:210`)
  by `FModel.initialize` (`forge-gui/.../model/FModel.java:255`). Global is safe
  for us because a match is one JVM; `PlayBridge.startMatch` sets it per match.
- **VERIFIED (read)** — upstream used it only for the opening hand:
  `GameAction.drawStartingHand` (pin `ed4d9f6`, `GameAction.java:2299`) took the
  library's top seven and the top seven of one reshuffle and kept whichever was
  closer to `landRatio × 7` (a tie kept the first). Mulligans never read it.
- **Fork `d6901eb` (`cardtable/hand-smoothing`)** — that logic moved to
  `forge.game.mulligan.HandSmoothing.strict`, and `AbstractMulligan.mulligan`
  calls `HandSmoothing.weighted` between its shuffle and its draw: the same two
  candidates, each kept with odds `1 / (1 + distance)`. For a 40-card, 17-land
  deck the expected distance of a hand is 0.92 lands unsmoothed, 0.77 weighted
  and 0.51 strict (computed, not measured).
- **VERIFIED (measured, `games/magic/server/src/play/hand-smoothing.jvm.test.ts` on the
  claws, run 38947333469)** — on one seed the smoothed opening hand is never
  further from the ratio than the unsmoothed deal (seed 7 seat 0: 0 lands → 3),
  and from an identical opening the smoothed mulligan redraws differ while two
  unsmoothed runs repeat exactly.

## An order's caption does not say where the cards go — 2026-10-16 (lane OL)

- **VERIFIED (read)** — `PlayerControllerHuman.orderMoveToZoneList`
  (`forge-gui/.../player/PlayerControllerHuman.java:1119-1180`) captions a library
  order "Closest to top" or "Closest to bottom" from
  `PlayerController.orderedMoveToTopOfLibrary` (`forge-game/.../player/PlayerController.java:205`),
  which reads only `LibraryPosition`/`RevealedLibraryPosition` and otherwise says
  "top". It reverses the answer exactly when it captions "Closest to top". A `Dig`
  moves its rest with `LibraryPosition2`, -1 by default (`DigEffect.java:125,455`),
  so Tezzeret, Agent of Bolas's +1 ("put the rest on the bottom") is captioned
  "Closest to top" and goes to the bottom.
- **VERIFIED (read)** — every caller moves the ordered cards one at a time
  (`GameAction.moveToLibrary` puts -1 at the end, `GameAction.java:887`), so the
  card moved first ends next to the rest of the library: the answer's first card
  when Forge does not reverse it, its last when it does. A scry's bottom group
  (`GameAction.scry`, `GameAction.java:2668-2672`) and a London mulligan's tuck
  are not reversed, so the first card is the highest of them; a scry's or
  surveil's top group is reversed and put on top, so the first is the top card.
- The bridge (`PlayBridge.java`'s `orderDestination`) sends the real zone, end and
  first-card direction on the `order` ask; `games/magic/server/src/play/order-destination.jvm.test.ts`
  checks it against real Forge.

## A look at a library's top, and what moves it — 2026-10-19 (lane FS)

- **VERIFIED (read)** — a look grants the looking player `PlayerMayLook` on exactly the cards it
  shows, its own library included: `PlayerControllerHuman.tempShowCard` → `Card.addMayLookTemp`
  (`forge-gui/.../player/PlayerControllerHuman.java:182-187`), taken back by `endTempShowCards`
  (`:198-205`). Jace, the Mind Sculptor's +2 is a `Dig` (`DigNum$ 1`, `DestinationZone$ Library`,
  `LibraryPosition2$ 0`): the digger is shown the top card (`DigEffect.java:344-354`) and asked
  `chooseEntitiesForEffect` with that card as its `delayedReveal`; what it does not choose goes back
  with `moveTo(Library, c, 0)`.
- **VERIFIED (read)** — a move within one hidden zone keeps the card object: `GameAction.changeZone`
  copies a card only when it is not `suppress`ed (`zoneFrom.equals(zoneTo)` for a non-token,
  `GameAction.java:154`) into a hidden zone (`:171-174`). So a scry's top card, a fate seal's kept
  card or Sensei's Divining Top's rearrangement reaches the wire as a reordered `Library` list, never
  as a new `CardView`; a card from the hand put on top (Brainstorm) is a new one.
- **VERIFIED (measured, `games/magic/server/src/play/fs-top-known.jvm.test.ts` on the claws, run
  39328402310)** — on main `abe771cb`'s server, the fate seal's card stays named in the looking seat's
  state at every one of the 13 state frames until its holder draws it; a scry of the seat's own
  library (Serum Visions keeping two) is missing from all 17 state frames after its look ends.

## An "any color" source's colour can be answered before it is asked — 2026-10-19 (lane LT)

- **VERIFIED (read)** — `ManaEffect.resolve` asks a `Produced$ Any` source's colour from the
  ability's express choice: an empty choice asks `chooseColor` of all five
  (`forge-game/.../ability/effects/ManaEffect.java:151-168`), and a choice of one colour makes
  `PlayerControllerHuman.chooseColor` return it without asking (`case 1`,
  `forge-gui/.../player/PlayerControllerHuman.java:2012-2022`).
- **VERIFIED (read)** — the AI payer writes that choice while it is still only weighing a source:
  `ComputerUtilMana.canPayShardWithSpellAbility` sets an any-colour source's express choice to the
  first of WUBRG that pays the shard (`forge-ai/.../ComputerUtilMana.java:1021-1035` — White for a
  generic shard), and `payManaCost` can then turn the source down (Black Lotus's `AILogic$
  BlackLotus` refuses a spell under four, `SpecialCardAi.java:125-146`; `ComputerUtilMana.java:705-709` excludes it).
  Before fork commit `6e71db52` only the sources it USED were cleared (`resetPayment`, test mode
  only), so a turned-down source kept the colour.
- **VERIFIED (read)** — a human player reaches that payer at every priority window: the fork's
  `AvailableActions.scan` prices each spell in hand with `ComputerUtilMana.canPayManaCost` under a
  swapped-in AI controller (`forge-ai/.../AvailableActions.java:318-326`), and the bridge's X bound
  does the same (`SeatGui.java`'s `affordableX`). The scan's half is fixed by fork `1a55fbb899b`; the X
  bound's is still open (see "A spell lit after a mana undo is refused on the click", its last bullet).
- **VERIFIED (production, m-305dcd0165f1)** — with Mind Stone-and-up spells in hand, tapping Black
  Lotus sent no `getChoices` after the sacrifice confirm and floated {W}{W}{W}. Fork commit
  `6e71db52` snapshots every candidate's express choice when a payment starts and puts it back at
  every exit, test or real.

## A Room's doors are its current state — 2026-10-19 (lane RM)

- **VERIFIED (read)** — Forge keeps a Room's unlocked doors as a set (`Card.unlockedRooms`,
  `forge-game/.../card/Card.java:228`) and shows them as the card's current state, `Card.updateRooms`
  (`:8032`): neither unlocked is `EmptyRoom`, one is that door's `LeftSplit`/`RightSplit`, both are
  `Original`. `EmptyRoom` is nameless (`CardUtil.getEmptyRoomCharacteristic`, `CardUtil.java:215`).
  A Room put onto the battlefield without being cast is set empty (`GameAction.changeZone`,
  `GameAction.java:149-152`). The wire carries the state as `CurrentState`'s `CardStateName` ordinal
  (0 both, 5 left, 6 right, 9 none) beside `Room` and both halves (`CardView.updateState`,
  `CardView.java:1032`, `:1070-1071`). Unlocking fires `GameEventDoorChanged` and the `UnlockDoor`
  trigger (`Card.unlockRoom`, `:7993`).
- **VERIFIED (read)** — a door's unlock is a sorcery-speed ability the card makes on demand and caches
  per door (`Card.getUnlockAbility`, `:8060`; `CardFactoryUtil.abilityUnlockRoom`, "Unlock <door>"),
  offered for each locked door (`Card.java:7408-7414`). It is on no state's ability list, so a reader that
  finds an ability's face by walking `getStates()` finds none for it.
- **VERIFIED (measured, `games/magic/server/src/play/rooms.jvm.test.ts` on the claws, run 39343606183)** —
  both seats' state: a never-cast Room is `CurrentState` 9 and its whole face (ordinal 0) is never sent;
  cast Walk-In Closet is 5; after "Unlock Forgotten Cellar" it is 0. The offer leaves out an unlock the
  seat cannot pay for: with three Forests left only "Unlock Walk-In Closet" was offered (run 39343167782).

## A cost's sacrifice or discard is chosen before the targets — 2026-10-20 (lane BO)

- **VERIFIED (read, pin `6e71db52`)** — `PlaySpellAbility.playAbility` chooses targets
  (`ability.setupTargets()`, `forge-game/.../player/PlaySpellAbility.java:677`) before it pays the
  cost (`payment.payCost`, `:683`), and `CostPayment.payCost` asks each part's choice as it pays it
  (`part.accept(decisionMaker)`). So Bone Shards asked its target, then its sacrifice: the operator
  targeted his Woodfall Primus and then sacrificed it, and the spell fizzled (m-2ade17d9333d). Which
  KIND of additional cost (sacrifice or discard, `K:AlternateAdditionalCost`) is asked earlier still,
  in `chooseOptionalAdditionalCosts` (`getAbilityToPlay`, `:146`).
- **Fork `df73b8d` + `cab6fc5` (`cardtable/cost-choice-first`)** — the operator, 2026-10-20: "sacrifice first
  makes sense to me". `CostPayment.chooseObjectsBeforeTargets` (`CostPayment.java:157`) asks, right
  before `setupTargets` (`PlaySpellAbility.java:678`), every sacrifice or discard picked from a list
  (`isChosenBeforeTargets`: not this card, the whole hand, at random or the last drawn); `payCost`
  pays those choices after the targets (`:216`), re-asking only if a chosen object left its zone in
  between (a mana ability can sacrifice it). Only the question moves: nothing is paid before the
  targets (rule 601.2h stays after 601.2c), the chosen creature stays a legal target, and a cancel at
  the targets rolls the cast back through `rollbackAbility` with nothing paid. Only a payer whose
  `CostDecisionMakerBase.choosesCostObjectsFirst()` is true (the human's `HumanCostDecision`) asks
  this way; the AI is unchanged. A spell without targets now asks the sacrifice before its mana
  (Tinker). Exile, tap and return costs are still picked as they are paid, after the targets.
  `cab6fc5`: while a part is chosen early it is on `game.costPaymentStack`, as `payCost` puts every
  part it pays (`CostPayment.java:171`), so the bridge's `sacrificeAsked` names it a cost's sacrifice
  in either order and the server still takes the only legal one for the seat.

## A constrained search was asked one card at a time — 2026-10-27 (lane multipick)

Verified in `forge-game/src/main/java/forge/game/ability/effects/ChangeZoneEffect.java` at pin `886d7812`:
a hidden-origin search asks a human ONE multi-select (`chooseCardsForZoneChange`) only when
`allowMultiSelect` holds, and it excluded every search with a rule on the chosen set — `DifferentNames`,
`DifferentCMC`, `DifferentPower`, `ShareLandType`, `WithTotalCMC`, `WithTotalPower`,
`WithTotalCardTypes`. Those fell to the `for (i < changeNum)` loop of `chooseSingleCardForZoneChange`
windows titled "(i / n)", narrowing the list after each pick. Counted on that pin, as `ChangeZone`
script lines carrying the parameter: 20 / 1 / 1 / 1 / 5 / 1 / 1 cards (30 in all). The AI never takes
the multi-select (`allowMultiSelect` is false for an AI decider).

The fork (`7454cb11`) drops those exclusions and checks the chosen set instead
(`ChangeZoneEffect.meetsSearchConstraints`, the same `Card` tests the loop filtered with; card types
"among them" as a union of core types), asking again until it holds. Forge's GUI call carries no
ability, so the bridge's `SeatController.chooseCardsForZoneChange` holds it for the ask, which carries
the rules (`ChooseEntitiesForEffectSchema.rules`).

**The rest of the family — 2026-10-28 (lane multipick-2), fork `66ff9c1d`.** Re-counted on pin
`7454cb11` as script files carrying the parameter on that effect's line, the other effects that asked a
human one card at a time and could ask once:

| Effect | Cards | Forge (pin `7454cb11`) |
| --- | --- | --- |
| `ChangeZone` `ChangeType$ EACH a & b` | 17 | `ChangeZoneEffect.java:1120`: one `chooseSingleCardForZoneChange` per type × `ChangeNum`, removing what was chosen |
| `ChooseCard` `ChooseEach` | 9 | `ChooseCardEffect.java:131`: one `chooseSingleEntityForEffect` per type, optional unless `Mandatory` |
| `ChooseCard` `EachBasicType` | 3 | `ChooseCardEffect.java:119`: one per basic land type, not optional |
| `ChooseCard` `EachDifferentPower` | 1 | `ChooseCardEffect.java:194`: one per power among the choices, not optional (not in the first survey) |
| `ChooseCard` `WithTotalPower` | 2 | `ChooseCardEffect.java:146`: a loop of single picks, narrowed by the power left |
| `ChooseCard` `WithDifferentPowers` | 2 | `ChooseCardEffect.java:171`: a loop narrowed by `powerNE` |
| `Dig` `WithTotalCMC` | 3 | `DigEffect.java:263`: a loop narrowed by `cmcLE` (the first survey's 4 counted a `Play` line) |
| `Dig` `ForEachColorPair` | 1 | `DigEffect.java:290`: one per colour pair, not optional |
| `Dig` `WithDifferentPowers` | 1 | `DigEffect.java:307` (Rip-Spawn Hunter; not in the first survey) |
| `CopyPermanent` `WithDifferentNames` | 1 | `CopyPermanentEffect.java:210`: a loop narrowed by name, a confirm to stop |
| `ChooseSource` `Amount` | **0** | no `ChooseSource` script line on the pin carries `Amount$`; nothing to convert |

The fork's `forge.game.ability.effects.ChosenSet` now owns every set rule (AF411's
`ChangeZoneEffect.meetsSearchConstraints` moved into `ChosenSet.meets`, with the `With…` spellings). Each
effect above asks a human decider once (`chooseEntitiesForEffect`; a search through
`chooseCardsForZoneChange`) and re-asks until `meets` holds; an AI decider keeps its old loop. One card for
each kind is a **slot** rule (`ChosenSet.slots`): every chosen card must hold a slot of its own among those
it fits (`ChosenSet.matched`), so no kind is answered twice and no card is chosen for nothing. Where the
single asks could not be declined (`Mandatory`, `EachBasicType`, `EachDifferentPower`, `ForEachColorPair`),
`mustFill` also requires every slot some offered card fits to be **covered** by a chosen card that fits it
(`ChosenSet.fills`) — not held in the matching, so one card of two kinds answers both. A set with rules
always asks in a list, never by clicking cards on the table (`PlayerControllerHuman.useSelectCardsInput`),
because only the list checks the set.

**One card for two kinds — the rulings (2026-10-28, lane choose-each).** This paragraph said here that the
slot rule forbade Cataclysm's artifact creature as both kinds, and flagged that as unverified. It was wrong
about the code: `fills` is a cover, not a matching, and on pin `66ff9c1d` Forge takes Ornithopter as
Cataclysm's artifact *and* creature and the AI's Volcanic Island as Sundering Titan's Island *and* Mountain
(`chosen-sets.jvm.test.ts`, passing on that jar before any change; the fork's own `ChosenSetTest`
`chooseEachMustFillWhatItCan` already asserts `[Ornithopter, Forest]` meets Cataclysm beside Grizzly Bears).
The UI reads the same rule (`search-rules.ts`: `slotFit` is the matching, `fill` the cover). The official
rulings, from Scryfall's API (`/cards/named?exact=…` → `rulings_uri`), quoted with their dates:

| Family (cards on the pin) | Ruling | One card, several kinds? |
| --- | --- | --- |
| `ChooseCard` `ChooseEach` — Cataclysm | 2004-10-04: "If you control a permanent with more than one type, you can choose that same permanent for more than one of the choices if you want to. This makes it possible to select an artifact creature as both your artifact and creature, and then select a land and thereby keep only two cards." Also 2004-10-04: "…you can choose that permanent to be the representative of either type. … if you select a creature for your creature and an artifact creature for your artifact, you get to keep both of these creatures." | **Yes** |
| Cataclysmic Gearhulk | 2016-09-20: "A permanent with more than one type may be chosen as either of the types or both. For example, an artifact creature may be chosen as the artifact, the creature, or both. Choosing the same permanent twice this way has the same result as choosing it once." | **Yes** |
| Tragic Arrogance | 2015-06-22: "If a permanent has more than one of the affected types, it can count for any of them. … you could choose an enchantment creature as both the creature and the enchantment that you're sparing, even if the player controls another creature and/or another enchantment." | **Yes** |
| Liliana, Dreadhorde General | 2024-01-12: "…if a permanent has more than one permanent type, it can count for any of them. … you could choose an enchantment creature as both the creature and the enchantment that you're sparing, even if you control another creature and/or another enchantment." | **Yes** |
| Ajani, Nacatl Avenger | 2024-06-07: "A permanent with more than one type may be chosen as any of its types. For example, an artifact creature may be chosen as the artifact, the creature, or both." | **Yes** |
| Grenzo's Rebuttal | 2014-05-29: "If a permanent has more than one of the listed types, it can be chosen for any of them. For example, if the player to your left controls an artifact creature, you could choose it as the creature, the artifact, or both." | **Yes** |
| Mythos of Snapdax | 2020-04-17: "If you control a permanent with more than one type, you may choose it for each of those types. For example, you could choose an artifact creature as the artifact you keep and also as the creature you keep." | **Yes** |
| Revival Experiment (graveyard, `MinAmount$ 0`) | 2021-04-16: only what the permanent types are and that the cards are chosen on resolution. | Silent; it is not `Mandatory`, so the cover never applies and the matching alone holds (a card returned for one type) |
| Stick Together (`ChooseEach$ Party`) | none on Scryfall | Silent; not `Mandatory`, matching alone |
| `ChooseCard` `EachBasicType` — Global Ruin | 2004-10-04: "If a land counts as multiple basic land types, you can choose it for either or for both of those land types." | **Yes** |
| Sundering Titan (`Defined$ You`, `Choices$ Land`: every player's lands) | 2020-08-07: "If a land has more than one basic land type, it can be chosen more than once." Also: "…must choose one land for each basic land type (Plains, Island, Swamp, Mountain, and Forest), and then they are destroyed simultaneously." and "If one of the basic land types isn't present, it isn't chosen. If the only land of a certain type is one you control, you must choose it." | **Yes** |
| Planar Overlay | 2004-10-04: "If you have a land which counts as multiple land types, you can choose that land as each of those types. For example, a dual land could be chosen as two of your land types." | **Yes** |
| `ChooseCard` `EachDifferentPower` — Celestial Judgment | 2021-09-24: "If there are multiple creatures with the same power on the battlefield, you may choose any of them…" | Moot: a creature has one power, so its slots never overlap |
| `Dig` `ForEachColorPair` — Niv-Mizzet Reborn | 2019-05-03: "A \"color pair\" is exactly two colors." / "…you choose as many cards as you can…" | Moot: a card is exactly one pair, so its slots never overlap |
| `ChangeZone` `EACH` — Shard Convergence | 2009-02-01: "You may find \"dual lands\" with Shard Convergence. The Plains card you find, for example, can have a second subtype. … you may find a Hallowed Fountain (which has subtypes Plains and Island) as the Plains card, and another Hallowed Fountain as the Island card." | Each found card is a card of its own (no ruling lets one card be found twice); none of these searches is `Mandatory`, so the matching alone holds and Volcanic Island fills one slot |
| Conflux | 2018-03-16: "…you may find a white-blue card as the white card and another white-blue card as the blue card." | as Shard Convergence |
| Lotuslight Dancers | 2025-04-04: "…you may find a card that's black, green, and blue as the black card and still find a green card and a blue card." | as Shard Convergence |
| Guided Passage (`Mandatory$ True`, `Chooser$ Opponent`) | 2004-10-04: only "If you have no cards of any of the specified card types, then ignore those types…" | **Silent.** The one mandatory `EACH` search: its cover lets the opponent choose Dryad Arbor as the creature and the land. Forge's own loop removed each pick, so it did not. Kept as landed |
| (beside the family) Atraxa, Grand Unifier — `RepeatEach`, the `order` sheet's `oneEach` | 2023-02-04: "…you may choose to put it into your hand for any of its types. … If you choose it as the artifact card, you could also put into your hand a creature card, and vice versa." | No — one type each (`one-each.ts`), as built |

Decision: no rule changes. Every family whose rulings let one permanent answer several kinds is a
`Mandatory`/`EachBasicType` choice, where `fill` is already the cover; every family where a card is one
found card has no `fill`, so the matching is the whole rule. A per-rule flag would separate nothing the
rulings separate, so none was added. The one place the cover and Forge's loop disagree is Guided Passage,
whose rulings are silent; it stays as landed and is the operator's call.

**A search finds a different card for each kind — 2026-10-28 (lane slot-assign), fork `aa13a597`.** The
operator ruled on Guided Passage: Dryad Arbor as both the creature and the land is "a problem". Measured
first on pin `66ff9c1d` (`chosen-sets.jvm.test.ts`, the new Guided Passage case): the opponent's answer of
Dryad Arbor and Lightning Bolt from a library that also held a Forest and Grizzly Bears was taken at once, no
second ask. Guided Passage's rulings, from Scryfall's API (`/cards/named?exact=Guided Passage` →
`rulings_uri`), are only these two, both 2004-10-04: "If you have no cards of any of the specified card
types, then ignore those types and the opponent only selects cards of the types you do have." and "Yes, your
opponents get to look at all the cards in your library."

The mode now follows the ability's API, never a card name (`ChosenSet.distinct`):

| Family | Mode | Why |
| --- | --- | --- |
| `ChangeZone` `EACH` (Guided Passage, Shard Convergence, …), `Dig` `ForEachColorPair` (Niv-Mizzet Reborn) | **distinct** | a search, a reveal or a dig *finds* a card once; Shard Convergence's, Conflux's and Lotuslight Dancers' rulings each have a dual card found as one kind and another card as the other |
| `ChooseCard` `ChooseEach` / `EachBasicType` / `EachDifferentPower` (Cataclysm, Global Ruin, Sundering Titan, Planar Overlay, …) | **cover** | it *chooses* permanents; every ruling quoted above lets one permanent count as each kind it is |

With `mustFill`, a distinct set must hold as many slots, each with a different card, as any set of the
offered cards could (a maximum matching); so Dryad Arbor alone is enough only when no other creature or land
is offered. A cover set still needs every slot some card fits answered by a chosen card that fits it. Either
way every chosen card holds a slot of its own (`matched`). The slots now carry their kind's name
(`ChosenSet.named`: the `EACH` type as written, the basic type in WUBRG order, the power, the colour pair's
letters), which the bridge sends as the rule's `kinds` beside `distinct`.

The bridge's `SeatController.chooseEntitiesForEffect` holds the ability whenever `ChosenSet.constrains` it
(replacing AF411's `chooseCardsForZoneChange` hook, which went through it anyway), and the ask's `rules`
gain `slots` (`SearchRuleSchema`). A `Dig` with rules is not folded into the dig's order sheet
(`arrange.ts`'s `digAsk`): only the search prompt checks them.

## Forge plays AI against AI headless, and how — 2026-11-07 (lane botgames)

Read at the pin `f216faf58e4` and run on hokon against that pin's jar.

- **`sim` mode is in our jar.** `forge-gui-desktop/src/main/java/forge/view/Main.java:101-103`
  dispatches `sim` to `SimulateMatch.simulate(args)`, and `isCommandLineMode` (`:128`) sets
  `java.awt.headless` for it. The jar carries `forge/view/SimulateMatch.class` and
  `TimeLimitedCodeBlock.class` (`unzip -l`). **[verified]**
- **Its args** (`SimulateMatch.java`, `simulate` and `argumentHelp`): `-d <deck>…` (a name in the
  deck store, or a `*.xyz` file name **relative to `ForgeConstants.DECK_CONSTRUCTED_DIR`**, i.e.
  `~/.forge/decks/constructed/`: an absolute path is prefixed with that directory and fails with
  `No deck found in …`, `deckFromCommandLineParameter`), `-n` games, `-m` best of N (overrides `-n`;
  plays `while (!mc.isMatchOver())`), `-f` game type, `-s` seed (sets the process-wide
  `MyRandom`), `-a` AI profile per deck, `-c` seconds per game before it is called a draw
  (`GameRules.simTimeout`, default **120**), `-q` results only, `-t`/`-p`/`-D` a tournament.
  **[verified, read and run]**
- **What it does per game** (`simulateSingleMatch`): `mc.createGame()`, `game.setNoGUIUser()` (every
  `Card` then gets a `DummyCardView`, `Card.java:418`), `mc.startGame(game)` on a
  `TimeLimitedCodeBlock` executor, and on the clock running out `game.setGameOver(GameEndReason.Draw)`.
  No `HostedMatch`, so no spectator `IGuiGame`: that window (`HostedMatch.java:261-265`, when
  `humanCount == 0`) is why our bridge refused an all-AI match. **[verified]**
- **What it prints, all on stdout:** a header (`Ai(1)-Goblins vs Ai(2)-Bears - one game of
  Constructed`, which says "one game" even under `-m 3`), each game's log (`-q`: only its
  `MATCH_RESULTS` lines, `Game Outcome: …` and `Match Result: …`), then `Game Result: Game N ended
  in <ms> ms. <name> has won!` or `… ended in a Draw!`. Run: Goblins (17 Mountain, 23 Raging Goblin)
  vs Bears (17 Forest, 23 Grizzly Bears), `-m 3 -q`: Bears 2-0 in 2256 ms and 1003 ms, 8.5 s wall
  for the whole JVM. **[verified, run]**
- **Why the bridge does not call it.** stdout is the bridge's line protocol, and `-s` sets the
  random for the whole process, which a JVM hosting 25 matches cannot share. `PlayBridge.playHeadless`
  does the same steps on `forge.game.Match` itself (`Match.createGame`, `Match.startGame`, which binds
  `MyRandom` to the game's own random at this pin, `Match.isMatchOver`), says one `gameover` line
  per game with the winning seat, and runs inside the shared `--host` JVM like any match. Through the
  real pool (`botgames.jvm.test.ts`): Bears 2-0, games of 5379 ms and 2610 ms, 19.6 s including the
  JVM's boot. **[verified, run]**

## The pin moves to upstream of 2026-11-08 — what changed under the bridge (forge sync)

The pin moved from fork `f216faf58e` (upstream `2cd497cfbe`, 2026-09-11) to WolffM/forge
`cardtable/upstream-2026-11-08` (upstream `960c343030` plus our commits). The ledger of every upstream
commit is `docs/planning/forge-upstream-sync-2026-11-08.md`. Facts the bridge now rests on, each read
in that tree (paths under `forge/`):

- **VERIFIED — one selection call.** `setSelectables`, `clearSelectables`, `setHighlighted`,
  `setWeaklySelectable` and `clearWeaklySelectable` are gone from `IGuiGame` and `ProtocolMethod`;
  every input sends `setSelection(Selection)` instead
  (`forge-gui/src/main/java/forge/gamemodes/match/Selection.java`: `cards`, `min`, `max`, `targets`,
  `chosen`, `actionable`). It goes out from `InputBase.showMessageInitial` → `showSelection()`,
  **after** `showMessage()`, so with the input open, and `InputSyncronizedBase.stop()` sends
  `Selection.ofChosen(keptMarks)`. The "Wave 22" facts above about `setSelectables`' two call sites in
  input constructors describe the old pin. The bridge diffs each selection against the last
  (`SeatGui.setSelection`) and sends the old five frames.
- **VERIFIED — a selection arrives late, and names its input (fork).** The client decodes a
  `setSelection` only after the deltas ahead of it (`GameClientHandler.decodeArgs`), on its channel
  thread, so by then the host's game thread may be on the next input. The fork adds
  `Selection.input` (`InputBase.getSelectionId`, set by `InputBase.showSelection`; 0 from any other
  caller), and the bridge keys the offer to it, never to the input open when it arrives.
- **VERIFIED — "Waiting for …" is the client's.** The host sends only `awaitNextInput`
  (`ProtocolGuiGame.awaitNextInput`, `updateAutoPassPrompt` when a yield is on); the client composes
  the prompt 250 ms later on a timer (`AbstractGuiGame.awaitNextInput` → `updatePromptForAwait`),
  with the yield line from its own copy of the yield state (`currentYieldMessage`). An input sends its
  bar before its prompt (`updateButtons`, then `showMessage`), and Forge's client cancels the wait only
  on the prompt (`CMatchUI.showPromptMessage`). `SeatGui` composes the wait itself instead
  (`awaitNextInput`), dropped once a prompt or bar follows, reading the yield off the host's
  `YieldController`.
- **VERIFIED — an AI cut is logged either way (fork).** `AiController.chooseSpellAbilitiesToPlayFromList`
  arms the eval thread with the shared deadline (`AITimeoutTracker.arm`/`check`), so the eval thread
  stops itself and returns what it approved; upstream printed `AI eval thread at timeout:` only when
  the game thread's `future.get` timed out first. The fork prints it from the game thread in both cases.
- **VERIFIED — the client times its server out (fork).** `FGameClient` closes and reconnects after
  `READER_IDLE_SECONDS` with nothing read (`LobbyUpdateHandler.userEventTriggered`); upstream hardcoded
  45 s. The fork makes it the server's `forge.net.heartbeatTimeout`, never under three heartbeats.
- **VERIFIED — zones are the client's.** `tempShowZones`, `hideZones` and `restoreOldZones` are gone,
  and `openZones` is no longer a protocol method (Forge #12023, `ProtocolMethod.java`); a reveal is
  `showRevealedCards` / `hideRevealedCards`. The "fifteen asks" above are now thirteen.
- **VERIFIED — view properties.** `TrackableProperty.java` has 211 constants: `WasDestroyed`,
  `Needs{Tap,Untap,Transform}Animation`, `AvatarLifeDifference`, `HasBackSide` and
  `RevealedCardsCollection` are gone; `SharedTeam`, `Stickers`, `StickerSheets`, `TargetStackItems`
  are new.
- **VERIFIED — the asks are `ProtocolGuiGame`'s.** `RemoteClientGuiGame` now extends
  `forge-gui/src/main/java/forge/gamemodes/net/ProtocolGuiGame.java`, where `getChoices`, `order` and
  `chooseEntitiesForEffect` park; a stack-frame match on `RemoteClientGuiGame` finds nothing.
- **VERIFIED — undo.** `forge-game/src/main/java/forge/game/undo/UndoManager.java` rewinds whole-game
  mementos, checkpointed at every priority (`PlayerControllerHuman.chooseSpellAbilityToPlay`), in the
  mode `FPref.UI_UNDO_MODE` names (default `Free`). The fork keeps the stack's mana undo
  (`MagicStack.undo`) for the land click; the JVM-wide preference is `Off`, and the bridge turns each
  hosted game's undo on itself (`docs/planning/undo-plan.md`, fork branch `cardtable/undo`):
  - `UndoManager.setHostMode(FREE)` and `setRetainedBudget` (fork `86392f09da`): the host's mode wins
    over the preference, and each game gets `maxMemory / 7 / 25` (the bridge's `UNDO_BUDGET_BYTES`,
    `-Dcardtable.undoBudgetMb`), not Forge's one-game `maxMemory / 7`.
  - The reach (`PhaseHandler.mainLoopStep`, upstream's own code again since fork `688f9b65e8`): the history
    ends when a player who is not its owner ACTS ("Opponent acted", after `chooseSpellAbilityToPlay` returns an
    action). From `86392f09da` to `688f9b65e8` the fork ended it when such a player merely RECEIVED priority,
    and since the host passes a caster's priority on their own spell (`passOwnSpell`), that put every cast
    out of reach the moment it was made: in prod only land drops and mana taps were ever undone (22 undos,
    11-22 to 12-10, all of them). Another human's priority prompt still ends it (`UndoManager.checkpoint`,
    "Another player had priority"), so between two humans a cast is still out of reach once the
    opponent is prompted, auto-passed or not. Forge's other barriers stand: phase begin, turn end, a draw and a mill (`Player.drawCard`, `mill`),
    a reveal, scry and surveil (`PlayerControllerHuman`), any draw from the game's random
    (`MyRandom.callCount`, which since fork `0c448f3502` counts a game's own bound random, not only the
    JVM-wide one; fork `af9c446d04` makes the counting wrapper call the delegate's own draw methods, so the
    bridge's `RiggedCoinToss.nextInt(2)` override still decides who is asked play-or-draw), and another human's priority prompt.
  - `PlayerControllerHuman.canRewind` / `rewindLastAction` (fork `86392f09da`): the rewind, beside the
    stack undo (`canUndoLastAction` / `tryUndoLastAction` / `tryUndo(Card)`, unchanged). A mana ability
    activated at priority is an action of its own: it gets a checkpoint, so a press after "tap Mana
    Confluence, cast Bears" takes back the cast and a second press the tap and its life
    (`undo.jvm.test.ts`).
  - Measured 2026-11-11 (one game, two 60-card libraries, ~20 permanents, hokon at load ~65): the
    history's baseline is 4.7 MB and each step adds 0.4–0.6 MB (`UndoManager.retainedBytes`); a
    baseline capture took 102 ms and a step 26–37 ms (`-Dforge.undo.debug=true`). Not measured: a JVM
    holding 25 such games at once.
- **VERIFIED — AI.** `forge-core/src/main/java/forge/util/AITimeoutTracker.java` gives every AI decision
  one deadline (`Game.getAITimeout`); `FPref.MATCH_AI_FLAT_MONTE_CARLO` (default `true`, Max on
  desktop, `HostedMatch.java:165`) turns on Flat Monte Carlo rollouts. The bridge sets it `false`
  and sets the game's own `AI_FLAT_MONTE_CARLO`/`_LITE`/`_MAX` per match from `CARDTABLE_AI_FLAT_MC`
  (default `off`; measured and kept off 2026-11-10, `docs/planning/flat-mc-ai.md`).
- **VERIFIED — our fork's per-game `AiCache` keeps every game alive** (fork `7878fe7546`,
  `forge-ai/src/main/java/forge/ai/AiCache.java`): a `Cache<Game, …>.weakKeys()` whose values hold the
  game's cards and players, so the key is never released. Seen as 198 live `Game` for 4 matches
  (class histogram) and a JFR old-object sample rooted at `AiCache.byGame`. Fix on fork branch
  `cardtable/aicache-per-game` (`800980bbc5`, cache on `Game.getAiCache`), not yet pinned.
- **VERIFIED — one hosting server per process became several.** `HostingServer.java` is upstream's
  hook for "the server this process hosts"; the fork makes it a set and finds a game's server by
  `Server.hosts(game)`.

## The offer scan priced a spell without its mana conversions — 2026-11-19 (Cruelclaw's Heist)

- **VERIFIED (read)** — a payment's mana conversions live on the payer's pool as a matrix, and three
  things write it: the permission a spell is cast by (`CardPlayOption.applyManaConvert`,
  `forge-game/src/main/java/forge/game/card/CardPlayOption.java:74-83`: `MayPlayIgnoreType` is "mana
  of any type", `MayPlayIgnoreColor` "any colour"; 70 card scripts carry one of the two), a
  `ManaConversion$` on the ability or the static that granted it, and every `Mode$ ManaConvert`
  static that applies (`forge-game/src/main/java/forge/game/staticability/StaticAbilityManaConvert.java`;
  17 scripts). A human's real payment sets all three (`PlaySpellAbility.java:642-662`).
- **VERIFIED (read)** — the AI payer sets them only for a player nobody controls
  (`forge-ai/src/main/java/forge/ai/ComputerUtilMana.java:678`, `ai.getControllingPlayer() == null`:
  "already done via autopay"). The fork's `AvailableActions` runs under a swapped-in AI controller
  with no payment begun, so through pin `af9c446d04` its `canAfford` priced such a spell against the
  lands as written: a Scrapshooter ({1}{G}{G}) that Cruelclaw's Heist lets five Swamps pay for was
  never offered, and a click on it was refused (m-4040eb536bf4).
- **VERIFIED (read)** — fork `1a56d05755` (pinned): the payer's block is a helper,
  `ComputerUtilMana.applyManaConversions` (`ComputerUtilMana.java:638-652`), and
  `AvailableActions.canAfford` (`forge-ai/src/main/java/forge/ai/AvailableActions.java:384-408`)
  calls it before pricing, then puts the pool's matrix back as it found it. The fork's own unit
  test is `forge-ai/src/test/java/forge/ai/AvailableActionsManaConversionTest.java`.
- **ASSUMED until CI runs it** — that the jar offers and casts the card: `e2e/heist-exile-cast.spec.ts`
  (off colour and on colour) is the proof, not yet run on the pin.
- **VERIFIED (read), not run** — one conversion is optional, North Star's
  (`forge-gui/res/cardsfolder/n/north_star.txt`, the only `ManaConvert` static with `Optional$ True`).
  `StaticAbilityManaConvert.checkManaConvert` (`:41-47`) asks `confirmStaticApplication`, and first
  clears the effect's remembered cards, then remembers the spell on a yes. Under the scan's AI
  controller the answer is always yes with nobody asked (`AiController.confirmStaticApplication`
  returns `true`), so with the effect out every spell is priced as any-type, which is what the
  player could choose. The scan does not put the effect's remembered card back: after it, the
  effect remembers the last spell it priced, where before the pin the scan never touched it. A real
  payment clears and rewrites it before its own confirm, so only a scan that ran between a payment
  and that spell's `SpellCast` trigger (the effect's `ForgetOnCast`) could change which spell uses
  the effect up. Whether a scan runs in that gap was not traced.

## Which Yes/No of an ability is its cost — 2026-11-19 (lane costconfirm)

Every Yes/No Forge asks about an ability is an `InputConfirm` with that ability on it
(`InputConfirm.sa`), so the input cannot say what kind of question it is; where Forge asks from can.
Read from the pin (`1a56d057`), nothing here was run except through the specs named at the end.

- **VERIFIED (read)** — the order of a cast or activation, `PlaySpellAbility.playAbility`
  (`forge-game/src/main/java/forge/game/player/PlaySpellAbility.java:581-737`): the optional keyword
  costs are asked first (`:634` → `GameActionUtil.addExtraKeywordCost`, `GameActionUtil.java:617`), then
  the `CostPayment` is made (`:638`), then the sacrifices and discards are chosen (`:678` →
  `CostPayment.chooseObjectsBeforeTargets`), the targets, and the rest is paid (`:685` →
  `CostPayment.payCost`). Both `CostPayment` steps decide a part by `part.accept(decisionMaker)`
  (`CostPayment.java:172`, `:227`), which for a human is one `visit` of `HumanCostDecision`
  (`forge-gui/src/main/java/forge/player/HumanCostDecision.java`, 40 `visit` overloads, one per
  `ICostVisitor` method); `payCost` then pays it (`part.payAsDecided`, `:235`).
- **VERIFIED (read)** — the Yes/No questions raised inside a `visit`. 23 go through
  `controller.confirmPayment(cost, question, ability)` (`HumanCostDecision.java:92, 187, 214, 236, 287,
  462, 471, 572, 616, 627, 657, 716, 738, 754, 765, 798, 878, 907, 926, 1205, 1302, 1311, 1498`).
  **One does not**: `visit(CostRemoveCounter)` asks "Remove all counters?"
  through `InputConfirm.confirm(controller, ability, prompt)` itself (`:1196`) when the cost removes
  every counter from its own source (`SubCounter<All/…>`, 10 card scripts: Sage of Hours, Jar of
  Eyeballs, Essence Bottle, Geometric Nexus, Hankyu, Catti-brie of Mithral Hall, Molten Hydra, Vish Kal,
  Relic Amulet, Torture Chamber). The other direct GUI calls in the file are list choices
  (`getGui().oneOrNone`, `:388, 444, 698, 834, 863`), not a Yes/No. Declining any of them returns no
  decision and the activation is cancelled, so for an ability the player chose they are not a choice —
  **except Forage** (`:627`): its "Sacrifice Food" Yes/No picks between sacrificing a Food and exiling
  three cards from the graveyard (`:626-637`: asked whenever a Food can be sacrificed; the exile way
  needs three exilable cards).
- **VERIFIED (read)** — the Yes/No questions with the same ability on them that are NOT its cost:
  `addExtraKeywordCost` → `PlayerControllerHuman.chooseNumberForKeywordCost`
  (`PlayerControllerHuman.java:3988`, a Yes/No when the cost can be paid once: Offspring, Casualty,
  Conspire, Harmonize's tap), asked before any part is decided; and what paying a decided part sets
  off, asked after its `visit` returned while the part is still on `game.costPaymentStack` — a die
  roll hands the ability to `RollDiceEffect.rollDiceForPlayer` (`CostRollDice.java:50`), whose
  "Increase or Decrease?" is a `chooseBinary` with that ability (`RollDiceEffect.java:208`). So the
  cost stack alone does not tell a cost question from the rest; the `visit` does.
- **VERIFIED (read)** — a cost asked while an effect resolves ("unless you pay", echo, cumulative
  upkeep, a cost paid during a roll) goes through `PlaySpellAbility.payCostDuringAbilityResolve`
  (`PlaySpellAbility.java:156-421`; callers `PlayerControllerHuman.java:1917, 2388, 2394`), which asks
  nine `confirmPayment` questions of its own (`:174, 179, 222, 237, 253, 330, 336, 369, 382`) and
  visits the simple parts with a decision maker made with `effect = true` (`:183`). All of them are
  the payer's to decline. A cast or activation makes its decision maker with
  `effect = ability.isTrigger()` (`:678, :685`).
- **What the bridge does with it**: `SeatController.getCostDecisionMaker` hands a cast or activation
  (`effect` false) a `HumanCostDecision` that names the ability for the length of each `visit`
  (Forage's only when fewer than three cards can be exiled, so its Yes/No is no choice), and `confirmAbility.cost` is set only on a confirm carrying that same ability.
  **ASSUMED until CI runs it**: `e2e/all-counters-cost.spec.ts` (Sage of Hours, no question),
  `e2e/offspring-asks.spec.ts` (still asked), and the existing cost confirms
  (`e2e/lotus-colour.spec.ts`, `w52-s-augur.jvm.test.ts`).

## Which floating mana a step's end takes — 2026-11-28 (lane board-signals)

Verified at the pin (`c2f7baafe1`), `forge-game/src/main/java/forge/game/mana/ManaPool.java`:

- `clearPool(true)` (`:119-175`) is what empties a pool as a step or phase ends. It keeps:
  everything when a `LoseMana` replacement applies (`:126-138`: `Skipped` keeps the pool, as Upwelling;
  a conversion keeps it as the converted type, as Kruphix's colourless); every colour
  `StaticAbilityUnspentMana.getManaToKeep(owner)` names (`:141-143`, Omnath, Locus of Mana's green); a
  mana whose ability is `PersistentMana` ("until end of turn, you don't lose this mana as steps and phases
  end": Rousing Refrain, Sap Sucker, 24 scripts) except in cleanup (`:152-155`); and combat mana until the
  end of combat (`:156-158`, 2 scripts).
- `willManaBeLostAtEndOfPhase()` (`:89-107`), which Forge's own pass prompt asks
  (`forge-gui/.../match/input/InputPassPriority.java:318`), checks the replacement and the kept colours but
  not persistent or combat mana: its line `:104` is `// TODO isPersistentMana`. So it says "lost" of mana
  that stays. The bridge follows `clearPool` instead (`PlayBridge.java`'s `manaLostAtStepEnd`, sent on every
  bar as `updateButtons.manaLost`).
- A scenario's `humanpersistentmana=` (`forge-game/src/main/java/forge/game/GameState.java:1331`, applied
  at `:2085` through `updateManaPool(…, persistent = true)`, `:1566-1582`) makes its mana with the same
  `PersistentMana` parameter a card's ability carries.

## A card exiled by anything names it, whether or not it ever looks again — 2026-12-03 (exile chips)

Verified at the pin (`1c2f48458`), `forge-game/src/main/java/forge/game/`:

- `ability/SpellAbilityEffect.java`'s `handleExiledWith` (`:1145-1177`) runs for every card an effect
  exiles: it adds the card to the source's exiled list (`addExiledCard`, `:1165`) and names the source on
  the card (`setExiledWith`, `:1173`), which `Card.setExiledWith` (`card/Card.java:2177-2179`) writes to
  the view as `TrackableProperty.ExiledWith`. A cost does the same: `cost/CostExile.java:294` calls it
  from `doPayment`. Nothing on either path records whether the source ever reads the card again, so
  Food Chain's cost and Lion Sash's graveyard exile name their permanent exactly as Banisher Priest does.
- What does read it is in the source's own script: a param naming `ExiledWith` (Oblivion Ring's
  `TrigReturn`: `Defined$ ExiledWith`; Agatha's Soul Cauldron's `Creature.ExiledWithSource`; every
  Hideaway land's `AB$ Play | Defined$ ExiledWith`, 15 of 15 scripts) or an exile with a `Duration$
  Until…` (Banisher Priest's and Portable Hole's `TrigExile`: `Duration$ UntilHostLeavesPlay`), often in
  a `DB$` SVar a trigger names. Food Chain's `X` is `Exiled$CardManaCost/Plus.1`, the cost it paid.
- The bridge reads those scripts (`BoardFacts.readsWhatItExiled`) and sends a face-up card's
  `ExiledWith` as null when its keeper reads none of them; a face-down card keeps it (it is tucked
  under the keeper). `e2e/af744-exile-chips.spec.ts`, `exile-keepers.jvm.test.ts`.

## A mana ability's amount read off its own cost prices as 0 — 2026-12-04

Food Chain's `X` is `Exiled$CardManaCost/Plus.1` and Priest of Yawgmoth's `Sacrificed$CardManaCost`
(`forge-gui/res/cardsfolder/f/food_chain.txt`, `p/priest_of_yawgmoth.txt`): each reads the card its own
cost took. The class, every `AB$ Mana … Amount$ X` whose `SVar:X` reads its own cost's paid list: Food Chain
(`Exiled$`), Priest of Yawgmoth, Red Priest of Yawgmoth, Slobad, Iron Goblin, Soldevi Adnate, Illuminor
Szeras (`Sacrificed$CardManaCost`). A creature only such a source can pay for is not playable from the hand;
the player had to make the mana first. **Fixed by fork `1d7be7d96b4`, pinned at `bf4bce78725`** (the 2026-12-04 upstream sync,
`docs/planning/forge-upstream-sync-2026-12-04.md`): the fork fix below plus the bridge fact, last bullet.

- **VERIFIED (read, pin `1c2f48458`)** — a cost writes what it took to the ability's paid list under its
  own key (`CostPartWithList.reportPaidCardsTo`, `forge-game/.../cost/CostPartWithList.java:74-86`; the keys
  `CostExile.HashLKIListKey = "Exiled"` `:338`, `CostSacrifice.getHashForLKIList` `"Sacrificed"`
  `:169-171`), and the amount reads it back off the root ability (`AbilityUtils.getPaidCards`,
  `AbilityUtils.java:3971-3978`; `SpellAbility.getPaidList(key, true)` `:956-958`). Before the cost is
  paid there is no list, so `calculateAmount` returns **0** without reaching `/Plus.1`
  (`AbilityUtils.java:708-723`), and the AI payer skips the source: `ComputerUtilMana.chooseManaAbility`
  (`forge-ai/.../ComputerUtilMana.java:366-369`, "wrong gamestate for variable amount").
- **VERIFIED (read)** — the offer prices a spell with that payer (`AvailableActions.canAfford`,
  `forge-ai/.../AvailableActions.java:460-482`), and none of its three fallbacks reads such a source. So the
  spell is not in `setWeaklySelectable`, a click on it is refused (`InputPassPriority.onCardSelected`,
  `forge-gui/.../match/input/InputPassPriority.java:357-366`), and the bridge's "not enough mana" mark agrees
  (`SeatController.heldBackByCost` → `canAfford`, `games/magic/server/src/play/bridge/SeatController.java:502-508`).
  Auto in a payment is lit only when the payer covers the whole cost (`InputPayMana.updateMessage`,
  `ensureAutoPayManaSources`, `forge-gui/.../match/input/InputPayMana.java:426-486`), so it stays greyed too.
- **VERIFIED (run 47301577615, pin `1c2f48458`)** — a jar case (alice's main, no land; Food Chain and a
  Grizzly Bears with a Llanowar Elves, a Centaur Courser and a Giant Growth in hand; a Priest of Yawgmoth and
  a Millstone with a Ravenous Rats): Forge offered the source alone. `the Llanowar Elves is in the set Forge
  offers … expected [ 90 ] to include 81`; `the Ravenous Rats is in the set Forge offers … expected [ 88 ] to
  include 81`. The server kept both windows (`stop-phase`).
- **VERIFIED (built and run)** — a fork fix, `217a88b4829` on `WolffM/forge` branch
  `cardtable/w158-cost-mana`, re-applied as `1d7be7d96b4` on `cardtable/upstream-2026-12-04` (`AvailableActions.java` only, +89 −1): after the three fallbacks,
  `canAffordWithCostScaledMana` finds each battlefield mana ability whose `Amount` SVar starts with its own
  exile's or sacrifice's paid-list key, puts each card that cost could take on that list in thought (never
  the spell's own card or one it targets), reads `amountOfManaGenerated` and puts the list back; where
  `meetsManaRestrictions` lets the mana pay for the spell, it pays that much of one colour the source makes
  and asks the payer about the rest without the source and the card. Its variant without the restriction
  check (`63b97209ab7`, run 47302166599, built on the claw) offered the Elves, the Courser **and** the Giant
  Growth (`expected [ 81, 82, 83, 90 ] to not include 83`): the offer half works, and the restriction check
  is what keeps an instant out.
- **VERIFIED (run 47302166599)** — the offer is not the whole fix. With the Ravenous Rats offered, a click
  opened its payment, and the server cancelled it itself before the seat saw it:
  `{"evt":"ask-unanswerable","card":81,"method":"payment","why":"nothing can pay {1}{B}"}`,
  `{"evt":"auto-cancelled","cost":"{1}{B}","own":true}`, `{"evt":"prompt-withheld","kind":"payment","why":"auto-cancel"}`,
  then a refusal flash. The rule is `noWayToPay` (`games/magic/server/src/play/auto.ts`, `PromptFacts`):
  a payment whose Auto is greyed and whose highlighted sources plus floating mana number fewer than the
  cost's symbols (`fewestManaToPay`) has no way to pay, so `answerability` cancels it. It counts each
  highlighted source as one mana; Auto is greyed because the payer still skips the source. One source
  against `{1}{B}` or `{2}{G}` is cancelled; a `{G}` would not be (**ASSUMED**: no run cast the Elves).
- **What the whole fix needs** — the fork fix together with either a fact from the bridge that a highlighted
  payment source's amount scales with its cost, which `noWayToPay` then does not count as one mana, or the
  payer itself pricing these sources (its `amount <= 0` skip), which lights Auto and changes the AI's own
  payments too. The fork fix alone would highlight the creature and then cancel its payment, which is worse
  than refusing the click.
- **The bridge fact, chosen** — `AvailableActions.scalesWithItsCost(ma)` (fork `1d7be7d96b4`) says a mana
  ability's amount reads its own cost. While a payment is open, `SeatGuiOffers` marks the payment prompt
  with `costScaled`, the seat's battlefield cards holding such an ability (`tier-b` `ShowPromptMessage`), and
  `noWayToPay` is false while any of the payment's actionable cards is one of them. The payer's
  `amount <= 0` skip is unchanged, so Auto stays greyed in that payment and the AI pays as before; the
  player clicks Food Chain. `cost-scaled-mana.jvm.test.ts` casts both creatures through it; `auto.test.ts`
  holds the rule.

## A spell lit after a mana undo is refused on the click — 2026-12-09

The forge-monkey's `click-refused` (5 of 5 flags in two matches): seat 0 taps a land for mana, clicks it again (the
undo), then clicks a spell the highlight after the undo lights, and Forge refuses the click. All facts at pin `bf4bce787`.

- **VERIFIED (read)** — the refusal is the click's own price. A click on an untapped card reaches
  `InputPassPriority.onCardSelected` (`forge-gui/src/main/java/forge/gamemodes/match/input/InputPassPriority.java:350-366`),
  which keeps `AvailableActions.offered` (`forge-ai/src/main/java/forge/ai/AvailableActions.java:116-125`) and flashes
  `flashIncorrectAction` when nothing is left (`:361-364`). `offered` is `canTake` (`:260-262`), whose `canAfford`
  (`:467-492`) asks the AI payer, `ComputerUtilMana.canPayManaCost` (`:483`), under a swapped-in AI controller.
- **VERIFIED (read)** — the highlight after the undo is not a scan. A click on a tapped land is taken first by
  `InputBase.selectCard` → `PlayerControllerHuman.tryUndo` (`forge-gui/.../match/input/InputBase.java:173`,
  `forge-gui/src/main/java/forge/player/PlayerControllerHuman.java:3061-3068`); `afterUndo` (`:3069-3080`) adds the
  untapped permanent to `cachedActionableCards` and keeps the rest, and `getActionableCards` reuses that cache (`:1771`).
  The cache is the scan of the window before the undo (`chooseSpellAbilityToPlay`, `:1866-1869`), taken with the land's
  mana floating, so a spell that mana made affordable stays lit after the mana is gone.
- **VERIFIED (read)** — the bridge adds nothing to either: `SeatController.getActionableCards` returns
  `super.getActionableCards` (`games/magic/server/src/play/bridge/SeatController.java:458-459`), and
  `SeatGuiOffers.syncActionable` sends that set as `setWeaklySelectable` (`SeatGuiOffers.java:1436-1446`). The click
  goes to Forge's input unfiltered.
- **VERIFIED (run 48305130993, `undo-then-cast.jvm.test.ts` on `verify/w182-a-red`)** — four boards, seat 0's main,
  tap a land, (play a land), click the tapped land to untap it, click the spell:
  - two Wastes, Mind Stone: lit before, lit after the undo, the click answered (green);
  - Ancient Tomb at 20 life, Mishra's Factory played after the tap, Trinisphere: dark before (two mana), lit with the
    mana floating and after the undo, answered (green);
  - the same at **3 life**: lit after the undo, **refused** (`undo-then-cast.jvm.test.ts:171`, "lit means castable:
    expected 'refused' not to be 'refused'");
  - Urborg, Tomb of Yawgmoth and Cascading Cataracts (a tapped Grim Monolith beside them), Sorcerous Spyglass: **dark
    before the tap**, lit with Urborg's {B} floating and after the undo, **refused** (`:186`, the same message).
  In both refused cases the spell was then cast from the same lands tapped by hand (`byHand: true`). So the spell is
  castable: the highlight after the undo is right by accident, and the click's price (and the priority scan's, which
  read the same untapped board as dark before the tap) is wrong. This is h2, not a stale highlight hiding an uncastable
  spell.
- **VERIFIED (run 48306762572, a scratch board census)** — on an untapped board, Mind Stone ({2}) is dark beside an
  Ancient Tomb at 5, 4, 3 or 2 life and lit at 6 (run 48313237929) and 20; Trinisphere is dark beside an Ancient Tomb
  and a Wastes at 3 life.
  **VERIFIED (read)** that this is the AI's own fear of the Tomb's damage: the payer drops a mana ability whose
  sub-ability the AI would not play (`ComputerUtilMana.getAvailableManaSources` `:2466`,
  `groupSourcesByManaColor` `:2560`, `chkDrawbackWithSubs(ai, sub).willingToPlay()`), and Ancient Tomb's
  `DBPain` (`DealDamage | Defined$ You`) is refused by `DamageDealAi.damageChooseNontargeted`
  (`forge-ai/src/main/java/forge/ai/ability/DamageDealAi.java:865`, `restDamage + 3 >= p.getLife()`: "from this spell
  will kill me"). A human may tap it at any life.
- **VERIFIED (runs 48306762572, 48313237929)** — a land with a second mana ability that costs {5} prices a spell dark
  when the board has exactly enough sources for it: Mind Stone ({2}) beside Cascading Cataracts ("{T}: Add {C}",
  "{5}, {T}: Add five mana in any combination of colors") and one Wastes, Swamp or Urborg is dark, in either order,
  and so is Mind Stone beside Crystal Quarry ("{5}, {T}: Add {W}{U}{B}{R}{G}") and a Wastes, and Trinisphere beside
  Cataracts and two Wastes. With a source to spare it is lit (Mind Stone beside Cataracts and two Wastes; Trinisphere
  beside two Cataracts and a Wastes; Sol Ring, {1}, beside Cataracts alone), and so are two Cataracts for Mind Stone (an exception the
  assumption below does not explain). A
  filter that costs {1} is fine (Shimmering Grotto and a Wastes: lit).
  **VERIFIED (read; it predicts every board above, the exceptions included)**: the payer leads with the {5} ability
  as a source "needed either way". `requiredSourcesFirst` (`ComputerUtilMana.java:1153-1190`, called for a generic
  shard at `:948`) puts first any ability making 2 or more whose card the rest of the sources could not do without
  (`:1176`: their total minus its card's best < the cost), and it counts the {5} ability's gross five, not the none it
  nets. On an exact board that is true, so the test payment takes it, adds its {5} to the cost (`:1054`), and drops
  the land from the sources (`:1058`); what is left cannot pay five. With a source to spare the test at `:1176` is
  false (two Cataracts: 10 - 5 = 5; Cataracts and two Wastes: 7 - 5 = 2) and the plain {T} pays; a {1} cost never
  reaches it (`:1155`, generic < 2), nor does a {1} filter (it makes one). Led with, such an ability always fails:
  the rest is short of the cost by its own premise and now owes five more.
- **VERIFIED (read)** — `ai.isAI()` is false for a human under `withAiController`'s swap: `Player.isAI` reads the view
  (`forge-game/.../player/Player.java:3049-3051`), which only `dangerouslySetController` sets (`:2692`);
  `runWithController` → `addController` (`:2633-2640`) leaves it. So the payer's `isAI()`-gated preferences
  (`sacrificePunished` at `ComputerUtilMana.java:2358`, Black Lotus at `:963`, the Command-zone combo reserve, Lion's
  Eye Diamond, the manland and equip checks, `AILifeThreshold`) never applied to a human's price. What applied are the
  ungated ones: the sub-ability willingness (`:2466`, `:2560`), the life floor (`:2551-2554`, the same floor of 1 that
  `canPayTestLifeCost` keeps for a human) and the lead in `requiredSourcesFirst`.
- **The class**: the offer and the click price a human's spell with the AI payer (which sources the AI is willing to
  use, and how far its one-pass search goes), not with what the payment input lets a human tap. Every source the payer
  declines or misses makes a castable spell dark and refuses its click; the undo is only how the monkey saw it, because the floating mana
  sidesteps the payer's source choice and `afterUndo` keeps that answer. The bridge's own "not enough mana" mark on a
  dark hand card reads the same `canAfford` (`SeatController.heldBackByCost`, `SeatController.java:507,523`), so it
  agrees with the wrong price; it is fixed by the same fork change.
- **Fixed by fork `1a55fbb899b`** (w183, `cardtable/w183`; the accessors the bridge reads instead of reflection are `524828d561c`): `ComputerUtilMana.pricingForAPlayer` runs a body with the
  willingness left unasked and an ability that costs as much mana as it makes counted as making none in
  `requiredSourcesFirst`; `AvailableActions.withAiController` runs every sweep under it (the scan, `offered`,
  `compute`), so the AI's own payments never see it (`AvailableActionsHumanPriceTest`: the AI at 3 life still declines
  its own Ancient Tomb, before and after a player's price). The bridge's mark reads it through
  `AvailableActions.affordable(sa, player)` (its own controller swap) instead of `canAfford` by reflection. The life
  floor stays: a human paying their last life would light a click that loses the game, and the payer's two floors
  agree. No per-kind fallback is made dead: each covers a limit of the one-pass search, not a preference
  (`canAffordWithManaRocks` the one-filter chain, `canAffordWithLife` mana-first Phyrexian shards, `canAffordWithLifeMana`
  a Command-zone source used more than once, `canAffordWithCostScaledMana` an amount read off its own cost).
  `afterUndo` stays: with the price fixed, the set lit after an undo is the fresh scan's set on every board of
  `undo-then-cast.jvm.test.ts` (asserted where no land was played), because the mana that floated was the undone
  source's own and the source is untapped again.
- **Open, found by reading at the pin `524828d56` (w184 C, 2026-12-09): the X picker's bound is still the AI's
  price.** `SeatGui.affordableX` (`games/magic/server/src/play/bridge/SeatGui.java:300-311`) tries each X with
  `ComputerUtilMana.canPayManaCost` under a bare `PlayerControllerAi` (`payer.runWithController`), outside
  `pricingForAPlayer`, so the willingness check (`aiDeclines`, F `ComputerUtilMana.java:81-82`, read by
  `getAvailableManaSources` `:2496` and `groupSourcesByManaColor` `:2590`) and the `{5},{T}` lead (`:1187`) are the AI's:
  an X spell's highest X leaves out Ancient Tomb or a painland at low life while the offer counts them. The bridge
  cannot run it under the player's price: `pricingForAPlayer` is package-private (F `ComputerUtilMana.java:70`). Queued
  for the next jar wave: a public entry in the fork (an `AvailableActions` method that prices one X, or a public
  `pricingForAPlayer`), then `affordableX` calls it. Not measured in a match.

## A filter land led with: a castable spell priced dark and its click refused — 2026-12-12

The forge-monkey's `click-refused` recurred after w183's fix (#91; run 48737542923, match m-37c3d211daa2, pin
`688f9b65e83`): seat 0 tapped Graven Cairns for {C}, played a Mountain, pressed `Undo (1)`, clicked Shock and declined
it, then clicked Incinerate ({1}{R}), lit, and Forge refused the click. All facts at pin `688f9b65e83` unless named.

- **VERIFIED (log)** — the stderr line beside the refusal, `Tracker.freeze ran on AWT-EventQueue-0, which is not the
  game thread`, is not the click: an act runs on the channel thread through `ActGate`
  (`forge-gui/.../net/server/GameServerHandler.java:39-48`), and `Tracker.offGameThread` reports once per tracker,
  so three lines are three games on that JVM (see the ledger section above). Not part of this refusal.
- **VERIFIED (runs 48907729807, 48908472223, 48908774386; `undo-then-cast.jvm.test.ts`)** — the monkey's board without
  its hand does not refuse: Cairns tapped, a Mountain played, Undo pressed (with or without Shock in hand, clicked and
  declined) lights Incinerate and casts it. A sibling does: **Incinerate with a Mountain's {R} floating beside an
  untapped Graven Cairns is dark** (the click is refused there too), though {R} and Cairns' {C} pay it.
- **VERIFIED (fork Test build 48909188831, `AvailableActionsHumanPriceTest`)** — on untapped Graven Cairns and a
  Mountain, `AvailableActions.affordable` prices Incinerate unaffordable when the hand also holds **Shadow Guildmage,
  Oona's Prowler or Dauthi Slayer**, and affordable beside every other spell of the monkey's deck (Red Death:
  Magus of the Scroll, Mogg Fanatic, Rift Bolt, Tarfire, Fiery Temper, Sulfur Elemental, Shock, Incinerate). Those
  three are its black cards, whose only black source is Cairns' filter. The match's fifth offered card (57) was
  castable from the same two lands, which those three are.
- **VERIFIED (read, `forge-ai/.../ComputerUtilMana.java`)** — the cause: the one-pass payer chose Cairns'
  `{B/R}, {T}: Add {B}{B}, {B}{R}, or {R}{R}` for a shard (`chooseManaAbility`, after `sparingSourcesFirst`, which keeps
  the Mountain for the held black card or puts the floating {R} on the {R}), then added the filter's `{B/R}` to the cost
  (`cost.addManaCost(getManaCostToActivate(...))`) with no source left to pay it. A test payment never takes a source
  back; `canPayShardWithSpellAbility` checks a filter's other costs, not its mana. Cairns' own `{T}: Add {C}` paid the
  {1}. The fallbacks miss it: `canAffordWithManaRocks` skips combo mana.
- **Fixed by fork `8418d71491c`** (branch `cardtable/issue-91-filter-price`; tests `cf05ee9bb68`, `0ec281ba730`): under
  `pricingForAPlayer` a test payment takes a filter only when the cost it leaves, its activation added, is still
  payable without this pass's sources and the filter's land (`filterLeavesTheRestPayable`, a nested `canPayManaCost`
  with those cards spent; the pool is already short what the pass took). The AI's own payments are unchanged. Green on
  Java 17 and 21 (run 48909172895, 3606 tests), the three hands and the floating case included.
- **Same price, other readers**: the click (`InputPassPriority.onCardSelected` → `AvailableActions.offered`), the
  highlight (`scan`) and the bridge's "not enough mana" mark (`SeatController.heldBackByCost` →
  `AvailableActions.affordable`) all run under `withAiController` → `pricingForAPlayer`, so all three take the fix. Not
  covered: `SeatGui.affordableX`, still outside `pricingForAPlayer` (the open item above, unchanged).

## A player's convoke priced as the AI would convoke: Chord of Calling lit and refused — 2026-12-29

#91 recurred on release v0.97.0 (forge-monkey run 52590166386, seed 3274029028, m-73f4c6d7c1e6, pin `6c83cd12`) with
no undo and no Genju: after combat, with {G} floating from Wall of Roots, Chord of Calling ({X}{G}{G}{G}, convoke) was
lit and four clicks on it refused (`flashIncorrectAction`). Facts at pin `6c83cd12` unless named.

- **VERIFIED (fork `AvailableActionsHumanPriceTest`, red run WolffM/forge 52659321107)** — a player's price for Chord
  is unaffordable with {G} floating beside an untapped Wall of Roots and Strangleroot Geist, and with three untapped
  Grizzly Bears after combat, though a player convokes either in the payment input.
- **VERIFIED (real Forge, `convoke-cast.jvm.test.ts`, run 52660626699)** — three Grizzly Bears before combat, and the
  same after combat beside an opponent's creature: Chord dark and its click refused.
- **VERIFIED (read, `forge-ai/.../PlayerControllerAi.java` `chooseCardsForConvokeOrImprovise`)** — the cause: a player's
  price (`ComputerUtilMana.calculateManaCost` → `CostAdjustment.adjust`, test mode, under `withAiController`) asks the
  AI which creatures to convoke with, and the AI leaves out every creature with a mana ability ("mana sources that will
  interfere with payManaCost()"), before its attack every creature unless mana cannot pay (and an X spell then gets
  none), and in its own turn after combat every likely blocker (`ComputerUtilCard.getLikelyBlockers`).
- **VERIFIED (read, `AiBlockController.wouldLikeToRandomlyTrade`)** — why it was lit, then refused: the likely-blocker
  set reads `MyRandom.percentTrue` trade rolls, so the highlight's scan and the click's `offered` priced the same
  board on different rolls. The monkey's first refusal (18:53:56.211Z, `next-act` for Chord, `refused` logged against
  Wall of Roots clicked 61 ms later) is the same bug: Forge refused Chord, the first act, then answered the Wall click
  with its cast. The `click` record named the refusal after the newer click, a client race in the record only.
- **Fixed by fork `d232c0c2709`** (branch `cardtable/ct91-convoke-price`; test `03b6e88bdba`): under
  `pricingForAPlayer` the convoke takes every untapped creature, then gives the ones with a mana ability back to the
  mana payment one at a time while the rest is unpayable. The payer leaves a convoked creature's {T} mana out of a
  player's price, so nothing counts twice (Birds of Paradise and a Forest stay two mana). Improvise and waterbend keep
  their own choice minus the combat preferences. `AvailableActions.canAfford` restores the spell's convoke record after
  pricing, because a rolled-back cast untaps every creature recorded there (`GameActionUtil`). The AI's own convoke is
  unchanged.

## A Genju's own land left out of a player's price: lit after an undo, the click refused — 2026-12-26

#91 recurred (forge-monkey run 51747943940, m-2d6f3684d37e, pin `b2638260`) on a board with no filter land: seat 0
tapped Mountain 35 for {R}, clicked it again to undo the tap, clicked Mountain 33 and declined it, then clicked Genju of
the Spires (enchanting Mountain 35, "{2}: Enchanted Mountain becomes a 6/1"), lit, and Forge refused the click. Facts at
pin `b2638260` unless named.

- **VERIFIED (run 52075862222, `undo-then-cast.jvm.test.ts`)** — with Genju on one of two untapped Mountains and no
  other source (or a Chrome Mox with nothing imprinted), Genju is dark on the fresh board, lit with the {R} floating,
  still lit after the undo, its click refused, and then activated from both Mountains tapped by hand. With a Chrome
  Mox that makes red, nothing is refused.
- **VERIFIED (read, `forge-ai/.../ComputerUtilMana.java` `chooseManaAbility`)** — the cause: the payer skips the land a
  Genju enchants for the Genju's own Animate, an AI play preference ("not activating the aura ability by tapping the
  enchanted card for mana") that also applied under `pricingForAPlayer`. A player may tap that land in the payment
  input. Four more skips of the same kind sat in that loop: a manland already animated this turn, the creature a pump
  spell targets, a creature equipped before its attack, `AvoidPayingWithAttachTarget` (`ai.isAI()` is true there, since
  `withAiController` swaps the AI controller in).
- **VERIFIED (read, `forge-gui/.../player/PlayerControllerHuman.java` `afterUndo`)** — why it is lit after the undo:
  the undo keeps the priority-time cache (the scan with the {R} floating, where {R} and the other Mountain pay {2}) and
  adds the untapped land; it does not rescan off the game thread (`walksHere`). The click prices the board afresh. So a
  player's price that is wrong after the undo shows as lit-then-refused, the shape of every #91 sighting.
- **Fixed by fork `6c83cd12ca8`** (branch `cardtable/genju-player-price`; test `87789b26dfc`): the five skips are
  `aiWouldNotTapFor`, which a player's price never asks. The AI's own payments are unchanged.
- **Kept on purpose:** `ma.getHostCard() == saHost` (a card's own mana never pays its own ability, as Forge's Auto pays;
  `AvailableActions.couldFight` relies on it) and Basalt Monolith's `AIManaPref$ NotSameCard`.

## A yield's Cancel taken, and the wait still says "Yielding" — 2026-12-13

#355 (forge-monkey run 49082416191, m-4bf452e03c8e, pin `0ec281ba7`): seat 0 pressed End Turn, then Cancel on the
"Yielding until end of turn" bar while the Forge AI thought for 36 s. The bridge's `cancelYield()` ended the yield, and
the bar kept its yield line until the host's next notice. Facts at pin `0ec281ba7`.

- **VERIFIED (read)** — nothing in Forge redraws a wait when a yield ends. `YieldController.clearActiveYieldAndDispatch`
  (`forge-gui/.../gamemodes/match/YieldController.java:417-439`) tells the GUI `applyYieldUpdate` and then
  `updateAutoPassPrompt`; the host's `ProtocolGuiGame.updateAutoPassPrompt` (`forge-gui/.../gamemodes/net/ProtocolGuiGame.java:533`)
  sends `awaitNextInput` only while a yield is still on, and a client's `refreshYieldUi` is the empty default
  (`forge-gui/.../gui/interfaces/IGuiGame.java:327`; only the desktop's `CMatchUI` draws, and only the phase markers).
  `InputLockUI.selectButtonCancel` (`forge-gui/.../gamemodes/match/input/InputLockUI.java:99`) is the same clear. Forge's
  own screen keeps the stale text too; its Cancel there is harmless.
- **VERIFIED (`yield-cancel.jvm.test.ts`, two human seats, seat 1 holding priority as the silence)** — before the fix
  the seat's prompt stayed "Yielding until end of turn … Waiting for B…" after the Cancel, and a click made on the End
  Turn window, dropped as stale when it reached Forge, had the server re-send that bar with Cancel live
  (`window-resent after:"refused" label2:"Cancel"`, the monkey's row). The bridge now composes the seat's wait again
  when a Cancel ends its yield or meets one already over (`SeatGuiOffers.redrawWaitAfterYield`), unless the seat has
  an input of its own.
## The AI silent for a minute a priority: a refused play chosen 999 times — 2026-12-13

#356 (forge-monkey run 49082416191, m-4bf452e03c8e, pin `0ec281ba7`): Mono R Prison (the monkey) against the Living End
AI. In the seat's own turn 21 the AI held each priority for 7.5, 19, 60 and 107 s, and after each silence the seat
was given priority again in the same step with the stack empty (MAIN1 `kept` at 08:29:51.670 after its pass at
08:29:43.4; Beginning of Combat auto-passed at 08:29:51.731 and again at 08:30:11.592). Facts at pin `0ec281ba7`.

- **VERIFIED (jstack, claw-5)** — it is the AI's own CPU, not the JVM starving. An AI-vs-AI `forge sim` of the same two
  decks at `-Xmx1g` spent every sampled moment in `PhaseHandler.mainLoopStep`'s do-while
  (`forge-game/.../phase/PhaseHandler.java:1176-1245`): `chooseSpellAbilityToPlay`, then `playChosenSpellAbility`, then
  `copyLastState`; the GC threads had 12 s of CPU against the game thread's 100 s, and the JVM's log said
  `PhaseHandler: AI looped too much with: [Channel — {2}{G}, Discard Colossal Skyturtle: …]` (95 times in 17 games, also
  Shardless Agent and Violent Outburst's `Creatures you control get +1/+0`).
- **VERIFIED (read)** — why it loops. A Living End deck's ruling (`ComboPlan.massReanimationRuling`) of PLAY gives
  `WillPlay` without `canPlayAndPayFor` (`forge-ai/.../AiController.java`, `chooseSpellAbilitiesToPlayFromList`), and so
  without `canPlaySa`'s check of a cast refused earlier this turn (`hasFailedToCast`). Forge refuses the play
  (`ComputerUtil.handlePlayingSpellAbility`: "no legal targets" for the Channel with an empty graveyard, "AI failed to
  play" when the payment fails) and remembers it, the next choice is the same play, refused at once by the same
  memory, until the loop's cap of 999. `PlayerControllerAi.playChosenSpellAbility` returned true whatever happened, so
  the loop took each refusal for an action (CR 117.3c) and gave the opponent priority again for nothing: the monkey's
  second window in every step.
- **VERIFIED (fork, pin `b26382605e5`)** — `AiRefusedPlayTest` red on `0ec281ba7` ("the AI chose 999 times in one
  priority"; fork Test build 49164160101) and green after (49164146316, 49165180580: 3609 tests on Java 17 and 21). The
  candidate loop skips a play refused this turn before any ruling is asked, `chooseSpellAbilityToPlay` passes when any
  other plan hands one back (VetoLog `refused-play-chosen-again`), and `playChosenSpellAbility` returns whether the AI
  did anything.
- **VERIFIED (claw-5, `forge sim`, seed 12345, the two decks, side by side)** — `0ec281ba7`: 17 games in about half an hour,
  95 loop warnings, games up to 462 s. `b26382605e5`: all 40 games, no loop warning, the longest 13 s.
- **NOT CHECKED** — which play looped in m-4bf452e03c8e itself: the run kept no JVM log, and its board is not in the
  report. The second priority window after every silence is this loop's mark, and the fix does not depend on which
  play it was.

## The jar wave w183: a restore's totals, Forge's "spell", the eval draw, the bridge's accessors — 2026-12-09

Lanes B, C and D of w183, each on its own topic of `cardtable/w183` (pin `524828d561c`); F = the fork.

### A game's text puts each life total on as written (w183 B)

**Cause (VERIFIED, real Forge and the fork's Test build):** `GameState.setupPlayerState` runs once per player in seat
order (F `forge-game/src/main/java/forge/game/GameState.java:1434`), and wrote the total with `p.setLife(state.life, null)`
(`:2068` at the pin) after the players before it had their battlefields made. `Player.setLife` is a gain or a loss
(`Player.java:425-434` at the pin): `gainLife` returns at once while any `CantGainLife` static is out (`canGainLife`,
`Player.java:519-522` at the pin), so seat 1's 30 under seat 0's Sunspine Lynx came back 20 (forge-pvp seed 367487951,
restart of turn 30; and `restore.jvm`'s Lynx case, RED on `bf4bce787`). The same path bumped `lifeGainedThisTurn` /
`lifeLostThisTurn` and their "times" counts, fired `GameEventPlayerLivesChanged`, ran a `GainLife`/`LifeReduced`
replacement on a scenario start (replacements are suppressed only on a restore, `:1431`) and queued LifeGained/LifeLost
triggers (suppressed only until `:1452`): the trailing `life <= 0` loop (`:1495-1501`) runs after both suppressions end,
so a negative total put on a game at 20 was 22 life lost to every LifeLost trigger on the board (Exquisite Blood).
**Fix:** `Player.setLifeFromState` (F `Player.java:441`) writes the total and the view for every player of the shared
team (CR 810.9) with no event, no per-turn count, no trigger, no static or replacement; `GameState.java:2068` and `:1499`
call it, on restores and scenario starts alike. The trailing loop keeps running after the state-based check (a puzzle may
start at 0 or below, PS_NEO4).

**The other totals `setupPlayerState` writes (census):**
- Lands played: `setLandsPlayedThisTurn` (`Player.java:2343`) is a direct write. VERIFIED by reading.
- The Ring: `setNumRingTemptedYou` (`Player.java:3541`) direct; `setRingLevel` (`Player.java:3487`) builds the Ring's
  statics and triggers directly, no static consulted. VERIFIED by reading.
- Speed: `setSpeed` (`Player.java:1996`) direct; `createSpeedEffect` (`:2001`) reads only `noSpeed()` (`:1990`, the field
  `speed == 0`), no static. VERIFIED by reading.
- Player counters and poison: `applyCountersToGameEntity` (`GameState.java:2126`) → `Player.addCounterInternal`
  (`Player.java:902`), which checks no "can't get counters" static (that is `addCounter`'s) and runs CounterAdded
  triggers, suppressed until `GameState.java:1452`. VERIFIED by reading; not run.
- Mana pool: `updateManaPool` (`GameState.java:2120-2121`) calls `AbilityManaPart.produceMana(null)`
  (`AbilityManaPart.java:152`), whose ProduceMana replacement runs only when the ability has a root
  (`AbilityManaPart.java:175-190`, `root == null` here), so no replacement applies on a restore or a scenario start (the
  draft's "suppressed only on a restore" does not hold: none runs); its ManaAdded trigger is suppressed. VERIFIED by
  reading; not run.
- Battlefield cards: `moveToPlay` (`GameState.java:2106`) is a zone change whose Moved replacements are suppressed on a
  restore only (`:1431`); no static refuses entering in `GameAction.moveTo`. Tapped, sickness and counters are written
  back after the move (`:2109-2111`), so "enters tapped" or "enters with counters" changes nothing. ASSUMED, not run: on
  a **scenario start** a Moved replacement on an earlier seat's board (Containment Priest: a creature that "wasn't cast"
  is exiled instead) changes a later seat's battlefield. Not a one-line direct write (turning replacements off for
  every scenario start changes Forge's puzzles too): queued, failing case idea: a scenario with Containment Priest on
  seat 0's battlefield and Grizzly Bears on seat 1's starts with the Bears in exile.
- Same class outside this file, queued: `GameSnapshot.assignPlayerState` (`GameSnapshot.java:180`, the experimental
  whole-game rollback, `Game.restoreGameState`, off unless `EXPERIMENTAL_RESTORE_SNAPSHOT`, ASSUMED off for us) puts the
  total back with `setLife` into the live game, where a Lynx on the board refuses the gain and LifeLost triggers run;
  `GameCopier` (`GameCopier.java:121`, AI simulation) does too, but on a new game with no cards yet and rewrites the
  per-turn counts after, so nothing refuses it (ASSUMED by reading).

### Forge's words for a stack target, and the Soul Spike roll's shift (w183 C, 2026-12-09)

**Verified.** A target restriction with no `TgtPrompt$`/`ValidTgtsDesc$` is worded by Forge itself:
`TargetRestrictions` builds `validTgtsDesc` with `Lang.buildValidDesc` (F `forge-game/src/main/java/forge/game/spellability/TargetRestrictions.java:150`)
and asks `"Select target " + validTgtsDesc` (`:158`). `Lang.formatValidDesc` left the `inZoneStack` qualifier out, so
Venser read "Select target permanent or card". On `cardtable/w183-c` it marks the qualifier
(F `forge-core/src/main/java/forge/util/Lang.java:343-347`) and makes the noun a spell after the loop (`:414-417`):
`Card.inZoneStack` → "spell", `Card.inZoneStack+Creature` → "creature spell", `Card.inZoneStack+OppCtrl` → "spell an
opponent controls"; a noun that is neither `card` nor a core type is left as it was. Forge's own hand-written prompts for
the shape say "spell" (`subtlety.txt`, `jeskai_revelation.txt`, `commit_memory.txt`). 11 script lines in 10 cards (+1
rebalanced) reach the default (git grep `ValidTgts\$[^|]*inZoneStack` without `TgtPrompt\$|ValidTgtsDesc\$` over
`forge-gui/res/cardsfolder`): Bilbo's Gambit, Brutal Expulsion, Divide by Zero (+A-), Fatehold Charm, Press the Enemy,
Reprieve, Sink into Stupor, Spellscorn Coven, Unsubstantiate, Venser. Pinned by `LangValidDescTest.anObjectOnTheStackIsASpell`
(F `forge-gui-desktop/src/test/java/forge/util/LangValidDescTest.java:51-55`): red on the base (48329271178, 48330987294),
green with the fix (48329371002, Java 17 and 21); the "only when the noun is card" mutation reds the `+Creature` case
(48329416439). Real Forge: Venser's title is "Select target permanent or spell" (`e2e/w53-prompt-words.spec.ts`, C-1).

**Verified, the Soul Spike roll.** The "one extra draw on the AI's eval thread" the 12-04 sync queued does not exist.
The eval thread's `ComputerUtilCombat.lifeInDanger` draw (F `forge-ai/src/main/java/forge/ai/ComputerUtilCombat.java:486`)
before `ComputerUtilCard.useRemovalNow`'s roll (F `forge-ai/src/main/java/forge/ai/ComputerUtilCard.java:1557`) is
upstream's too (upstream trace 47434341324). In `AiReportScenarioTest` the test's thread is bound to no game
(`MyRandom.getBound() == null`, printed `bound=false`), so the eval thread (`MyRandom.propagate`, F
`forge-ai/src/main/java/forge/ai/AiController.java:3491`) draws the test's own seeded stream, after `Match.<init>`'s
`nextLong` (F `forge-game/src/main/java/forge/game/Match.java:57`, commit `044b338ca2e`), which `java.util.Random` serves
as two `next(32)`. Replaying `java.util.Random` (`nextLong`, `nextInt(80)`, two `nextFloat`) gives both of our rolls for
seeds 0-7 to the printed digit and upstream's three traced rolls likewise; the second roll decides (OK on seeds 1, 4, 5,
as run 47431309254). Scratch run 48330979159 (`cardtable/w183-c-draw-1`) printed exactly the predicted values. So the
whole shift is `044b338ca2e`'s deliberate `nextLong`; `b1f1ec505a2`/`c91709b3eb7` add no draw. No fix.

**Verified by reading at the pin `524828d56` (w184 C, 2026-12-09): a live match's threads draw its own random.** A
thread is bound by `MyRandom.bind` for a scope and a task carries its submitter's binding with `propagate`/`bindTo`
(F `forge-core/src/main/java/forge/util/MyRandom.java:178-218`); `getRandom` answers the bound random, else the thread's
own stream (`:154-157`, `random` an `InheritableThreadLocal` of its own, `BOUND` a plain `ThreadLocal`, `:87`, `:137`), so
an unbound thread never draws another match's random. The bridge binds its start thread to the match's random while it
builds the players and starts the match (`PlayBridge.play`, `games/magic/server/src/play/bridge/PlayBridge.java:1094-1100`),
so `Match.<init>` adopts it (F `forge-game/src/main/java/forge/game/Match.java:56-57`). `HostedMatch` starts the game
through `GameAction.invoke` (F `forge-gui/src/main/java/forge/gamemodes/match/HostedMatch.java:323,339`), which binds
every task handed to the game thread to the game's random, "the caller may be a UI thread, or another game's thread"
(F `forge-game/src/main/java/forge/game/GameAction.java:2572-2580`), and `Match.startGame` binds `game.getRandom()` around
`playGame` (F `Match.java:106-110`). The eval thread is made with `new Thread(MyRandom.propagate(future), "Game AI Eval")`
(F `forge-ai/src/main/java/forge/ai/AiController.java:3490-3491`), and the attack pool's tasks are propagated at
submission (F `forge-ai/src/main/java/forge/ai/AiAttackController.java:1134-1135`), so both draw the deciding game's
random. Not traced: whether any draw happens on a thread outside these (a net channel thread, the bridge's own reads);
such a draw would take that thread's own stream, never another match's. Still not traced: why the first of the two
eval rolls does not decide the scenario above (seed 0's first roll is 0.027 and it still fails).

### The bridge's reflective reads become fork accessors (w183 D, fork `cardtable/w183-d` 696e163a0a9)

**Verified (read at the base pin `bf4bce787`, and the accessor commit is additive: `git diff bf4bce787 696e163a0a9 --shortstat` = 15 files, +64, -0).**
The bridge read 30 (class, member) pairs of Forge it could not call: 44 `field(...)` reads through
`SeatGuiFrames.field` and 11 direct reflective sites (the ledger's count, re-taken by
`grep -nE "\bfield\(|getDeclared|getMethod\(|setAccessible" bridge/*.java` on 9f50066ac). Four were already
public at the pin and needed no fork change: `TriggerHandler.getDelayedTriggers()` and
`getPlayerDefinedDelayedTriggers()` (`forge-game/.../trigger/TriggerHandler.java:69,73`, read-only views),
`InputPayMana.isActivatingManaAbility()` (the `locked` flag, `forge-gui/.../match/input/InputPayMana.java:520` at the
pin's `:514`), `InputSelectEntitiesFromList.getValidChoices()` (`InputSelectEntitiesFromList.java:105`), and
`PlayerControllerHuman.getAnnouncing()` (`PlayerControllerHuman.java:384`). The rest gained a public getter named
for the member, or a public wrapper of the non-public method (no member widened): `InputAttack.java:70`
(`getCombat`, `getRejectionReason`), `InputBlock.java:54` (`getCombat`, `getDefender`), `InputConfirm.java:52`
(`getMessage`, `getYesButtonText`, `getNoButtonText`, `getSa`, `getAffectedCards` read-only),
`InputConfirmMulligan.java:53` (`getStartingPlayer`), `InputSelectTargets.java:47` (`getSa`, `getChoices`
read-only, `getFilter`, `isMustTargetFiltered`), `InputSelectManyBase.java:29` (`getSa`, `getMin`, `getMax`),
`InputPayMana.java:55` (`getPhyLifeToLose`, `getPlayer`, `getManaCost`, `getSaPaidFor`), `InputBase.java:63`
(`hasFinished`, since `isFinished()` is protected final at `:62` and stays so), `InputSelectCardsForConvokeOrImprovise.java:36`
(`getAvailableCards`, `getMaxSelectable`), `MagicStack.java:71` (`getSimultaneousStackEntryList`,
`getActivePlayerSAs`, read-only), `ReplacementHandler.java:59` (`getHasRun`, read-only), `Card.java:4119`
(`getChangedCardTypesCharacterDefining`, a copy of the values, as `getChangedCardTypes` at `:4105` copies),
`CardTraitBase.java:301` (`setMapParams`, the one setter: the bridge swaps in a recording map on a COPY of a
static to see which keys a check reads; `commonRequirementsMet` wraps the protected `meetsCommonRequirements`),
`StaticAbility.java:134` (`layersOfParams` wraps the private `generateLayer`), `CostAdjustment.java:528`
(`isRequirementMet`, `applyRaiseCost`, `applyReduceCost`, `applySetCost` wrap the four private static steps).
No new method has a caller inside Forge.
**Kept by reflection (assumed to move when lane A's `PlayerControllerHuman`/`AvailableActions` accessors join the
pin, not checked by D):** `PlayerControllerHuman.macros` and `.cachedActionableCards` (`BridgeGui`),
`AvailableActions.canAfford` (`SeatController`), and `PlayerControllerHuman.spellViewCache` (`SeatGui.offerCache`),
the eight lines `bridge-source.test.ts`'s `REFLECTION_KEPT` lists.

## A card made to be chosen is in no zone, and no state walk reaches it — 2026-12-30 (Key to the Archive)

- **VERIFIED (pin 65211af2438)** — `DraftEffect.resolve` (`forge-game/.../ability/effects/DraftEffect.java:58-62`)
  makes each spellbook option with `Card.fromPaperCard` and asks `chooseSingleCardForZoneChange` with
  them while they sit in no zone. `DeltaSyncManager.collectDeltas` reaches cards only by walking the
  `GameView`'s zones (`walkAndCollect(gameView, …)`, `:130`), so no state packet ever carries them, and
  the ask's ids drew as "card #121" in `key-to-the-archive.spec.ts` (claw run 52853171565).
  `SeatGuiFrames.showOffZoneCards` sends an offered card with no zone, and its faces, in a state-only
  packet before the ask. Booster Tutor (`MakeCardEffect`, `Booster$ True`) asks `chooseCardName`
  instead: names, not cards.

## Booster Tutor opens a random edition's booster, and asks for a name — 2026-12-30

- **VERIFIED (pin 1d1268451ac)** — `MakeCardEffect.resolve`'s `Booster` branch opened
  `new BoosterPack(booster.getEdition(), booster)` of `Aggregates.random(StaticData.instance().getBoosters())`:
  any edition's booster, whatever the game. The fork's `43c54e0bc5c` moves that into `Game.openBooster`,
  which opens the host's own pack first when one is set (`Game.setBoosterSource`); the bridge sets a cube
  draft's (`bridge/CubePack.java`). `Booster Tutor` is the only card in `res/cardsfolder` with `Booster$ True`.
- **VERIFIED** — the pack is then asked through `chooseCardName(sa, faces, message)` →
  `PlayerControllerHuman.chooseSingleCardFace(sa, faces, message)` (`PlayerControllerHuman.java:2343`), the
  same `getGui().one` of `CardFaceView`s a name search (`chooseSingleCardFace(sa, message, cpp, name)`,
  `:2328`, every face the predicate lets through) sends. The two overloads cannot be told apart on the
  stack (a frame has no signature), but the effect can: `SeatGui.java`'s `facesAreCards` marks an ask
  `MakeCardEffect` is resolving. `ChooseCardNameEffect` reaches both overloads (`:80`, `:95` with a list,
  `:131` with a predicate) and is always a name to say.
