/**
 * Who the stand-in edge believes each browser context is.
 *
 * In production the edge resolves a caller from their session, and stamps the
 * request with the tier and the friend key before it reaches the app. Here the
 * session is a cookie naming one of these entries, and `edge.ts` does the
 * stamping. The friend keys are test-only strings; they grant nothing anywhere
 * but a server that was started with this harness's one-run secret.
 */

import { EDGE_PORT } from './ports.ts';

export const SESSION_COOKIE = 'cardtable_e2e_session';

/**
 * A browser carrying this stands behind the real edge's own gate (`edge.ts`, `edgeGate`): with no
 * session, a request under the prefix is the edge's 401 and a page load is its sign-in wall, which
 * makes the browser a new guest. Without it, as every other spec runs, a caller with no session
 * reaches the server unstamped, so the server's own floor is what a spec sees refuse it.
 */
export const EDGE_GATE_COOKIE = 'cardtable_e2e_edge_gate';

export interface Friend {
  /** `X-User-Key` — the friend key. Must be ≥ 5 chars to mint an `fk:` id. */
  key: string;
  /** `X-User-Id` — the opaque registry identifier. */
  userId: string;
  /** `X-User-Name` — the registry display name. Not equal to the id. */
  name: string;
  /**
   * `X-Hadoku-Tier`. Absent for a player: `edge.ts` stamps `identity.tier ?? 'guest'`,
   * the tier the account every visitor gets on hadoku.me has; `member` is a guest the
   * operator has verified. The real edge resolves a tier from the caller's account, and
   * this is the test-only stand-in for that resolution.
   */
  tier?: string;
}

export const FRIENDS: Readonly<Record<string, Friend>> = {
  // `name` is the registry DISPLAY NAME the edge injects as X-User-Name;
  // deliberately not equal to the id, so a roster showing ids where names
  // belong cannot pass by accident.
  alice: { key: 'e2e-friend-key-alice-7f3a', userId: 'e2e-alice-id', name: 'e2e-alice' },
  bob: { key: 'e2e-friend-key-bob-91c2', userId: 'e2e-bob-id', name: 'e2e-bob' },
  // A third person in a two-seat room: the one the seats and watcher specs leave standing.
  carol: { key: 'e2e-friend-key-carol-3e5d', userId: 'e2e-carol-id', name: 'e2e-carol' },
  // A member (a guest the operator verified): a friend in everything cardtable lets a friend do.
  erin: { key: 'e2e-friend-key-erin-6c1f', userId: 'e2e-erin-id', name: 'e2e-erin', tier: 'member' },
  // The music review only: it is friend tier, above the guest floor every player is at.
  dana: { key: 'e2e-friend-key-dana-5b8e', userId: 'e2e-dana-id', name: 'e2e-dana', tier: 'friend' },
  // wave 50 §U only: the sound builder's write half needs an admin identity.
  admin: {
    key: 'e2e-friend-key-admin-a4d1',
    userId: 'e2e-admin-id',
    name: 'e2e-admin',
    tier: 'admin',
  },
  // An operator who is not an admin: the leader's tools in every room (`e2e/admin-tools.spec.ts`).
  wife: { key: 'e2e-friend-key-wife-2d7b', userId: 'e2e-wife-id', name: 'e2e-wife', tier: 'wife' },
  // Rooms past one pod: w84b's nine drafters (seven join over HTTP alone), and tourney-blb's fields of up to fourteen.
  ...Object.fromEntries(
    Array.from({ length: 14 }, (_, i) => [`drafter${i + 3}`, { key: `e2e-friend-key-drafter-${i + 3}`, userId: `e2e-drafter${i + 3}-id`, name: `e2e-drafter${i + 3}` }]),
  ),
  // `pod-leaver-tools.spec.ts` only: a leader and two drafters of its own. The session cookie IS the
  // identity and a tab is one per player per room, so a spec that reuses alice/bob/carol collides with
  // `seat-tenure.spec.ts` the moment the two share a shard — each retires the other's pod socket
  // (dispatch 46249817563: both failed, one on "holds pod seat 1", one on "carol has nothing to pick").
  fiona: { key: 'e2e-friend-key-fiona-4a8c', userId: 'e2e-fiona-id', name: 'e2e-fiona' },
  gus: { key: 'e2e-friend-key-gus-7b23', userId: 'e2e-gus-id', name: 'e2e-gus' },
  hana: { key: 'e2e-friend-key-hana-1d9f', userId: 'e2e-hana-id', name: 'e2e-hana' },
  // `promo/` only: gamer tags for trailer footage, so no real friend's name is ever on screen.
  ashgrove: { key: 'e2e-friend-key-ashgrove-5b1e', userId: 'e2e-ashgrove-id', name: 'Ashgrove' },
  nightjar: { key: 'e2e-friend-key-nightjar-0c7d', userId: 'e2e-nightjar-id', name: 'Nightjar' },
  vexmoor: { key: 'e2e-friend-key-vexmoor-8a42', userId: 'e2e-vexmoor-id', name: 'Vexmoor' },
  lumen: { key: 'e2e-friend-key-lumen-3f96', userId: 'e2e-lumen-id', name: 'Lumen' },
};

/** This process's own draft-stack ports: `ports.ts`. */
export { EDGE_PORT, SERVER_PORT } from './ports.ts';

/** The public prefix the browser sees, as on hadoku.me. */
export const PREFIX = '/cardtable';

export const EDGE_ORIGIN = `http://127.0.0.1:${EDGE_PORT}`;
