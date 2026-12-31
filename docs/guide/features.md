# Card Table: features

What each part of Card Table does and how to use it. How it is built is in
[contributing.md](contributing.md).

Card Table is free for every signed-in member at
[hadoku.me/cardtable/](https://hadoku.me/cardtable/) — no public or
anonymous access, and no money anywhere in it
([`NOTICE.md`](../../NOTICE.md), [`docs/LICENSING.md`](../LICENSING.md)).

## Cube drafting

**What it does.** A pod of up to eight seats drafts packs from a chosen cube
list, passing and picking in turn; any seat nobody has joined is filled by a
bot. A room grows past eight, up to 64 players, and then drafts as several
pods, split as evenly as they go (14 players draft as two pods of seven), with
the bots spread across them.
A bot's pick normally asks a private companion repo's hosted neural
draft-rating service for the best card left in its pack; if that service is
unreachable, times out, or has no rating for the pack, the bot falls back to
a built-in heuristic instead.

**How to use it.** From the lobby, join an open pod or wait for the host to
start one. Packs open to every seat at once, and a pick timer keeps the
draft moving. Take a card by clicking it, by pressing Enter, or by dragging
it onto your picks (onto their sideboard pile to file it there at once);
drag the fan sideways or use the arrow keys to move along the pack. The (i)
button in the room's bar, by Close, lists every control, beside the switch
between the fan and the grid.

Cards that change the draft itself work as printed. What such a card does
in public is listed under the pod for everyone, and a card drafted face up
shows beside its drafter's name.

Used with a pick, by pressing the face-up card's name and then the pick.
Cogwork Librarian takes two cards and goes into that pack for the next seat.
Leovold's Operative takes a second card, then its drafter's next pack passes
on untouched. Agent of Acquisitions takes the whole pack, and for the rest of
the round every pack that reaches its drafter passes on untouched (they are
shown each one). Cogwork Grinder removes the picked card from the draft
without the table learning which, on every pick it is pressed; Animus of
Predation does the same with the card shown to everyone. Noble Banneret and
Paliano Vanguard reveal a creature as it is drafted and note its name or its
creature types; Smuggler Captain notes any card's name. Pressed with a card
that is no creature, the Banneret and the Vanguard refuse the pick.

Asking a seat. Lore Seeker is revealed and asks its drafter whether to add a
booster pack: on Yes a pack the draft never opened is their next pick, then
passes on. Paliano, the High City and Regicide are revealed, then the player
to the drafter's right, the drafter and the player to its left each choose a
colour on their own screen, and the table is told the three. Deal Broker is
drafted face up and runs after the last pick: its holder may reveal a card of
its pool, each other player may offer one of theirs (only the holder sees an
offer), and the holder may accept one, which swaps the two cards before deck
building opens.

Changing where packs go and what a seat sees. Canal Dredger is drafted face
up, and from then on the last card of every pack goes to its drafter; when
several seats drafted one, a seat that did keeps its own and any other seat
is asked which of them gets it. Archdemon of Paliano is drafted face up and
hides its drafter's packs: each is a count and one button that drafts a card
at random, and after three such cards it turns face down.

Showing one seat something hidden, sent to that seat alone and listed under
the pod on their screen only. Cogwork Spy shows its drafter the next card
drafted from the pack it came from. Spire Phantasm asks its drafter to guess,
among the cards left in that pack, the next one drafted from it; that card is
then revealed to the table, and a right guess is noted for the match.
Illusionary Informant and Whispergear Sneak lie face up until their drafter
presses their name, at any time: the Informant shows the next card a chosen
seat drafts, the Sneak a whole pack nobody is looking at (unopened, or
waiting behind the one a seat is picking from).

Revealing and noting. Custodi Peacekeeper, Garbage Fire, Lurking Automaton
and Pyretic Hunter are revealed and note how many cards their drafter has
drafted that round. Cogwork Tracker notes who passed it. Aether Searcher is
revealed, and the next card its drafter drafts is revealed and noted too.

What a card notes during the draft goes with the drafted deck into its
matches, where the same card reads it: the Automaton enters with that many
counters, Paliano makes only the three chosen colours, the Banneret pumps the
creature it named. A bot's deck carries its notes as well.

In the drafted deck's builder, the land counters' **Auto** sets the basics for
the spells already in the deck. **Auto build**, under it, builds the whole
deck from the pool. It plays the one or two colours whose cards play best, and
splashes a third for one or two strong cards when a drafted land makes it. Its
curve leans on two- and three-drops, and about two thirds of its spells are
creatures. It plays 16 to 18 lands by the curve: the drafted lands in its
colours first, then basics split by the mana symbols its spells ask for. Card
strength is Forge's cube pick order, or a card's rarity where the order does
not rank it. Every card can still be moved after, and a bot's deck is built
the same way.

**What it does not do.** Cogwork Tracker's note changes nothing in a match:
Forge never reads it back, and with two players the card attacks the only
opponent there is. Bots never use a face-up card they draft, answer No to what a card
asks them (asked for a colour, the first offered; asked where a last card
goes, the nearest Dredger seat) and make no offer to a Deal Broker. Lore
Seeker adds a pack only from cards the cube has left over after the deal, so
a cube the pod uses up, and a set drafted as real boosters, has none to add.
A cube's packs are plain counts of its cards: no seeded slots, no weighting,
and no card Forge cannot play, which a draft leaves out.

## Hosting a draft

**What it does.** Any member can open a pod: pick a cube and a pick timer,
then wait for its seats to fill, or let bots take the rest. Past eight players
the room drafts as several pods.

**How to use it.** Click **Create room** in the lobby and set **Game type**
to **Draft**, then open the room. Its leader picks a cube from the **Cube**
tab, then turns the pick timer on and sets its speed (½×, 1×, 2× or 4×) in
the room's match rules before the pod deals.

**Bringing your own cube.** The Cube tab's **Import** box takes a Cube Cobra
link (any of a cube's pages, or its id) or a pasted card list with a name:
one card a line, with or without a count or a set, or a Cube Cobra export
(plain text, CSV, MTGO or Forge). The import becomes the room's cube at
once. Cards Forge cannot play are named, and **Draft without them** deals
the rest. Every import is kept in the **Library**'s **Cubes** tab for the next
draft, under its importer's name, where a Cube Cobra cube can be refreshed and
the importer can delete theirs.

**A cube's page.** A cube's name or art in the Library's **Cubes** tab opens its
page, and its **List** shows every card as Cube Cobra lays a list out: a column
per colour in that colour, each split by type and gold split by colour pair
(Azorius, Dimir, …), or every card's picture. Pointing at any card's name, on
the list or anywhere in the analysis, shows its card. A Cube Cobra cube's list is read
from Cube Cobra, which stays where its edits are made.

**Trimming a cube.** A Cube Cobra cube's page is also its analysis, and
`#/analysis/<id>` opens one for any cube on Cube Cobra. It lays out what Cube
Cobra knows to choose cuts by: averages, a colour by type and a colour by mana
value table, asfans, keywords and tags, combos and archetypes, every count
opening its cards, and every combo and archetype drawn as its cards' pictures. Its **Cuts**
tab ranks every card by a keep score: where it stands in the cube on Cube
Cobra's recommended cuts, its Elo, its Elo and pick and play rates in this
cube's own drafts and how many cubes hold it, moved by what stands out about it.
A card is marked down when this cube's drafters pass it for its Elo, take it and
leave it in the sideboard, or it is the weakest of a slot (its colours, creature
or not, mana value) or behind in an overfull one, its colour's weak link, a card
few cubes play, or among Cube Cobra's first cuts; it is marked up for being
taken over its Elo, a combo piece, the only card in its slot, or fixing. Each
row shows its reasons. A target size marks the cuts that reach it
with every colour keeping its share. Cards can be marked, and the plan or the
marks copied as a list; the edits themselves are made on Cube Cobra.

**A cube's own rules.** A Cube Cobra cube brings its draft formats, and its
primer's starting life and minimum deck size are filled in for its importer to
confirm or change before saving; the room takes them as saved, or as imported
when that step is closed. A cube with rules of its own wears an (i) on its card
in the Cube tab, which lists them: its life, deck size, commander and drafts.
A cube you imported has an edit button on its card there too, which opens its
rules over the room, as the Library does; saving updates the cube, and a room
drafting it takes the new rules at once.
Picking a cube copies its rules into the room,
where the leader can change them under **Room settings** until the draft starts;
then they are locked. A draft deals the first format whose seat range holds the
pod's seats (two players and six closed seats are two), or the one the leader
chose, else three packs of fifteen. A format sets how many packs and how big,
and what each pass does: keep cards, burn cards (out of the draft, to nobody's
pool), or have the server burn one at random. Bolt Cube's two-player draft is
eight packs of eight, each drafter keeping 32. A burn step marks the pack with
flames, a burned card goes to its drafter's burn pile, and every seat shows how
many it has burned. The deck builder, the sideboard step between games and the
match all hold to the room's deck rules, and the match starts at its starting
life.

**What it does not do.** Opening a pod, like creating any room, event or
match, is rate-limited per caller — a member cannot spin up pods without
limit.

**On the front page.** A room's card counts its players, never its watchers: a draft's taken seats in its lobby (bots included) and its drafters after, a duel its table's two seats.

## Playing a match

**What it does.** A drafted or constructed deck plays a real game of Magic,
against another member or against Forge's own AI, with Forge running the
actual rules headless on the server.

**How to use it.** A match starts from a pod once drafting finishes, or
straight from the deck library, or by clicking **Create room**, setting
**Game type** to **Constructed**, and opening the room.

**Commander.** A room's rules (**Room settings**) have presets for Canadian
Highlander, Commander, Duel Commander and Oathbreaker, and a **Command zone**
choice of their own. Each is a 1v1 game. Commander deals each deck's commander,
or its pair of partners, into its command zone at 40 life. Duel Commander is the
same game at 20, with its own banned list and its list of cards a deck may play
but not lead. Oathbreaker deals an Oathbreaker and its signature spell, at 20.
A commander is cast from its command zone as a card is from a hand, each cast
costing {2} more than the last. A seat shows that tax beside its counters, and
the commander damage it has taken from each commander: 21 from one loses. On a
phone held upright the command zone is a button on each player's chip in the top
band, after the library; it opens the zone, and a commander is cast from there.

**Playing Commander in a room.** Build the deck first, on the **Decks** page
under a command zone format, with the commander dragged into its command zone.
A Classic or Free play room whose rules set a **Command zone** then offers each
player their own decks that have one, under **My decks**, and no era: such a
deck may play any card the format allows. The preset the rules hold is drawn
pressed, and a card for the **Shared commander** or a banned list is found by
typing part of its name and picking it. A room that deals its decks (All
Random, a Gauntlet) has no command zone to offer. Against the AI, the AI draws
one of your own Commander decks that is legal under the room's rules — never
the one you are playing, when you have another. With none, it plays a library
deck, since a command zone lets in decks with no commander. A ruleset saved
before that was the default may still seat only Commander decks, and then the
start says so. To choose its deck instead, pick one of
your Commander decks on the AI's seat; Random is the default. A pick stays on
the seat by its name, even once the deck is deleted or the room's rules drop
the command zone, so it can always be set back to Random.

**A companion.** A deck with a companion in reach (Lurrus, Yorion and the rest)
shows the command zone in the deck builder under any format; drag the companion
there and it is the deck's companion, kept in its sideboard. The choice is
made there, never at the table: each game starts with the companion the deck
names waiting in the command zone, and a deck that names none has none, even
with a companion in its sideboard. A card that breaks its condition is outlined and named,
and the deck cannot be played until it is out. A commander is part of the deck
the condition reads, so a commander with mana value 3 or more rules out Lurrus.

**A Commander draft.** A draft room whose rules set a **Command zone** builds
its decks with one too: in the builder a drafted card dragged onto the command
zone leads the deck, and pressed there it goes back to the pool. A commander is
a drafted card like any other, so only one you drafted can lead, and the deck is
held to its colours. The build keeps its commander when it opens again.

**A Commander deck against any deck.** A command zone always lets a deck
without one sit as well, with nothing to turn on: a drafter who took no
commander still plays, and the room's library decks
(and in Free play your own) are offered beside the Commander decks, and such a
deck is checked by the room's era or Free play, not by the command zone format.
The game is one Commander game whoever brings what: the Commander deck's
commander starts in its command zone, the other deck's zone stays empty, and
both start at the room's life (Commander's 40 unless the rules say otherwise).

**A shared commander.** A cube's or a room's rules can name one card as the
**Shared commander**, under no command zone or a Commander one (Oathbreaker has
none); switching between the two keeps the card. With no command zone every
seat starts with its own copy in its command zone,
beside the deck it built and whatever the card is (an artifact, say). It follows
Commander's rules for a commander and nothing else of the format: it costs {2}
more for each time it was cast from the command zone, and when it would go to a
graveyard, exile, a hand or a library its owner may put it back there instead.
Decks keep their own size and colours, and the game its own life (20 unless the
rules say otherwise).

**A shared commander under Commander.** With the **Command zone** set to
Commander, the **Shared commander** is every deck's commander, given by the
table, so nobody drafts it or builds it in, and the rest of Commander's deck
rules hold: the
deck is checked with that card as its whole command zone, counted in its size
and every card inside its colours. A drafted deck plays it too, and so does any
of your own decks, whatever its own command zone held. The builder draws it in
the command zone, where it cannot be moved, and keeps the card list to its
colours. Every deck has it, so no deck sits without a commander.

**In a tournament.** Each game of a round carries both its players onto the board when it starts, wherever they are in the room, once; a player who leaves it is never pulled back, and has **Return to game** on their table. Between the games of a series, **Ready** on the sideboard step is the way into the next one: it opens at once for the player whose Ready completes the pair, and the one who readied first waits in the room and is carried in. A tournament room's bracket, standings and podium show what people played: a game between two bots, and a bot no person met, are not drawn, in any phase; the standings keep the server's places, and each bot's record counts all its games.

**What it does not do.** No card image ever ships in this repo. A card's art
is looked up live, from a CDN mirror or from Scryfall, never committed
(`docs/LICENSING.md` §3.1) — a card whose art source has gone away shows as
text only, not a broken image.

### Motion and game speed

Each kind of movement on the page can be turned off on its
own, for players who find motion distracting: card animations (cards
travelling, creatures ramming, cracks, floating numbers), screen shake,
looping animations (pulses, glows, flyers bobbing) and the match playing on
the front page. Separately, **Game speed** sets how long the board waits
between the opponent's actions: Normal, Fast (everything plays twice as
quickly) or Instant (nothing waits, which used to be Fast Mode).

