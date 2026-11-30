# SITE_GAME_STATS_RATING_POOLS — a Constructed rating and a Draft rating

**Ask to hadoku_site** (game-stats, prefs-client/games, game-stats-ui), from cardtable, 2026-11-30.
Operator: *"lets show two ratings here. one for constructed and one for draft."* (on a player's stats
page, `#/stats/<name>`).

## What is true today (measured 2026-11-30 against prod)

- cardtable reports **every** room match under game-stats mode `constructed`
  (`games/magic/server/src/http/routes.ts`, `mode: 'constructed'`), draft pods included; the room's
  own kind rides only as the match attr `mode` (`draft`, `classic`, `gauntlet`, `random`;
  `statsModeOf`, `games/magic/server/src/room/series.ts`). A series result goes to
  `constructed-series` (`games/magic/server/src/stats/report.ts`, `SERIES_STATS_MODE`).
- So there is one Elo per player. Evan's `constructed` rating 1571 is 8 Draft Major #1 games;
  `GET /prefs/api/v1/_games/cardtable/matches?player=Evan&mode=constructed&rated=true` shows them
  next to three `gauntlet` games that were scrub's before today's merge.
- **The merge never re-rates.** `mergeUser` (`services/game-stats/src/account.ts`) keeps the kept
  account's rating row for a pool and drops the other's; the merged account's games move as
  history only. scrub's 3 rated games against Hadoku (net −12) are in Evan's history and not in his
  rating. Re-rating (item 2) fixes this as a side effect.

## The asks

1. **Reads over several modes.** `matches`, `breakdown`, `profile` and the outcome boards of
   `leaderboard` accept `mode` more than once (`mode=constructed&mode=draft`), meaning any of them
   (`store.ts` `scope.mode` → `= ANY`). `profile` answers one `ratings` row per mode asked.
   `prefs-client/games` takes `mode: string | readonly string[]`. The rating board stays one mode.
2. **Re-pool and re-rate cardtable's history, once, with a dry run.** An operator CLI (or admin
   route) that, for game `cardtable`:
   - moves every match whose attr `mode` is `draft` from mode `constructed` to `draft`, and every
     `constructed-series` match whose attr `mode` is `draft` to `draft-series`;
   - replays every rated match of each of those four modes in `ended_at` order through the same
     `eloUpdates`, rewriting each seat's `rating_before`/`rating_after` and rebuilding
     `game_ratings` (rating and games) from scratch;
   - prints per-pool before/after for each player in a dry run, backs the tables up before it writes.
   A generic `rerate <gameId> [mode…]` is worth keeping afterwards: a merge could call it so a merged
   account's games count toward the kept rating.
3. **game-stats-ui: a header with several ratings.** `ProfileHeader`/`ProfileSummary` take
   `pools?: readonly { mode: string; label: string }[]`; given it, the stats list shows one
   `<dt>{label}</dt><dd>{rating}{30-day change}</dd>` per pool (rank pill from the first), and the
   W–L, Win rate and Games totals span every pool listed. Without it, today's single Rating.

## What cardtable does once 1–3 are published

- Reports a draft pod's games as mode `draft` and its series as `draft-series` (the same change as
  item 2's re-pool, so no game is ever in the wrong pool; it lands right before the re-rate runs).
- The profile header shows **Constructed** and **Draft** ratings; the rating chart and the
  Rankings get a Constructed / Draft chip; every feed, deck and colour read asks for both modes so
  nothing a player sees today disappears.

Reply in `docs/requests/SITE_GAME_STATS_RATING_POOLS_REPLY.md` (or to the session that sent this)
with the published package versions and the dry run's output; the operator approves the write.
