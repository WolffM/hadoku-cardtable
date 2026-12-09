# Forge upstream sync, 2026-12-04

The operator asked for the Food Chain fix (w158's queued item) and, on the same pin, our fork brought
up to current Card-Forge: *"let's have that session also fast-forward with the upstream forge to get
their new stuff in as well."* This doc is the ledger of every upstream commit since the last sync
([2026-11-08](forge-upstream-sync-2026-11-08.md)), how each of ours was carried, and what the bridge
had to port.

## Where we started

| | |
| --- | --- |
| cardtable's pin | `1c2f48458e63` (WolffM/forge, w158's ExiledWith fix) |
| last sync base | upstream `960c343030` (2026-11-08 20:47Z) |
| upstream `master` synced to | `ddaa5a06ea1` (2026-12-04 17:47Z) |
| upstream commits since the base | **343** (321 non-merge, 22 merges) |
| our commits on the base | **96** |
| new pin | `bf4bce78725` (WolffM/forge `cardtable/upstream-2026-12-04`): upstream + our 96 + 2 rebase fixes + Food Chain + 6 fixes to the fork's own test build |

What upstream brings: 17 new card scripts and 891 changed ones, about 50 rules fixes, a priority
rework (objects put on the stack while nobody has priority, #12785), a reason when an attack can't be
declared (#12053), cards shown in a confirm's dialog (#13114), Thoughtseize-style discards that show
the hand inside the pick (#12096), a large AI mana-payment and mulligan rework, Duel Commander, and
Station rescripted.

## The ledger

Every upstream commit, one row each: [`forge-upstream-sync-2026-12-04-ledger.csv`](forge-upstream-sync-2026-12-04-ledger.csv)
(`n,sha,date,author,area,verdict,ours,why,subject`). As last time, each commit was first classed by the
paths it touches (card scripts / editions / tokens → `cards`; desktop, mobile, adventure → `gui-only`);
the other 209 (AI, engine, net, gui-shared, build) were read diff by diff in four batches against our
96 and the files both sides touch, and given a verdict and a one-line reason.

| area | want | neutral | conflicts with ours | don't want | total |
| --- | ---: | ---: | ---: | ---: | ---: |
| cards | 63 | | | | 63 |
| engine rules / engine | 35 | 14 | 5 | | 54 |
| AI (and the payer) | 70 | 11 | 11 | | 92 |
| net protocol | 3 | 3 | 4 | | 10 |
| gui-shared | 1 | 29 | | | 30 |
| build / tests | | 23 | | | 23 |
| gui-only (not shipped) | | 49 | | | 49 |
| merges | | 22 | | | 22 |
| **total** | **172** | **151** | **20** | **0** | **343** |

Nothing is refused. Pairs the readers said must travel together, and do: `dbec2f0d6a9` + `5784172ec02`
(a confirm's card shown, then the hidden-card leak that change opened, closed); `2f9dfd90fee` +
`fbda3943f8d` (AI mana-saving rules, then kept out of a human's Auto pay).

One reader's verdict was overruled: `cb1d81c269a` (per-thread `MyRandom` seeding) was read as "keep
ours, drop upstream's". Both are kept instead (conflict 5 below): upstream's per-thread stream is what
a thread outside any match draws from, ours is what a match's threads draw from.

### Every conflict, and what we kept

Each is also written in its own rebased commit's message ("Rebased onto upstream ddaa5a06ea1 …").

| # | our commit (rebased) | upstream | what each side does | kept |
| ---: | --- | --- | --- | --- |
| 1 | `7bc9f01596c` offer only what Forge takes | `2c27a4c797f` (#12053) | upstream resets `rejectionReason` in `InputAttack.setCurrentDefender` and explains a refused attack; ours redraws the window only while a defender is set | **Both**: upstream's reset, our redraw inside `if (def != null)` |
| 2 | `0d1e8fabd48` every mana ability offered | `b61dcf1a429` (#12863), `d9dc6298db5` (#12933) | imports only | both sides' imports |
| 3 | `52f08f0cd12` death causes | `cd56aeb88` (#13148), `8aaf9a7b28b` (#13210) | upstream folds `checkAgainCard` into `checkAgain`; our toughness-0 cause sits on that branch | **Both**: our `stateDeathCauses.put` on upstream's `checkAgain` |
| 4 | `d6bfd7154fb` AI payment leaves express choices as found | `9939454f50c` (#12828), `d9dc6298db5` (#12933), `a97d34c5bb3` (#12910) | upstream's `resetPayment` writes the active part's choice and clears a counter source's X, and runs on the excluded candidates; ours snapshots and restores every looked-at source's choice | **Both**: the test paths call upstream's `resetPayment`, then ours restores; our snapshot walks every sub-ability's mana part, where `activeManaPart` writes |
| 5 | `f3f4cea8cba` each match draws from its own random | `cb1d81c269a` (#11285) | upstream: the unbound random is an `InheritableThreadLocal` per thread; ours: a game's random is bound to the threads working for it | **Both**: `getRandom()` answers the bound game's random, else the thread's own stream; `setRandom` sets this thread's stream, as upstream's does |
| 6 | `a65dfe7d3f3` nothing the AI decides with is shared | `fefff3b57e5` (#13119) | the same Intuition bug, fixed both ways | **Upstream's** `ChangeZoneAi` (the plan in the deciding player's `AiCardMemory`); our `AiController.plannedChoices` and its test dropped; our locked process-wide caches kept |
| 7 | `55b70060780` a server binds to one address | `26ef38ad773` (#13109) | upstream captures the boss group so a restarted server's watcher doesn't stop it; ours binds `bind(at)` | **Both** |
| 8 | `975c4b6375f` ChosenSet | `14a49af8f9a` (#13020) | upstream says "Select N cards" for a mandatory search; ours guards the block with `!each` | **Both** |
| 9 | `d3d89224927` a restore runs no replacement effect | `f85f7b6717c` (#12827), `50f42be7d85` (#12785) | upstream suppresses triggers before `devModeSet` and freezes the stack itself; ours suppresses replacements around the player setup | **Both**: upstream's line first; ours wraps the setup in `try/finally`, with no second `suppressAllTriggers` |
| 10 | `31793d6bfa7` keep the stack's undo label | `a97d34c5bb3` (#12910) | that commit removed a stray `resetPayment` head the last rebase left; upstream's `resetPayment` has callers again | its `ComputerUtilMana` half dropped |
| 11 | `b6266644228` a Signet tried in thought is never spent again | `a97d34c5bb3` (#12910) | both add a private `payManaCost` overload: ours carries the spent cards, upstream's the counter caps and a trial flag | **Both**: `spent` rides through upstream's capping wrapper into the 9-argument payer, the trials included |
| 12 | `0c448f35023` (#12753 cherry-pick + counted game random) | `34ead737064` (#12753) | the #12753 half is upstream's own now | upstream's; the commit keeps only our half, **reworded** (`c60a6baf164`, "MyRandom counts a game's own random") and its author set back to ours |
| 13 | `af9c446d044` a counted random asks its delegate | `cb1d81c269a` | upstream's `long callCount()` per stream | **Both** |
| 14 | `1a56d05755c` a spell payable through a mana conversion is offered | `39c50e4a886` (#12883) | upstream adds the spell's own stack-zone `ManaConvert` to the payer; ours moved the conversions into `applyManaConversions`, which the offer scan shares | **Both**: our helper ends with upstream's `applyOwnManaConvert` |

After our 96 come two rebase fixes, then Food Chain (below), then six commits that turn the fork's own
Test build (upstream's `test-build.yaml`, every push to WolffM/forge) green again:

| commit | why |
| --- | --- |
| `52ccc100de1` LondonMulligan: the keep question counts the cards a kept hand still puts on the bottom | `4d1c49dfb09` (#13098) asks `cardsToBottomIfKept()`, which upstream's London answers 0 because it bottoms during the redraw; ours bottoms after the keep, so the AI judged every mulliganed hand as a full seven |
| `e1bb637a344` MagicStack.isResolving(Card) is upstream's again | `f85f7b6717c` (#12827) makes `isResolving()` mean `curResolving != null`; our null guard (`c263b5befc4`) is redundant |
| `20c457d18e4` + `c91709b3eb7` the AI's per-game cache lives on its game | the fix of 2026-11-09 (`cardtable/aicache-per-game`, `flat-mc-ai.md`), never pinned: `AiCache`'s weak keys never cleared, because the cached values hold the game's own cards. Upstream's new Flat Monte Carlo tests (`FlatMonteCarloLoopRunnerTest`) play enough rollouts to fill the test JVM's heap with them (`Java heap space` in run 47420262790). Picked as they were: the test first, then the fix |
| `489dbc124f5` GameRandomTest: a copy made inside a game shares the game's own counted random | red on every fork branch since the counting commit (`c60a6baf164`, was `0c448f35023`, 2026-11-30): a match wraps its random in `MyRandom.counted`, and the test bound a bare `Random` and asked for that same object back. A game always binds its counted random, which `counted` hands back unchanged; the test now binds one |
| `36c5d7483a2` Card-script params: the painland undo reads `NumDmg` behind its DealDamage check; Animate's own arrays drop `Duration` and `RememberObjects` | `CardScriptParamDeclarationTest` counts a param read in shared engine code as a framework param, so `SpellAbility.isSelfPain` (ours, 2026-11) reading `NumDmg`/`Defined` outside an `ApiType` check made them every ability's; one `selfPain` helper now reads them inside the check. `Duration` and `RememberObjects` became framework params upstream, so Animate's own lists drop them |
| `2534968fe03` OpeningHandTest: after two London mulligans the AI judges the best five of seven, two still to go back | upstream's case expects its London (bottom during the redraw); ours bottoms after the keep, so the third look is seven cards with two to return, which the case now says |
| `bf4bce78725` AiReportScenarioTest: `withDiceAtZero` | `#13111-soul-spike-push-without-target` (new upstream) was red on our pin, see below |

**The Soul Spike red** (`#13111-soul-spike-push-without-target`, measured on the fork's GitHub-hosted
Test build). Fatal Push's AI is right on our pin: it answers `TargetingFailed` against the Craw Wurm, so
Push is a fair price. What failed is the next step, upstream's own 50% roll: `ComputerUtilCard.useRemovalNow`
casts Soul Spike at the Craw Wurm only if `nextFloat() < valueNow`, and `valueNow` is 0.5 in both forks.
Upstream passes seeds 0-7 (run 47431299864) because its draws land low for all of them (0.26, 0.30, 0.24 on
the three traced), as nearby `java.util.Random` seeds' early outputs do. Our stream is shifted by
`044b338ca2e` alone (each match draws from its own random: `Match.<init>` takes one `nextLong` from the
creating thread's stream, which `java.util.Random` serves with two `next(32)` calls). There is no extra
draw on the AI's eval thread (measured 2026-12-09): the eval thread's `ComputerUtilCombat.lifeInDanger`
draw before the roll is upstream's too (its trace, 47434341324), and the test's thread is bound to no
game, so the eval thread draws the test's own seeded stream after `Match.<init>`'s `nextLong`
(`bound=false`). Replaying `java.util.Random` (`nextLong`, `nextInt(80)`, then two `nextFloat`) predicts
both of our rolls for seeds 0-7 to the printed digit, and the second roll decides: run 48330979159
(scratch `cardtable/w183-c-draw-1`) printed exactly those values, OK on 1, 4, 5. We pass 3 of 8 seeds
(run 47431309254).
Both random commits stay. The scenario is about the price, not the roll, so its dice are pinned as
3994-killable's always were. With the pin, 8 of 8 seeds pass (run 47435132914). With the pin dropped from
#13111 alone, the mutation run 47435269483 fails on 5 of 8 seeds (0, 2, 3, 6, 7).
The helper pins `next(bits)` as well as `nextInt()`. The old inline pin overrode only `nextInt()`, and our
counted random hands `nextFloat` to its delegate's own `nextFloat`, so on our pin 3994-killable's pin did
not pin the roll at all. That is not an undo fault: `UndoManager` only compares the draw count to a mark
(any change is a "randomness used" barrier), every public draw is counted once, and nothing restores a
position in the stream.

The other 82 applied without a conflict. The per-row record is the `this_sync` column of the CSV.

**`3afb2bc127e` (#13174) beside our HandSparingPayment (`147a3cd1576`).** Upstream's Auto now keeps as
many sources of a colour as a still-castable card in hand has pips; ours picks the sources that leave
the most cards castable, overriding Forge only when strictly more stay castable. Both stand: upstream's
choice is the floor ours compares against. `w129-autopay-hand.jvm` (the Valley Rotcaller hand) re-proves ours.

## Our 96 commits

[`forge-upstream-sync-2026-12-04-ours.csv`](forge-upstream-sync-2026-12-04-ours.csv) maps each one (new
sha, the sha it was) to its feature, its proof and what this sync did to it. Rows 1–62 carry the
2026-11-08 sync's mapping; 63–96 are the commits since; 97–99 are the two rebase fixes and Food Chain.

| feature | commits | this sync |
| --- | ---: | --- |
| snapshots + restart turn (`GameState`) | 19 | conflict 9; rebase fix `e1bb637a344` |
| mana offers (`AvailableActions`), Signets, conversions, AI payment choices | 16 | conflicts 1, 2, 4, 11, 14 |
| ActGate, selections, the input-show, payment-click and tracker races | 17 | clean |
| untap on click, mana undo, undo for a host | 13 | conflict 10 |
| per-game random, AI caches, several matches per process, AI search ends with its game | 13 | conflicts 5, 6, 7, 12, 13 |
| multipick / ChosenSet | 6 | conflict 8 |
| mulligan, hand smoothing, cost choice first | 5 | rebase fix `52ccc100de1` |
| AI payment prediction (emerge fodder), Auto keeps cards castable | 2 | beside #13174 (below) |
| death causes | 1 | conflict 3 |
| headless `forge server`, no crash reports, encode-error logging | 4 | clean |

### Thoughtseize (`4bff784b7a9`, #12096): read, nothing to port

Upstream leaves the chooser out of a discard's hand reveal when the choice is made on the card display,
and shows the hand inside the choice. `PlayerControllerHuman.chooseCardsToDiscardFrom` decides that with
`useSelectCardsInput`, which with `UI_SELECT_FROM_CARD_DISPLAYS` off (ours) is true only for the chooser's
own hand or the battlefield. Thoughtseize's chooser picks from another player's hand, so it takes the list
path, where upstream still reveals first: the reveal the bridge flags `choiceFollows`
(`SeatGui.revealChoiceFollows`) still comes, and nothing goes dead. `scenario-thoughtseize.jvm` proves it.

## Food Chain on top

`1d7be7d96b4` is w158's `217a88b4829`, re-applied without a conflict: a mana ability whose amount
reads its own paid cost (Food Chain's `Exiled$CardManaCost`, Priest of Yawgmoth's
`Sacrificed$CardManaCost`) is offered as paying for a spell (`AvailableActions.scalingCost`). It adds
`AvailableActions.scalesWithItsCost(ma)` for the bridge.

Server half: `auto.ts`'s `noWayToPay` used to count one mana per source, so a payment open over Food
Chain alone read as unpayable and Auto-pass passed it. The bridge now marks a payment prompt with
`costScaled`, the seat's permanents holding such an ability, and `noWayToPay` is false while any
actionable card is one of them. The AI payer's `amount <= 0` skip is untouched.

RED first: `cost-scaled-mana.jvm.test.ts` (Food Chain and Priest boards) was red on the old pin,
w158's run `47301577615` on `1c2f48458e63`.

## Bridge and forge-wire port

| upstream | what changed | port |
| --- | --- | --- |
| `50f42be7d85` (#12785) | `MagicStack.frozenStack` gone: copies go on the stack as they are made | `BoardFacts.copiesStillToTarget` counts the stack's copies of the original while it resolves, no reflection |
| `6a8f0ad6601` (#13013) | `manipulateCardList(title, cards, manipulable, ZoneType secondPile)` | `SeatGui` sends `toTop`, `toBottom = secondPile != null`, `toAnywhere = false`; unreached while `UI_SELECT_FROM_CARD_DISPLAYS` is off |
| `98b74d03ba8` (#13114) | a confirm names the cards it is about (`confirmWithCards`, 3 new SERVER methods) | `SeatGuiOffers.confirmAbility` adds `affected` (card refs from `InputConfirm`); `tier-b` `confirmAbility.affected` |
| `c8384ef1220` (#13079) | `StaticData` loses its `loadNonLegalCards` argument | `ResolveCheck`, `DeckNamesCheck`, `PreconPickCheck` |
| `cce3395b313`, `692908ca845` | `TrackableProperty.StationLevels`, `LockedInCommandZone` | `tier-c` 211 → 213, `coverage.tsv` |
| `1d7be7d96b4` (ours) | Food Chain | `SeatGuiOffers` `costScaled` on a payment prompt; `tier-b` `ShowPromptMessage.costScaled` |
| `17598250154` (#12496) | the client makes a new `Tracker` per `setGameView`; a resync is `applyDelta(resendAll)` | none needed: `GameClientHandler.decodeArgs` still waits for the queued deltas, so `resyncSeats`'s order holds; proven by `restore`, `match`, `multi-match` |

### #12053: a refused attack or block says why

Upstream's `2c27a4c797f` makes `InputAttack.onOk` refuse an illegal declaration itself, with a warning
`showOptionDialog(errors, …, [OK, Show legal attacks])` on the game thread, and appends the reason to
the prompt (`rejectionReason`). `InputBlock.onOk` sends `message(blockErrors)`. Both would have reached
a seat as an ask or a notice it never had. The tracker's shape (2026-12-04):

| piece | where |
| --- | --- |
| the attack dialog is answered OK for the seat, with no wire ask; the block message is not sent | `SeatGui.attackRefused`, `SeatGuiOffers.blockRefused` |
| the prompt loses the `rejectionReason` tail | `SeatGuiOffers.withoutAttackReason` |
| which rule, read off Forge's own `AttackConstraints` / `validateBlocks`, never its text | `CombatRefusal.java`: `ofAttack`, `ofBlock` |
| the flash in place of either carries that `cause`; every bar carries `refusalCause1` beside `refusal1` | `SeatGuiOffers.flashRefusal`, `updateButtons`; forge-wire `COMBAT_REFUSALS`, `tier-a`, `tier-b` |
| the OK stays refused, drawn `aria-disabled` but pressable; a press sends nothing and says the line | `match.ts` `pressButton`, `ConfirmPrompt.tsx` `refused` |
| the hover tooltip on that OK is gone (the operator, 2026-10-27, on tooltips) | `LiveBoard.tsx`, `ConfirmPrompt.tsx`/`.css`, `action-bar.css` |

The classes are must-attack, attack-not-alone, attack-only-alone and attack for an attack, and
must-block, block-not-alone, block-too-few, block-too-many and block for a block. `attack` and `block` are the
fallbacks when nothing finer applies. A single illegal attacker stays unselectable, and a summoning-sick click
still says `sick`. RED first: `mistakes.test.ts`, `match.test.ts`, `LiveBoard.test.ts` and the
Juggernaut and menace jar cases, on `verify/forge-sync-1204-red`.

Counts on the new pin: `ProtocolMethod` **60** (41 SERVER + 16 CLIENT + 3 MACRO), `ApiType` **208**
constants naming **205** classes, `TrackableProperty` **213**, 97 cubes, 96 draft recipes.

## Proof

Every red below has its cause; the run ids are GitHub Actions runs (cardtable's on the claws, the fork's on
GitHub-hosted runners).

| run | what | result |
| --- | --- | --- |
| fork Test build 47420262790 | the first rebased branch | red: `Java heap space` in the Flat MC tests, the AI cache leak (`c91709b3eb7`) |
| fork Test build 47422939001 | `489dbc124f5` | red: CardScriptParamDeclarationTest (`36c5d7483a2`), OpeningHandTest ×2 (`2534968fe03`), the Soul Spike roll (`bf4bce78725`) |
| fork Test build 47436806386 | `bf4bce78725`, the pin | **green**, Java 17 and 21, every module |
| fork seed sweeps 47431299864 / 47431309254 / 47435132914 / 47435269483 | #13111 at seeds 0-7: upstream / ours / ours pinned / pin dropped | 8/8, 3/8, **8/8**, 3/8 (5 red) |
| ci 47427095184, forge 47427101657 | #12053 RED (`verify/forge-sync-1204-red`, tests and wire types only) | red on exactly the new cases: 5 unit, the typecheck of the missing keys, 2 jar |
| ci 47442790192 | the series rebased on main (`verify/forge-sync-1204-5`) | green but for `build-art-ids`' Priest of Yawgmoth row, which `scripts/art/land-art-rows.sh` writes when this lands |
| forge 47437863733 | targeted, before the rebase | jvm green; e2e red 5: Playwright counts `aria-disabled` as disabled, so the specs' press on a refused OK waited forever. `pressRefusedOk` now forces the click, the press a browser delivers |
| forge 47442752186 | targeted on `-5`: 4 jar suites, 8 e2e specs | **green** |
| forge 47447553485 | `full=true` on `-5` | red 4, all this sync's (main's full runs 47399082783 and 47408917043 had every e2e shard green); jvm 1-3 and e2e 2, 3, 5, 6, 8, 10 green. **draft-notes** (jvm 4) waited for PhaseHandler's "Attack declaration invalid", which a refused attack no longer reaches: #12053 refuses in `InputAttack`, and the seat gets the `must-attack` flash; the test counts that now. **cascade-discover** (e2e 7) drew no card for the Lightning Bolt cascade offers: #13114 hands the offered card to `InputConfirm` as affected, not as the card to show; the bridge now makes a confirm's one affected card its prompt card. **w53-prompt-words** (e2e 9) read "permanent or card": upstream's `Lang.formatValidDesc` (#12834) words `Card.inZoneStack` itself, and the spec takes Forge's words. **no-alchemy** (e2e 1) timed out at 20 s on `/pools/sets`: the pool JVM boots in 10.6-26.7 s on this pin (5.4-12.3 s on main's), and the set list warms in 25-53 s (12-22 s). That was the full run's load, not the pin: on one claw, interleaved, each pin's own bridge on its own jar and `res/`, the pool JVM boots in a median 21.6 s on both (5 boots each, 21.0-22.7 s), and Forge's set list answers in 42-52 ms on both. The spec is unchanged and green on `-6`. e2e 4 hit the 80-minute cap with no log or evidence, on a claw loaded to 93 on 8 cores; its re-run (job 145490525004, another claw) passed all 65 in 29.6 minutes |
| forge 47462230798 | targeted on `-6` (`61f105d5d`, the fixes): draft-notes and scenario-combat; cascade-discover, w53-prompt-words, no-alchemy and 6 confirm specs | **green**: 9 jar tests, 31 e2e on both projects. The cascade window draws Lightning Bolt again, discover's draws Opt |

The jar: `scripts/lanes/build-jar.sh bf4bce7872593fd7c5434a3af59e1601750466f3`, 33,857,632 bytes, sha256
`743a6940c76fb60e60a6a90eb5377a5502d8b077fe847a61a1bda2d16004a3c8`.

## Closing note

- **The pin:** `bf4bce78725` on WolffM/forge `cardtable/upstream-2026-12-04`. It syncs to upstream master `ddaa5a06ea1`
  (2026-12-04 17:47Z), up from `960c343030`.
- **The counts:**
  - Upstream: 343 upstream commits, every one with a verdict: 172 want, 151 neutral, 20 conflicting with ours, 0 refused.
  - Ours: our 96 rebased, with 14 conflicts, kept as both sides except #6 (upstream's Intuition fix), #10 (our stray `resetPayment` removal, no longer needed) and #12 (upstream's #12753).
  - On top: 2 rebase fixes, Food Chain, and 6 fixes to the fork's own Test build.
- **Conflicts:** the table above; each one is also in its own rebased commit's message.
- **Reds and their causes:** the Proof table. The Soul Spike shift is `044b338ca2e`'s `nextLong` alone; the "extra eval
  draw" was upstream's own `lifeInDanger` draw (measured 2026-12-09, the Soul Spike section).
- **Proofs:** fork Test build 47436806386 green (Java 17 and 21); forge 47442752186 and 47462230798 (targeted) green;
  the full run 47447553485's 4 reds fixed or caused and its shard 4 green on re-run; the pool JVM boots as fast on the
  new pin as on the old (same claw, interleaved). The Proof table has each.
- **The jar:** `bf4bce7872593fd7c5434a3af59e1601750466f3.jar`, 33,857,632 bytes, sha256
  `743a6940c76fb60e60a6a90eb5377a5502d8b077fe847a61a1bda2d16004a3c8`.
- **Taken with this sync, beyond the pin:**
  - Food Chain's server half (`auto.ts` reads `costScaled`).
  - #12053, a refused attack or block says why: the tracker's shape, with blocks split into too few and too many.
  - #13114's `affected` on the wire. The window draws a confirm's one affected card (cascade's and discover's offer), as it drew Forge's card to show before #13114; a confirm about several has no UI yet.
- **Queued:**
  - ~~Tie the eval thread's extra `lifeInDanger` draw to its commit.~~ Measured 2026-12-09: no extra draw and no defect.
    The shift is `044b338ca2e` (a deliberate `nextLong` per match); `b1f1ec505a2` and `c91709b3eb7` add no draw.
  - Offer `withDiceAtZero` and the even-odds #13111 finding upstream.
  - UI for a confirm about several affected cards (#13114).
  - ~~A fork fix to `Lang.formatValidDesc` so `inZoneStack` reads "spell" (Venser's "permanent or card"), for the next
    pin.~~ Done 2026-12-09 on `cardtable/w183-c`: "permanent or spell", "creature spell".