In the settings (the gear in the header): **Gameplay**
holds Game speed, and **Display** holds the UI scale and the four motion
switches. The front page's match also has a pause button on its title bar.

A switch the player has never touched follows the
device's own "reduce motion" setting, so on a device that asks for less
motion all four start off. Once a player sets one, their choice wins, in
either direction.

## The deck library

**What it does.** Preconstructed decks spanning Magic's own competitive
history — Standard back to 1995, Modern back to 2011, Legacy back to 2005
and Vintage back to 2002, pulled from Forge's own archive and tournament
record. Each deck is held to its own year's rules, Vintage's restricted list
included: one copy of a restricted card, never two.

**How to use it.** In a Constructed room, **Classic** plays one era: the
leader picks its format tab (Standard, Modern, Legacy or Vintage) and drags
its year slider, and everyone chooses among that era's decks. **Free play** offers the whole library, every era of
every format, plus each player's own decks. Its one search box finds a deck
by its name, its player or any card in it; tabs narrow it to one format or to
**My decks**, a slider to one year, and the colour and play-style chips to
what the deck plays. Hovering a deck shows its list.

**What it does not do.** Only catalogued eras reach the picker — a season or
format nobody has catalogued yet is not browsable even if Forge's own
archive has the cards for it.

## The Library

