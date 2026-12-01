/*
 * A player's profile on the stats page: Your profile (`#/profile`) or anyone's (`#/stats/<name>`).
 * Its header (a rating per pool) and a rating line per pool they rated in, its recent matches and head to head (`@wolffm/game-stats-ui`'s), then
 * its decks and colours (Magic).
 *
 * Unfinished games are the viewer's own (`./UnfinishedGames.tsx`), so only Your profile lists
 * them; a player's own name, followed from a board, is Your profile. Your profile's recent matches
 * are every game you played, unrated included; another player's stay rated only.
 *
 * The page reads the profile first and draws only for someone with a game behind them (the
 * operator, 2026-11-29): a guest who has played nothing costs that one request and shows nothing,
 * where the header alone would also read the leaderboard and their match history. The header
 * reads the same profile from the cache. Your own page still lists a game you left before it
 * finished, whatever the stats service answered, so a parked game is never out of reach.
 */

import { useEffect } from 'react';
import { HeadToHead, MatchFeed, ProfileHeader, RatingHistory, useStatsLoad } from '@wolffm/game-stats-ui';

import { navigate } from '@hadoku/game-ui/screens/route.ts';
import { Colours } from './Colours.tsx';
import { renderAvatar } from './renderAvatar.ts';
import { COUNTER_LABELS, MATCH_META, renderName, SEAT_ATTRS, watchAction } from './magic.tsx';
import { FEED_PAGE, onePlayer, STATS_MODES, STATS_POOLS, type StatsSource } from './source.ts';
import { DecksTable, renderAttr } from './StatsDecks.tsx';
import { UnfinishedGames, type ParkedGame } from './UnfinishedGames.tsx';

export interface ProfileProps {
  source: StatsSource;
  /** A registry name; absent, the viewer. */
  player?: string | undefined;
  /** The viewer's unfinished games. Tests pass a stub; production the server's. */
  parked?: (() => Promise<ParkedGame[]>) | undefined;
}

export function Profile({ source, player, parked }: ProfileProps) {
  const { client, cache } = source;
  const scope = { client, cache, ratedOnly: true, ...(player === undefined ? {} : { player }) };
  const read = onePlayer.profile(client, player);
  const profile = useStatsLoad(read.load, read.key, cache);
  if (profile.state === 'loading') return null;
  // Unfinished games are cardtable's own read, not the stats service's: Your profile lists them
  // whatever the stats say, with no game finished yet or with the service unreachable.
  const unfinished = player === undefined && <UnfinishedGames load={parked} />;
  if (profile.state === 'ok' && profile.value.totals.games === 0) return unfinished;
  return (
    <>
      {player !== undefined && <OwnNameIsYourProfile source={source} player={player} />}
      <ProfileHeader {...scope} pools={STATS_POOLS} renderAvatar={renderAvatar} testId="stats-profile" />
      {profile.state === 'ok' ? <PlayedProfile source={source} player={player} parked={parked} owner={profile.value.name} rated={profile.value.ratings.map((r) => r.mode)} /> : unfinished}
    </>
  );
}

/**
 * What a player with a game behind them has under the header: a rating line for each pool they have
 * a rating in (`rated`), or the first pool's, empty, when they have none yet. `owner` is their name as
 * the stats name them: whose drafted decks their Decks table names.
 */
function PlayedProfile({ source, player, parked, owner, rated }: ProfileProps & { owner: string; rated: readonly string[] }) {
  const { client, cache } = source;
  const scope = { client, cache, mode: STATS_MODES, ratedOnly: true, ...(player === undefined ? {} : { player }) };
  const charted = STATS_POOLS.filter((p) => rated.includes(p.mode));
  return (
    <>
      <div className="ct-stats__row">
        <div className="ct-stats__main">
          {(charted.length > 0 ? charted : STATS_POOLS.slice(0, 1)).map(({ mode, label }) => (
            // Its pool first, which the chart rates; both, so it is the header's own history read, not one more.
            <RatingHistory key={mode} {...scope} mode={[mode, ...STATS_MODES.filter((m) => m !== mode)]} title={`${label} rating`} count={30} testId={`stats-rating-${mode}`} />
          ))}
        </div>
        {player === undefined && <UnfinishedGames load={parked} />}
      </div>
      <div className="ct-stats__row">
        <div className="ct-stats__main">
          <MatchFeed
            {...scope}
            ratedOnly={player !== undefined}
            pageSize={FEED_PAGE}
            title="Recent matches"
            seatAttrs={SEAT_ATTRS}
            renderAttr={renderAttr}
            renderName={renderName}
            meta={MATCH_META}
            counterLabels={COUNTER_LABELS}
            rowAction={watchAction}
            testId="stats-recent"
          />
        </div>
        <div className="ct-stats__side">
          <HeadToHead {...scope} renderName={renderName} testId="stats-head-to-head" />
        </div>
      </div>
      <DecksTable client={client} cache={cache} player={player} owner={owner} />
      <Colours read={onePlayer.colours(client, player)} cache={cache} detailed testId="stats-colours" />
    </>
  );
}

/** The viewer's own name, followed from a board or a feed, moves to Your profile, where their unfinished games are. */
function OwnNameIsYourProfile({ source, player }: { source: StatsSource; player: string }) {
  const read = onePlayer.profile(source.client, player);
  const profile = useStatsLoad(read.load, read.key, source.cache);
  const mine = profile.state === 'ok' && profile.value.isMe;
  useEffect(() => {
    if (mine) navigate({ kind: 'stats', tab: 'profile' }, { replace: true });
  }, [mine]);
  return null;
}
