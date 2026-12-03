/**
 * Into a match, and into one the room has just started with its `g.match-start` sound (the
 * operator, 2026-10-11: *"a 'start of game' sound that plays before the
 * coinflip … when both players are ready and the room is initiated"*).
 *
 * It sounds here, at the hand-off from the room (both ready, Start, Rematch,
 * a bot game) and not on the match screen, because only this moment knows the
 * match is new: a reload or a rejoin opens the same screen on a match already
 * under way. Once per match on this page, however many paths ask (the starting
 * screen's own answer and its follow of the room's `matchId` both arrive).
 */
import { roomsClient, type RoomView } from '../../rooms/api.ts';
import { navigate } from '@hadoku/game-ui/screens/route.ts';
import { playRole } from '@hadoku/game-ui/sound/index.ts';
import type { LiveMatch } from './match.ts';

const sounded = new Set<string>();
/** Every match this page has entered: a room carries it into none of them again. */
const followed = new Set<string>();

/**
 * A room carries its players into a match ONCE (the operator, 2026-10-19: *"the
 * initial force into the game should only happen once when the game starts"*):
 * whoever goes back to the room from it stays there, and goes back in from the
 * room's own link. A reload is a new page, and is carried in once again.
 */
export function followMatchOnce(matchId: string, isNew: boolean): void {
  if (!followed.has(matchId)) enterMatch(matchId, { sound: isNew, via: 'follow' });
}

/**
 * Who calls {@link enterMatch}: a table's door by its kind, the room's follow of its new match, a start's own answer
 * (Ready, Rematch, a bot game), the room list's board-state room, and a board going on to the game that replaced its own.
 */
export type EntryVia = 'door-enter' | 'door-return' | 'door-watch' | 'follow' | 'start' | 'room-list' | 'replaced';

/**
 * What walked this page into a match, flat for the match's log (`LiveBoard` sends it with the start sound's report): the
 * first caller, the DOM event being dispatched as it ran (`click` for a press, `message` for a room follow run inside
 * the socket's own event, `none` for a promise's answer or a timer), whether the browser rather than a script made that
 * event (a socket's `message` is trusted too: a press is a trusted `click`), the control it landed on and the route it
 * ran on; `entryThen`, every later caller for the same match. So a game a seat was walked into with nobody pressing
 * names who walked it.
 */
export type MatchEntry = { entry: EntryVia; entryEvent: string; entryTrusted: boolean; entryTarget: string; entryRoute: string; entryThen: string };
/** The telemetry schema's longest string. */
const FIELD_MAX = 80;
const entries = new Map<string, MatchEntry>();

/** The record of the walks into `matchId` on this page; `undefined` for a match it never entered. */
export function matchEntry(matchId: string): MatchEntry | undefined {
  return entries.get(matchId);
}

function noteEntry(matchId: string, via: EntryVia): void {
  const event = (globalThis as { event?: Event }).event;
  const type = event?.type ?? 'none';
  const trusted = event?.isTrusted === true;
  const first = entries.get(matchId);
  if (first !== undefined) {
    const then = `${first.entryThen === '' ? '' : `${first.entryThen},`}${via}:${type}:${trusted ? 'T' : 'F'}`;
    if (then.length <= FIELD_MAX) first.entryThen = then;
    return;
  }
  const route = typeof location === 'undefined' || location.hash === '' ? '-' : location.hash.slice(0, FIELD_MAX);
  entries.set(matchId, { entry: via, entryEvent: type, entryTrusted: trusted, entryTarget: controlOf(event?.target), entryRoute: route, entryThen: '' });
}

/** The `data-testid` of the control an event landed on (its own or its nearest ancestor's), else its tag. */
function controlOf(target: EventTarget | null | undefined): string {
  const element = target as Partial<Pick<Element, 'closest' | 'tagName'>> | null | undefined;
  if (typeof element?.closest !== 'function') return '-';
  return (element.closest('[data-testid]')?.getAttribute('data-testid') ?? element.tagName?.toLowerCase() ?? '-').slice(0, FIELD_MAX);
}

/**
 * Into a match, by every way in, so the room never carries this page in again. `sound`: a new game's, once per match;
 * `replace`: in the place of the page's current entry, as a board going on to the game that replaced its own; `via`:
 * which way, for the match's log ({@link matchEntry}).
 */
export function enterMatch(matchId: string, { sound, replace = false, via }: { sound: boolean; replace?: boolean; via: EntryVia }): void {
  noteEntry(matchId, via);
  followed.add(matchId);
  if (sound && !sounded.has(matchId)) {
    sounded.add(matchId);
    playRole('g.match-start');
  }
  enter(matchId, replace);
}

/*
 * ## The walk from the room to the board (the operator, 2026-10-28)
 *
 * *"theres a brief transition between sitting down and playing that looks ugly? seems like a
 * loading screen."* It was one: the route changed the moment the room said a match existed, and
 * the match screen then spent the socket's handshake, the join and the first snapshot drawing an
 * empty shell and "Connecting…" (`e2e/w79d-boot.spec.ts` measured ~200 ms of it locally).
 *
 * So the match is opened HERE, while the room is still on the screen, and the route changes once
 * the board has something to draw: its first state, or the refusal it will say instead. The match
 * screen adopts that same handle ({@link takeWarmMatch}), so nothing connects twice. The page also
 * holds a match's board back until it knows the match's room (`App.tsx`, `useMatchRoomId`), so that
 * is asked here too and the route changes with both answers in hand ({@link roomOfMatch}).
 * Every way into
 * a match — both Ready, a table's pairing, Rematch, a bot game, the room list, the game that replaced
 * a board's own, Return to game and Watch — comes through {@link enterMatch}, so they all walk the same way. A page opened on a match URL (a reload, a link)
 * has no room to keep up and still says "Connecting…" while it joins.
 */