**What it does.** One page for everything a player owns: their decks, the
cubes they have drafted and their card art, as tabs. Decks come in three rows: the ones they
starred, the ones they made their own, and the ones a draft made that they
have not touched yet, each with the one played last first. Every deck tile
says when it was last played, or that it never was. A drafted deck is named by
who drafted it, the day and the set or cube it came from ("Evan Nov 29
Bloomburrow"), and a player's second draft of a day ends **#2**, until they
rename it.

**How to use it.** Press **Library** on the front page. The Decks tab's one
text box finds a deck by its name, a card in it, or the cube or set it was
drafted from; sort by last played, win rate, name or newest, and star a deck to
keep it at the top. A cube on the Cubes tab says how many of the player's decks
came from it and opens the Decks tab with that cube's name in the box. The Cubes
tab, and a draft room's Cube and Set tabs, have one search box and one sort:
newest (the default), most drafted, most played or name. A star on a cube or
set keeps it first in every sort, in the Library and in every room.
**New deck** opens the deck builder on
nothing. Pick a format from its tabs: Standard, Modern, Legacy, Vintage,
Canadian Highlander, Commander, Duel Commander, Oathbreaker or Free play. For the first four, pick its year on the
slider a room uses; the deck count says how many cards it needs, and its cards are listed at once, more of them as you scroll (from
between the cards: over a card the wheel turns its faces). The
type, mana value and colour chips and the search box narrow the whole format,
not just what is shown. Press cards in, up to four of each (or as many as the
card itself allows: Relentless Rats any number, Seven Dwarves seven), with basics from
the land counters. Under Commander, Duel Commander and Oathbreaker the deck's
first pile is its command zone. Drag a card onto it to lead the deck (two
partners lead together, an Oathbreaker beside its signature spell); once
nothing more can join it, the list keeps to its colours and to what its own rules
let in. Arvad of the Weatherlight lets in legends of any colour and Tolabow one more
colour of instants and sorceries; Whtz, the Bibliophile's deck has no maximum
size. Every card that bends a deck rule is read from Forge's own card
scripts, so none is a special case. Press a card there to
take it out, or drag it into the deck. The deck is judged as it is built: a
card outside the commander's colours, a commander that cannot lead or one
Duel Commander bans from leading is named above the deck.
Or press **Import** at its top and paste a list: an export from Arena, MTGO, Moxfield,
Archidekt, MTGGoldfish or TappedOut, or a Forge or XMage `.dck`, with its
`Sideboard` heading, `SB:` lines or the blank line before the sideboard. Every
card is looked up at once; a line nothing matched stays on screen to be fixed
where it is, and **Open** goes on with the cards found. The builder fills with
the list's main deck, sideboard and name, ready to save; a list with a
`Commander` heading opens as a Commander deck with its commander in the command zone. **Sideboard** beside
the search box puts the deck's sideboard in the top row instead: press a card to
move it into the deck, or drag a deck card onto it. The line between the top row
and the deck drags, as the draft's line between the pack and the picks does,
and both are kept in your browser; a double-click puts either back. Dragged
low, the curve and land counters beside the deck fold up small to make room.
Point at a card in the deck and press the picture button on it to choose its
art: **This deck** draws every copy in this deck as the printing pressed (press
it again to take the choice back), and **All my decks** picks it for every deck
that chose none. A named deck saves itself as it
is built, and once it reaches 60 cards it is offered under a room's **My decks**.
Deleting a deck you built keeps every match, replay and stat it played.

**Art choices.** The Library's **Cards** tab picks which printing each card
is drawn as. Search a card and open it: its printings line up oldest first,
each with its set and year, the oldest and the default marked. Press one to
pick it, or **Reset to default**. With the box empty, the tab shows the cards
already picked. The search finds tokens too: type "zombie" for every Zombie
token, open one and pick its art the same way, and the tokens your cards make
are drawn with it. **Always use oldest art**, in Settings, draws every other card
as its oldest printing, and a token as the printing from its oldest set. A
card's art is decided in this order: a drafted deck's own printing, the
printing its deck chose (in the builder, or named by the list it was pasted
from), your pick here, the oldest art when that is on, then the default.
One of the app's own decks (the Gauntlet's, a precon) chose nothing, so your
picks draw its cards. Every place a deck of yours is shown draws it that way:
its tile and its list in the Library and in a room, the Gauntlet's decks, your
deck's list during a match, the sideboard step and the art on a table's card. The choice is fixed when a match starts,
drawn that way on both screens and in the replay, and never changes the
opponent's cards. A drafted deck keeps its drafted art for good. **Copy**, beside
its name in the Library, makes a deck of your own from it, with the same
cards and art, to change as you like.
Every drafted deck shows cover art, including decks from sets and
imported cubes.

