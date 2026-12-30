# Forge upstream sync, 2026-12-30

The operator asked, after a pool refused Little Girl: *"can you update our forge fork so we can handle
little girl? also while you're at it fast forward with upstream"*. Little Girl stays unplayable (the
operator's answer, the same day: Forge's half-mana-value script is not ours to approximate), so this
sync is the fast-forward alone. Like the [2026-12-04](forge-upstream-sync-2026-12-04.md) and
[2026-11-08](forge-upstream-sync-2026-11-08.md) syncs, this doc is the ledger of every upstream commit
since the last base, how each of ours was carried, and what the bridge had to port.

## Where we started

| | |
| --- | --- |
| cardtable's pin | `d232c0c2709` (WolffM/forge `cardtable/ct91-convoke-price`) |
| last sync base | upstream `ddaa5a06ea1` (2026-12-04 17:47Z) |
| upstream `master` synced to | `a1d3b25ee01` (2026-12-30 18:22Z) |
| upstream commits since the base | **260** (246 non-merge, 14 merges) |
| our commits on the base | **123** |
| new pin | `65211af2438` (WolffM/forge `cardtable/upstream-2026-12-30`): upstream + our 123 + 5 fork commits of this sync |

What upstream brings: 11 new card scripts and 175 changed ones; a static-ability rewrite of dice
rerolls and modifications with a rerollable planar die (#13291 and the RollDice commits); rules-based
loop shortcuts in place of recorded macros (#13234); netplay input ordering (#13496, mostly not taken,
below); the web client merged into master (#13386); a tournament runner (#13518); base power and
toughness on the view (`BasePower`, `BaseToughness`); and the AI keeping attackers home when blocks are
harmless, spreading attacks in 3+ player games and using a filter land's {C} when its filter can't be
paid.

## The ledger

Every upstream commit, one row each: [`forge-upstream-sync-2026-12-30-ledger.csv`](forge-upstream-sync-2026-12-30-ledger.csv)
(`n,sha,date,author,area,verdict,ours,why,subject`). Each commit was first classed by the paths it
touches (card scripts / editions / tokens → `cards`; desktop, mobile, adventure → `gui-only`); the other
168 (AI, engine, net, gui-shared, build) were read diff by diff in four batches against our 123 and the
files both sides touch, and given a verdict and a one-line reason.

| area | want | neutral | conflicts with ours | don't want | total |
| --- | ---: | ---: | ---: | ---: | ---: |
| cards | 46 | | | | 46 |
| engine, AI, net, gui-shared, build | 93 | 64 | 11 | | 168 |
| gui-only (not shipped) | | 32 | | | 32 |
| merges | | 14 | | | 14 |
| **total** | **139** | **110** | **11** | **0** | **260** |

Nothing is refused outright. One upstream change is taken only in part: #13496's server half
(conflict 21).

### Every conflict, and what we kept

Each is also written in its own rebased commit's message ("Rebased onto upstream a1d3b25ee01: …").
The `ours` column of the ledger names the commit of ours each conflicting upstream commit met.

| # | our commit (before → rebased) | upstream | kept |
| ---: | --- | --- | --- |
| 1 | `436b91028bc` → `eece9a6af6d` no crash reports to Forge | `49801847bf9` (#13459) moves `Sentry.init` and its DSN from desktop `Main` into the shared `BugReporter.initSentry()`, also called by the web and Adventure clients | Upstream's `Main`; `initSentry()` keeps its printing handler and loses `Sentry.init` and the DSN, so every entry point is covered. The jar check moved with it (below) |
| 2–4 | `02e30cef900` → `e97d9adea72` a client's acts one at a time; `98b0f5ae72f` → `685fbe5b469` a click taken while another is turned away; `9094a145958` → `a62f2e6add6` a game's acts one at a time (ActGate) | `f5b0963269d` (#13496) orders each connection's void calls on one "Net input" thread and runs input shows there | **Ours for act dispatch.** A per-client thread queues the answering click behind an act parked on its own input (a freeze), and per-client order lets two seats act side by side. Upstream's `GameServerHandler.dispatch` override is dropped; our `runInBackground` hook rides upstream's `dispatch(ctx, …)` seam. A first resolution renamed the thread "Game net input" so `ThreadUtil.isGameThread()` held; it was reverted, because `InputPayMana`'s `GameAction.invoke` would then run inline on that thread and bring back the Izzet Signet freeze |
| 5, 6, 10 | `dfb2fff988c`, `a48470e96b4`, `84432481d29` → `8de4989e7fe`, `362bf9a33dc`, `c7708722dc2` (the actionable sweep) | `d9545db38d2` (#12779) ignored ids in the auto-pass check | Both: upstream's `ignoredIds` inside our try, through our `Scan` walk |
| 7 | `c01fdf8d6e3` | #12779 | imports only |
| 8 | `9eb7f4e92cf` → `5c7673f6f70` `GameEventCardDied` | `0d5b72f94a0` (#13563), `c53c5dd2768` (#13542) visitor rewritten as defaults, several events gone | Upstream's shape plus a `GameEventCardDied` default |
| 9 | `0adc63cf29a` → `757846feaa1` express-choice snapshot | `966c445ecaf` (#13238) `unavailableSources` | Both |
| 11, 12 | `46cf6b7f57e`, `ea71e8506c8` → `0738b7ad56b`, `74c21062832` FServerManager per server, bind address, credential gate | `e448afeea9f` (#13386) loopback server, adopted channels, `addHandlers` | Both: upstream's structure, our per-server `isHosting` and `GameServerHandler(this)`, the credential gate inside `addHandlers` (so loopback and adopted channels log in too), the bind address into upstream's `bind` |
| 13 | `9f1bbe6bf5f` → `c1324802fc2` a Signet spent in thought | `9d1e21ce79d` (#13327) `unavailableSources`, floating mana, reserved costs | Both: `spent` appended to upstream's long overloads |
| 14, 15 | `7261451d4e1`, `877d285a6a1` → `798e65b4d68`, `13805cb19a4` guarded shows and re-renders | #13496 `invokeInInputThread` | Both: our `withViews`-guarded runnables, posted on upstream's input-thread calls |
| 16 | `ee17e9de7f1` | #12779 | doc comment only |
| 17 | `bf4bce78725` → `6f5b89bfca8` `withDiceAtZero` | `e9fcb1f9bcb` (#13223) equip helpers | Both |
| 18, 19 | `1a55fbb899b`, `8418d71491c` → `f8d7b3e7996`, `50fb8159934` a player's price | `c539c1640b9` (#13374) filter land {C}, free source for activation | Both: ours first, then upstream's `hasFreeSourceForActivationCost` and `onlyFixesColor` |
| 20 | `b5e5ce2f841` → `501dba6afb1` a refused play | `2e249914d01` (#13384) `isFailedCast` | Upstream's check in the candidate loop, and in our chosen-plan guard |
| 21 | fork commit `e7fce1587f6` | `f5b0963269d` (#13496) | Its server half removed: `RemoteClient`'s input executor and `RemoteClientGuiGame`'s overrides; the server's shows go back to `IGuiGame`'s default (the EDT, which `BridgeGui` routes). `IGuiGame`'s defaults and upstream's call sites stay |

### This sync's fork commits

| sha | what |
| --- | --- |
| `e7fce1587f6` | conflict 21 above |
| `44f200f708b` | `ServerGameLobby.removeSlot` tells its own server (`server.slotRemoved(index)`), not `FServerManager.getInstance()`: a fix to ours, wrong since the per-server split and visible only now that upstream's loopback server made a second instance ordinary |
| `05aa97a03b1` | `GameState` writes and reads a diving card (`|Diving`, upstream's new attribute, 3b6f7dec2a5), so a snapshot taken mid-dive restores it |
| `55a20f1c9ac` | `GameState`'s Base64 through Forge's own `Base64Coder`: upstream's iOS link audit refuses `java.util.Base64` (run 52830874172, 19 misses, all ours). `Base64Coder` writes the same padded standard alphabet: on 20,000 random inputs its text equals `java.util.Base64`'s and each decodes the other's, so every `.state` already written still reads |
| `65211af2438` | the same audit's other three (run 52833052257), hidden behind the Base64 misses: `Card.getTempControllers` is a read-only `SortedMap` (every caller walks it in timestamp order) instead of `Collections.unmodifiableNavigableMap`, and `FServerManager`'s and `HostingServer`'s registries are `Collections.newSetFromMap` over a `ConcurrentHashMap` instead of `ConcurrentHashMap.newKeySet()` |

## Ours

Each of our 123, before and after, by feature and proof: [`forge-upstream-sync-2026-12-30-ours.csv`](forge-upstream-sync-2026-12-30-ours.csv)
(`n,sha,was,subject,feature,proof,this_sync`). The 99 carried from the last sync keep its feature and
proof columns; the 24 since are named by the cardtable commit that first pinned them. 17 met a conflict,
the rest applied clean.

## The bridge and forge-wire port

- `BridgeGui.CombatSync` listens to `GameEventCombatChanged`: upstream retired `GameEventCombatUpdate`
  for it (c53c5dd2768, #13542). Effects fire the new event mid-resolution too (Amass, Incubate, a block
  effect), so a flush happens only while a seat's input is `InputAttack` or `InputBlock`. It takes
  `GameEvent` and filters: the old event came after `GameEventCombatChanged` in the same click, so the
  forwarder already held the change when the flush ran. Guava hands an event to the subscribers of its own
  class before an interface's, so a subscriber of the new event itself flushed an empty buffer and the
  other seat saw no block until the next prompt (`w54-blockers.spec.ts:183`, red in the first full run,
  checked against the jar's Guava). Among the forwarders' own `GameEvent` subscribers it runs after them,
  in registration order.
- Forge no longer asks which ability to play for a trigger: e49763fc524 (#13498) skips
  `chooseOptionalAdditionalCosts` for one (`PlaySpellAbility.java:99`). The server answered that
  one-option ask itself, so a player sees nothing different. Two tests pinned the ask and now pin its
  absence: `w187a-walker-trigger.jvm.test.ts` (Saheeli's trigger) and `tf-thopter-sword.spec.ts` (the
  Sword's). The Sword's ask also used to stand between two of the Foundry's, so each loop's Foundry
  offer reached the browser; now only the first does, and the server answers each later one from it,
  as `match.test.ts` pins for a second click of the same one-ability card.
- `BridgeGui.ModeCounts` follows #13234's `IMacroSystem`: the three recording methods are gone, and the
  new defaults (`pauseOrStepPlayback`, `onEmptyStackPriority`, `forgetLoop`, `isPaused`, `canRepeat`,
  `applyState`, `consumeRememberedConfirm`, `rememberedManaAbility`) pass through to Forge's.
- `SeatGui` loses `enableOverlay`/`disableOverlay` (gone from `IGuiGame`, a30c5e14d01).
- `PlayBridge.SeatPlayer` is built from its stock player's `PlayerIdentity` (f571ae6ed19).
- `SeatController.CastCostDecision` decides `CostRemoveStoredRoll` like every other cost (499a0b7b6c2).
- forge-wire tier C: `TrackableProperty` 213 → 216 (`BasePower`, `BaseToughness` after `Toughness`,
  e448afeea9f, the web client's merge; `SoundEffect` after `AttractionLights`, 0d5b72f94a0), in `coverage.tsv` as not observed.
- The jar check (`scripts/lanes/build-jar.sh`, `scripts/forge-bundle.sh`): `Main.class` now names
  `initSentry`, so "no `sentry` in `Main.class`" refused a good jar. It reads `Main.class` for `server`
  and no `io/sentry` reference, and `BugReporter.class` for no DSN host.

Checked and needing nothing: `PlayerControllerHuman.selectCard` (a6afceee687) reads the chosen ability
after the input released the game thread, but from the input object captured before, whose `chosenSa`
is set before the release; the worst case is a macro record's text, and the bridge replays no macros.
Upstream's single-target prompts now say "or" where they said "and/or" (782acbce1e1, a string compared
by reference); no spec or fixture pins a prompt with it.

Counts on the new pin, by AGENTS.md's commands: ProtocolMethod **56** (40 SERVER + 15 CLIENT + 1 MACRO;
`enableOverlay`, `disableOverlay`, `reorderHand`, `setRememberedActions`, `nextRememberedAction` gone,
`showPlanarDiceResult` new), ApiType 208 naming 205 classes, TrackableProperty 216, 97 cubes, 96 recipes.

## Noted upstream, not fixed here

`HumanCostDecision.visit(CostRemoveStoredRoll)` builds `PaymentDecision.number(storedRolls.get(0))` for
a single stored roll and drops it (no `return`), so even one stored roll goes to the chooser.

## Proof

- The fork's own CI on `65211af2438`: Test build (Java 17 and 21), Test web GUI, Test Android build and
  the iOS compatibility gate.
- The bridge compiles against the jar with no error, every file in its directory (`javac -Xlint:all`:
  only `GameLogForward`'s `Observable` deprecations, Forge's own API).
- forge.yml full run 52836499131 on the first port: four reds. `w54-blockers` (the combat flush's
  order, fixed above), `w187a-walker-trigger.jvm` and `tf-thopter-sword` (Forge no longer asks about a
  trigger, tests updated above), and `tournament-gauntlet` (seat 1 left game 2's board right after
  entering it; the same spec on plain main, run 52854082833, failed once and passed its retry: a flake
  main has, not this sync's). `w71-tap-reveal` failed once and passed its retry.
- The fixes proven on the claws: run 52854079203 (`w54-blockers`, `tournament-gauntlet`,
  `w71-tap-reveal`, `w187a-walker-trigger.jvm` green) and run 52855983117 (`tf-thopter-sword` green).
