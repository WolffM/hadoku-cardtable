# Deck building: formats, Commander, auto-build from a seed, and art

The operator's asks of 2026-12-14, in one place, with what was decided and what is still open. The
deck builder is ONE pathway for every deck (operator, 2026-12-14: "make sure that we aren't building
duplicate pathways for constructing decks between draft, draft construction and this view"): a
drafted pool, a built deck and the sideboard step are all `deck/DeckEditor.tsx`, and every new piece
below lands there or in `@hadoku/deck`, never in a second screen. (The end-of-draft `DeckView`, a
second builder nothing reached, was deleted on 2026-12-14 for exactly this reason.)

## 1. The format picker

**Done** (on main 2026-12-15, `79455e720`; the three command zone tabs with §2).

**Ruled.** The builder's format `<select>` goes ("the dropdown is kind of unacceptable"). In its
place the room's own picker, the same components (`screens/constructed-mode/FormatTabs.tsx`,
`components/YearSlider.tsx`), never a copy:

1. **The format**, as tabs: Standard, Modern, Legacy, Vintage, Canadian Highlander, Commander, Duel
   Commander, Oathbreaker, Free play.
2. **Then the year**, for the four families with eras (the slider the room uses). The year is what
   narrows the card list and auto-build's candidates.

The format says how big the deck is: the meter reads `n/60`, `n/100` (Canadian Highlander,
Commander, Duel Commander) or `n/60` with its command zone (Oathbreaker), from `@hadoku/deck`'s
format, not from the screen.

## 2. Commander, Duel Commander and Oathbreaker

**Done, but one part.** The deck's `command` section and its rules (`@hadoku/deck`'s `command.ts`:
colour identity by CR 903.4, who may lead, partners, the signature spell); Duel Commander's list
(`carddata/src/formats/duel-commander.json`, from duelcommander.org's of 2026-11-30, over
Vintage's); the gate; the room presets; the builder's command zone pile and identity-narrowed list;
the bridge's `applyVariant`; and the board's tax and commander damage. `commander.jvm.test.ts` proves
in real Forge: each variant's deal and life, a commander cast from its command zone, its cast
counted and its combat damage counted on the wire. **Not proved in real Forge:** the "return it to
the command zone?" choice when a commander dies. It is Forge's generic confirm, which the board
already answers, but no jar test has killed a commander yet.

**Ruled:** 1v1 first (every cardtable match is two seats; multiplayer is its own later workstream);
both Standard Commander and Duel Commander; Oathbreaker in the same pass.

| Format | Deck | Command zone | Life | Banned list |
| --- | --- | --- | --- | --- |
| Commander | 100, singleton | one commander (or a legal pair) | 40, 21 commander damage | Forge's `res/formats/Casual/Commander.txt` |
| Duel Commander | 100, singleton | one commander (or a legal pair) | 20 | Duel Commander's own 1v1 list: a new data file, none in Forge |
| Oathbreaker | 60, singleton | an Oathbreaker (a planeswalker) and its signature instant or sorcery | 20 | Forge's `res/formats/Casual/Oathbreaker.txt` |

Forge plays all three natively (`GameType.Commander`, `GameType.Oathbreaker`; `DeckFormat` holds
their deck rules, `RegisteredPlayer.forVariants` deals the commanders out of the deck's `[Commander]`
section). What is ours to build:

- **The deck model** (`@hadoku/deck`): a command section, read and written as the `.dck`
  `[Commander]` section (`dck-write.ts` already names it); a pasted list's `Commander` heading goes
  there, where `carddata/card-list.ts` today folds it into the main deck.
- **The rules** (`@hadoku/deck`'s format, as Canadian Highlander's): size, singleton, colour identity
  (every card within the commander's), what may be a commander or an Oathbreaker, the signature
  spell within the Oathbreaker's identity, each format's banned list.
- **The builder**: the command zone as a slot beside the deck's piles (drag a card there, or its own
  press), the card list narrowed to the commander's colour identity once one is in.
- **Rooms and the bridge**: a table's format picks the game type, and the bridge starts Forge's lobby
  in that variant (today every match is `GameType.Constructed`, `PlayBridge.java`/`BridgeGui.java`),
  with the format's starting life.
- **The board**: the command zone is already drawn (`play/Board.tsx`). What a commander game adds:
  its tax, commander damage per player, and the "return it to the command zone?" choice. Each one is
  proved in real Forge with a jar test (`*.jvm.test.ts`), not only in unit tests.

## 3. Auto-build from a seed

**Ruled** (operator: "utilize the partially constructed deck as a seed for what cards are good with
those cards and then use that to make a deck"; "it's okay if it's not perfect, but it does need to
happen instantly when clicked").

- **What is good with what**: which cards win together, counted offline, per format and year. The
  four constructed families from the repo's own 1,974 cited tournament decks (`decks/<family>-<year>/`,
  about 24 a year), each year pooled with its neighbours and kept to cards legal in the year chosen.
  Canadian Highlander from the Canadian Highlander Discord's winners archive (Moxfield's
  CanlanderWinnersArchive): its export is asked of its maintainer, not scraped. A results site
  (MTG Top 8) only if the repo's decks prove too thin, and only once its terms are read.