**What it does not do.** A drafted deck whose tournament is still running can't
be renamed or deleted until it ends. A built deck has no sideboard. The old
Decks and Inventory links still work and open the matching tab.

## Stats

**What it does.** The trophy on the front page opens the stats: everyone's
rankings, the decks that win and the latest rated matches on the Leaderboard,
and each player's record, matches and decks on their profile. Constructed and
draft pods are rated apart: each has its own rating, its own rankings and its
own rating line, and a profile shows both. A drafted deck
on a profile has the name the Library gives it, and a set's symbol and style
after it; in a match's row, whose player is named beside it, it reads as the day
and the set or cube. Its games count as one deck from its first game to its
last. A match that can still be watched ends its
row with **Watch**, which opens its replay. Your own profile lists every game
you played, against the AI too; those count toward nothing, and everyone
else's profile shows only rated matches.

**How to use it.** Press the trophy; **Your profile** is your own page, and a
player's name anywhere in the stats opens theirs.

## Cube statistics

**What it does.** The stats' **Cubes** tab lists every cube people have drafted.
Each one opens its cards' statistics: how often each card was drafted and how
early (its average pick in the pack), and how many of the decks that had it
played it in the main deck, in which colours. Beside them are its win rate in
the main deck and in the games it was actually played (cast, or put onto the
battlefield), and the win rate of every colour combination the cube's decks
played. Picks are only ever people's; games against Forge's AI count unless
**Without bots** is on, which leaves out every game a bot sat in.

