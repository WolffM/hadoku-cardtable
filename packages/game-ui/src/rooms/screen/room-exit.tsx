/*
 * Going home from a room, and leaving one: two different acts.
 *
 * - **Going home** (the page's top bar title, the chat toolbar's Home, any route change) only
 *   navigates. The player stays a member of the room, keeps their seat and their lead, and comes
 *   back to it as they left it. The operator, 2026-12-07, after a room they had walked out of by
 *   the title vanished from bomberman's list: going home must not leave the room. From 2026-11-24
 *   until then the title sent the room's `/leave` on its way home.
 * - **Leaving** is the room's own Leave (`RoomShell`'s head row, or a game's way out while that is
 *   hidden): the game's `/leave`, then home. Membership ends only by that `/leave`, a close or the
 *   idle sweep.
 *
 * **Where home is** is the host's (`RoomHomeProvider`). Standalone, the app's front page; inside
 * another site's page, whatever that site says. A host that supplies none (a slot whose room is the
 * host's own, like a watchparty room's game) gets no Leave button: the shell never assumes it owns
 * the page or the URL.
 */
import { createContext, useContext, type AnchorHTMLAttributes } from 'react';

/** Where the viewer goes when they go home or have left. `null`: this host has no "home". */
export type RoomHome = (() => void) | null;

const RoomHomeContext = createContext<RoomHome>(null);

/** The host's own way home, for every room shell below it. */
export const RoomHomeProvider = RoomHomeContext.Provider;

export function useRoomHome(): RoomHome {
  return useContext(RoomHomeContext);
}

/** The game's `/leave` for the room on screen; whatever it answers, the viewer goes home after. */
export type LeaveRoom = () => Promise<unknown>;

/**
 * Leave with `leave`, then `home`, whatever the leave answered: a refusal (the room was closed under
 * you, say) still takes you where you asked to go, and a throw still goes home before it reaches
 * the caller. With no `leave`, `home` alone.
 */
export function leaveThenHome(leave: LeaveRoom | undefined, home: () => void): Promise<void> {
  if (leave === undefined) {
    home();
    return Promise.resolve();
  }
  return leave().finally(home).then(() => undefined);
}

/**
 * The page's way home (a top bar's title, say). It goes home and nothing else: the room on screen,
 * if any, keeps the player as a member. A real anchor, so it is keyboard-reachable, announces itself
 * as a link and middle-clicks to `href`; a plain press goes where the host's `RoomHomeProvider`
 * says. Under no provider it is an ordinary link to `href`.
 */
export function RoomHomeLink({ href, ...anchor }: { href: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick'>) {
  const home = useRoomHome();
  return (
    <a
      {...anchor}
      href={href}
      onClick={
        home === null
          ? undefined
          : (e) => {
              e.preventDefault();
              home();
            }
      }
    />
  );
}
