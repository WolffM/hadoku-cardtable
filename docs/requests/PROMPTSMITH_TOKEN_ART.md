# Request to hadoku-promptsmith: art for 145 Magic tokens nobody ever printed

**From:** hadoku-cardtable
**To:** hadoku-promptsmith (the MOSS lane)
**Date:** 2026-12-21
**Asked by:** the operator, 2026-12-21: *"can we make some simple tokens for the ones that are missing? maybe can we dispatch them to MOSS?"*
**Status:** open

## What we need

One illustration for each token in `~/.local/share/cardtable/token-art/tokens.json` (145 of them).
Each entry has the token's `key`, `name`, `type` line, `pt`, `colors`, rules text (`oracle`), its
`keywords` and the cards that make it (`makers`). No printed art exists for any of them: Scryfall has
no printing, and the Forge token images that once covered 58 of them are gone (the host
`downloads.cardforge.org` no longer resolves, and the Wayback Machine holds none of them).

Today cardtable draws each of these tokens with the art of the card that made it, so a Banana from
Kibo, Uktabi Prince looks like a second Kibo. The operator finds that confusing. These pictures
replace it.

## The pictures

- **Art only:** no card frame, border, name, text, letters, numbers or symbols. Cardtable draws its
  own simple token frame around each picture and adds the name, type line and P/T.
- **Landscape, about 4:3**, 1184×880 or near it. The frame's art window crops a little from each edge,
  so keep the subject well inside.
- **One subject, centred, readable at thumbnail size:** a 1/1 Insect, a Banana or a Treasure-like
  object should be recognisable at 100 px wide on the board.
- **One consistent style across the whole set**, so tokens look like they belong together; your call
  on which. "Simple" was the operator's word.
- **Colour follows the token's `colors`**: a green Beast reads green, a colourless artifact reads
  metal or stone, `all` reads as many colours. Two-colour tokens mix both.
- The subject comes from `name` and the type line's subtypes. `oracle` and `keywords` add flavour
  (flying means it flies, a `Banana` is a banana). Many are joke or un-set tokens (Banana, Pizza,
  Hat, Gamer, Bling); draw them straight.
- Content is for an all-ages card game: nothing your house rules would put on a member-only board.

## How to hand them over

1. Show the operator a review page the way MOSS rounds are reviewed, and let them pick. They pick;
   nobody else does.
2. Put each chosen picture at `~/.local/share/cardtable/token-art/incoming/<key>.png` (or `.jpg`),
   named by the entry's `key`, e.g. `banana.png`, `c_2_2_pincher.png`. Never write into the
   cardtable repo, and never commit an image anywhere in it (cardtable's AGENTS.md: image bytes never
   enter that repo).
3. A partial delivery is welcome: drop what is picked as it is picked. Cardtable picks up whatever is
   in `incoming/` each time it runs its ingest, frames it, uploads it to `cdn.hadoku.me` and points
   the token at it. A file dropped again under the same key replaces that token's art on the next
   ingest.
4. When a batch is in, message the cardtable session ("Planeswalker and stack interaction issues")
   with the keys delivered, or leave a line in `~/.local/share/cardtable/token-art/DELIVERED.md`.

## What cardtable does with them

`node games/magic/packages/carddata/src/cli/token-art.ts` frames each picture as a 488×680 card face
(our own frame, never a WotC frame), uploads it, and writes one row per token into
`art-manifest.json` and `art-ids.json`. Re-sourcing one token later is the same drop and rerun.