**How to use it.** Press the trophy, then **Cubes**; or open a drafted cube's
page from the Library and press **Stats**. A cube's name on its statistics
opens its page. Sort by any column, or find a card by name.

## Match music

**What it does.** Each game mode has its own music. Any friend can rate the
takes on offer and submit a pick for a slot; an admin's own pick is what
actually plays.

**How to use it.** Open `#/sounds/music`. A submitted pick is saved to
the reviewer's own preferences row, never a shared file.

**What it does not do.** The app's own floor is member, but this screen
checks friend tier for itself rather than leaning on the floor, so
reviewing stayed friend-only once the floor opened to every member. Seeing every member's reviews, or
writing which take actually plays, needs admin. _Tier: friend to submit or
read your own review; admin to read everyone's or set the pack._

## Events and the calendar

**What it does.** The front page's **Calendar** lists upcoming events. An
event is a room with a start time, such as a draft night or a tournament.
Each event also appears in the Card Table Discord server's Events tab. An
hour before it starts, a reminder is posted in #events. Each row on the
calendar shows a row of faces and "N signed up". Pressing it opens the list
of everyone signed up: whoever answered the event's sign-up poll, and whoever
is in its room, each person once. The same list opens from beside the
event room's name.

**How to use it.** In the room list, press **Create event**, then choose
the room's settings and a start time. To let people say when they can play
first, attach a Rally sign-up poll in the same dialog: **Create** builds a
new one in Rally, **Load** takes one by its link. The poll then shows on the
calendar's **Polls** page. Its **Create event** fills in the event from the
poll and offers the start times most people can make. An event made from a poll is organized by whoever
created the poll. The organizer moves or cancels it from its calendar row,
and Discord follows. Press **Sign up** on a row to join the event's room.
Its seats open 30 minutes before the start.

