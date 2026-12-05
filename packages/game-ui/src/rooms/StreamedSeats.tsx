/*
 * A streamed room's body: one seat per member, each seat one stream of the game's own desktop client,
 * running in a container per seat and served through the server's room-keyed `/stream/**` route.
 *
 * The seat number is the member's place in the room's own member list: the same order the server
 * hands out and the same number its stream route is keyed by. Nothing here draws any of a game's own
 * art: it is text, boxes and a frame, and the pixels inside the frame are the client's own.
 */
import { useEffect, useState } from 'react';

import { appBase, type Fetch } from '../http.ts';
import { PlayerName } from '../room/look.tsx';
import type { RoomViewBase } from './game-setup.ts';

/** How often a seat that has no stream yet asks again. */
const STREAM_PROBE_MS = 5000;

type StreamMember = RoomViewBase['members'][number];

/**
 * Where one seat's stream lives: the server's room-keyed stream route.
 *
 * One expression, in one file, on purpose: the path shape is a contract with the server's `stream/`
 * module and repointing it must stay a one-line edit. `base` is the app's deploy prefix, so this is
 * same-origin by construction and no host is ever written down here.
 */
export function streamRoot(roomId: string, seat: number, base: string = appBase()): string {
  const prefix = base === '' ? '/' : base;
  const root = prefix.endsWith('/') ? prefix : `${prefix}/`;
  return `${root}stream/${encodeURIComponent(roomId)}/${seat}/`;
}

/**
 * The page a seat actually shows, and probes.
 *
 * **Not the seat's root.** websockify answers `/` with its own DIRECTORY LISTING (`vnc.html`,
 * `vnc_lite.html`, a few folders): a 200 with no noVNC in it, so a seat pointed at the root would
 * frame a file listing and probe as unreachable forever with a healthy container behind it.
 * `e2e/streamed-live.spec.ts` drives a real container through this path.
 *
 * `path` tells noVNC where its websocket lives, RELATIVE to the origin and with no leading slash,
 * because the app is served under a base prefix. `autoconnect` so a player sees the client rather
 * than a Connect button; `resize=scale` so the 1280x800 desktop fits the seat it is drawn in.
 */
export function streamPath(roomId: string, seat: number, base: string = appBase()): string {
  const root = streamRoot(roomId, seat, base);
  const socket = `${root}websockify`.replace(/^\//, '');
  return `${root}vnc.html?path=${encodeURIComponent(socket)}&autoconnect=true&resize=scale`;
}

/**
 * A string that appears in noVNC's page and in nothing this app serves.
 *
 * The reachability probe below needs POSITIVE evidence, because a 200 proves nothing here: with no
 * containers the server's SPA fallback answers every `/stream/**` path with the app's own
 * `index.html` and HTTP 200, so `res.ok` is true for a stream that does not exist, and a frame on it
 * renders this app inside itself. Asking "does this look like noVNC" is false for our page, false for
 * an error page and false for no answer at all, and each of those gets the stated waiting state
 * instead of a frame that lies.
 */
export const STREAM_MARK = 'noVNC';

/** True only when the seat's page really is the stream's. Never throws. */
export async function streamReachable(url: string, fetchImpl: Fetch = (i, init) => fetch(i, init)): Promise<boolean> {
  let res: Response;
  try {
    res = await fetchImpl(url, { credentials: 'same-origin' });
  } catch {
    // Not reachable IS the answer this returns; there is nothing being
    // swallowed here, and the caller renders the waiting state either way.
    return false;
  }
  if (!res.ok) return false;
  try {
    return (await res.text()).includes(STREAM_MARK);
  } catch {
    return false;
  }
}

export function StreamedSeats({ roomId, members, streamFetch }: { roomId: string; members: readonly StreamMember[]; streamFetch?: Fetch | undefined }) {
  return (
    <section className="lobby__card streams" data-testid="room-streams">
      <h2>One screen each</h2>
      {members.length === 0 ? (
        <p className="lobby__note" data-testid="stream-nobody">
          Nobody has joined yet.
        </p>
      ) : (
        <ul className="streams__grid" data-testid="stream-seats">
          {members.map((member, seat) => (
            <StreamSeat key={member.id} roomId={roomId} seat={seat} member={member} streamFetch={streamFetch} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One seat's screen, or the honest reason there is not one.
 *
 * The frame is mounted only once the seat's page has been fetched and proved to be the stream's
 * (`streamReachable`). Anything else (no containers, a container still starting, the route not
 * there) is the stated waiting line. It is never a spinner: a spinner says "nearly", and until a
 * container exists nobody knows that. Once a seat is up it stays up and the probe stops.
 */
function StreamSeat({ roomId, seat, member, streamFetch }: { roomId: string; seat: number; member: StreamMember; streamFetch?: Fetch | undefined }) {
  const url = streamPath(roomId, seat);
  const [up, setUp] = useState(false);

  useEffect(() => {
    if (up) return;
    let live = true;
    const probe = (): void => {
      void streamReachable(url, streamFetch).then((ok) => {
        if (live && ok) setUp(true);
      });
    };
    probe();
    const timer = setInterval(probe, STREAM_PROBE_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [url, up, streamFetch]);

  return (
    <li className="streams__seat" data-testid="stream-seat" data-seat={seat}>
      <span className="streams__who" data-testid="stream-seat-who">
        <PlayerName name={member.name} />
      </span>
      {up ? (
        <iframe className="streams__frame" data-testid="stream-frame" title={`${member.name}’s screen`} src={url} />
      ) : (
        <p className="streams__waiting" data-testid="stream-waiting">
          No screen yet.
        </p>
      )}
    </li>
  );
}
