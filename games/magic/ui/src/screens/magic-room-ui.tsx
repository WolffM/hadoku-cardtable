/*
 * A room, and what it plays: a constructed table, or a draft.
 *
 * The room screen is the only screen a room has. `constructed-1v1` is the table below (YOUR deck,
 * their state, and the match the server starts once both of you are ready) and `draft` is a lobby
 * with a readiness gate that becomes a pod. Which one is drawn comes off the ROOM's own record
 * (`rooms.get`), never off the table, and follows the room live: the leader may change the game type
 * while the room is in its lobby.
 *
 * ## A draft room
 *
 * There is one door and one id: a room created with `gameType: 'draft'` draws its lobby (who is here,
 * who is ready, a Ready toggle; no cards exist yet) while `draftStartedAt === null`, and the pod
 * (`PodScreen`) against the room's id once it is dealt. Every member ready is the gate, and either
 * browser may ask the server to deal, guarded by a ref so a re-read cannot ask twice.
 *
 * A draft room does not touch the tables API's writes: the server answers 409 to `PUT …/deck`,
 * `POST …/ready` and the room start for anything that is not `constructed-1v1`, and the formats,
 * decks and legality sweep are not loaded either. The table READ still runs, because its
 * join-on-refusal is what turns following an invite link into membership.
 *
 * ## Whose Ready toggle it is, and who the leader is: both from the server
 *
 * A member's id is a hashed participant id the browser cannot derive, and display names are not
 * unique, so no client can work out which member it is. The room record carries a caller-scoped
 * `you: { leader, ready }`, and the draft toggle's label and the table's settings control read it,
 * never a latch set by our own call. Both default FALSE when absent (`parseYou`): a server that
 * sends neither leaves nobody in charge, which costs the leader a control and never hands one to
 * somebody else.
 *
 * There is no picker here for anybody's deck but your own, and no call this file can make names
 * another member.
 *
 * ## The server is the authority, and the ROOM's pool decides which decks
 *
 * Choosing a deck IS loading it: `PUT /api/tables/rooms/:roomId/deck` checks it with the gate and
 * stores the verdict the match starts from. Ready is disabled while your deck is illegal, and the
 * server refuses the same thing with the same sentence: the disabled button is a courtesy, the
 * refusal is the control.
 *
 * The pool is the TABLE's, not the seat's: it is read from the room record, the leader alone gets a
 * control that moves it (`PATCH /api/rooms/:id`), and a deck already chosen is re-sent when the pool
 * moves under it, on every browser, because the server clears everybody's stored verdict. `PUT …/deck`
 * names a deck and nothing else (a body that carries `rules` is refused), so no seat can quietly
 * disagree with the room about what was checked. The pool narrows the deck list to the decks legal
 * in it (`useRoomDeckOptions`). A room whose record has not been read yet falls back to the NEWEST
 * pool (`newestFormat`), the server's own default at create.
 *
 * ## Waiting for the other person is the job
 *
 * The table is read again whenever the room's feed says it changed (`@hadoku/game-ui/rooms/feed.ts`):
 * no timer reads it. When both are ready either browser asks the server to start; the server answers
 * one match to both, and `matchId` appearing on the table is what sends each player into the match,
 * including a player who never pressed anything (`useMatchFollow`).
 *
 * ## Two clients, and the room decides which
 *
 * A room is created `builtin` (this table) or `streamed`: Forge's own desktop client running in a
 * container per seat (`StreamedSeats`). The choice is the ROOM's, made once at create, so the mode is
 * latched the first time it is read and the screen offers no switch. A read that fails leaves the mode
 * unknown and draws the builtin table, the same direction `parseRoomView` defaults in.
 *
 * ## Where this sits in the room shell
 *
 * `screens/ConstructedScreen.tsx` is the thin route entry point: it builds the room's injected clients
 * (the table client, the room feed, …) and provides them through `rooms/game-clients.tsx`'s generic
 * context, which this screen reads back with `useGameClients`. Only Magic's own game types reach this
 * screen (the site's room route sends any other game's room to the platform's room screen). `#/play`
 * with no room points back at the room list (`NoRoom`).
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * Aliased on import: `./tables.ts` separately exports its own, unrelated
 * `RoomTable` (a seat's whole state at one table), and the two would clash by
 * name if both were imported bare into this file.
 */
import { AI_SEAT, CONSTRUCTED_GAME_TYPE, DEFAULT_ROOM_SETTINGS, magicGame, OPEN_ROOM_LOCKS, POD_SEATS, roomAiOf, seatedDecks } from '@hadoku/shared';
import { clockOn, picksOwnDeck, roomLiveFeedKey, type ClockStart, type ConstructedMode, type GauntletView, type PodView, type RoomMode, type RoomTable as SharedRoomTable, type TournamentDecks } from '@hadoku/shared';

import { navigate } from '@hadoku/game-ui/screens/route.ts';
import { myDecksClient, type MyDecksClient } from '../deck/myDecks.ts';
import { enterMatch } from '../play/live/matchStart.ts';
import { PodScreen } from './PodScreen.tsx';
import { DraftLobby } from './DraftLobby.tsx';
import { ActionButton } from '@hadoku/game-ui/components/ActionButton.tsx';
import { faceOf, NO_FACE, type Face } from '@hadoku/game-ui/components/Avatar.tsx';
import type { DraftTransport } from '../draft/socket.ts';
import { roomsClient, type ClientMode, type Fetch, type GameType, type RoomOutcome, type RoomView, type RoomsClient } from '../rooms/api.ts';
import { MatchRules } from '../rooms/MatchRules.tsx';
import { RoomHeader } from '../rooms/RoomHeader.tsx';
import { useGameClients } from '@hadoku/game-ui/rooms/game-clients.tsx';
import { RoomShell } from '@hadoku/game-ui/rooms/screen/RoomShell.tsx';
import { StreamedSeats } from '@hadoku/game-ui/rooms/StreamedSeats.tsx';
import { useRoomJoin } from '@hadoku/game-ui/rooms/screen/useRoomJoin.ts';
import { followRoomRead } from '@hadoku/game-ui/rooms/screen/followRoomRead.ts';
import { useRoomWrites } from '@hadoku/game-ui/rooms/screen/useRoomWrites.ts';
import { RoomSignups } from '../front/Signups.tsx';
import { ClassicOptions } from './constructed-mode/ClassicOptions.tsx';
import { FreePlayPicker } from './constructed-mode/FreePlayPicker.tsx';
import { GauntletOptions } from './constructed-mode/GauntletOptions.tsx';
import { AllRandomOptions } from './random/AllRandomOptions.tsx';
import { GauntletScreen } from './gauntlet/GauntletScreen.tsx';
import { seatFaces } from './gauntlet/seats.tsx';
import { membersHere } from '@hadoku/game-ui/seats/platform.ts';
import { SeatList, type SeatSlot } from '@hadoku/game-ui/seats/SeatChip.tsx';
import { SpectatorRow } from '@hadoku/game-ui/seats/SpectatorRow.tsx';
import './pod/PodSeats.css';
import { freshRoomMode, ModeRow } from './constructed-mode/ModeRow.tsx';
import { TICK } from '@hadoku/game-ui/components/StatusPill.tsx';
import { useLeaderAsk } from '@hadoku/game-ui/rooms/screen/LeaderAsk.tsx';
import { entrantLookup, myCurrentTable, passRoomLeader, relayedPodSource } from './pod/client.ts';
import { TablePage, type TableReady } from './pod/TablePage.tsx';
import { TableSideboard } from './TableSideboard.tsx';
import { doorGo, seatAt, tableDoor } from './tableDoor.ts';
import { GoLink } from './GoLink.tsx';
import { useRoomSounds } from '@hadoku/game-ui/rooms/screen/roomSounds.ts';
import { PodLobby } from './pod/PodLobby.tsx';
import { SeatsOpenNote, useSeatsShutUntil } from '@hadoku/game-ui/room/seatsOpen.tsx';
import { RoomHub } from './pod/RoomHub.tsx';
import { leavingDrops, podDealable } from './pod/wire.ts';
import { TableCard } from './TableCard.tsx';
import { resolveTable } from './tableActions.ts';
import { RANDOM_DECK, isEra, newestFormat, type DeckRef, type RoomTable, type StartOutcome, type TableOutcome, type TablesClient } from './tables.ts';
import { SettingsGear } from '@hadoku/game-ui/settings/Settings.tsx';
import { DeckFilterBar } from './DeckFilterBar.tsx';
import { AiDeckPicker } from './AiDeckPicker.tsx';
import { ScenarioPicker } from './ScenarioPicker.tsx';
import type { DeckRecords } from '../stats/deckOrder.ts';
import { takeWarmRoom } from '../rooms/warm.ts';
import { CloseRoom } from '../rooms/CloseRoom.tsx';
import { RoomDeck } from '../rooms/RoomDeck.tsx';
import type { RoomFeed } from '@hadoku/game-ui/rooms/feed.ts';
import { clearJoined, markJoined } from '../rooms/joined.ts';
import { latestReads } from '@hadoku/game-ui/rooms/latest.ts';
import { useChromeShell } from '@hadoku/ui-shell/chrome/shell';
import { messageOf, useLoad } from '@hadoku/game-ui/load.ts';
import { startingText, useQueuePlace } from './queue-place.ts';
import { DeckChooser, PoolSets, SkeletonTiles } from './deckChooser.tsx';
import { useGauntletRoom } from './room-table/useGauntletRoom.ts';
import { useMatchFollow } from './room-table/useMatchFollow.ts';
import { useRoomDeckOptions, type Loaded } from './room-table/useRoomDeckOptions.ts';
import { useTournamentTable } from './room-table/useTournamentTable.ts';