**What it does not do.** A room with a password and a testing room stay off
Discord. Clicking "Interested" on the Discord event does not sign you up on
Card Table.

## Leaving a room

**What it does.** **Leave**, at the start of a room's top row, takes you out
of the room: you stop being one of its members and land on the front page.
Clicking **Card Table** in the top bar only takes you to the front page: you
stay in the room, with your seat, and come back to it as you left it. A
leader who leaves still leads the room when they come back. A room its last
member has just left stays in the room list for two minutes, so it does not
look deleted; after that it is hidden from the list, and deleted only once
nobody has used it for hours.

**How to use it.** Press **Leave** to leave. Click **Card Table** at the top
to step out to the front page and keep your place.

**What it does not do.** Inside a watchparty room the table belongs to
watchparty, so there is no Leave there; watchparty's own controls end it.
Mid-tournament the button reads **Leave tournament** and asks once more,
because leaving drops you from the event; clicking **Card Table**, a match's
**Main menu**, closing the tab or losing your connection only take you away,
and your seat waits for you for as long as the event runs.

## Room link previews

**What it does.** Pasting a room's link into Discord, or any app that
unfurls links, shows a generated card: the room's name, its format and
mode, and the seated players' faces. A 1v1 room is its host against the
other seat, or a dashed "You?" while that seat is open; a tournament or a
draft is its whole field, open seats dashed.

