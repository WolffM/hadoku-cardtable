# `decks/` — real decks from past Standard, Modern, Legacy and Vintage formats

Decklists as they were actually played, in Forge `.dck` form, each carrying the
format it is legal in, the date that format was current, and **the URL the list
was copied from**. A deck nobody can trace is a deck nobody can correct, so
`loadLibraryDeck` refuses one without a citation.

The code that reads these lives in `games/magic/packages/deck/src/library/`.

## What is here

Ninety power-summer eras across four formats, 1910 decks total, and two
tournament fields beside them. Standard:
1995-2025, each the Standard in force just **before that year's fall
rotation** (old block and new block legal together) — except Type 2 in 1995
and 1996, which had no fall rotation and changed its restricted list between
Worlds and the autumn set, and 2023, when WotC's three-year rotation dropped
no set, so those three take the format in force on August 1st. Modern
(2011-2025), Legacy (2005-2025) and Vintage (2002-2025, no 2009) do not
rotate, so each year's era is pinned to the SAME dates that year's Standard
era uses (wave 48, Settled) — the snapshot is the latest Archived/Modern,
Archived/Legacy or Archived/Vintage file on or before that date, and every
family's era of the same year sits side by side:

```
standard-1995/   Type 2 (CHR), 1995-07-01     (9 decks — thin season)
standard-1996/   Type 2 (ALL), 1996-07-10     (12 decks — thin season)
standard-1997/   Standard (WTH), 1997-07-01   (12 decks — thin season)
standard-1998/   Standard (EXO), 1998-07-01   (6 decks — thin season)
standard-1999/   Standard (UDS), 1999-07-01   (15 decks — thin season)
standard-2000/   Standard (PCY), 2000-07-01   (16 decks — thin season)
standard-2001/   Standard (APC), 2001-07-01   (20 decks — thin season)
standard-2002/   Standard (JUD), 2002-07-01   (21 decks — thin season)
standard-2003/   Standard (8ED), 2003-09-01   (8 decks — thin season)
standard-2004/   Standard (5DN), 2004-06-20   (24 decks)
standard-2005/   Standard (9ED), 2005-08-20   (7 decks — thin season)
standard-2006/   Standard (CSP), 2006-08-20   (24 decks)
standard-2007/   Standard (10E), 2007-07-20   (24 decks)
standard-2008/   Standard (EVE), 2008-07-25   (24 decks)
standard-2009/   Standard (M10), 2009-07-17   (11 decks — thin season)
standard-2010/   Standard (M11), 2010-07-16   (24 decks)
standard-2011/   Standard (M12), 2011-07-15   (24 decks)
standard-2012/   Standard (M13), 2012-07-13   (24 decks)
standard-2013/   Standard (M14), 2013-07-19   (24 decks)
standard-2014/   Standard (M15), 2014-07-18   (24 decks)
standard-2015/   Standard (ORI), 2015-07-17   (24 decks)
standard-2016/   Standard (EMN), 2016-07-22   (24 decks)
standard-2017/   Standard (HOU), 2017-07-14   (24 decks)
standard-2018/   Standard (M19), 2018-07-13   (24 decks)
standard-2019/   Standard (2019-08-30), 2019-08-30 (24 decks)
standard-2020/   Standard (2020-08-03), 2020-08-03 (24 decks)
standard-2021/   Standard (AFR), 2021-07-23   (24 decks)
standard-2022/   Standard (SNC), 2022-04-29   (24 decks)
standard-2023/   Standard (2023-05-29), 2023-05-29 (24 decks)
standard-2024/   Standard (OTJ), 2024-04-19   (24 decks)
standard-2025/   Standard (2025-06-30), 2025-06-30 (24 decks)
modern-2011/     Modern (M12), 2011-07-15     (24 decks)
modern-2012/     Modern (M13), 2012-07-13     (24 decks)
modern-2013/     Modern (M14), 2013-07-19     (24 decks)
modern-2014/     Modern (M15), 2014-07-18     (24 decks)
modern-2015/     Modern (ORI), 2015-07-17     (24 decks)
modern-2016/     Modern (EMN), 2016-07-22     (24 decks)
modern-2017/     Modern (HOU), 2017-07-14     (24 decks)
modern-2018/     Modern (M19), 2018-07-13     (24 decks)
modern-2019/     Modern (2019-08-30), 2019-08-30 (24 decks)
modern-2020/     Modern (2020-07-13), 2020-08-03 (24 decks)
modern-2021/     Modern (AFR), 2021-07-23     (24 decks)
modern-2022/     Modern (SNC), 2022-04-29     (24 decks)
modern-2023/     Modern (MAT), 2023-05-29     (24 decks)
modern-2024/     Modern (OTJ), 2024-04-19     (24 decks)
modern-2025/     Modern (FIN), 2025-06-30     (24 decks)
legacy-2005/     Legacy (9ED), 2005-08-20     (9 decks — thin season)
legacy-2006/     Legacy (CSP), 2006-08-20     (17 decks — thin season)
legacy-2007/     Legacy (10E), 2007-07-20     (24 decks)
legacy-2008/     Legacy (EVE), 2008-07-25     (24 decks)
legacy-2009/     Legacy (M10), 2009-07-17     (24 decks)
legacy-2010/     Legacy (M11), 2010-07-16     (24 decks)
legacy-2011/     Legacy (M12), 2011-07-15     (24 decks)
legacy-2012/     Legacy (M13), 2012-07-13     (24 decks)
legacy-2013/     Legacy (M14), 2013-07-19     (24 decks)
legacy-2014/     Legacy (M15), 2014-07-18     (24 decks)
legacy-2015/     Legacy (ORI), 2015-07-17     (24 decks)
legacy-2016/     Legacy (EMN), 2016-07-22     (24 decks)
legacy-2017/     Legacy (HOU), 2017-07-14     (24 decks)
legacy-2018/     Legacy (M19), 2018-07-13     (24 decks)
legacy-2019/     Legacy (C19), 2019-08-30     (24 decks)
legacy-2020/     Legacy (JMP), 2020-08-03     (24 decks)
legacy-2021/     Legacy (AFR), 2021-07-23     (24 decks)
legacy-2022/     Legacy (SNC), 2022-04-29     (24 decks)
legacy-2023/     Legacy (MAT), 2023-05-29     (24 decks)
legacy-2024/     Legacy (OTJ), 2024-04-19     (24 decks)
legacy-2025/     Legacy (FIN), 2025-06-30     (24 decks)
vintage-2002/    Type 1 (JUD), 2002-07-01     (7 decks — thin season)
vintage-2003/    Type 1 (8ED), 2003-09-01     (16 decks — thin season)
vintage-2004/    Type 1 (5DN), 2004-06-20     (5 decks — thin season)
vintage-2005/    Vintage (9ED), 2005-08-20    (13 decks — thin season)
vintage-2006/    Vintage (CSP), 2006-08-20    (5 decks — thin season)
vintage-2007/    Vintage (10E), 2007-07-20    (24 decks)
vintage-2008/    Vintage (EVE), 2008-07-25    (24 decks)
vintage-2010/    Vintage (M11), 2010-07-16    (5 decks — thin season)
vintage-2011/    Vintage (M12), 2011-07-15    (24 decks)
vintage-2012/    Vintage (M13), 2012-07-13    (24 decks)
vintage-2013/    Vintage (M14), 2013-07-19    (17 decks — thin season)
vintage-2014/    Vintage (M15), 2014-07-18    (24 decks)
vintage-2015/    Vintage (ORI), 2015-07-17    (24 decks)
vintage-2016/    Vintage (EMN), 2016-07-22    (24 decks)
vintage-2017/    Vintage (HOU), 2017-07-14    (24 decks)
vintage-2018/    Vintage (M19), 2018-07-13    (24 decks)
vintage-2019/    Vintage (2019-08-30), 2019-08-30 (23 decks — thin season)
vintage-2020/    Vintage (JMP), 2020-08-03    (24 decks)
vintage-2021/    Vintage (AFR), 2021-07-23    (24 decks)
vintage-2022/    Vintage (SNC), 2022-04-29    (24 decks)
vintage-2023/    Vintage (MAT), 2023-05-29    (24 decks)
vintage-2024/    Vintage (OTJ), 2024-04-19    (24 decks)
vintage-2025/    Vintage (FIN), 2025-06-30    (24 decks)
pools/           GENERATED card pools, so the tests need no corpus
```