/**
 * What `screens/ConstructedScreen.tsx` injects through `rooms/game-clients.tsx`'s generic context: the
 * room's own table client, its feed, and every optional client a test stubs and production builds.
 */
export interface MagicRoomClients {
  client: TablesClient;
  feed: RoomFeed;
  rooms?: RoomsClient;
  streamFetch?: Fetch;
  rand: () => number;
  makeTransport?: () => DraftTransport;
  deckRecords: () => Promise<DeckRecords>;
  myDecks?: MyDecksClient;
}

/** `initial`: the room record the site's room route already read, drawn by the first render. */
export function RoomTableScreen({ roomId, tableId, step, initial }: { roomId: string; tableId: string | undefined; step?: string | undefined; initial?: RoomView | undefined }) {
  const {
    client,
    feed,
    rooms: givenRooms,
    streamFetch,
    rand,
    makeTransport,
    deckRecords: readDeckRecords,
    myDecks: givenMyDecks,
  } = useGameClients<MagicRoomClients>();
  const shellRef = useChromeShell('fit');
  const rooms = useMemo(() => givenRooms ?? roomsClient(), [givenRooms]);
  const myDecksStore = useMemo(() => givenMyDecks ?? myDecksClient(), [givenMyDecks]);
  // What the room list read before navigating here (`rooms/warm.ts`): the first
  // render is then the finished page. Every read below still runs as before.
  const [warm] = useState(() => takeWarmRoom(roomId));
  const [table, setTable] = useState<RoomTable | null>(warm?.table ?? null);
  /** The table's reads and this screen's own writes of it, latest-wins (`latestReads`). */
  const [tableReads] = useState(latestReads);
  const [tableError, setTableError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deckId, setDeckId] = useState('');
  /** The table's and the room's writes, one at a time (`useRoomWrites`). */
  const writes = useRoomWrites();
  const [starting, setStarting] = useState(false);
  /**
   * The room's pool as this screen last saw it, so a CHANGE can be told from a first sighting: arriving
   * must not re-send a deck the server holds against that pool, because a new deck un-readies you.
   */
  const seenPool = useRef<string | null>(null);
  const [startRefusal, setStartRefusal] = useState<string | null>(null);
  /** A start is in flight, or has been refused: not asked again on every read. */
  const asked = useRef(false);
  /** The picker is set from the server's copy of your choice exactly once. */
  const restored = useRef(false);
  const firstView = warm?.view ?? initial;
  /** Latched on the first read. A room does not change mode under its players. */
  const modeRef = useRef<ClientMode | null>(firstView === undefined ? null : magicGame(firstView).clientMode);
  /**
   * The room's own record (`useRoomJoin`) on the live feed key: which client the room runs and who
   * is in it, so a streamed room is drawn from it alone, and `resolved` (its first answer) gates the
   * body so a streamed room never flashes the builtin table. It never joins: a Magic room joins
   * through the table read's refusal, below.
   */
  const roomJoin = useRoomJoin<RoomView>(roomId, {
    core: rooms,
    feed,
    feedKey: roomLiveFeedKey(roomId),
    ...(firstView === undefined ? {} : { initial: firstView }),
    shouldJoin: () => false,
    onRead: (room) => {
      modeRef.current ??= magicGame(room).clientMode;
      // The record names me among its members: proof enough of membership for the room's chat (`rooms/joined.ts`).
      if (room.members.some((m) => m.id === room.you.id)) markJoined(roomId);
    },
    onGone: () => {
      // Its owner closed the room: so is this tab's membership.
      clearJoined(roomId);
      if (modeRef.current !== null) navigate({ kind: 'lobby' }, { replace: true });
    },
  });
  const { view, resolved, locked } = roomJoin;
  /** Magic's part of the room, once it has been read. */
  const game = view === null ? null : magicGame(view);
  /** The pod's reads of the room are this screen's own (`relayedPodSource`): one read per ping, not one for each. */
  const podSource = useMemo(() => relayedPodSource(roomId), [roomId]);
  useEffect(() => {
    if (view !== null) podSource.land(view);
  }, [podSource, view]);
  /** A refusal from `ready` or `start`, in the server's own words. */
  const [draftError, setDraftError] = useState<string | null>(null);
  const [dealing, setDealing] = useState(false);
  /** A deal is in flight or was refused: not asked again on every read. */
  const askedDeal = useRef(false);
  /** Bumped by Try again, which is the only thing that re-asks by hand. */
  const [dealAttempt, setDealAttempt] = useState(0);

  /**
   * The room's game type, live rather than latched: unlike `clientMode`, the leader may change it
   * while the room is in its lobby (the server refuses once a draft has started, and clears every
   * ready flag when it allows it). A room record that could not be read leaves this false, which
   * draws the constructed table, the same direction `parseRoomView` defaults in.
   */
  const draftRoom = view?.gameType === 'draft';
  const draftStartedAt = game?.draftStartedAt ?? null;
  const members = view?.members ?? [];
  const allReady = podDealable(game?.pod?.seats, members);
  /** Your own readiness in a DRAFT room, as the ROOM says it. Not a latch. */
  const iAmReady = view?.you.ready === true;
  /**
   * Whether the table's settings are yours: the room record's caller-scoped `you.leader` or the table
   * view's, the same fact from the same server. Either arriving is enough (a draft room has no table,
   * and an unread room record must not take the control off the leader of a table that answered).
   */
  const iAmLeader = view?.you.leader === true || table?.you.leader === true;
  /** The member the room names as its leader, when the room said who is in it. */
  const leaderMember = members.find((m) => m.id === view?.leader) ?? null;
  // The formats and the decks, for a constructed table only: a draft room has no deck to hold.
  // NOT gated on the room record having answered: the read starts at mount, so the deck picker is
  // not a round trip later in every constructed room. `draftRoom` flipping true drops the answer
  // instead, so no picker is assembled and no legality sweep (`picking`) runs.
  //
  // No pool and no deck is chosen here: the room's is the pool, and choosing a deck is what loads
  // it, so a default would load a deck nobody picked and make Ready live on arrival.
  const catalogue = useLoad<Loaded>(
    draftRoom ? null : () => Promise.all([client.formats(), client.decks()]).then(([formats, decks]) => ({ formats, decks })),
    [client, draftRoom],
  );
  const loaded = catalogue.value ?? warm?.catalogue ?? null;
  const loadError = catalogue.error;
  /** The pool the TABLE is on: the room's, or the newest one until the room has said (never `formats[0]`, the oldest). */
  const poolId = game !== null && game.format !== '' ? game.format : newestFormat(loaded?.formats ?? []);
  /** The pool's own catalogue row: its name, and for an era its set list. */
  const poolFormat = loaded?.formats.find((f) => f.id === poolId) ?? null;
  /** Free play: every library deck, whatever its era, and the player's own, searched by each player for themselves. */
  const freePlay = game?.mode === 'freeplay';
  const handSmoothing = view?.settings.handSmoothing ?? DEFAULT_ROOM_SETTINGS.handSmoothing;
  /**
   * The mode and options the leader last asked for, from the ask until the room answers: the mode's
   * controls hold it rather than spring back to the room's for the round trip and then jump forward
   * (as `ClassicOptions` holds its year). A refusal clears it, and the controls are back on the room's.
   */
  const [askedMode, setAskedMode] = useState<RoomMode | null>(null);
  const shown: RoomMode | null = askedMode ?? (game?.mode == null ? null : ({ mode: game.mode, modeOptions: game.modeOptions } as RoomMode));
  /** All Random's options once its pool is chosen (`parseRoomView` parses mode and options together). */
  const randomOptions = shown?.mode === 'random' ? shown.modeOptions : null;
  /**
   * Tournament mode (`docs/planning/tournament-mode-plan.md`): a Constructed
   * room plays a Swiss pod of its own mode, the same `RoomView.pod` a draft
   * room's does. `tournamentDecks` only matters once `tournament` is on.
   */
  const tournament = view?.settings.tournament === true;
  const clock = view !== null && view !== undefined && clockOn(view.settings, view.gameType);
  const tournamentDecks = view?.settings.tournamentDecks ?? DEFAULT_ROOM_SETTINGS.tournamentDecks;
  const pod: PodView | null = game?.pod ?? null;
  /** The pod's seats are still open — Tournament/Decks are the leader's, and seats, AI and Lock all act. */
  const tournamentLobby = tournament && pod !== null && pod.phase === 'lobby';
  /** Seats are locked: the bracket, standings and "your table" replace the lobby's seats entirely. */
  const tournamentRounds = tournament && pod !== null && (pod.phase === 'rounds' || pod.phase === 'done');
  /*
   * The tournament's rounds: my own table (if any) in the CURRENT round.
   * Computed here (ahead of the deck/table reads below) so a Gauntlet
   * tournament's own state effect, further down, can scope its reads to it.
   */
  const myTournamentTable: SharedRoomTable | undefined = myCurrentTable(pod, view?.tables ?? [], view?.you.id ?? null);
  /** A tournament Gauntlet table is scoped by this id; a non-tournament one reads `undefined` (the room's first table), same as before. */
  const gauntletTableId = tournament ? myTournamentTable?.id : undefined;


  // The room's table, on the room's feed through the one room read loop (`followRoomRead`).
  //
  // Entering a room joins it. The server answers a non-member's table read exactly as it answers a
  // missing room (`tableFor`: a different answer would tell an outsider which rooms exist), so a
  // read that is refused joins once, then reads again: that is what makes an invite link, a refresh
  // or a second browser a membership. Only once, and only for a refusal: a locked room refuses the
  // join too, and retrying it on every read is a rate-limit trip and a password guessing loop.
  //
  // A draft room runs this too: its invite link is the only link there is, and the table route is
  // not game-type gated, so its (empty) table read is a real answer and its join a real join.
  //
  // A refused join raises the room record's password gate (`refuse`); a password submitted there
  // is this read's next attempt.
  const { attempt, sentPassword, refuse } = roomJoin;
  useEffect(
    () =>
      followRoomRead({
        feed,
        key: roomId,
        reads: tableReads,
        read: () => client.table(roomId),
        land: (outcome, joined) => {
          if (outcome.ok) {
            setTable(outcome.table);
            setTableError(null);
            // Proof enough that this tab is a member, whether the join below just went through or the
            // viewer already was one: it is what tells the app the room's chat may mount (`markJoined`).
            markJoined(roomId);
            return false;
          }
          // Joined already, so this refusal is something else (a room since gone, a read that raced
          // the write): it is shown, and the read keeps following a member who is genuinely in the room.
          if (joined) setTableError(outcome.error);
          return !joined;
        },
        join: () => rooms.join(roomId, sentPassword === '' ? undefined : sentPassword),
        onRefused: (join) => {
          const refused = refuse(join);
          if (refused !== null) setTableError(refused);
        },
      }),
    [client, rooms, roomId, feed, attempt, sentPassword, refuse, tableReads],
  );

  const players = table?.players ?? [];
  const mine = players.find((p) => p.you) ?? null;
  /** The deck I hold in this room, whether or not this table seats me: the only deck this screen is ever told about. */
  const myDeck = table?.you.deck ?? null;
  /** Your own deck's verdict. */
  const myLegal = myDeck?.legal === true;
  const matchId = table?.room.matchId ?? null;
  const full = players.length >= (table?.room.seats ?? 2);
  /** I hold a seat (with or without a deck): sitting is its own act. */
  const seated = table?.you.player === true;
  /**
   * Tournament: am I seated in the POD (`pod.seats`), never the 1v1 table. Nothing seats a
   * tournament entrant at the 1v1 table (`seated`), so a tournament's Ready reads this instead.
   */
  const podSeated = tournament && pod !== null && view !== null && pod.seats.some((s) => s?.memberId === view.you.id);
  /** Watching, not playing: in an open tournament, no pod seat (its entrants); anywhere else, no seat at a full table. */
  const spectating = table !== null && (tournamentLobby ? !podSeated : !seated && full);
  /** Nobody stands up: a match is live, or both players are ready. */
  const tableLocked = table?.room.locked === true || (table?.room.matchId ?? null) !== null;
  // Ready already means a legal deck: the server refuses it without one.
  const bothReady = players.length === 2 && players.every((p) => p.ready);
  /** A start asked for or a match running: the table is no longer anyone's to change. */
  const underway = starting || matchId !== null;
  // An event's room seats nobody, and so holds nobody's deck, until shortly before the event.
  const seatsShutUntil = useSeatsShutUntil(view?.scheduledFor ?? null);
  /**
   * The room's Constructed mode, or null until the leader picks one. A room
   * record that could not be read leaves the mode unknown, and the table then
   * draws as Classic — the table it has always drawn without that record. It
   * starts nothing until the record lands (`startAs`, below).
   */
  const mode = game === null ? 'classic' : game.mode;
  /** The mode the controls draw: the leader's ask while it is in flight, else the room's. */
  const shownMode = askedMode?.mode ?? mode;
  const { gauntlet, gauntletEras, gauntletMove } = useGauntletRoom({ client, feed, roomId, mode, tournament, gauntletTableId, setActionError });
  /** Whether the player `players[index]` is ready: the Gauntlet keeps its own readiness (in that order), every other mode the table's. */
  const readyAt = (index: number): boolean => (mode === 'gauntlet' ? gauntlet?.ready[index] === true : players[index]?.ready === true);
  useRoomSounds(
    view === null
      ? null
      : {
          others: members.filter((m) => m.id !== view.you.id).map((m) => m.id).sort(),
          ready: [
            ...members.filter((m) => m.ready).map((m) => `member:${m.id}`),
            ...players.flatMap((p, seat) => (readyAt(seat) ? [`seat:${seat}:${p.name}`] : [])),
          ].sort(),
          readySource: `${mode}|${view.gameType}|${table !== null}|${gauntlet !== null}`,
        },
  );
  /**
   * What the leader may change now, as the server answers it (`RoomView.locks`: the same rule its
   * setters refuse with), so nothing on this screen is offered and then refused. My own start on its
   * way holds them too, a moment before the server's answer says so.
   */
  const locks = view?.locks ?? OPEN_ROOM_LOCKS;
  /** The mode and its options, with what the room plays: frozen by a Ready, a game, or a dealt pod. */
  const modeLocked = locks.mode !== null || underway;
  /** Tournament and its decks. */
  const eventLocked = locks.event !== null || underway;
  /** A draft room's bots play its Swiss beside the humans (`settings.botsPlay`), or only draft. */
  const botsPlay = view?.settings.botsPlay ?? DEFAULT_ROOM_SETTINGS.botsPlay;
  const deckEdits = view?.settings.deckEdits ?? DEFAULT_ROOM_SETTINGS.deckEdits;
  /** A room past one pod's seats drafts as several, whose bots never play (`draftEntrants`): Bots play has nothing to switch. */
  const severalPods = (game?.pod?.seats.length ?? 0) > POD_SEATS;
  /** The pool, and the match rules: frozen by a game or a dealt pod. */
  const formatLocked = locks.format !== null || underway;
  const rulesLocked = locks.rules !== null || underway;
  /** What the room plays: Constructed or Draft, as the create form named it. */
  const gameType: GameType = draftRoom ? 'draft' : CONSTRUCTED_GAME_TYPE;
  /** A draft room's type is the pod's once its deal is asked for. */
  const typeLocked = locks.gameType !== null || (draftRoom ? dealing : underway);
  // A Challenge's seat comes with its real player's list: nothing to pick, and Ready needs only the seat.
  const seatDeck = pod === null || view === null ? undefined : view.seatDecks?.[String(pod.seats.findIndex((s) => s?.memberId === view.you.id))];
  /** A Gauntlet room before its own read answers: whether its AI holds an empty seat, and whether it takes a Ready, is not known yet, so no empty seat is drawn and Ready waits. */
  const gauntletUnread = mode === 'gauntlet' && !tournament && gauntlet === null;
  /**
   * What stands between my seat and Ready: in Classic, a legal deck of my
   * own; in Gauntlet and All Random the room deals the decks, so only the seat
   * (and a Gauntlet only once its read has answered, before its draw or once it is decided).
   * A tournament's Gauntlet has no read between rounds, so its Ready is the pod's.
   */
  const canReady =
    seatDeck !== undefined
      ? podSeated
      : picksOwnDeck(mode)
        ? deckId !== '' && myLegal
        : mode === 'gauntlet'
          ? (tournament ? podSeated : seated && !gauntletUnread) && ['options', 'done'].includes(gauntlet?.phase ?? 'options')
          : tournament
            ? podSeated
            : seated;
  /**
   * The room's own table record (`@hadoku/shared`'s), for the SERIES it carries (`wins`, `games`,
   * `phase`), none of which `./tables.ts`'s own `RoomTable` (`table`, above) has. A plain constructed
   * 1v1 room is the one-table case, so this is `tables[0]`; a TOURNAMENT room never plays on
   * `tables[0]` once it locks (the lobby unseats it), so this reads the player's own CURRENT
   * tournament table (`myTournamentTable`) instead.
   */
  const myTable: SharedRoomTable | null = tournament ? (myTournamentTable ?? null) : (view?.tables[0] ?? null);
  /** Between games of my series: the room links to my table's page, where the sideboard step is (`TablePage`). */
  const mySideboarding = myTable !== null && myTable.matchId === null && myTable.series.phase === 'sideboarding';
  /** My table's one way on (`tableDoor.ts`), by my seat at it. */
  const mySeatAtTable = myTable === null ? null : seatAt(myTable, view?.you.id);
  const myDoor = myTable !== null && mySeatAtTable !== null ? tableDoor(myTable, view?.tableGames?.[myTable.id], mySeatAtTable) : null;
  /**
   * The route's table at its full-screen step (`…/table/<id>/sideboard`), for a player of it, in
   * every kind of room: between its games, or with the next one up and not yet entered. Any other
   * state of the table has no such step, and the address goes back to the table's page.
   */
  const stepTable = step === 'sideboard' && tableId !== undefined ? (view?.tables.find((t) => t.id === tableId) ?? null) : null;
  const stepSeat = stepTable === null ? null : seatAt(stepTable, view?.you.id);
  const stepDoor = stepTable !== null && stepSeat !== null ? tableDoor(stepTable, view?.tableGames?.[stepTable.id], stepSeat) : null;
  const atSideboard = stepDoor?.kind === 'sideboard' || stepDoor?.kind === 'enter';
  const noSuchStep = step !== undefined && tableId !== undefined && view !== null && !atSideboard;
  useEffect(() => {
    if (noSuchStep) navigate({ kind: 'room', roomId, tableId: tableId! }, { replace: true });
  }, [noSuchStep, roomId, tableId]);
  const streamed = modeRef.current === 'streamed';
  /** The room's name as soon as either read has it; the id is never a title. */
  const roomTitle = streamed ? view?.name : (table?.room.name ?? view?.name);
  /** The room answered with a refusal rather than a table: there is nothing more to wait for. */
  const settled = roomJoin.settled || tableError !== null;
  /** The empty seats Forge's AI is offered on: every one, while nobody but me is seated, as a pod offers it on every open seat. */
  const botSeats = players.every((p) => p.you) ? [0, 1].filter((seat) => !players.some((p) => p.seat === seat)) : [];
  /**
   * The AI holding that seat, if it does: a table's seats on the wire are its humans only
   * (`http/routes.ts`'s `tableView`), so a game against Forge's AI leaves the seat empty there. It is
   * the AI's while the table is locked to it — a live match with one person seated, or a Gauntlet
   * drawn against it and not yet decided — drawn as its own character (the Gauntlet's AI player,
   * else the room's `ai`), never as an open seat. A decided Gauntlet or a table between games offers
   * the seat again.
   */
  const roomAi = view === null ? undefined : roomAiOf(view);
  const gauntletAi = gauntlet?.players?.find((p) => p.memberId === null);
  const aiHolds = !tournament && players.length === 1 && (matchId !== null || (gauntletAi !== undefined && gauntlet?.phase !== 'done'));
  const aiSeat = aiHolds && botSeats.length === 1 ? { seat: botSeats[0]!, name: gauntletAi?.name ?? roomAi?.name ?? 'AI', avatarId: gauntletAi?.avatarId ?? roomAi?.avatarId } : null;
  /**
   * The table's two seats as the platform's seat strip draws them (`SeatList`, as a pod's are): the
   * AI holding one, an open one, or the member in it, found by id because two members may share a
   * name. My own seat is marked by `data-mine`, never in words beside my name, and carries no deck
   * line: the deck card shows the deck I chose, and Ready is what an unplayable one holds back.
   * Giving the seat back is the spectators' open slot beside the seats, not a button on it.
   */
  const tableSlots: SeatSlot[] = [0, 1].filter((seat) => !gauntletUnread || players.some((p) => p.seat === seat)).map((seat): SeatSlot => {
    const player = players.find((p) => p.seat === seat);
    const member = members.find((m) => m.id === view?.seats[seat]);
    if (aiSeat?.seat === seat) return { seat, occupant: { kind: 'bot', name: aiSeat.name, ...(typeof aiSeat.avatarId === 'string' ? { avatarId: aiSeat.avatarId } : {}) } };
    if (player === undefined) return { seat, occupant: { kind: 'open' } };
    const face = faceOf(member);
    return {
      seat,
      occupant: {
        kind: 'member',
        id: member?.id ?? '',
        name: player.name,
        ...(typeof face.id === 'string' ? { avatarId: face.id } : {}),
        ...(face.look === undefined ? {} : { look: face.look }),
        ready: readyAt(players.indexOf(player)),
        // The crown: mine when I lead; on another seat only when its member leads and I do not.
        leader: player.you ? iAmLeader : !iAmLeader && member === leaderMember,
        mine: player.you,
      },
    };
  });
  /**
   * The leader hands the room over from another player's seat, once the room's member list names
   * whoever sits there: a seat whose member has not been read yet draws no button that does nothing.
   */
  const othersSeated = tableSlots.flatMap(({ occupant }) => (occupant.kind === 'member' && !occupant.mine ? [occupant.id] : []));
  const handOver = othersSeated.length > 0 && othersSeated.every((id) => id !== '');
  /** My own seat's readiness: the Gauntlet's own, else the table's. */
  const myReady = mine !== null && readyAt(players.indexOf(mine));
  /**
   * Nothing of the room's own to draw yet: its skeleton instead. A draft room has no table to wait
   * on, but its lobby waits for the room to name me: the record can answer before the table read's
   * refusal sends my join, and a lobby drawn then offers seats the server would refuse. The skeleton
   * stands in until then; a refused join settles the room and says why instead.
   */
  const inRoom = view !== null && view.members.some((m) => m.id === view.you.id);
  const pending = !streamed && !settled && (!resolved || (draftRoom ? !inRoom : table === null));
  /** Which decks the room's tables seat (`seatedDecks`): a command zone's are the players' own, whatever the pool (`useRoomDeckOptions`). A draft's are its pool's. */
  const seats = seatedDecks(draftRoom ? null : view?.settings.ruleset);
  /** Whether the deck card is on the screen at all: nothing below asks for it otherwise. */
  const picking =
    !streamed && !draftRoom && picksOwnDeck(mode) && resolved && locked === null && table !== null && !spectating && loaded !== null;

  const { deckOptions, shownOptions, visibleOptions, eraOfDeck, deckFilter, setDeckFilter, myDeckOptions, deckRefOf, chosenRef } = useRoomDeckOptions({
    client,
    warmSweep: warm?.sweep,
    picking,
    freePlay,
    seats,
    loaded,
    poolId,
    readDeckRecords,
    myDecksStore,
    rand,
    deckId,
    setDeckId,
    setActionError,
  });
  /** Which list the grid is showing: the pool. A change of it is a switch, not a filter (`deckSwap.ts`). */
  const deckGrid = poolId;

  useMatchFollow({ podRoom: draftRoom || tournament, myTournamentTable, view, tableRead: table !== null, matchId, myTable });

  const startVsBot = (): void => {
    setStartRefusal(null);
    setStarting(true);
    startInto(client.startVsBot(roomId), setStartRefusal, setStarting);
  };

  // Both ready: either browser may ask, and the server answers one match to both. A draft room never
  // asks (the server refuses `startRoom` for it). A Gauntlet game starts the same way once both of
  // its decks are dealt ('playing'), against the AI through the AI's start. Each game of the series
  // asks once: the ask is cleared when a match ends.
  //
  // Which rule holds is the room's mode, so nothing is asked before this page has read the room
  // record itself: an unread room draws as Classic without being one, and the list's warm copy
  // (`../rooms/warm.ts`) may predate the leader's last change (`e2e/wyear-gauntlet-start.spec.ts`).
  const roomRead = view !== null && view !== warm?.view;
  const startAs: 'room' | 'ai' | null = !roomRead
    ? null
    : mode === 'gauntlet'
      ? gauntlet?.phase === 'playing'
        ? gauntlet.players?.some((p) => p.memberId === null) === true
          ? 'ai'
          : 'room'
        : null
      : bothReady
        ? 'room'
        : null;
  const lastMatch = useRef<string | null>(null);
  useEffect(() => {
    if (lastMatch.current !== null && matchId === null) asked.current = false;
    lastMatch.current = matchId;
  }, [matchId]);
  useEffect(() => {
    // Never for a tournament: `startRoom`/`startVsBot` with no table id act on
    // `tables[0]`, which a tournament room never plays — its own start is its
    // table page's (`TablePage.tsx`'s `useTableStart`).
    //
    // While `sideboarding` too: `bothReady` is the same per-player `ready` flag the sideboard step's
    // own Ready sets, and whoever readied first waits here for the other, so this room asks with
    // the step's own screen (the server joins the asks) and its player is walked in.
    if (tournament || draftRoom || startAs === null || matchId !== null || mine === null || asked.current) return;
    asked.current = true;
    setStarting(true);
    startInto(startAs === 'ai' ? client.startVsBot(roomId) : client.startRoom(roomId), setStartRefusal, setStarting);
  }, [tournament, draftRoom, startAs, matchId, mine, client, roomId]);

  /*
   * Every member ready: deal the draft. Either browser may ask and the server deals once (a room
   * already dealt answers with its view). The ref stops every re-read asking again while one ask is
   * in flight or refused; losing unanimity clears it, so the next unanimous Ready asks again.
   */
  useEffect(() => {
    if (!draftRoom || draftStartedAt !== null || locked !== null) return;
    if (!allReady) {
      askedDeal.current = false;
      return;
    }
    if (askedDeal.current) return;
    askedDeal.current = true;
    setDealing(true);
    rooms
      .start(roomId)
      .then((outcome) => {
        if (outcome.ok) {
          roomJoin.wrote(outcome.room);
          setDraftError(null);
        } else {
          setDraftError(outcome.message);
        }
        setDealing(false);
      })
      .catch((err: unknown) => {
        setDraftError(messageOf(err));
        setDealing(false);
      });
  }, [draftRoom, draftStartedAt, locked, allReady, dealAttempt, rooms, roomId]);

  // Your own choice, as the server holds it: the picker opens where you left it.
  // The deck only — the pool is the room's, and reading it back off a stored
  // choice would be this screen holding a second opinion about the table.
  useEffect(() => {
    const choice = myDeck?.choice ?? null;
    if (restored.current || choice === null) return;
    const { deck } = choice;
    if ('library' in deck) {
      restored.current = true;
      setDeckId(deck.library);
      return;
    }
    // A `{ dck }` hold is one of Free play's "My decks" — the only thing on this
    // screen that sends one — so the picker opens on the deck with those bytes.
    if (myDeckOptions === null) return;
    restored.current = true;
    const held = myDeckOptions.find((m) => m.dck === deck.dck);
    if (held !== undefined) setDeckId(held.option.value);
  }, [myDeck, myDeckOptions]);

  const apply = (outcome: TableOutcome): void => {
    if (outcome.ok) {
      tableReads.wrote();
      setTable(outcome.table);
      setActionError(null);
      return;
    }
    setActionError(outcome.error);
  };

  /**
   * One write to the table (a deck, Ready, a seat), queued behind a write in flight and answered with
   * the table as it now is or the server's own refusal, shown on the table's card.
   */
  const tableWrite = (call: () => Promise<TableOutcome>): void =>
    writes.send(() => {
      setActionError(null);
      return call()
        .then(apply)
        .catch((err: unknown) => setActionError(messageOf(err)));
    });

  /**
   * Hold a deck. There is no button: choosing is loading. No format goes with it: the room's pool is
   * the rules for both seats, and the server refuses a body that names one.
   */
  const loadDeckRef = (deck: DeckRef): void => tableWrite(() => client.loadDeck(roomId, deck));

  /** The deck dropdown moved: the table's deck is the one chosen. */
  const chooseDeck = (value: string): void => {
    const pick = chosenRef(value);
    if (pick === null) return;
    setDeckId(pick.chosen);
    loadDeckRef(pick.ref);
  };

  /**
   * One write to the room (its pool, its mode, a setting, a draft Ready), answered with the room as
   * it now is, which every other browser reads when the feed says the room moved, or the server's
   * own refusal, shown by `refused` (the table's card unless the write says otherwise); nothing local
   * has moved, so the screen still reads what the room is actually on. `settled` runs after either.
   */
  const writeRoom = (write: () => Promise<RoomOutcome>, settled?: () => void, refused: (message: string | null) => void = setActionError): void =>
    writes.send(() => {
      refused(null);
      return write()
        .then((outcome) => {
          if (!outcome.ok) {
            refused(outcome.message);
            return;
          }
          roomJoin.wrote(outcome.room);
        })
        .catch((err: unknown) => refused(messageOf(err)));
    }, settled);

  /** The LEADER moved the room's mode or its options; the controls hold the ask until the room answers. */
  const writeMode = (next: RoomMode): void => {
    setAskedMode(next);
    writeRoom(
      () => rooms.setRoomMode(roomId, next),
      () => setAskedMode((now) => (now === next ? null : now)),
    );
  };

  const choosePool = (value: string, settled?: () => void): void => {
    if (value !== poolId) writeRoom(() => rooms.setFormat(roomId, value), settled);
    else settled?.();
  };

  /** The LEADER flipped hand smoothing. */
  const toggleHandSmoothing = (): void => writeRoom(() => rooms.setSettings(roomId, { handSmoothing: !handSmoothing }));
  const toggleClock = (): void => writeRoom(() => rooms.setSettings(roomId, { clock: clock ? 'off' : 'on' }));
  const clockStart = { value: view?.settings.clockStart ?? DEFAULT_ROOM_SETTINGS.clockStart, onChange: (next: ClockStart) => writeRoom(() => rooms.setSettings(roomId, { clockStart: next })) };

  /** The LEADER flipped All Random's Lock decks; the pool rides along, the room's mode options being one write. */
  const toggleRandomLock = (): void => {
    if (randomOptions !== null) writeMode({ mode: 'random', modeOptions: { ...randomOptions, lock: !randomOptions.lock } });
  };

  /**
   * The LEADER flipped Tournament, or moved Decks between Locked and Each
   * round — both `PATCH /api/rooms/:id` with `{ settings }`, same as hand
   * smoothing. Any of the three modes may run a tournament
   * (`docs/planning/tournament-mode-plan.md`).
   */
  const toggleTournament = (on: boolean): void => writeRoom(() => rooms.setSettings(roomId, { tournament: on }));
  const chooseTournamentDecks = (decks: TournamentDecks): void => writeRoom(() => rooms.setSettings(roomId, { tournamentDecks: decks }));

  /** The LEADER picked the room's other type: it becomes that room, its mode unchosen and nobody ready. */
  const chooseGameType = (next: GameType): void => {
    if (next !== gameType) writeRoom(() => rooms.setGameType(roomId, next));
  };

  /** The LEADER picked a mode: the room moves to it with that mode's first options. */
  const chooseMode = (next: ConstructedMode): void => {
    if (next !== shownMode) writeMode(freshRoomMode(next));
  };

  /*
   * The pool moved under a deck we are holding, so the hold is re-sent.
   *
   * On EVERY browser, not only the leader's: the server clears both players'
   * readiness and stored verdict when the pool changes, because what they
   * readied with is not what the table is now. Re-sending is what puts a verdict
   * back on the screen — the one that names the offending card when the deck
   * does not survive the move — and the sweep above is what takes the deck off
   * the list when it does not.
   *
   * `seenPool` distinguishes a CHANGE from the first sighting. Arriving in a
   * room must not re-send: a `PUT …/deck` stands you down, so a reload would
   * silently un-ready a player who was ready.
   */
  useEffect(() => {
    if (!picking || poolId === '') return;
    const before = seenPool.current;
    seenPool.current = poolId;
    if (before === null || before === poolId) return;
    // `loadDeckRef` closes over `client` and `roomId`, which are this screen's own
    // props and do not change under it, so it is not a dependency.
    if (deckId === '') return;
    const ref = deckRefOf(deckId);
    if (ref !== null) loadDeckRef(ref);
  }, [picking, poolId, deckId]);

  const setReady = (ready: boolean): void => tableWrite(() => client.ready(roomId, ready));

  /**
   * Taking a seat, and giving it back. Joining the room seats you while a seat
   * is open (`room/lobby.ts`'s `#autoSeat`); after that an open seat sits you and
   * the spectators' open slot (`SpectatorRow`) gives it back. Choosing a deck
   * while unseated still seats you when a seat is free (the server's `PUT …/deck`
   * auto-sits), so Random then Ready still plays from no seat; the picker is withheld only
   * from someone the table has no seat for. The server refuses a stand-up once
   * both players are ready or the match is live (`room.locked`).
   */
  const sitDown = (seat: number): void => tableWrite(() => client.sit(roomId, undefined, seat));
  /** The leader hands the room to another member; the room's feed carries the new crown. */
  const leaderAsk = useLeaderAsk(
    (id) => members.find((m) => m.id === id)?.name,
    (memberId) => {
      setActionError(null);
      void passRoomLeader(roomId, memberId).then((outcome) => {
        if (!outcome.ok) setActionError(outcome.message);
      });
    },
  );
  const makeLeader = leaderAsk.ask;

  const standUp = (): void => tableWrite(() => client.stand(roomId));

  /**
   * Readiness in a DRAFT room: the room's own (`POST /api/rooms/:id/ready`), not the table's, which
   * is about a deck. The answer is the whole room with its caller-scoped `you`, so the toggle's label
   * comes off the room, not off a latch. A refusal shows on the draft lobby, beside its Ready.
   */
  const setDraftReady = (ready: boolean): void => writeRoom(() => rooms.ready(roomId, ready), undefined, setDraftError);

  const entrants = entrantLookup(pod, members);
  const tNameOf = (id: string): string => entrants.names[id] ?? id;
  const tAvatarOf = (id: string): Face => entrants.avatars[id] ?? NO_FACE;


  const { tDeckPicking, tNeedsDeck, tDeckId, chooseTournamentTableDeck } = useTournamentTable({ client, roomId, myTournamentTable, mode, tournamentDecks, chosenRef });

  /** What holds my tournament table's next game: this round's own deck pick, or Gauntlet's flow until its `playing`. */
  const tCanStart = !tNeedsDeck && (mode !== 'gauntlet' || gauntlet?.phase === 'playing');

  const queuePlace = useQueuePlace(starting && matchId === null, client.queuePlace);
  const startState = startStateText(starting, matchId, queuePlace);
  /** From a series' second game on (or between two), a plain room draws my table as its card, with the table's one way on. */
  const myDoorCard = mode !== 'gauntlet' && !spectating && myDoor !== null && myTable !== null && (mySideboarding || myTable.series.games.length > 0) && players.some((p) => p.you);
  /** Back in the room by choice while the game goes on: the way into it again. */
  const matchDoor = matchId === null ? null : doorGo(myDoor?.kind === 'enter' || myDoor?.kind === 'return' ? myDoor : { kind: 'watch', matchId }, roomId, myTable?.id ?? '', 'room-match-link');
  /** One way in: where my table's card is drawn (`myDoorCard`), the card is it, and this is not drawn too. */
  const matchLink = matchDoor !== null && !myDoorCard && <GoLink go={matchDoor} className="lobby__go" />;
  /** Classic's pool: the leader's tabs and year, or the pool as text for everybody else. Only where the room seats decks without a command zone: no era narrows a command zone's. */
  const classicOptions = shownMode === 'classic' && seats.plain && loaded !== null && (
    <ClassicOptions formats={loaded.formats} poolId={poolId} leader={iAmLeader} disabled={formatLocked} onPool={choosePool} />
  );
  /**
   * Classic's pool sits in the deck card under its filter row, where Free play's shelves sit, so both
   * modes choose a format beside the decks it narrows, wherever the room draws that card. Anywhere it
   * does not (a spectator, a series' table card, a tournament's lobby, hub or table page) it stays on
   * the mode's line, so the leader can always reach it.
   */
  const poolWithDecks = tableId === undefined && !tournamentLobby && !tournamentRounds && !spectating && !myDoorCard;
  const startRefused = startRefusal !== null && (
    <div className="ct-error" role="alert" data-testid="start-refused">
      <p>{startRefusal}</p>
      <button
        type="button"
        data-testid="start-retry"
        onClick={() => {
          asked.current = false;
          setStartRefusal(null);
        }}
      >
        Try again
      </button>
    </div>
  );

  /** The Gauntlet's board, `tableId`'s in a tournament, else the room's own table's; every move on it goes through `gauntletMove`. */
  const gauntletBoard = (board: GauntletView, tableId?: string): ReactNode => (
    <GauntletScreen
      view={board}
      faces={seatFaces(board, members)}
      onBan={(deck) => gauntletMove(() => client.gauntletAct(roomId, 'ban', deck, tableId))}
      onPick={(deck) => gauntletMove(() => client.gauntletAct(roomId, 'pick', deck, tableId))}
      onChoose={(deck) => gauntletMove(() => client.gauntletChoose(roomId, deck, tableId))}
    />
  );
  /**
   * A Gauntlet tournament table's own board — its table page's slot. Nobody sits or stands here (the pod's pairing
   * fixed the two seats): before the draw, the table page's own seats and my Ready (`tGauntletReady`); from the
   * reveal on, the Gauntlet's board at `gauntletTableId`.
   */
  const tGauntletReady: TableReady | undefined =
    mode === 'gauntlet' && myTournamentTable !== undefined && gauntlet !== null && gauntlet.phase === 'options'
      ? { seats: gauntlet.ready, disabled: false, onReady: (ready) => gauntletMove(() => client.gauntletReady(roomId, ready, undefined, gauntletTableId)) }
      : undefined;
  const tGauntletBoard =
    mode === 'gauntlet' && myTournamentTable !== undefined && gauntlet !== null && gauntlet.phase !== 'options' ? (
      <section className="lobby__card" data-testid="tournament-gauntlet">
        {gauntletBoard(gauntlet, gauntletTableId)}
      </section>
    ) : undefined;

  /** A refused write, in the server's own words, on the card the room's settings are drawn on. */
  const refusedWrite = actionError !== null && (
    <p className="ct-error" role="alert" data-testid="table-error">
      {actionError}
    </p>
  );
  /** A draft room before its deal: drawn only once the room has let me in (a locked room asks for its password first). */
  const draftLobby = (): ReactNode =>
      locked === null && (
        <>
          <section className="lobby__card">
            <RoomHeader gameType={gameType} typeDisabled={!iAmLeader || typeLocked} onGameType={chooseGameType} />
            {refusedWrite}
          </section>
          <DraftLobby
            roomId={roomId}
            pod={game?.pod ?? null}
            members={members}
            here={view?.here}
            leaderId={view?.leader ?? ''}
            myId={view?.you.id ?? ''}
            scheduledFor={view?.scheduledFor ?? null}
            tournament={tournament}
            iAmReady={iAmReady}
            allReady={allReady}
            dealing={dealing}
            error={draftError}
            onReady={setDraftReady}
            onRetry={() => {
              askedDeal.current = false;
              setDraftError(null);
              setDealAttempt((n) => n + 1);
            }}
          />
        </>
      );
  /** Free play's search and grid, wherever this screen picks a deck: the table's, a pod's lobby, a tournament round's. */
  const freePlayPicker = (value: string, disabled: boolean, onChoose: (value: string) => void): ReactNode => (
    <FreePlayPicker options={deckOptions} eraOfDeck={eraOfDeck} value={value} disabled={disabled} onChoose={onChoose} rand={rand} />
  );
  /** The constructed table's settings card: what it plays, its mode and the mode's options. */
  const constructedSetup = (): ReactNode => (
      <>
        {loadError !== null && (
          <p className="ct-error" role="alert" data-testid="tables-load-error">
            Could not load the formats and decks: {loadError}
          </p>
        )}
        {table !== null && (
          <section className="lobby__card">
            {/* The room's type and its event above its mode, so the mode and its options keep their
                one line. Tournament applies across every mode and is offered once a mode is chosen. */}
            <RoomHeader
              gameType={gameType}
              typeDisabled={!iAmLeader || typeLocked}
              onGameType={chooseGameType}
              event={mode === null ? undefined : { tournament, disabled: !iAmLeader || eventLocked, onChange: toggleTournament }}
            />
            <div className="lobby__modeline">
              <ModeRow mode={shownMode} disabled={!iAmLeader || modeLocked} onChoose={chooseMode} />
              {!poolWithDecks && classicOptions}
              {shown?.mode === 'gauntlet' && gauntletEras !== null && (
                <GauntletOptions
                  eras={gauntletEras}
                  options={shown.modeOptions}
                  leader={iAmLeader}
                  disabled={modeLocked}
                  onChange={(options) => writeMode({ mode: 'gauntlet', modeOptions: options })}
                />
              )}
              {shownMode === 'random' && (
                <AllRandomOptions
                  // The pair parsed together (`parseRoomView`), so an All Random room's options carry its pool.
                  value={randomOptions?.pool ?? null}
                  disabled={!iAmLeader || modeLocked}
                  onChange={(pool) => writeMode({ mode: 'random', modeOptions: { ...randomOptions, pool } })}
                />
              )}
            </div>
            {refusedWrite}
          </section>
        )}
      </>
    );
  /** The constructed table itself: its seats and deck card, a tournament's lobby or rounds, or a table's page. */
  const constructedTable = (): ReactNode =>
      table === null ? null : (
        <>
          {mode !== null && tournamentLobby ? (
            <PodLobby
              testId="tournament-lobby"
              roomId={roomId}
              pod={pod}
              members={members}
              here={view?.here}
              leaderId={view?.leader ?? ''}
              myMemberId={view?.you.id ?? null}
              fieldFixed={view?.locks.gameType === 'historical'}
              scheduledFor={view?.scheduledFor ?? null}
              tournament
              iAmReady={iAmReady}
              readyDisabled={!canReady}
              onReady={setDraftReady}
            >
              {spectating ? null : freePlay && loaded !== null && seatDeck === undefined ? (
                freePlayPicker(deckId, underway || seatsShutUntil !== null, chooseDeck)
              ) : picksOwnDeck(mode) && loaded !== null && (
                <DeckChooser
                  options={seatDeck === undefined ? (visibleOptions ?? []) : (shownOptions ?? []).filter((o) => o.value === seatDeck)}
                  empty={shownOptions !== null && (!seats.plain || shownOptions.length > 0) ? 'No decks' : undefined}
                  value={seatDeck ?? deckId}
                  disabled={deckOptions === null || underway || seatDeck !== undefined || seatsShutUntil !== null}
                  pending={shownOptions === null}
                  pendingTiles={ROOM_SKELETON_TILES}
                  swapKey={deckGrid}
                  onChoose={chooseDeck}
                />
              )}
            </PodLobby>
          ) : mode !== null && tournamentRounds ? (
            tableId !== undefined ? (
              <TablePage
                roomId={roomId}
                pod={pod!}
                table={view?.tables.find((t) => t.id === tableId)}
                myMemberId={view?.you.id ?? null}
                nameOf={tNameOf}
                avatarOf={tAvatarOf}
                canStart={tCanStart}
                game={tableId === undefined ? undefined : view?.tableGames?.[tableId]}
                ready={tGauntletReady}
                away={view?.away}
              >
                {tDeckPicking && loaded !== null && freePlay ? (
                  freePlayPicker(tDeckId, false, chooseTournamentTableDeck)
                ) : tDeckPicking && loaded !== null && (
                  <DeckChooser
                    options={visibleOptions ?? []}
                    empty={shownOptions !== null && (!seats.plain || shownOptions.length > 0) ? 'No decks' : undefined}
                    value={tDeckId}
                    disabled={deckOptions === null}
                    pending={shownOptions === null}
                    pendingTiles={ROOM_SKELETON_TILES}
                    swapKey={deckGrid}
                    onChoose={chooseTournamentTableDeck}
                  />
                )}
                {tGauntletBoard}
              </TablePage>
            ) : (
              <RoomHub
                roomId={roomId}
                pod={pod!}
                tables={view?.tables ?? []}
                games={view?.tableGames}
                myMemberId={view?.you.id ?? null}
                nameOf={tNameOf}
                avatarOf={tAvatarOf}
                leaderId={view?.leader ?? ''}
              />
            )
          ) : mode !== null && tableId !== undefined ? (
            <TablePage
              roomId={roomId}
              pod={null}
              table={view?.tables.find((t) => t.id === tableId)}
              myMemberId={view?.you.id ?? null}
              nameOf={tNameOf}
              avatarOf={tAvatarOf}
              canStart={false}
                game={tableId === undefined ? undefined : view?.tableGames?.[tableId]}
            />
          ) : (
            mode !== null && (
            <>
          <section className="lobby__card">
            {/* Where the table stands sits on its heading's line, which has the
                width to spare: a line added under the seats comes off the room's height. */}
            <div className="lobby__deckhead">
              <h2>At the table</h2>
              {startState !== null && (
                <p className="lobby__note" data-testid="start-state">
                  {startState}
                </p>
              )}
              {seatsShutUntil !== null && <SeatsOpenNote opensAt={seatsShutUntil} />}
              {matchLink}
            </div>
            {/* Drawn as a draft room draws its seats. */}
            <div className="table-sides">
              <div className="table-side">
                <h3 className="table-side__heading">Players</h3>
                {/* Sitting is its own act, in the seat pressed; seated, it moves me there, as a pod's seats do. Dead once the table is locked or a match is under way. */}
                <SeatList
                  className="pod-seats--table table-seats"
                  slots={tableSlots}
                  iLead={iAmLeader}
                  // The table's two seats are its whole field: none is grown, closed or handed to the AI by the leader.
                  fieldFixed
                  shut={tableLocked || underway || seatsShutUntil !== null}
                  realSeatCount={2}
                  mySeat={mine?.seat ?? null}
                  onSit={sitDown}
                  {...(iAmLeader && handOver ? { onMakeLeader: makeLeader } : {})}
                  openAction={(seat) =>
                    // Forge's AI takes an empty seat while nobody else is seated, offered to whoever is seated, leader
                    // or not, live once my deck is legal; the server plays a library deck legal in the room's pool —
                    // or, where the room seats command decks, one of mine (its own pick, or Random beside it).
                    botSeats.includes(seat) && (
                      <>
                        <ActionButton
                          action="vs-bot"
                          className="pod-seats__action ct-action"
                          data-testid="play-vs-bot"
                          aria-label="Play the AI"
                          disabled={!canReady || underway}
                          onPress={mode === 'gauntlet' ? () => gauntletMove(() => client.gauntletReady(roomId, true, true)) : startVsBot}
                        >
                          <span className="ct-action__label">AI</span>
                        </ActionButton>
                        {/* A held pick stays shown where the room no longer seats command decks, so it can go back to Random. */}
                        {(seats.command || (table?.you.aiDeck ?? null) !== null) && mode !== 'gauntlet' && (
                          <AiDeckPicker
                            current={table?.you.aiDeck ?? null}
                            offer={seats.command}
                            disabled={tableLocked || underway}
                            onPick={(dck) => tableWrite(() => client.pickAiDeck(roomId, dck === null ? null : { dck }))}
                          />
                        )}
                      </>
                    )
                  }
                  mineAction={
                    // My own seat's ready state is the button that sets it.
                    mine !== null && (
                      <ActionButton
                        action={myReady ? 'unready' : 'ready'}
                        className="pill pill--button"
                        data-testid="ready-toggle"
                        data-state={myReady ? 'yes' : 'no'}
                        data-mark={myReady ? 'tick' : 'ring'}
                        aria-pressed={myReady}
                        disabled={!canReady || underway}
                        onPress={() => (mode === 'gauntlet' ? gauntletMove(() => client.gauntletReady(roomId, !myReady)) : setReady(!mine.ready))}
                      >
                        <svg className="pill__mark" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
                          {myReady ? <path d={TICK} /> : <circle cx="6" cy="6" r="3.4" />}
                        </svg>
                        {myReady ? 'ready' : 'not ready'}
                      </ActionButton>
                    )
                  }
                />
              </div>
              <SpectatorRow
                spectators={membersHere(members, view?.here, view?.you.id ?? null).filter((m) => !view?.seats.includes(m.id))}
                myId={view?.you.id ?? null}
                leaderId={view?.leader ?? ''}
                {...(seated ? { onWatch: standUp } : {})}
                {...(iAmLeader ? { onMakeLeader: makeLeader } : {})}
                watchDisabled={tableLocked || underway}
              />
            </div>
            {startRefused}
          </section>

          {mode === 'gauntlet' ? (
            // The board between games too, from the choice onward: the room stays the screen the choice
            // was made on, straight into the next game with no screen between, and the start, its
            // refusal and the way back into a live game are the table's, above it, as in every mode.
            gauntlet !== null && gauntletBoard(gauntlet)
          ) : spectating ? null : game?.scenarioPicker === true ? (
            // The scenario picker room's board is the one picked here, which starts it against the AI.
            <section className="lobby__card lobby__decks">
              <ScenarioPicker roomId={roomId} rooms={rooms} current={game.scenarioName ?? null} disabled={underway} onPicked={startVsBot} />
            </section>
          ) : myDoorCard ? (
            // From a series' second game on, the room's table is its card (`TableCard.tsx`) and the table's one way on.
            <TableCard
              testId="room-table-card"
              tableId={myTable!.id}
              players={[myTable!.players[0]?.memberId ?? '', myTable!.players[1]?.memberId ?? AI_SEAT]}
              nameOf={(id) => (id === AI_SEAT ? (roomAi?.name ?? tNameOf(id)) : tNameOf(id))}
              avatarOf={(id) => (id === AI_SEAT ? { id: roomAi?.avatarId ?? null } : tAvatarOf(id))}
              myMemberId={view?.you.id ?? null}
              series={{ length: myTable!.series.length, wins: myTable!.series.wins, played: myTable!.series.games.length, phase: myTable!.series.phase }}
              matchId={myTable!.matchId}
              game={view?.tableGames?.[myTable!.id]}
              go={doorGo(myDoor, roomId, myTable!.id, 'room-table-link')}
              onAbandon={() => resolveTable('abandon', roomId, myTable!.id)}
            />
          ) : !picksOwnDeck(mode) ? null : loaded === null ? (
            loadError === null && <DeckCardSkeleton />
          ) : freePlay ? (
            <section className="lobby__card lobby__decks">{freePlayPicker(deckId, underway || seatsShutUntil !== null, chooseDeck)}</section>
          ) : (
              <section className="lobby__card lobby__decks">
                {/* The sets a Standard era is made of, as symbols (an eternal format's forty-odd sets
                    draw none), and beside them the deck grid's filters. */}
                <div className="lobby__setsrow">
                  {poolFormat !== null && isEra(poolFormat) && poolFormat.family === 'standard' && <PoolSets format={poolFormat} />}
                  <DeckFilterBar filter={deckFilter} onChange={setDeckFilter} />
                  {/* Random is a button and not one of the tiles because it is not a
                      state a deck can be in: it resolves to one of the decks on offer,
                      and the chooser then reads that deck (`chooseDeck`). */}
                  <button
                    type="button"
                    className="deckpick__random"
                    data-testid="deck-random"
                    data-deck-id={RANDOM_DECK}
                    disabled={deckOptions === null || underway}
                    onClick={() => chooseDeck(RANDOM_DECK)}
                  >
                    Random
                  </button>
                </div>
                {classicOptions && <div className="lobby__formatrow">{classicOptions}</div>}

                {/* Only the decks the room's pool offers, and the pool's
                    answer is the gate's. Disabled until it has answered: an
                    option list assembled before the answer would offer decks
                    the pool does not have. */}
                <span className="lobby__field lobby__field--hidden" id="deck-mine-label">
                  You play
                </span>
                <DeckChooser
                  options={visibleOptions ?? []}
                  empty={shownOptions !== null && (!seats.plain || shownOptions.length > 0) ? 'No decks' : undefined}
                  value={deckId}
                  disabled={deckOptions === null || underway || seatsShutUntil !== null}
                  pending={shownOptions === null}
                  pendingTiles={ROOM_SKELETON_TILES}
                  swapKey={deckGrid}
                  onChoose={chooseDeck}
                />
              </section>
          )}
            </>
            )
          )}
        </>
      );
  /**
   * A table's sideboard step is its own full screen, in every kind of room (a draft pod's too): the
   * in-game step's own panel in the match's own frame, with nothing of the room around it, never
   * squeezed into what is left of a pod's table page.
   */
  if (!streamed && atSideboard && stepTable !== null && locked === null) {
    return (
      // The match's own frame (`MatchScreen.tsx`'s `.shell.shell--match`, one viewport tall), so
      // `.table-sideboard-frame` fills it as `.live` does and the panel is the in-game one's size.
      <div className="shell shell--match" data-testid="table-sideboard-page">
        <TableSideboard key={`${stepTable.id}:${stepTable.series.games.length}`} roomId={roomId} tableId={stepTable.id} refresh={view} tables={client} game={view?.settings.ruleset?.game} />
      </div>
    );
  }
  if (!streamed && draftRoom && draftStartedAt !== null && locked === null) {
    return <PodScreen draftId={roomId} tableId={tableId} makeTransport={makeTransport} podSource={podSource} roomPhase={game?.pod?.phase} />;
  }

  return (
    <RoomShell
      shellRef={shellRef}
      dataMembers={view?.members.length ?? undefined}
      roomTitle={roomTitle}
      titleAside={!streamed && view?.scheduledFor != null && <RoomSignups roomId={roomId} members={view.members.length} here={view.here} />}
      settled={settled}
      // Leaving a running event drops me from it: Leave says so and asks once more, and only that press drops.
      leave={() => rooms.leave(roomId, { drop: leavingDrops(pod, view?.you.id ?? null) })}
      leaveAsks={leavingDrops(pod, view?.you.id ?? null) ? 'Leave tournament' : undefined}
      streamed={streamed}
      resolved={resolved}
      pending={pending}
      pendingBody={<RoomSkeleton />}
      streamedBody={<StreamedSeats roomId={roomId} members={view?.members ?? []} streamFetch={streamFetch} />}
      streamedSubLine={
        // A streamed room says so under its name: it is not our table. Ours needs no line.
        <p className="shell__sub" data-testid="room-client-mode">
          Forge’s full client
        </p>
      }
      headerTools={
        <>
          {/* Room settings, beside Close: a draft room's before its deal, a constructed room's once a mode is chosen. */}
          {!streamed && resolved && draftRoom && (
            <MatchRules
              leader={iAmLeader}
              disabled={dealing}
              handSmoothing={{ on: handSmoothing, onToggle: toggleHandSmoothing }}
              clock={{ on: clock, onToggle: toggleClock }}
              clockStart={clockStart}
              pickTimer={{ value: view?.settings.pickTimer ?? DEFAULT_ROOM_SETTINGS.pickTimer, onChange: (pickTimer) => writeRoom(() => rooms.setSettings(roomId, { pickTimer })) }}
              draftBots={{ value: view?.settings.draftBots ?? DEFAULT_ROOM_SETTINGS.draftBots, onChange: (draftBots) => writeRoom(() => rooms.setSettings(roomId, { draftBots })) }}
              botsPlay={severalPods ? undefined : { on: botsPlay, locked: eventLocked, onToggle: () => writeRoom(() => rooms.setSettings(roomId, { botsPlay: !botsPlay })) }}
              deckEdits={{ on: deckEdits, locked: eventLocked, onToggle: () => writeRoom(() => rooms.setSettings(roomId, { deckEdits: !deckEdits })) }}
              ruleset={{ value: view?.settings.ruleset ?? null, locked: eventLocked, commandZone: true, onChange: (ruleset) => writeRoom(() => rooms.setSettings(roomId, { ruleset })) }}
            />
          )}
          {!streamed && resolved && !draftRoom && table !== null && mode !== null && (
            <MatchRules
              leader={iAmLeader}
              disabled={rulesLocked}
              handSmoothing={picksOwnDeck(mode) ? { on: handSmoothing, onToggle: toggleHandSmoothing } : undefined}
              lockDecks={shownMode === 'random' && randomOptions !== null ? { on: randomOptions.lock === true, locked: modeLocked, onToggle: toggleRandomLock } : undefined}
              // A Gauntlet's decks are each table's own draw: it has none to lock (the server reads it per-round).
              tournamentDecks={tournament && mode !== 'gauntlet' ? { value: tournamentDecks, locked: eventLocked, onChange: chooseTournamentDecks } : undefined}
              clock={{ on: clock, onToggle: toggleClock }}
              clockStart={clockStart}
              ruleset={{ value: view?.settings.ruleset ?? null, locked: eventLocked, commandZone: picksOwnDeck(mode), onChange: (ruleset) => writeRoom(() => rooms.setSettings(roomId, { ruleset })) }}
            />
          )}
          {tournamentRounds && view?.you.id !== undefined && pod.drafters.includes(view.you.id) && <RoomDeck roomId={roomId} />}
          {!streamed && iAmLeader && <CloseRoom roomId={roomId} rooms={rooms} resettable={draftStartedAt === null} />}
          <SettingsGear />
        </>
      }
      locked={locked}
      password={roomJoin.password}
      onPasswordChange={roomJoin.setPassword}
      onPasswordSubmit={() => {
        setTableError(null);
        roomJoin.submitPassword();
      }}
      roomMissingMessage={locked === null && table === null ? tableError : null}
    >
      {/* A draft room draws its lobby here, once the room names me (`inRoom`); its dealt pod is
          the full screen above, with no room around it. A constructed room draws its settings
          card, then its table. */}
      {draftRoom ? (
        inRoom && draftLobby()
      ) : (
        <>
          {constructedSetup()}
          {constructedTable()}
        </>
      )}
      {leaderAsk.sheet}
    </RoomShell>
  );
}