- **On the click**: each candidate legal in the format and year scores by how often it wins beside
  the cards already in the deck; the existing builder (`@hadoku/draft`'s `buildLimitedDeck`: curve,
  creature share, lands), generalised to the format's size, copies, points cap and commander
  identity, fills the rest. A few hundred candidates, not the 30,000-card catalog: milliseconds.
  The counts load with the builder (as the cube ranking does), so a click never waits on a fetch.
- **Quality** where nothing seeds: how often a card is played in its format, not its rarity. An
  empty deck gets the format's most played cards.
- Drafted pools keep today's Auto build, and gain the seed: the cards already in stay in.

## 4. Which art a card is drawn with

**Done.** The operator's order of 2026-12-14 (replacing wave
125's of 2026-11-23), with the rulings of 2026-12-15:

1. **A draft's or cube's own printing**: a drafted or cube deck is never art-altered, during its
   tournament or after ("even after a tournament ends the deck is not editable"). **Copy**, beside
   its name in the Library, makes a built deck of it, which is the player's own to change.
2. **The deck's own choice**: the printing its line names, chosen in the builder's art picker or
   named by the list it was pasted from ("yes, if the pasted list contains specific versions").
3. **The player's library pick** for the card (Library → Cards, `/api/me/art`'s `picks`).
4. **"Always use oldest art"**, when on. A token too, by the day its set was released.
5. **The default**: the printing the catalog keeps for the name.

One of the app's own decks (the Gauntlet's, a precon, the AI's) names a set on every line and chose
none of them, so the player's rules draw its cards ("yes, art choices apply, but deck specific art
choices trump that"). A token has no deck line: the library pick, then "oldest".

How it is held:

- **A deck says when its printings are chosen**: `printings=chosen` in its `[metadata]`
  (`@hadoku/carddata/dck`'s `PRINTINGS_KEY`), which the builder writes. In such a deck a line names
  a printing only where one was chosen, and a card added from the list is written by name alone.
  A deck without it (a library list, a drafted pool, a deck saved before the key) is read as it
  always was. A built deck saved before the key opens as one with it: a line naming the printing
  the list showed goes by name alone (`build.ts`'s `withChosenPrintings`).
- **One reading of the rules**: `play/art-pins.ts`'s `ruledPrinting` (pick, then oldest), asked by a
  match's start and by the menus' lookup (`GET /api/cards/art?mine=<name>`), so the builder draws a
  deck's card as the match will.
- **The builder's art picker** (`deck/DeckArtPicker.tsx`): a card's printings on the Library's own
  strip (`components/PrintingStrip.tsx`); "This deck" writes the deck's line, "All my decks" the
  library pick.

The menus read the same order (2026-12-17). A line of a deck its viewer plays is asked as theirs
(`screens/libraryPeek.ts`'s `NamedCard.mine`, the route's `mine=<Name|SET>`: their rules, else the
line's printing): a library or Gauntlet deck's every line, a built deck's lines that chose no
printing. A seat's own list (`deckListOf`) says which lines are, from the match's own pins or the
room's drafted check, and a table card's art is the printing its seat's match pinned
(`TableSeatDeck.artId`).

Still owed: a library deck another player sits with is drawn in the menus by its viewer's rules,
and in the match by its player's. The Library's preview (`LibraryCards.tsx`'s `drawnPrinting`)
reads the rules from the strip it draws, a second reading of the same order. A basic has no
per-deck art.