The catalog (`games/magic/packages/deck/src/library/catalog.ts`) carries each era's
rationale; this file carries the tables. The *selection* — which decks these
are and why — lives one level up, in `docs/planning/deck-selection/`:
`eras.json`/`eras-modern.json`/`eras-legacy.json`/`eras-vintage.json` name the snapshots,
`selections/selection[-<family>]-<year>.json` has the chosen decks and the
ones rejected (illegal, or a near-duplicate), `review/<year>.md` (and
`review/<family>-<year>.md` for the others) is the human-readable report per
era, and `review/README.md` has the rules the whole selection ran on, across
all four formats. **Re-selecting is a data edit there and a
re-run of `select_decks.py`, not a hand edit here.**

### Wave 34: replaced the old library wholesale; wave 48: three formats

Before wave 34 the picker's "eras" were eight mid-season tournament
collections, 49 decks, mostly crammed into one 18-month window
(2011-02 to 2012-08) with several of them the same archetype four times over —
and the date `2011-07-01`, a TEST fixture for the ban path, leaked into the
picker as a ninth "era" alongside them. The operator asked for the opposite
shape: one era per year, twelve decks each (where the season has them),
searched for colour and style spread rather than copied wholesale from one
event's Top 8. Wave 48 (operator: *"can we go backwards another 5yrs for
standard decks? and then also backfill modern & legacy as well?"*) extended
Standard back to 2003 and added Modern and Legacy on the same selection
strategy. `docs/planning/deck-selection/review/README.md` has the selection's
own rules, for all three formats.

