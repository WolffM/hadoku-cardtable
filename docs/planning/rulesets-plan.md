# Rulesets: custom deck, game and draft rules, on the cube and in the room

> **Renumbered 2026-11-30:** the waves below were consolidated from twelve to six. Old → new: w137 + w138 → **w130**
> · w131 + w132 → **w131** · w130 + w134 → **w132** · w133 + w135 → **w133** · w136 → **w134** · w139 + w140 + w141 →
> **w135**. The board (`workstreams.md`) has the current table; the numbers in this file are the old ones.

The operator, 2026-11-30: *"ideally we can support all kinds of custom deck building rules, hopefully
you're able to pull the point system from something … certain cubes will want these special drafting
rules on by default, but it should be possible to configure in the room settings as well … ideally it's
editable when the cube is imported and then when its selected the rules are changable in a room as well."*

The two cases that started it: **Canadian Highlander** (Draft Major #1 feedback, item #44) and the
**Bolt Cube** on CubeCobra (`cb03fa6c-60ba-4cd4-b0c9-f8d5ebe8fda5`): starting life 3, minimum deck 25,
3 packs of 11 for 4–8 players, and for 2 players 8 packs of 8 drafted with a burn rule.

## What already exists (checked 2026-11-30 against origin/main e6ec059e9 and Forge pin 7294a52c)

| rule | where it already is | what is missing |
| --- | --- | --- |
| Canadian Highlander | Forge ships it: `forge-gui/res/formats/Casual/Canadian Highlander.txt`: `Singleton:true`, `MinDeckSize:100`, `MaxPoints:10`, and a current `Points:` list (Black Lotus=7, Sol Ring=3, Psychic Frog=1 …) | `games/magic/packages/deck/src/format.ts`'s `FormatPool` has size, copies, banned and restricted, but no points. Read `Points:`/`MaxPoints:` the way it already reads `Banned:`/`Restricted:` |
| a cube's draft formats | CubeCobra's `GET /cube/api/cubeJSON/<id>` (which `games/magic/server/src/pools/cubecobra.ts` already fetches) carries `formats[]`: per format a `title`, `defaultSeats`, `markdown`, and `packs[]`, each pack its `slots[]` (a `filter` each) and `steps[]` | the import ignores `formats`. Bolt Cube's: 4–8 players → packs of 10/11/11, `steps: null` (draft as normal); 2 players → 8 packs of 8, steps `pick 1, trash 1, pass, pick 2, trash 2, pass, pick 1, trashrandom 1` |
| a cube's own rules (life, deck size) | CubeCobra's `primerTabs[].content`: markdown only ("Player's starting life total is 3", "The minimum deck size is 25") | nothing structured. The import shows the primer and suggests values from it; a person confirms them |
| starting life | Forge: `RegisteredPlayer.setStartingLife` | our bridge, `games/magic/server/src/play/bridge/PlayBridge.java` (this repo, not the fork), never sets it. No pin bump needed |
| minimum deck size | `format.ts`'s `minMainDeckSize` | wired to nothing but Forge's format rows |
| the draft itself | ours: `games/magic/server/src/room/draftRooms.ts` | `DraftPlanSchema.rounds` is a 3-tuple (`packages/shared/src/pool.ts`), `packSize` is one number for every round (`draftRooms.ts:282`, "always 3 (Settled)"), and a pass is exactly one pick. No burn, no multi-pick, no per-pack size |

Not a rule: Bolt Cube's "Creature Stats" section is the cube designer's curation guide (which cards may be
in the cube). Nothing enforces it.

## The model: one ruleset, three parts

```
Ruleset
  deck:   minMain, maxMain | null, maxSideboard | null, maxCopies (1 = singleton),
          banned[], restricted[], points { card → n }, maxPoints | null
  game:   startingLife            (later: starting hand size, mulligan rule)
  draft:  formats[]  — each { title, seats: [min, max], packs: [{ size, steps | null }] }
          steps: pick n | burn n | burn-random n | pass      (null = pick 1, pass, until empty)
```

It lives in two places:

1. **On the cube** (the pool record, beside `cubeCobraId`). Filled at import: CubeCobra's `formats` map
   straight to `draft.formats` (`trash` → burn, `trashrandom` → burn-random); the primer's text is shown
   beside the deck and game fields, pre-filled from simple patterns ("starting life total is N",
   "minimum deck size is N") as suggestions the importer confirms. Editable later from the cube's page in
   the Library. A re-sync from CubeCobra refreshes `draft.formats` and never overwrites hand edits to the
   deck or game parts.
2. **In the room.** Choosing a cube copies its ruleset into the room's settings as the defaults
   (`packages/shared/src/room-requests.ts`'s settings table). The leader can change any field; the fields
   lock with the event (`lock: 'event'`), like `tournamentDecks`. The draft format follows the number
   seated at the deal (2 seated → Bolt Cube's 2-player format), with an override.

A constructed format is a ruleset with no draft part: Canadian Highlander is picked like Modern and its
deck rules come from Forge's format file, refreshed with each Forge pin.

## Who enforces what

- **Deck rules:** the deck checker (`format.ts` → the deck editor's issues and `games/magic/server/src/http/gate.ts`
  at match start). One checker, both places, as today. Points: the editor shows the deck's total against
  the cap; over the cap is an issue like any other.
- **Game rules:** the match spec carries `startingLife` per seat; `PlayBridge.java` sets it on each
  `RegisteredPlayer`. The replay header carries the spec, so replays and rebuilds start at the same life.
- **Draft rules:** `draftRooms.ts` deals each round from the format's pack list and walks its steps. A burn
  step is a pick that goes to nobody's pool; burn-random is the server's. Bots burn their lowest-rated
  card. The draft screen says what the current step wants ("Pick 2", "Burn 1") and the pick confirm
  (double-click, Major #1 ruling) applies to burns as well.

## Waves

| wave | what | lanes (by file ownership) |
| --- | --- | --- |
| **Rulesets I** | the ruleset schema and its room settings; deck rules with points; starting life; the cube import and edit UI with primer suggestions; Canadian Highlander as a format | shared schema + room settings · deck checker + points + Forge `Points:` reader + Canadian Highlander · bridge + match spec starting life · cube import/edit UI (CubeCobra `formats` stored, not yet drafted) |
| **Rulesets II** | the draft engine: N packs, per-pack sizes, pick/burn/pass steps, bot burns, the draft screen's step prompt; Bolt Cube's 2-player draft end to end | draft engine (`draftRooms.ts`, `DraftPlanSchema`) · bots (draftbot service) · draft screen · two-browser e2e of a 2-player burn draft |

Rulesets II follows the draft/deckbuilding wave (Major #1 items #38–#43), because both edit the draft
screen. Rulesets I needs nothing from either.

Proof, beyond each lane's tests: a real-Forge game at starting life 3; a Canadian Highlander deck refused
at 11 points and accepted at 10; a two-browser 2-player Bolt Cube draft that ends with 8 × 4 = 32 picks
each and a 25-card deck accepted.

## Decisions

Settled (operator, 2026-11-30):
- A cube carries its rules; they are editable when the cube is imported and in the room once chosen.
- Cubes can turn special draft rules on by default.

Recommended, open until the operator answers (each lane builds the recommendation unless told otherwise):
1. **Who edits a cube's ruleset:** whoever imported it, and admins. Anyone can change the rules for their
   own room.
2. **Canadian Highlander's points list:** Forge's, refreshed with each pin; a room may override it.
3. **Seeded slots** (Bolt Cube seeds a Cogwork Librarian into each first pack; CubeCobra models seeds as
   slot `filter`s, empty in this cube): not in Rulesets II. Packs are plain counts until a cube needs it.

## Canadian Highlander in the deck builder (R-CHLB, operator 2026-12-10)

Measured against origin/main 0b436e0e0. Rulesets I made Canadian Highlander a room preset; nothing lets a player
*build* a CHL deck with the rules in view. The builder (`#/decks/new`, `BuiltDeckScreen` in
`games/magic/ui/src/screens/DeckScreen.tsx`) offers "Any card" and the eras only (`FormatSelect`, :550), passes no
`rules` to `DeckEditor` (:511), holds the main deck to `CONSTRUCTED_LIMITS` (60, four copies: `minMain` :525,
`addCopy` in `deck/build.ts`:75), and `builtSeat` (`build.ts`:53) asks the server's `standard` arm, which knows no CHL.
The points badge exists (`DeckPoints`, `components/DeckView.tsx`:140) but only a room's ruleset ever feeds it.

What it does (the look: artifact AsEipyyY7bLBjEEiPDcKUf, "Canadian Highlander deck builder"):

- **A format.** `FormatSelect` gains Canadian Highlander after "Any card", stored as the built deck's `format`
  (`chl`; `PUT /api/me/built` already takes any 1–64 char string, `me.ts`:64). Its search is "Any card"'s (no set
  filter). Its rules are `CANADIAN_HIGHLANDER.deck` (`@hadoku/carddata/casual-formats`), handed to `DeckEditor` as
  `rules`, so the points meter, the `deck-rules` line and `minMain` 100 come from what the editor already does.
- **Points on the search tiles.** A result whose name is on the points list carries a coin with its points
  (beside the `×n` badge, `DeckEditor.tsx`:652); the coin is danger-coloured when adding it would pass the cap.
  A banned card's tile is marked and does not add. No explanatory text (no-explanatory-ui-text).
- **The meter.** `DeckPoints` in the deck bar grows ten cells, one per point, a run per card; past 10 the cells and
  the total are `--danger-ink`. The over-cap message is the checker's own ("11 points, the limit is 10").
- **One of each.** `addCopy`'s limit is the rules' `maxCopies` (1), so a second press does nothing; basics stay a
  counter. The count shows against 100.
- **The seat.** `builtSeat` for `chl` judges locally with `deckRuleIssues` (Free pick's arm, as "Any card" does)
  until a room plays it; a CHL deck seated in a room with the CHL preset is judged by the room's gate as today.

Proof (report-becomes-failing-spec-first): a `newDeck.test.ts` case red on main first: pick Canadian Highlander;
Sol Ring's tile shows 3; Sol Ring + Mana Crypt + Mystical Tutor reads 10/10 and legal; Tinker makes it
"13 points, the limit is 10"; a second Sol Ring press leaves one; the count reads against 100. Then
`e2e/w125-new-deck.spec.ts` (the only spec on `built-format`/`search-result`) green on a claw, ×1.

Made dead: nothing is replaced; `rulePoints`' room-only path stays (drafted builds use it). If the coin is drawn by
a new tile component, `DeckView.tsx`'s `DeckPoints` moves beside it rather than being copied.

**Shared components only (operator, 2026-12-10).** This is the existing builder with a format's rules handed in,
not a new screen: no new tile, meter, filter row, deck bar or basics counter. The coin is drawn inside
`DeckEditor`'s own `search-result` tile beside its `×n` badge; the meter is `DeckPoints` (`DeckView.tsx`:140), grown
in place, so the drafted-build and room paths get the same cells; the "pointed only" toggle is one more field of
`DeckEditor`'s `PoolFilter` (:221) and one more chip in its existing filter row. Anything the two builders need
alike lives once, in `DeckEditor`/`DeckView`; a CHL-only branch is a `rules` check, never a forked component.
The diff is reviewed for this: jscpd before/after shows no new clone.

Mockup rulings (operator, 2026-12-10, on the artifact): **no points panel** beside the deck (the meter in the deck
bar and the coins on the piles say it all; the land counters stay where the builder has them), and the "pointed
only" chip is the **P coin alone, no count**.

Not in it: a CHL tab or CHL library decks in the constructed screen (w133's deferral stands); per-room point
overrides in the builder; a points panel listing the deck's pointed cards.

