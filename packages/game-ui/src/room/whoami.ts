/*
 * Who this viewer is, from the fleet.
 *
 * `whoami()` from `@wolffm/prefs-client` is the fleet's own, returns `name`,
 * and shares one in-flight promise per page (`globalThis.__hadokuWhoami`) so
 * several apps on a page do not each re-fetch it. Read the same way by the
 * standalone app (`RoomShell`) and by the watchparty embed (`EmbedApp`): the
 * edge path, never the host's `ctx.identity` (D21's identity rule).
 *
 * Nothing here invents an identity: a failed answer is `null`, and the caller
 * decides what a table with nobody known at it looks like.
 */

import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from 'react';
import { whoami as hadokuWhoami } from '@wolffm/prefs-client';

// The platform's one ladder and its one reading of it, which the server's gates read too.
import { effectiveTier, rankOf } from '@hadoku/platform-wire/tiers';

export interface Who {
  userId: string;
  /** The fleet's own tier list, so a tier it adds (`member`) is not a type error here. As the server's gates read it (`effectiveTier`). */
  tier: WhoamiAnswer['userType'];
  /**
   * The tier exactly as the fleet named it: `member` stays `member`. A gate that means the fleet's
   * own tier (a friends-only room, {@link atLeastFriend}) reads this, never `tier`. So does the fleet's
   * account panel: it labels the hadoku account, and only a guest or member may delete their own.
   */
  edgeTier: WhoamiAnswer['userType'];
  /** The viewer's display name. Null when the fleet has none for them. */
  name: string | null;
}

type WhoamiAnswer = Awaited<ReturnType<typeof hadokuWhoami>>;

/** The viewer, `null` when the fleet could not say, `'pending'` while it is asked. */
export type WhoState = Who | null | 'pending';

/** Whether the fleet names this viewer friend or above — the server's own friends-only floor (`packages/game-server/src/room/tier-floor.ts`). */
export function atLeastFriend(who: WhoState): boolean {
  return who !== null && who !== 'pending' && rankOf(who.edgeTier) >= rankOf('friend');
}

/** Whether the fleet names this viewer service or above, who may tidy what the group shares (anyone's draft preset). */
export function atLeastService(who: WhoState): boolean {
  return who !== null && who !== 'pending' && rankOf(who.edgeTier) >= rankOf('service');
}

/**
 * Whether the fleet names this viewer wife or admin: an operator, with the room leader's tools in every
 * room (the server's `isOperator`, read from the raw edge tier, never the member-promoting one).
 */
export function isOperatorViewer(who: WhoState): boolean {
  return who !== null && who !== 'pending' && rankOf(who.edgeTier) >= rankOf('wife');
}

/** Whether the fleet names this viewer a guest: the account the edge gives a visitor, never verified (the raw edge tier). */
export function isGuestViewer(who: WhoState): boolean {
  return who !== null && who !== 'pending' && who.edgeTier === 'guest';
}

/** The page's one resolution, when an app shell above has made it (`../app/GameAppShell.tsx`). */
const WhoContext = createContext<WhoState | undefined>(undefined);

/** Hands `who` to every `useWhoami` below, which then asks nothing of its own. */
export function WhoProvider({ who, children }: { who: WhoState; children: ReactNode }) {
  return createElement(WhoContext.Provider, { value: who }, children);
}

/** The viewer: the app shell's answer when there is one above, else this hook's own. */
export function useWhoami(): WhoState {
  const given = useContext(WhoContext);
  const own = useResolvedWhoami(given === undefined);
  return given ?? own;
}

/** Asks the fleet once, while `enabled`. */
export function useResolvedWhoami(enabled = true): WhoState {
  const [who, setWho] = useState<WhoState>('pending');
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    // Same-origin on purpose. `whoami()` defaults to the edge-router origin,
    // which in production IS this page's origin — but hard-coding it makes the
    // app reach `https://hadoku.me` from wherever it happens to be served,
    // which the e2e correctly flags as an off-host request and which would be
    // wrong for any future preview host. Same-origin gives the identical
    // answer in production and stays local everywhere else.
    hadokuWhoami({ whoamiUrl: `${globalThis.location.origin}/session/whoami` })
      .then((r) => {
        if (!live) return;
        setWho({ userId: r.userId, tier: effectiveTier(r.userType), edgeTier: r.userType, name: r.name ?? null });
      })
      .catch(() => {
        if (live) setWho(null);
      });
    return () => {
      live = false;
    };
  }, [enabled]);
  return who;
}
