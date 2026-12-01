# motion: refactor findings

Read in `refactor-scan-2` at `e0b1c4dae` (origin/main). Read-only: grep/git/reading only, nothing built or run.
Scope: every animation a player can see in `games/magic/ui`, `packages/*`, `apps/ui` (tests and e2e excluded unless named).
The kit is `packages/ui-shell/src/motion/` (MIT, platform: 6 files, 1,034 non-test lines). Planning context:
`docs/planning/motion-unification-plan.md`, the M3 closing notes `~/.cache/cardtable-manager/m3-motion-closing.md`, and
`aceb14951` (M3) plus `39955f541` (af70's reduced-motion fix, which did land).

**Bottom line for the operator's fear.** The board is mostly on one layer. Every Web Animation in the repo goes through
the kit's `animate()`: **one** real `.animate(` call exists, `animate.ts:104`. Every reduced-motion and ambient rule in a
stylesheet goes through one build pass (`motionCss`). Each board has one `Stage` that the pacer waits on. Piecemeal work
is left at the edges, and the plan's own M3 step 2 is still open:
- 19 raw `requestAnimationFrame` lines (the ratchet's baseline);
- three ways of doing a FLIP, and one of them ignores reduced motion: a **bug**;
- effect recipes that still take a positional `tempo` and return five different handle shapes;
- durations and the house easing curve copied between CSS and TypeScript;
- about a dozen keyframes that duplicate one another.

## Measured sizes (the tracker's numbers, checked)

| what | tracker | measured | note |
| --- | --- | --- | --- |
| `@keyframes` | 129 / 32 files | 129 / 32 | **127 real** in 31 CSS files; the other 2 are doc comments in `css.ts`. None is unused (every name is grepped beyond its definition) |
| `animation:` | 165 / 31 | 165 / 31 | 164 in 30 CSS files, plus `flight.ts`. **39 are `animation: none`** (reduced or off overrides) |
| `transition:` | 71 / 26 | 71 / 26 | **69 in 24 CSS files**, plus one comment in `LiveBoard.tsx:1268` and one string in `stage.ts:32`. 17 are `transition: none` |
| `requestAnimationFrame` | 29 / 12 | 29 / 12 | **19 call lines in 8 files** (= `scripts/motion/baseline.json`), 4 in the kit, the rest comments and typeof checks |
| `element.animate` | 3 | 3 lines | **1 call** (`animate.ts:104`); the other 2 are doc comments |
| inline `style.transition =` / `style.animation =` | — | 6 lines / 4 files | `lift.ts:169,178,183`, `row-drag.ts:390`, `PoolView.tsx:272,286,297` (FLIP dances), and `arrow.ts:490` / `entries.ts:410` (`animation = 'none'`) |

## 1. Inventory: every visual effect

How each is driven:
- **K**: the kit's `animate()`, `Stage.track`/`beat`, `trackCss` or clips;
- **CSSv**: CSS keyframes whose duration TypeScript writes as a var (`writeDurations`/inline `--x-ms`), on an attribute flip;
- **CSS**: CSS keyframes or a transition on a state or attribute, with a stylesheet duration;
- **rAF**: a raw `requestAnimationFrame`;
- **T**: a `setTimeout` (raw, or the kit's `timerSet`).

Columns:
- **RM** is reduced motion: `css` means a `prefers-reduced-motion` block (switch-aware via `motionCss`), `ts` means a
  `prefersReducedMotion()` check, `amb` means an infinite loop paused by the Ambient switch, and **NO** means not honoured.
- **Pace** says whether the pacer waits on it: `beat` (a stage beat), `held` (a view's `hold()`), or `—` (not paced:
  real-time or off-board).
- **Cls** is the class: (a) on the kit; (b) plain CSS that should stay CSS; (c) piecemeal.

### Board: blows, numbers, arrivals, departures (play/live)

| # | what the player sees | defined | driven | trigger | RM | Pace | Cls |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | spell bolt on its sling arc | `projectile.ts:139` `fly`, `slingFrames:105` | K animate | `numbers.ts` clip | ts (caller) | beat | a |
| 2 | fire trail embers | `projectile.ts:174` | K everyFrame + animate + particle pool | `fly` | ts | beat | a |
| 3 | explosion: flash, puffs, smoke, ring, sparks, embers | `projectile.ts:227-332`, `projectile.css:128-255` | CSSv (`trackCss('effect-')`) + K animate; **removed by padded timer** `:332` (`life + 1300`) | `numbers.ts` | ts | beat | a (c-tail, MO-6) |
| 4 | combat crash: ring, dust, rocks | `crash.ts:61-104`, `crash.css:30,55` | CSSv (`--crash-ms`) + K animate; **padded timer** `:103` (`+50`) | `numbers.ts` | ts | beat | a (c-tail) |
| 5 | screen shake | `crash.ts:117-131` | K animate, `composite: add` | crash, quake, bolt | `screenShakeAllowed()` | beat | a |
| 6 | creature ram, charge, return home | `ram.ts:529-604` | K animate + stage; `RAMMING_ATTR` set by a raw `window.setTimeout` `:586` | `numbers.ts` | ts | beat | a (c-tail) |
| 7 | ram blast | `ram.ts:605` | K animate | ram | ts | beat | a |
| 8 | face recoil | `recoil.ts:60` | K animate | `numbers.ts` | ts | held | a |
| 9 | entries: rise, blink, release, cast drop, thump, debris | `entries.ts:236-454` | K animate | `numbers.ts`, cast | ts | beat | a |
| 10 | quake: cracks, shove, stand-ins | `quake.ts:48-332`, `quake.css:58` | K animate + kit `standIn`; crack line by CSS keyframe under a K fade | entries | ts | beat | a |
| 11 | damage/life numbers: appear, pop, rise, fade | `numbers.css:63-110` | CSSv + `trackCss('board-number-')` | `numbers.ts` | css | beat | a |
| 12 | life total punch and fade | `numbers.css:145,157` | CSSv (`--life-punch-ms`); not a registered beat | `numbers.ts` | css | held | a |
| 13 | hit flash, heal flash, reveal glow, arrival fade | `numbers.css:174-244` | CSSv + `trackCss('effect-')` | `numbers.ts` | css | beat | a |
| 14 | P/T roll and border comet | `card.css:431-476`, `pt-impact.ts:110-159`, `pt-impact.css:75-111` | CSSv (`--pt-impact-ms`) + timerSet clear | `numbers.ts` | ts attr | held | a |
| 15 | 12 exit looks (crumple, shatter, dissolve, slice, return…) | `departures.css:29-453`, `departures.ts:491` | CSSv (`--exit-ms`) + `trackCss('board-exit-')` | `numbers.ts`/Board | ts | beat | a |
| 16 | mill: cards fly library→yard | `mill.ts:193-327`, `mill.css:11,47` | CSSv (`--mill-ms`) + timerSet; holds nothing by design (`mill.ts:42`) | `numbers.ts` | ts | — (cue only) | a |
| 17 | dice tumble, shadow, face ticks, fade | `dice.ts:275-447` | K animate + `stage.track` (**hand-built Running** `:424`) | roll frame | ts | beat | a (c-tail) |
| 18 | coin flip | `CoinToss.tsx:99`, `coin-toss.css:26`, `coin-flip.tsx:54` | CSSv (`--flip-ms`) + `stage.track` (**hand-built Running**) | flip frame | css+ts | beat | a (c-tail) |
| 19 | stack: resolve blink, countered crack, fade, drain | `placed.css:305-377`, `placed.ts:1655-1660` | CSSv + `trackCss('placed-')` + **hand-built Running** | `placed.ts` | css | beat | a (c-tail) |
| 20 | stack chips bob and drift (loop) | `placed.css:131-152` | CSS infinite | always | amb | — | b |
| 21 | stack settle, slide, leave (transitions) | `placed.css:37-49,262`, `:278` | CSSv (`--fade-ms`, `--stack-move-ms`, `--leave-fade-ms`) | `placed.ts` | css | — | a |
| 22 | ability shimmer on its source | `card.css:1636,1661`, `placed.ts:1709-1722` | CSS `1s` + `SHIMMER_MS = 1100` timer (`placed.ts:157`) | `placed.ts` | css | — | **c** (MO-4) |
| 23 | Room door unlocks | `card.css:2211,2223,2227` (3× `1.2s`), `Board.tsx:3171-3189` | CSS + React state + raw `setTimeout(UNLOCK_BEAT_MS)` (`motion.ts:149`) | door state diff | css | — (no tempo, no beat) | **c** (MO-4) |
| 24 | "can't do that" wiggle | `card.css:1354-1372` (odd/even names) | CSS, restarted by alternating names | Board `refused.seq` | css | — | b (MO-8) |
| 25 | flyers bob, tilt, shadow (loop) | `flight.css:17-217`, `card.css:912-979`, `flight.ts:36-60` | CSS infinite + a MutationObserver pinning `startTime = 0` | `data-flying` | amb+css | — | b (MO-7) |
| 26 | protection mist, hexproof sweep (loop) | `card.css:1012,1031` | CSS infinite | `data-protection` | amb | — | b |
| 27 | doomed-card ember (loop) | `card.css:1249,1254` | CSS infinite | `data-doomed` | amb | — | b |
| 28 | arrow dash travel, glow, brittle jitter (loops); settle; target brackets | `arrow.css:70-198` | CSS | aim/commit | css/amb | — | b |
| 29 | arrow closing into a solid line | `arrow.ts:481-509` (`CLOSE_MS = 280`, `:439`) | **raw rAF loop** writing dash arrays and path | commit | ts | — | **c** (MO-1) |
| 30 | mana ring bloom/fade | `mana-ring.css:40,70,167-189` | CSS on mount | ring opens | css | — | b |
| 31 | mistake bubble pop/out | `mistake.css:29-94`, `MistakeBubble.tsx:90` | CSS + hold timer (`MISTAKE_SAY_MS`, a hold, not a duration copy) | mistake | css | — | b |
| 32 | "your turn" cue | `live.css:1712,1744`, `TurnCue.tsx:63,72` | CSSv (`--turn-cue-ms`) + clear timer | turn change | css | — | b |
| 33 | reveal notice beat | `prompts.css:1311,1333`, `RevealNotice.tsx:61,70` | CSSv (`--reveal-beat-ms`) + clear timer | reveal | css | — | b |
| 34 | match clock grace ring (loop) | `clock.css:100` | CSS infinite | grace | amb+css | — | b |
| 35 | OK ripple, End Turn nudge, pass glow (loops) | `live.css:534-628`, `LiveBoard.tsx:1343` (idle timer) | CSS infinite on attrs | highlight/idle | amb+css | — | b |
| 36 | confirm coin flip | `live.css:959` | CSS on mount | confirm | css | — | b |
| 37 | portrait action-bar dots blink | `live.css:2150` | CSS infinite | portrait | amb | — | b |
| 38 | idle decision dims the table | `prompts.css:51-67`, `ConfirmPrompt.css:15-31`, `idle.ts:17` | CSS (**duplicate rule + keyframes**) | `useIdleMark` | css | — | b (dup, MO-9) |
| 39 | pile view opens | `pile-view.css:55` | CSS | open | css | — | b |
| 40 | cast ghost glides home or into its gap | `gestures.css:121-148`, `cast.ts:205-220`, `install.ts:1158-1176,1509-1525` | CSSv (`--glide-ms` via `HOUSE_DURATIONS`) + kit `afterGlide`; return by raw `setTimeout(done, GLIDE_MS)` `cast.ts:218` | own drag | css+ts | — (own act) | a (c-tail) |
| 41 | arrange ghost lift (scale) | `lift.css:12,27-31` | CSS transition | drag | css | — | b |
| 42 | **hand reorder slide (FLIP)** | `lift.ts:161-187` via `hand.ts:274-326` | inline `style.transition` + nextFrame + `setTimeout(GLIDE_MS)` | own drop | **NO** | — | **c** (MO-2) |
| 43 | **ordering-prompt rows slide (FLIP); ghost glides back** | `row-drag.ts:246` (lift `flip`), `:387-393` | same; ghost: inline transition + `setTimeout` | own drop | rows **NO**, ghost ts | — | **c** (MO-2) |
| 44 | opponent cursor and held back follow | `presence.css:18,62,156` | CSSv (`--follow-ms`) transitions | presence msgs | css | — (real-time) | a |
| 45 | opponent's hand-move back glides | `presence.ts:999-1016` | **raw rAF** + `[data-gliding]` transition + `setTimeout(remove, GLIDE_MS)` | presence msg | css | — | **c** (MO-1, MO-6) |
| 46 | opponent's card hands over or flies to its gap; back turns over | `presence.ts:867,1282,1298,1416,1456,1478`, `landCastGhost` | **raw rAF** ×6 (next-frame waits and frame polls) + CSS glide | placement | ts | — | **c** (MO-1) |
| 47 | gesture previews (drop preview, hand indicator, paint) | `install.ts:600,633,864` | **raw rAF** coalescing latches | pointer moves | — | — | **c** (MO-1) |
| 48 | tip placement | `tip/index.ts:125,145` | **raw rAF** latch | pointer | — | — | **c** (MO-1) |
| 49 | game log jump scroll | `log/GameLog.tsx:327` | **raw rAF** | click | — | — | **c** (MO-1) |
| 50 | handover report (diagnostic read next frame) | `handover-report.ts:139` | **raw rAF** | hand-over | — | — | **c** (MO-1) |
| 51 | turn lighting crossfade | `board.css:495,608` | CSS transition on `@property` vars | turn | css | — | b |
| 52 | focus dim | `board.css:2111` | CSS transition | focus | — | — | b |
| 53 | portrait hand peek | `portrait.css:264,281` | CSS transition, `/ var(--tempo)` | hand raise | css | — | b |
| 54 | rail and dock resize | `live.css:1465-1503`, `dock.css:261` | CSS transition | layout | css | — | b |
| 55 | P/T badge colour; flyer combat-ready nudge | `card.css:342,366,1303,1320` | CSS transition | state | css | — | b |
| 56 | featured-match camera; pause while hidden | `FeaturedMatch.tsx:122-152` | K everyFrame; WAAPI `pause()`/`play()` over `getAnimations` | front page | — | — | a |
| 57 | frame-rate meter (not visual) | `frame-watch.ts:350` | raw rAF, on purpose (it times frames) | match on | — | — | b |

### Off-board: draft, decks, lobby, pod, gauntlet, chrome

| # | what | defined | driven | RM | Cls |
| --- | --- | --- | --- | --- | --- |
| 58 | **draft pick flies pack→pool (FLIP)** | `PoolView.tsx:262-299`, `draft.css:895-913`, `DraftScreen.tsx:621-625` | inline transform + transition dance + nextFrame + `setTimeout(POOL_ENTER_MS)`; `280ms` copied in CSS | ts (`DraftScreen.tsx:724`) | **c** (MO-2) |
| 59 | burned card flies to the burn pile | `BurnPile.tsx:56-80` | K animate | css | a |
| 60 | pick-rope fuse burns down; ember and flare | `PackView.tsx:760-785`, `draft.css:216-245` | K animate + `currentTime` seek; CSS infinite | ts/amb | a + b |
| 61 | draft skeleton breathes | `draft.css:925,928,963` | CSS infinite (**dup of `ghost-breathe`**) | amb+css | b (MO-9) |
| 62 | pack fan, slot focus, pool outline | `draft.css:188,540,832` | CSS transition | — | b |
| 63 | spectator seat bar: packs pass | `SeatBar.tsx:375-450,644` | K animate | ts | a |
| 64 | pack-queue poses: rattle, teeter, slump, fidget (loops) | `spectate.css:322-372` | CSS infinite | amb+css | b |
| 65 | pack scroll coalesce; pool and draft next-frame | `PackView.tsx:364,415`, `PoolView.tsx:285`, `DraftScreen.tsx:298` | K everyFrame/nextFrame | — | a |
| 66 | deck editor: card land flash, Go button, curve/meter bars | `deckEditor.css:47-616` | CSS (land-a/b alternating names) | css | b |
| 67 | deck chooser swap (old tiles fade over new) | `deckSwap.ts:32,129`, `screens.css:980-1059` | CSS + `setTimeout(FADE_MS)`; **`180` copied in CSS** | css | **c** (MO-4) |
| 68 | constructed mode row morph | `ModeRow.tsx:101,139` | K animate | ts | a |
| 69 | gauntlet reveal: title, coin, deal | `gauntlet/reveal.ts:44-81`, `gauntlet.css:28,318` | CSSv (`--title-ms`, `--deal-ms`, delays from joinedAt) + React clock timer | ts | b (MO-7) |
| 70 | gauntlet arrive (tiles fly in) | `gauntlet/arrive.ts:140-240` | K animate | ts | a |
| 71 | gauntlet turn, banned grey, cross, leaving | `gauntlet.css:98,163,354,385`, `GauntletBoard.tsx:121` | CSS | css/ts | b |
| 72 | pod face-off: title, rush, clash flash, shake, sound | `FaceOff.tsx:27-60,92-96`, `FaceOff.css:131-248` | CSSv timeline + 2 raw `setTimeout` (**the sound and the end**); its own CSS shake honours `data-shake` | ts+css | b/c-lite (MO-7 note) |
| 73 | podium rise, drop, bob, glow, confetti, twinkle | `PodPodium.css:58-236` | CSS | css/amb | b |
| 74 | pod split reveal | `PodSplit.css:34,74,78` | CSS | css | b |
| 75 | swiss bracket: live/mine pulse, call; hover | `PodBracket.css:65-363` | CSS | css/amb | b |
| 76 | front gallery page in; front podium | `front.css:261,774-792` | CSS | css | b |
| 77 | rooms list scroll watch | `rooms/scroll-watch.ts`, `RoomList.tsx:326` | K everyFrame | — | a |
| 78 | room cards, seats, filters, radio cards: hover | `RoomFront.css`, `RoomSeats.css:102`, `rooms.css:64`, `RadioCards.css:112-171` | CSS transition | css | b |
| 79 | room skeleton sheen | `screens.css:195,198` | CSS infinite | amb+css | b |
| 80 | skeleton→content crossfade (`Reveal`) | `ui-shell/components/Reveal.tsx:21,54`, `reveal.css:9-53` | CSS + `setTimeout(REVEAL_MS)`; **`280` copied in CSS** | css | **c** (MO-4) |
| 81 | ghost placeholder breathes | `reveal.css:61,96` | CSS infinite | amb+css | b |
| 82 | connection banner pulse | `ConnectionBanner.css:49,58` | CSS infinite | amb+css | b |
| 83 | chrome theme colour change | `chrome.css:64` | CSS transition | — | b |
| 84 | year slider thumb | `YearSlider.css:194-217` | CSS transition | css | b |
| 85 | library star and filter fade | `LibraryScreen.css:65,260` | CSS transition | — | b |

Hover inspector and zoom: no animation (`play/inspect/inspect.css` has none). Settings (`game-ui/settings/Settings.tsx`) are
the motion switches themselves (kit), not an effect.

**Sound-synced effects:**
- Board sounds ride the stage's cues: `numbers.ts` writes `CUE.life/card/exit/mill/sounds` and the reader takes them
  (`motion.ts:130`). That is (a).
- The pod face-off's clash sound is a raw `setTimeout(playRole, REVEAL_CLASH_AT_MS)` (`FaceOff.tsx:55`). The constant is
  shared with the CSS var, so it is one source, but the timer is its own.
- The coin's sound fires at the flip's start (`coin-flip.tsx:51`).

### 2. Counts by class (rows above, 85)

| class | rows | which |
| --- | --- | --- |
| (a) on the kit | **30** (7 of them carry a piecemeal tail) | 1–19, 21, 40, 44, 56, 59, 60 (fuse), 63, 65, 68, 70, 77 |
| (b) plain CSS that should stay CSS | **41** | 20, 24–28, 30–39, 41, 51–55, 57, 60 (rope loops), 61, 62, 64, 66, 69, 71–76, 78, 79, 81–85 |
| (c) piecemeal | **15** | 22, 23, 29, 42, 43, 45–50, 58, 67, 72 (partly), 80 |

(Row 60 is counted in both (a) and (b), so the classes sum to 86 over 85 rows. The tails inside (a) are rows 3, 4, 6, 17, 18, 19 and 40: MO-6.)

(b) is right for almost all of it. Every infinite loop is paused by the Ambient switch at build time
(`css.ts:504-558`, both builds' `vite.config.ts`). Every one-shot that has a `prefers-reduced-motion` block answers to the
Card motion switch through the same pass. A hover transition, a skeleton sheen or a podium entrance gains nothing from a
builder. The plan's "Not in this programme" never asked for it either.

## Findings

| id | kind | files (path:line) | what | evidence | proposal | net lines | risk | confidence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| MO-1 | dup | `presence.ts:867,1011,1282,1298,1416,1456,1478`; `install.ts:600,633,864,1163,1514` (+ cancels `:594,626,2371,2373`); `arrow.ts:507,509`; `hand.ts:318`; `handover-report.ts:139`; `GameLog.tsx:327`; `tip/index.ts:125,145` | The ratchet's 19 remaining raw `requestAnimationFrame` lines. 18 of them are things the kit already does: 9 one-shot "after React's commit" waits (=`nextFrame`), 2 frame polls (`turnOver`, `seek` =`everyFrame` returning null when done), 4 coalescing latches (`let f = 0; if (f) return; f = rAF(() => { f = 0; … })`), and 1 eased loop (the arrow close, `arrow.ts:492-509`). They miss the shared read/write frame the kit exists for. | `scripts/motion/baseline.json`; each line read | `nextFrame`/`everyFrame` for 14 of them. Add `perFrame(fn): { request, cancel }` to `frame.ts` for the 4 latches. The arrow close becomes an `everyFrame` step. `frame-watch.ts:350` stays raw: it times frames, and it has its own `host.raf` seam. Ratchet `requestAnimationFrame(` 19 → 1. | ≈ −8 (latches −15, cancel lines −4, kit `perFrame` +10) | med. Gesture and presence timing: e2e `presence.spec`, `hc-hand-click.spec:50`, `cancel-home.spec:56`, `w67-shaman`, `af72-stack-hand-size`, `w62-parked`, `menace-block` (`data-closing`). Units stub rAF: `presence.test` (7), `gestures.test` (5), `hand.test` (4), `arrow-commit.test`, `handover-report.test`; they move to `resetFrames` plus a fake rAF. `install.ts:864`'s `paint` reads layout, so it must split into a read and a write, or it thrashes after the other loops' writes. | verified (sites); likely (net) |
| MO-2 | dup + bug | `lift.ts:161-187` (`flip`); `hand.ts:274-326`; `row-drag.ts:246,387-393`; `PoolView.tsx:262-299`; `draft.css:886-913`; `DraftScreen.tsx:621-625` | FLIP is built three ways: (1) `lift.ts` `flip` (inline `transition = 'none'`, transform, forced layout `:175`, `nextFrame`, inline `transition`, then `setTimeout(GLIDE_MS)` to clean up); (2) `PoolTile`'s copy of that dance plus a class, a `280ms` CSS transition, and timers in two components; (3) `animate()` in `BurnPile`, `SeatBar`, `ModeRow` and `arrive.ts`. **Bug: (1) never checks reduced motion.** Its inline transition outranks any sheet, so with Card motion off the hand reorder and the ordering prompt's rows still slide 300 ms. `lift.ts` has no `prefersReducedMotion`; `lift.css:27` covers only the ghost's scale. | read all three; `git grep prefersReducedMotion lift.ts` → 0 | Add a kit `flip(moved, { ms, easing, flag }, ctx)` on `animate()`, which brings reduced motion (`STILL`), tempo and cancel. `hand.ts`, `row-drag.ts` (rows and ghost glide-back) and `PoolTile` call it. `lift.ts` `flip`, PoolTile's dance, `.pool__tile--enter`'s transition line and `DraftScreen`'s clear timer go (the class can come off on `finished`). Add `style.transition =` to the motion ratchet (it would read 0 after this). | ≈ −20 (lift `flip` −27, PoolTile −20, draft.css −1, DraftScreen −4, kit +20, ratchet +4) | med. **`e2e/draft-pick-flight.spec.ts:60-75` pins the CSSTransition** (`transitionrun`, `CSSTransition`, `propertyName === 'transform'`): it must read the WAAPI animation instead. `hc-hand-click.spec:114` waits for `[data-hand-flip]` to clear (keep the flag until `finished`). `hand.test`'s "drop the FLIP" case and `PoolView.test`/`DraftScreen.test` (`POOL_ENTER_MS`). **Visible to reduced-motion players**: their slides stop. That is the fix, but say so in the release note. | verified |
| MO-3 | generic | `crash.ts:61,117`; `projectile.ts:57,139,227`; `ram.ts:529,605`; `recoil.ts:60`; `quake.ts:48-69`; `entries.ts:236,355`; `pt-impact.ts:110,138`; `numbers.ts:664-670,1128-1131,1262,1310,1352,1385,1418,1458,1537` | **M3 step 2 ("effects return `Running`") is not done**, so the plan's problems #3 and #4 remain. Recipes return five handle shapes: a cancel fn (`ram`, `blast`, `recoil`, `shake`), `{done, cancel}` (`quake`), a Promise (`playEntry`, `playLanding`), an `HTMLElement` (`crash`, `fly`, `impact`), or `void` with an injected `after` (`impactBadge`, `glintCard`). 13 signatures take a positional `tempo = 1`, and there are 69 hand `/ tempo` divisions in 14 files. `MotionContext` is rebuilt per call by Magic's `blowContext` (7 callers) with `reduced: false` hard-coded (`projectile.ts:61`). `numbers.ts` wraps every recipe in `moment()` and keeps the view's length by hand-summed `hold(delay + X)` (6 sites). `schedule`/`atBeat` (`:664,670`; 5 `atBeat` + 9 `schedule` calls) still sit beside the clips. | read each signature; counts by grep | Each recipe becomes `(…, ctx: MotionContext) => Running` (a `Clip`). `numbers.ts` plays `at(delay, recipe)` and drops the `hold()` sums. `blowContext` moves to the kit as `motionContext(overlay, tempo)`, with `reduced` filled in. `atBeat` goes. | ≈ −30 to −60 (6 holds, 13 tempo params, quake's adapter, the `rams` cancel map, `atBeat`) | **high**. Timing-critical; it needs M3's own done-when: full Forge run, the timing suites under `CPUQuota=15%`, and the before/after film. Pins: `fx-effects`, `af413-weight`, `cp-lethal-blow`, `w69-attack-flash`, `motion-combos`, `w80c-unlock-early`, `w79c-deaths`; units `numbers.test`, `crash.test`, `quake-follow.test`, `dice.test`. | verified (state); likely (net) |
| MO-4 | truth | `motion.ts:149` + `card.css:2211,2223,2227`; `ui-shell/components/Reveal.tsx:21` + `reveal.css:9`; `deckSwap.ts:32` + `screens.css:995`; `PoolView.tsx:104` + `draft.css:896`; `placed.ts:157` (1100) + `card.css:1636` (`1s`); var fallbacks `pt-impact.css:57,58,108`, `mill.css:8`, `departures.css:275`, `live.css:1712`, `gauntlet.css:28,318` | Durations written twice. Four TS constants hard-copied as CSS literals: door unlock 1200×3, Reveal 280, deck swap 180, pool enter 280. Shimmer's timer (1100) is padded over a `1s` literal. **8 `var(--x, N)` fallbacks** repeat the TS value (950×3, 560, 1600, 1200, 900, 600); they never apply when TS writes the var. The door unlock also has no `--tempo` and is not a beat. | read both sides of each | TS writes the var, as `TurnCue`/`CoinToss`/`RevealNotice` already do (`style={{'--x-ms': …}}` or `writeDurations`), and CSS reads `var(--x-ms)` with no literal; drop the 8 fallbacks. `deckSwap`, `Reveal`, the door and `shimmer` could end on `animationend` instead of a timer. | ≈ −5 | low. `rm-rooms.spec:46` observes `data-unlocking`; `Board.test:6464` (door), `Reveal.test`, `deckSwap.test`, `RoomHub.test`/`WildcardCard.test` import `REVEAL_MS`. | verified |
| MO-9 | dup | `draft.css:928` ≡ `reveal.css:96`; `ConfirmPrompt.css:14-31` ≡ `prompts.css:51-67`; `gauntlet.css:31` ≡ `FaceOff.css:187`; `mistake.css:94` ≡ `FaceOff.css:236`; `card.css:476` ≡ `prompts.css:1337`; `from{opacity:0}` ×6 (`reveal.css:47`, `screens.css:1011`, `pile-view.css:58`, `gauntlet.css:357`, `mana-ring.css:174`, `mill.css:47`) | Byte-identical keyframe bodies under different names (whitespace and comments stripped): `draft-ghost-breathe` = ui-shell `ghost-breathe`, even at the same `1.6s`. The idle dim was duplicated whole by `377a83a7a` (2026-11-30), because css-ownership refused `.confirm` in `prompts.css`. | a script over all 127 bodies | Generic `fade-in`, `fade-out` and `breathe` keyframes in ui-shell (beside `reveal.css`, already platform), used by the non-beat users. Draft uses `ghost-breathe`. The idle dim becomes one attribute rule (`[data-idle]` in an `idle.css` that `idle.ts` owns). **Beat keyframes keep their prefixed names** (`placed-`, `board-exit-`, `effect-`, `board-number-`), because `trackCss` matches by prefix. That is why `placed-crack-draw`≡`board-entry-crack` and `board-number-fade`≡`pt-glint-fade` stay. | ≈ −40 (CSS) | low. `composited-loops.test` (it reads both breathe loops); the css-ownership check; no e2e names these keyframes (grepped). | verified |
| MO-6 | dup | `coin-flip.tsx:54`, `placed.ts:1659`, `dice.ts:424`; `crash.ts:103`, `projectile.ts:332`, `presence.ts:1015`, `row-drag.ts:393`, `pt-impact.ts:158`; `ram.ts:586`; `cast.ts:218` | Two small idioms the kit half-covers. (1) A timer dressed as a `Running`, built by hand three times as `{ finished: new Promise(r => setTimeout(r, ms)), cancel: () => undefined, endsInMs: ms }`; its cancel does nothing. (2) Removing an effect's element on a **padded timer** (`CRASH_MS + 50`, `life + 1300`) five times, where `entries.ts:231,376,453` and `quake.ts:268` already use `finished.then(remove)`. Plus two raw timers inside kit recipes (`ram.ts:586`, `cast.ts:218`). | read | Kit `lasting(ms): Running` (a cancellable one: `hold(ms)` without needing a ctx), and remove on `together(runs).finished`. | ≈ −6 | low-med. fx specs that count overlay children (`fx-effects`); `projectile-trail.test`. | verified |
| MO-10 | param | `numbers.ts:547,622`, `placed.ts:928,1148`, `presence.ts:176,485`, `install.ts:520` / `types.ts:21`, `dice.ts:264,402`, `pace.ts:610,647`, `mill.ts:195` | Seven `reducedMotion?: () => boolean` host seams (`host.reducedMotion?.() ?? prefersReducedMotion()`). **No production caller passes one** (`LiveBoard.tsx` does not; only 10 test files do). The kit already has the test switch, `setMotionChoices({ cardMotion: false })`. Reduced motion in TS is now read three ways: 22 direct `prefersReducedMotion()` calls in 21 files, these 7 seams, and `MotionContext.reduced` (hard-coded `false`). | `git grep reducedMotion` | Drop the 7 seams; tests call `setMotionChoices`. With MO-3, the board reads `ctx.reduced` once per view. | ≈ −14 (tests change in 10 files) | low | verified |
| MO-8 | dup | forced reflows `numbers.ts:745,774,796`, `placed.ts:1571,1717`, `pt-impact.ts:115`; alternating names `card.css:1354-1372`, `deckEditor.css:235-249` | Two idioms to replay a CSS animation: remove the attribute, force a synchronous layout (`void el.offsetWidth`) and set it again (6 sites; one layout per restart, so N in a wipe); or alternate two identical keyframes (2 pairs). | read | Kit `replay(el, attr, value)`: restart the element's own CSS animations through `getAnimations()` (a style flush, not a layout), or play them as WAAPI. That deletes the second keyframe of each pair. | ≈ −10 | med. A layout cost not measured here, so the perf gain is a hypothesis. `fx-effects` (`data-hit-flash`), `rm-rooms`, the refused-wiggle tests. | verified (sites); suspect (perf) |
| MO-5 | truth | `lift.ts:40` `HOUSE_CURVE` + 16 literals of `cubic-bezier(0.3, 0.7, 0.3, 1)` in `gestures.css` (6), `placed.css` (2), `presence.css` (2), `gauntlet.css` (2), `coin-toss.css`, `FaceOff.css`, `PodPodium.css`, `lift.ts:178` | The house curve has 17 copies. Easing elsewhere is 71 `cubic-bezier` literals across 33 distinct curves; most are one-offs, which is fine. | `git grep -c` | One `--ease-house` token beside the theme tokens, plus the TS constant for WAAPI (in the kit, with MO-2's `flip`): 2 copies instead of 17. | 0 | low | verified |
| MO-11 | generic | `projectile.ts:57` (`blowContext`), `projectile.ts:79` (`seedOf`, 6 importers); `lift.ts:40,161`; `motion.ts:17` (`GLIDE_MS`); `stand-in.ts:56` (`--card-w`), `stand-in.ts:74` (`card()`); `index.ts:25` `cardMotion`; `game-ui/settings/Settings.tsx:263` ("Card animations") | Is the kit generic? **Yes, in mechanism**: no Magic import, MIT, platform per `layers.json`. Bomberman already reads `prefersReducedMotion` from it (`hadoku-bomberman` `apps/ui/src/game/motion.ts:12`). **Generic pieces still live in Magic**: the context factory, the seeded hash every effect uses for "both screens draw the same", and the FLIP/house glide. **Magic words leak into the kit**: a stand-in writes `--card-w` (Magic's `card.css` var) and calls its getter `card()`; the Card motion switch is `cardMotion` in the platform type, the stored prefs and the platform Settings label, so to bomberman `prefersReducedMotion()` means "card motion off". `packages/game-ui` and `apps/ui` animate nothing outside the kit: no rAF, no `.animate`; their CSS is hover transitions and one `conn-pulse` loop. | read | Move `blowContext` (as MO-3's `motionContext`) and `seedOf` into the kit; `flip` comes with MO-2. `standIn` takes the size var name as an option. The `cardMotion` rename means migrating a stored pref: **operator decision**. | ≈ 0 (moves) | low (moves), med (rename) | verified |
| MO-7 | generic | `CoinToss.tsx:99` (`--flip-delay: -joinedAt`), `gauntlet/reveal.ts:66-80` + `gauntlet.css:28,318` (delays from `joinedAt`), `PackView.tsx:781` (`a.currentTime =`), `flight.ts:36-44` (`startTime = 0`), `FeaturedMatch.tsx:142-152` (pause/play) | "Join a shared clock part-way" is done four ways, so both screens (or a late joiner) see the same frame: a negative CSS delay, CSS delay vars, a WAAPI `currentTime` seek, and pinning `startTime`. None goes through the kit, and the ratchet sees none. | read | Kit `fromClock(running \| el, startedAtMs, prefix?)`. Bomberman's countdown is the same need. | ≈ 0 | med. `fly-jump.spec`, `gauntlet-reveal.spec`, coin specs. | likely |
| MO-12 | truth | `docs/planning/motion-unification-plan.md` ("The kit", "M3"); `ui-shell/motion/index.ts:59`; `portrait.ts:21`; `pace.ts:609` | Stale descriptions. The plan still shows the pre-M3 target: `seq/par/stagger` (M3 decided against them), `cancelAll`, `defaultStage`. It has no "what M3 landed" section, so the record lives only in `~/.cache` (`m3-motion-closing.md`). Three comments say `play/motion.ts` has or re-exports `prefersReducedMotion`; it does not (`git grep` → 0). | read | Add an "M3 landed / still open" section (§6 below) and fix the 3 comments. | ≈ 0 (docs) | none | verified |

### MO-2 in detail: the reduced-motion leak

`lift.ts:161-187` sets `el.style.transition = 'transform 300ms cubic-bezier(…)'` inline. `motionCss` can only rewrite
stylesheets, and `lift.ts` never asks `prefersReducedMotion()`. So a player who turned **Card motion** off (or whose OS
asks for less motion) still sees every hand card slide after a reorder (`hand.ts:325`) and every row of an ordering
prompt slide after a drop (`row-drag.ts:246`). Every other FLIP in the repo goes through `animate()`, which returns
`STILL` under reduced motion, or checks first (`DraftScreen.tsx:724`, `SeatBar.tsx:435`, `ModeRow.tsx:139`).

The fix is to move `flip` onto `animate()` in the kit. `PoolTile` (`PoolView.tsx:262-299`) then needs none of its
inline-style dance or forced layout, and the `280ms` that `draft.css:896` copies from `POOL_ENTER_MS` disappears.
`BurnFlight` (`BurnPile.tsx:56`), the pick's own sibling on the same screen, is already written that way.

### MO-3 in detail: what M3 left

`numbers.ts` is the director: `drawing()` at `:651`, `together(parts)` at `:653`, `play(clip)` at `:1131`. But every
recipe it plays is wrapped as `moment(() => recipe(…, tempo))`, and the view's length comes from a separate
`play(hold(delay + HIT_MS))` (`:1310`), `hold(landsAt)` (`:1352`), `hold(delay + entryDurationMs(…))` (`:1385`) or
`hold(delay + exitMs(…) * tempo / exitTempo)` (`:1418`). That is the plan's problem #4 ("a timeline's length is known
only by adding it up"), moved into `hold()` arguments. Once a recipe returns a `Running`, `together` reads its
`endsInMs`, and the holds and their constants go. This is the one finding that needs M3's whole proof ladder.

## 4. Divergent sources of truth (counts)

- **Durations:**
  - 4 TS constants copied as CSS literals, 6 literal sites in all (MO-4);
  - shimmer's padded 1100 against `1s`;
  - 8 dead `var()` fallbacks repeating TS values.
  - Elsewhere the board is single-source: `writeDurations` (`numbers.ts:199-206`, `placed.ts:142-146`,
    `install.ts:519`), plus inline `--x-ms` in `TurnCue`, `CoinToss`, `RevealNotice`, `FaceOff` and `crash`.
- **Easings:** the house curve in **17** places (MO-5); 71 `cubic-bezier` literals in total, 33 distinct.
  `weightEase`/`homeEase` are in the kit once.
- **Reduced-motion checks:**
  - CSS: one mechanism, the `motionCss` build pass over every `@media (prefers-reduced-motion)` block (38 app CSS files).
  - TS: **22 direct calls in 21 files**, plus **7 test-only host seams**, plus `MotionContext.reduced` (always `false`
    from `blowContext`). One site ignores it (MO-2).
  - The system query itself is read in 2 places: kit `index.ts:39` and `Settings.tsx:296` (listening for changes).
- **Tempo:** one module (`tempo.ts`), but **69 hand `/ tempo` divisions in 14 files** and 13 positional `tempo = 1`
  parameters (MO-3). Timer delays are divided by hand because `timerSet().after` has no tempo.
- **Z-layers:**
  - One token scale, `styles.css:185-192` (Magic's sheet), which platform `game-ui` (`Modal.css:6`, `Popover.css:13`,
    `top-layer.css:12`) reads through fallbacks.
  - **67 `var(--z-*, N)` fallbacks** repeat the scale's numbers, by the documented convention (`styles.css:179-183`).
  - Effect layering inside the overlay is literal offsets: `+1..+3` on `--z-overlay` in numbers, projectile, crash,
    pt-impact, placed and dice; bare `3`/`4` in departures, entries, quake, ram and presence.
  - Not worth a lane. A second game would want the scale in ui-shell's theme, but that is the platform sweep's call,
    not motion's.
- **TS↔CSS timing pairs that are fine:**
  - `FLIP_MS` is read by `pace.ts:373` and written as `--flip-ms`.
  - `REVEAL_BEAT_MS` feeds both `numbers.ts` and `RevealNotice`.
  - The `GAUNTLET_REVEAL_MS`-derived constants are written as vars.

## 5. Is the kit generic?

Its mechanisms are generic:
- `animate`, `Running`, clips, `Stage` with an optional unlock clock, `everyFrame`/`nextFrame`, the particle pool,
  `standIn`, `afterGlide`, `motionCss`, and the three switches;
- the layer fence: `ui-shell` imports no game.

Its leaks and its absences are in MO-11:
- the `--card-w` / `card()` naming;
- `cardMotion` as the switch name;
- the context factory, the seeded hash and FLIP still living in Magic.

The second game today uses only `prefersReducedMotion()` (bomberman, `apps/ui/src/game/motion.ts`). It applies neither
`applyMotion` nor `motionCss`, so its CSS answers only to the system query, not the player's switch. That is
bomberman's item.

`packages/game-ui` and `apps/ui` animate nothing outside the kit. The ratchet does not cover `packages/**` (its globs are
`games/**` and `apps/**`, `scripts/motion/baseline.ts:17`). That is harmless today, at 0.

## 6. Plan vs main

| plan item | on main | status |
| --- | --- | --- |
| M1: kit, `Running`, `Stage`, cues, ratchet | `04895c0c9`; cues are `CUE` in `motion.ts:130` | done |
| w124: every `.animate()` through the kit | `.animate(` 0 outside the kit | done |
| w124 leftover: beat-id probes | `aceb14951` moved them off the beat id | done |
| w124 leftover: `trackCss` too wide | `trackCss(el, prefix)` (`stage.ts:122`) | done |
| w124 leftover: `everyFrame` has no frame time / no test reset | `FrameStep(now)`, `resetFrames` | done |
| M3 1: `seq/par/at/stagger` | `at/hold/moment/together` instead; no seq/par/stagger, by decision | done, **plan text not updated** |
| M3 2: `numbers.ts` timeline as clips | as clips, but `schedule`/`atBeat` remain (`numbers.ts:664,670`, 14 calls) and lengths are hand-summed `hold()`s | **partial** |
| M3 2: **effects return `Running`** | five handle shapes remain (MO-3) | **open** |
| M3 3: CSS beats registered; `BEAT_KEYFRAMES`, beat id, name-based `isBeat` deleted | done (`git grep` → 0) | done |
| M3 4: a stage per board; `defaultStage` deleted | `pace.ts:645`, `LiveBoard.tsx:2112`, `Stage.of` | done |
| M3 done-when: full=true Forge run green on the M3 head | the M3 head's run was RED (af70); the fix landed as `39955f541`. **Whether a full=true run was done after it is not verified here** (no CI run found in a short `gh` look) | unverified |
| programme net | M1 +72, w124 −27, M3 −56 → **−11** | met |
| problem #5: reduced and tempo opt-in per file | still 22 direct calls, 7 seams, positional tempo | open (MO-3, MO-10) |
| ratchet `requestAnimationFrame(` | 24 → 19 | 18 more removable (MO-1) |

## Checked and NOT a finding

- **Ambient loops** (every `infinite` animation: 29 `animation:` declarations in app CSS, plus the `var(--fly-path)` loops `motionCss` finds through `looping`) are paused by `motionCss` at build time, in both the app and
  embed builds. Unified, generic, no work needed.
- **`frame-watch.ts:350`**: a raw rAF on purpose. It measures frame gaps and has a `host.raf` test seam. Keep it at
  baseline 1.
- **`Stage.lookSoon`** (`stage.ts:202-213`) uses rAF plus a 100 ms timeout fallback for hidden tabs. `nextFrame` has no
  such fallback, so it is not a duplicate.
- **`card-refused-odd/even` and `deck-editor-land-a/b`** being identical pairs is deliberate: it restarts a CSS animation.
  Only MO-8's replay helper would remove the need.
- **`placed-crack-draw` ≡ `board-entry-crack`** and **`board-number-fade` ≡ `pt-glint-fade`**: identical bodies that must
  keep their own prefixes while `trackCss` matches by name prefix (`stage.ts:122-126,173-180`).
- **Board layers' `schedule(fn, ms)` attribute flips** (`numbers` 15, `placed` 14, `mill` 7, `departures` 3, `dice` 2)
  run on the kit's `timerSet`, with durations single-sourced through `writeDurations`. This is the kit's intended "CSS
  beat" shape, so it counts as (a).
- **`MistakeBubble`'s `MISTAKE_SAY_MS`** is a hold before the exit animation, not a copy of a CSS duration.
- **`useIdleNudge`, `useIdleMark`, `seatsOpen`, `gate.ts`, `DeckPeek`, `WildcardCard`, `GameResultScreen`,
  `YearSlider`'s `SETTLE_MS`, `SeatBar.tsx:195-208`** use timers for UI state (idle, debounce, CPU slicing), not motion.
- **Unused kit exports.** `quicken`, `TEMPO_PROPERTY`, `PARTICLE_BUDGET`, `animationName`, `gateSelector`,
  `ambientPlayState`, `MOTION_ATTR`, `StageHold` and `Clip` have no importer outside the kit. They are used inside it or
  by tests, and they are the platform API; not dead.
- **`docs/requests/UI_COMPONENTS_TRIM_KIT/effects.css`** duplicates five cardtable effects (sheen, hex sweep, breathe,
  fade). It is an outbound request snapshot (`0792da1f2`), not app code.
- **The inspector and hover zoom** have no animation.
- **Earlier sweeps:** `refactor-2026-11-30/*.md` mention motion only in passing:
  - magic-ui.md: rAF loops are bounded;
  - PL-47: the `motion/index.ts` storage try/catch, now `remembered`/`remember` from `w139-c`; covered.
  - Wave drafts 139–141 have nothing on motion.
  - None of MO-1…12 is in them.