### 2026-10-10: 24 per era, and every one of the 338 kept

The operator: *"it looks like generally speaking we have 12 decks for each
year. can you try to get 24?"* — same selection rules, twice the slots, and the
decks already here locked in (`select_decks.py` rule 6). Doing it found the
pools had been smaller than the seasons, for reasons that were bugs, not
scarcity:

- **Set codes.** The legality check compared Forge's set codes with the
  corpus's Scryfall ones as-is, so every Conflux card (`CFX`/`CON`) read as
  illegal — Standard 2009 had kept 4 decks of 89, and Modern lost Path to
  Exile in every era — as did Nemesis (`NMS`/`NEM`, Daze) in Legacy.
- **Names.** mtgtop8 spells split cards `Wear / Tear` and serves Latin-1, so
  split cards and `Jötun Grunt` read as unknown.
- **Incomplete lists.** `2 [] Unknown Card` lines were skipped, so a 58-card
  list passed as complete; and one Legacy list carried Brainstorm on two lines,
  8 copies. Both are rejected at selection now (60+ main, 15 sideboard, four
  copies).
- **Timeshifted reprints.** `build-library.ts` placed Time Spiral timeshifted
  reprints from a hand list of twenty; fourteen more turned up, so it reads
  Forge's own edition files instead.

Seasons that still have fewer than 24 distinct legal decks on mtgtop8 — its
competitive events and, for these, its regular ones too — are reported, not
padded: Standard 2003 (8), 2005 (7) and 2009 (11, most of that season predates
M10 and plays 10E), Legacy 2005 (9) and 2006 (17).

### 2026-10-13: as far back as the data goes

The operator: *"let's go further back with the formats, try to back as far as
possible."* What decides how far:

- **Legality data reaches 1993.** Forge's archive has Type 2/Standard from
  `1995-01-10`, Type 1.5/Legacy from `1996-05-01`, Type 1/Vintage from
  `1993-08-05` and Extended from `1997-07-01`; the gate can judge any of them.
- **Decks are the limit.** mtgtop8 — the one source this library uses, so every
  list stays citable — has Standard events from 1994 (Worlds 1994, before any
  Type 2 snapshot exists, so not an era), Modern from its first summer (2011),
  **no Legacy before 2005** (no Type 1.5 event at all) and Vintage from 2002.
  So Standard now starts at 1995 and Modern at 2011; Legacy stays at 2005.
- **Every year 1995-2002 is thin.** mtgtop8 holds two to thirteen events a
  year then (Nationals, Worlds, a Pro Tour or two), and no regular events, so
  each era has every legal, distinct list it has and no padding.
- **Type 2's own rules.** 1995 and 1996 had a restricted list, and 1995 a
  one-of-each-legendary rule; the selection and the pool fixtures both carry
  them (`restricted` in the fixture), so the gate refuses a fifth Ivory Tower
  as Forge would.
- **Two transcription cases** the older exports bring: `[] Force of Will` (no
  set) and `[PR] Arcane Denial` (a code no Forge edition has), both in one
  1996 list. `build-library.ts` places either at the newest of the era's legal
  sets Forge prints the card in (Alliances, for both).

### 2026-10-16: forward to Pro Tour 2025

The operator: *"let's go up to protour 2025."* Standard, Modern and Legacy
each gain 2017-2025, nine eras apiece, every one of them 24 decks: 27 eras,
648 decks. Same tools, same rules, the decks already here untouched. What
reaching 2025 took:

- **The fall rotation is a snapshot that drops a set.** `eras.py` took the
  latest second-half-of-year Standard snapshot as the rotation. From 2018 on
  Forge also records bans and set additions in October to December, and those
  won, so every year from 2018 read as having no rotation. The real ones are
  2017-09-29, 2018-10-05, 2019-10-04, 2020-09-25, 2021-09-24, 2022-09-09,
  2024-08-02 and 2025-08-01. **2023 has none**: WotC moved Standard to a
  three-year rotation and Wilds of Eldraine (2023-09-08) dropped nothing, so
  2023 takes the format in force on August 1st (`2023-05-29`, the Fable /
  Bankbuster / Invoke Despair bans) and runs to 2023-09-08. **2024** is the
  first rotation in August: Outlaws of Thunder Junction's Standard,
  2024-04-19 to 2024-08-02, when Bloomburrow rotated Midnight Hunt through
  Streets of New Capenna out. **2025** is the format after the 2025-06-30 bans
  (Cori-Steel Cutter, Heartfire Hero and five more), to Edge of Eternities on
  2025-08-01 — so Pro Tour Final Fantasy's lists that play a card banned
  that day are refused, as the rule refuses any list judged by its era.
- **Modern and Legacy follow Standard's dates, as before** — which means
  Modern and Legacy 2023 are the March of the Machine: Aftermath snapshot,
  before The Lord of the Rings, and 2024 is Outlaws', before Modern Horizons
  3. Those seasons' summer lists that play either set are refused as not yet
  legal (Modern 2024 refused 177 lists that way and kept 40 candidates), not
  judged by a later format.
- **Loadable as well as legal.** The selection refuses a list with a card
  Forge has no script for. None was refused: Forge at the pin scripts every
  card these 648 decks play.
- **The crawl reads mtgtop8's newest 81 pages** (2,025 decks) and goes on
  past them only until the summer window is whole. Sixteen of the 27 seasons
  hold more decks than that, so their candidates begin some months into the
  season; Modern 2024 (10,368 decks, mostly MTGO) needed 117 pages to reach
  its window's opening on 2024-04-19.
- **PZ2**, MTGO's Treasure Chest, joins the all-digital sets Legacy's pools
  skip: 270 printings, every name printed on paper elsewhere.

### 2026-11-30: Vintage, the fourth family

The operator: *"let's properly support vintage. do it the same way we did the
other formats."* Same tools, same rules, same dates: `eras.py --format VI`
pins each year to Standard's own era, the snapshot the latest
`Archived/Vintage/` file on or before it (Forge has 308, from 1993-08-05, and
`vintage-history.generated.ts` transcribes them), and mtgtop8's `f=VI` is
the source. 23 eras, 451 decks. What was different:

- **The restricted list.** Every Vintage snapshot carries one, and both gates
  read it: the selection refuses a list with two of a restricted card
  (`analyze.legality`), and each era's pool fixture carries it as
  `restricted`, so the deck gate refuses a second Black Lotus the way it
  refuses a fifth copy of anything (`library.test.ts`). Lists from earlier in
  a season are judged by the summer's list, as every family's are, so a
  restriction mid-season refuses the lists before it: Gush in 2003, the
  Brainstorm / Ponder / Merchant Scroll / Flash / Gush restrictions of June
  2008 (104 lists), Gush and Gitaxian Probe in 2017 (35), and Mental Misstep,
  Karn, Mystic Forge and Golgari Grave-Troll in August 2019 (158 — most of
  that summer).
- **mtgtop8 has little Vintage before 2011.** Its competitive and regular
  events together hold 8 lists for 2002, 28 for 2003, 8 for 2004, 18 for
  2005, 8 for 2006, 8 for 2010 and **none at all** from Standard 2009's
  season (2008-10-03 to 2009-10-02), so there is no Vintage 2009. Every era
  2002-2014, and 2019, also took the regular events; each is reported, not
  padded.
- **Near-duplicates.** Vintage lists share a lot — the restricted Power and
  the same blue staples — so the 45%-and-same-colours rule folds many lists
  of one archetype together, which is what it is for: the seasons from 2015
  on dropped 25 to 84 lists each as near-duplicates and still kept 23 or 24
  distinct ones.
- **Style overrides** (`style-overrides-vintage.json`): the format's own
  archetype names — MUD, Shops, Oath, Paradoxical, Breach, Initiative,
  Hatebears, Fish, Stax, Landstill — say nothing the heuristic's keywords
  know.