/** How long the room stays up for a board that has not drawn; after it the match screen says why. */
export const BOARD_WAIT_MS = 5_000;

/**
 * How the page opens a match, follows it and closes it: the match screen's (`MatchScreen.tsx`'s
 * `matchOpener`), or a test's. It is passed in rather than imported so the pages a match is started
 * from (the room list, a room) do not carry the board's code: the match screen is a chunk of its own.
 */
export interface MatchOpener {
  open(matchId: string): LiveMatch;
  subscribe(match: LiveMatch, listener: () => void): () => void;
  close(match: LiveMatch): void;
}

/** The opener; with none, and none to load, the route changes at once. */
let opener: MatchOpener | null = null;
/** Where the opener comes from until it has loaded: the match screen's chunk (`Screen.tsx`). */
let loadOpener: (() => Promise<MatchOpener>) | null = null;
/** Matches opened before their screen, waiting to be adopted by it, each with the opener that closes it. */
const warm = new Map<string, { match: LiveMatch; opener: MatchOpener }>();
/** Each match's room, as the server answered it (`null`: none). */
const roomsKnown = new Map<string, RoomView | null>();
/** Each match's room while the server is being asked, so a second asker waits on the same answer. */
const roomsAsked = new Map<string, Promise<RoomView | null>>();
/**
 * Matches a match screen holds its own handle for. Entering one opens nothing: a second socket for
 * the same seat replaces the screen's, and the board then draws a handle the server dropped. The
 * screen gets there first when the page is moved to a match while the room is carrying it in (the
 * room's next match seen by the board it leaves, run 40854445398's w71-bo3).
 */
const onScreen = new Set<string>();

/** The room of a match this page has asked about, once the server has answered; `undefined` until then. */
export function knownRoomOfMatch(matchId: string): RoomView | null | undefined {
  return roomsKnown.get(matchId);
}

/**
 * Which room started `matchId`, asked once for the page: the walk in from a room ({@link enterMatch}),
 * the page's chat (`App.tsx`) and the board's way back (`MatchScreen.tsx`) all take this one
 * answer. A failed ask is not "no room", so it is not kept: the next asker asks again.
 */
export function roomOfMatch(matchId: string): Promise<RoomView | null> {
  const known = roomsKnown.get(matchId);
  if (known !== undefined) return Promise.resolve(known);
  const asked = roomsAsked.get(matchId);
  if (asked !== undefined) return asked;
  const asking = roomsClient().roomOfMatch(matchId);
  roomsAsked.set(matchId, asking);
  // Kept before any asker hears the answer: the asker's own handler runs after this one.
  asking.then(
    (room) => {
      roomsKnown.set(matchId, room);
      roomsAsked.delete(matchId);
    },
    () => roomsAsked.delete(matchId),
  );
  return asking;
}

export function warmMatchesWith(open: MatchOpener | null): void {
  opener = open;
}

/** The opener, loaded the first time a match is entered before it has been given one. */
export function warmMatchesFrom(load: (() => Promise<MatchOpener>) | null): void {
  loadOpener = load;
}

/** The match screen holds `matchId`'s handle until the returned function is called. */
export function holdOnScreen(matchId: string): () => void {
  onScreen.add(matchId);
  return () => onScreen.delete(matchId);
}

/** The handle {@link enterMatch} opened for this match, handed over once: the screen owns it from here. */
export function takeWarmMatch(matchId: string): LiveMatch | null {
  const match = warm.get(matchId)?.match ?? null;
  warm.delete(matchId);
  return match;
}

function enter(matchId: string, replace: boolean): void {
  if (opener === null && loadOpener !== null && !onScreen.has(matchId)) {
    // The match screen's chunk is still on its way: wait for it, so this match walks in warm too.
    loadOpener().then(
      (loaded) => {
        opener ??= loaded;
        enter(matchId, replace);
      },
      (err: unknown) => {
        console.warn('[match] the board did not load ahead of its match; going in cold', err);
        navigate({ kind: 'match', matchId }, { replace });
      },
    );
    return;
  }
  if (opener === null || onScreen.has(matchId)) {
    navigate({ kind: 'match', matchId }, { replace });
    return;
  }
  if (warm.has(matchId)) return;
  const by = opener;
  const match = by.open(matchId);
  warm.set(matchId, { match, opener: by });
  let roomAnswered = false;
  let gone = false;
  const go = (): void => {
    if (gone) return;
    gone = true;
    stop();
    clearTimeout(timer);
    navigate({ kind: 'match', matchId }, { replace });
    // Still not adopted long after: the page went somewhere else, and the handle is nobody's.
    setTimeout(() => {
      if (warm.get(matchId)?.match === match) by.close(takeWarmMatch(matchId)!);
    }, BOARD_WAIT_MS);
  };
  const settled = (): void => {
    if (roomAnswered && (match.view !== null || match.lastError !== null)) go();
  };
  const stop = by.subscribe(match, settled);
  const timer = setTimeout(go, BOARD_WAIT_MS);
  const answered = (): void => {
    roomAnswered = true;
    settled();
  };
  // A failed ask is not "no room": the page asks again for itself.
  roomOfMatch(matchId).then(answered, answered);
}

/** A fresh page's memory — what each test stands for. */
export function forgetMatchesFollowed(): void {
  followed.clear();
  entries.clear();
  for (const { match, opener: by } of warm.values()) by.close(match);
  warm.clear();
  roomsKnown.clear();
  roomsAsked.clear();
}

/** Whether this page sounded the match's start, for the match's own sound telemetry. */
export function matchStartSounded(matchId: string): boolean {
  return sounded.has(matchId);
}