/** The line beside the table's heading, only while something is happening: who is waited on is the seats' own ready rings. */
function startStateText(starting: boolean, matchId: string | null, place: number | null): string | null {
  if (matchId !== null) return 'Match running — joining.';
  if (starting) return startingText(place);
  return null;
}

/** A start's answer, for every way this screen starts a match: into the match it made, or its refusal in words. */
function startInto(start: Promise<StartOutcome>, refuse: (sentence: string) => void, setStarting: (starting: boolean) => void): void {
  start
    .then((outcome) => {
      if (outcome.ok) {
        enterMatch(outcome.matchId, { sound: true, via: 'start' });
        return;
      }
      refuse(outcome.error);
      setStarting(false);
    })
    .catch((err: unknown) => {
      refuse(messageOf(err));
      setStarting(false);
    });
}

/*
 * The room before it has answered: its own layout in outline, the same cards at the same sizes, so
 * the loaded room replaces it without anything moving. No words: `aria-busy` says it is still coming.
 */
function RoomSkeleton() {
  return (
    <>
      <section className="lobby__card" data-testid="room-skeleton">
        <div className="lobby__deckhead">
          <span className="skeleton skeleton--heading" />
        </div>
        <ul className="pod-seats pod-seats--table table-seats">
          <li className="skeleton skeleton--seat" />
          <li className="skeleton skeleton--seat" />
        </ul>
      </section>
      <DeckCardSkeleton />
    </>
  );
}

/** The deck card before the catalogue has answered: its heading's row, the sets and filters, and tiles. */
function DeckCardSkeleton() {
  return (
    <section className="lobby__card lobby__decks" data-testid="deck-skeleton">
      <span className="skeleton skeleton--row" />
      <span className="skeleton skeleton--sets" />
      <div className="deckpick">
        <SkeletonTiles count={ROOM_SKELETON_TILES} />
      </div>
    </section>
  );
}

/** A room's deck card while it loads: twelve outlines. */
const ROOM_SKELETON_TILES = 12;

/** `#/play` with no room: the room list is where a match starts now. */
export function NoRoom() {
  return (
    <div className="shell" data-testid="constructed">
      <header className="shell__head">
        <h1 className="shell__title">Constructed</h1>
        <div className="shell__tools">
          <SettingsGear />
        </div>
      </header>
      <main className="lobby">
        <section className="lobby__card">
          <p data-testid="constructed-pointer">Constructed is played in a room.</p>
          <button
            type="button"
            className="lobby__go"
            data-testid="to-rooms"
            onClick={() => navigate({ kind: 'lobby' })}
          >
            See the rooms
          </button>
        </section>
      </main>
    </div>
  );
}