### Colour and style, per era, and every deck

`docs/planning/deck-selection/review/README.md` has each era's colour and style
counts, and `review/<year>.md` (`review/modern-<year>.md`,
`review/legacy-<year>.md`, `review/vintage-<year>.md`) has every chosen deck with its finish, event,
colours, style and source. Both are generated by `tools/report.py` from the
selection. This file used to carry a hand-made copy of both — 31 tables and
338 rows — which doubling the library would have made 676 rows to keep in step
by hand, so the copy is gone and the generated docs are the one source.

### Regenerating what is derived from the library

After a selection or catalogue change, from the repo root (none needs the
corpus or the network):

```sh
node games/magic/packages/deck/src/library/build-deck-costs.ts    # deck-costs.generated.ts: every played card's cost
node games/magic/packages/deck/src/library/build-deck-styles.ts   # deck-styles.generated.ts: every deck's play style
```

`build-deck-styles.ts` joins each `.dck` (by its `Source URL`'s mtgtop8 deck
id) to the `style` its era's `selections/selection[-<family>]-<year>.json`
gave it, overrides already applied; the deck picker draws it as a tag. Both
maps are re-derived by their tests on every run, so forgetting either is red,
and a catalogued deck with no style in its selection fails the build.

### Three decks the selection chose could not be transcribed

Found doing it, not invented: three mtgtop8 exports in the `chosen` lists
contain a card Forge's own transcription cannot resolve to a real printing,
which `build-library.ts` throws on rather than guess at. Each was replaced by
the next alternate in its own era's selection file that did not duplicate an
archetype already chosen; the swap is recorded in the selection file itself
(`swapped_out_reason` on the rejected entry) and in `catalog.ts`'s doc comment
for that era.

| Era | Rejected | Why | Replaced with |
| --- | --- | --- | --- |
| 2011 | Ali Antrazi, UB Control (mtgtop8 213699) | `2 [] Unknown Card` in the maindeck | Xinlin Ye, Elves (mtgtop8 213651) |
| 2014 | Rob Catton, UWr Control (mtgtop8 238190) | `SB: 2 [] Unknown Card` in the sideboard | Rosmarudin Faizal, Orzhov Control (mtgtop8 246643) |
| 2014 | Albert Bayrante, Reanimator (mtgtop8 246524) | `2 [] Unknown Card` in the maindeck | Jordan Welzbacher, Jund Aggro (mtgtop8 233978) |

2014 loses its only combo-style deck this way: no alternate left in that era's
selection is combo-style, so swapping in a second one would have meant picking
a worse-scoring deck purely to keep the category, which the selection's own
rule does not ask for.

### Two transcription fixups found checking against Forge itself

`validate-library.ts` (the real corpus) reported 0 issues on every version of
this library. These two were found by a SEPARATE check that nothing else in
this repo runs by hand: every `(name, set)` pair the library plays, resolved
against **Forge's own card database** at the pinned jar
(`games/magic/server/src/http/library-resolve.jvm.test.ts`), which catches a set code
the corpus is indifferent to but Forge itself is not.

- **mtgtop8 spells Coldsnap `[CS]`**; the corpus and every other code in this
  library spell it `CSP`. Forge actually accepts both (`CS` is Coldsnap's
  `Code2` in Forge's own edition file) so this one is cosmetic, but normalising
  it keeps the whole transcription consistent with the corpus. Checked directly
  against the pinned jar before concluding that — see `build-library.ts`'s
  `SET_CODE_FIXUPS` doc comment.
- **Six Time Spiral "timeshifted" reprints** — Avalanche Riders, Disintegrate,
  Lord of Atlantis, Pendelhaven, Shadow Guildmage, Wall of Roots — mtgtop8
  exports all under the main set's code, `[TSP]`. Forge has NO Time Spiral
  printing of any of them; all six exist only on the timeshifted bonus sheet,
  which Forge (and Scryfall) catalogue as its own edition, `TSB`. This one is
  real: `CardDb.getCardFromSet` returns null for all six under `TSP`, checked
  directly. `build-library.ts`'s `CARD_SET_FIXUPS` has the per-card fix.

Both are in `$CARDTABLE_SCRYFALL_DIR/cards.jsonl` as `tsb`/`csp` printings
respectively, within the 2008 era's legal sets either way, so neither fixup
changes which cards are LEGAL — only which printing Forge resolves them to.
