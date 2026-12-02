/*
 * The Magic half of the stats page: what `@wolffm/game-stats-ui`, shared by every hadoku game,
 * cannot know. Colours draw as mana pips (the Mana font, `../components/ManaPip.tsx`), a player as
 * a link to their profile, and a match's meta line as its format, its era, its turns and how it
 * ended. A deck, with its list on hover, is `./StatsDecks.tsx`'s.
 */

import type { MatchMeta, RenderName } from '@wolffm/game-stats-ui';
import type { MatchView, StatAttr } from '@wolffm/prefs-client/games';
import { MATCH_FORMAT, ROOM_KIND_LABELS, eraOf } from '@hadoku/shared';

import { ManaPip } from '../components/ManaPip.tsx';
import { routeHash } from '@hadoku/game-ui/screens/route.ts';
import { FORMAT_TABS } from '../screens/tables.ts';
import { useLookedUp } from './lookups.ts';

/** A set of colours as pips, in the order the seat reported them. */
export function Pips({ colors }: { colors: readonly string[] }) {
  return (
    <span className="cost" data-colors={colors.join('')}>
      {colors.map((c) => (
        <ManaPip key={c} token={c} />
      ))}
    </span>
  );
}

/** The seat attrs a match row draws after each name: the deck's colours, then its name. */
export const SEAT_ATTRS = ['colors', 'deck'] as const;

export const renderName: RenderName = (name) => (
  <a className="shell__link" href={routeHash({ kind: 'stats', player: name })}>
    {name}
  </a>
);

/** A match the viewer can watch again (`GET /api/replays/stored`, asked once per page of rows) ends its row with Watch. */
function WatchLink({ matchId }: { matchId: string }) {
  if (useLookedUp('stored', matchId) !== true) return null;
  return (
    <a className="shell__link" href={routeHash({ kind: 'replay', matchId })} data-testid="stats-watch">
      Watch
    </a>
  );
}

/** Every match feed's row action: Watch, for a match that can be watched. */
export const watchAction = (match: MatchView) => <WatchLink matchId={match.matchId} />;

/** The facts a match feed's row ends with, in order: the format, its era's year, the turns, how it ended. */
export const MATCH_META = ['attr:format', 'attr:pool', 'counter:turns', 'attr:endReason'] as const satisfies readonly MatchMeta[];
export const COUNTER_LABELS = { turns: 'turns' } as const;

/** How a won game ended (`games/magic/server/src/stats/facts.ts`'s `EndReason`); `other` says nothing worth a word. */
const ENDED: Readonly<Record<string, string>> = { life: 'Life', poison: 'Poison', decking: 'Decked', concede: 'Concede' };

/**
 * A match attr as a feed's meta line says it, or null to leave it out. `routes.ts`'s matchStart
 * reports the format's family as `format` (`modern`, `free`, `draft`) and the room's pool as `pool`,
 * an era's id for a library format (`modern-2016-07-22`): so `Modern` then `2016`, `Free pick`, `Draft pod`.
 */
export function matchAttr(key: string, value: StatAttr): string | null {
  if (typeof value !== 'string') return null;
  if (key === 'format') {
    if (value === MATCH_FORMAT.draft) return ROOM_KIND_LABELS.draft;
    if (value === MATCH_FORMAT.free) return ROOM_KIND_LABELS.free;
    return FORMAT_TABS.find((f) => f.id === value)?.label ?? null;
  }
  if (key === 'pool') return eraOf(value)?.year.toString() ?? null;
  if (key === 'endReason') return ENDED[value] ?? null;
  return null;
}