**How to use it.** Nothing to click; it happens automatically whenever a
room link is shared.

**What it does not do.** A room with a password, a testing room, a
friends-only room, and a room that does not exist all answer with the same
plain 404 — the preview never shows more than the room's own members would
see.

## Friends-only rooms

**What it does.** A room made friends-only exists only for the fleet's friend
tier and above: anyone below it never sees it in the room list, and reading,
joining, its chat and its game's relay all answer as if it did not exist. A
verified member is not a friend here, though Card Table lets a member do
everything else a friend does. A game can also be friends-only as a whole,
in which case every room of it is.

**How to use it.** Turn on **Friends only rooms** in the settings' Display
tab, then set **Friends only** to On on **Create room**. Only a friend or
above is shown the setting, and the switch stays hidden until it is on.

**What it does not do.** An event's room is never friends-only: events are
public on the calendar and in Discord. _Tier: friend._

## Early builds

**What it does.** A separate instance, PPE, runs the next build the moment
it passes CI — ahead of the manually-released version everyone else plays.

**How to use it.** [hadoku.me/cardtable-ppe/](https://hadoku.me/cardtable-ppe/)
(`docs/planning/release-process.md`).

**What it does not do.** PPE keeps no game stats, posts nothing to Discord and
shares no data with the main app — every room, draft and match there is thrown away with the next
deploy. _Tier: friend._

## Trivia

The room-link preview's card is drawn as SVG and rasterised server-side —
nothing a crawler fetches ever renders in a browser (`3310926c3`).
