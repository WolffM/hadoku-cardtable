/*
 * The real deck builder of a drafted pool, for `e2e/deck-build-layout.spec.ts` to measure: nothing
 * may move when the pod's who-is-building strip arrives, and the curve's bars are drawn to scale.
 * Not part of the app's build (its one input is `index.html`); served with the app's own Vite config.
 *
 * `?curve=` the main deck's non-land count at each mana value from 0 (`0,2,6,4,1`), the rest of the
 * pool sideboarded; `?podMs=` how long the pod's first read takes (never, when absent);
 * `?drafters=` how many humans draft the pod (4 when absent); `?scale=` the UI scale; `?rules` a
 * Commander room's ruleset, so the pool's top right lists its rules (none when absent).
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ensureCosmeticsStyles } from '@wolffm/prefs-client/cosmetics';
import '@wolffm/themes/style.css';
import '@wolffm/themes/icons.css';
import '@hadoku/magic-ui/styles.css';
// The router's sheet (`screens/Screen.tsx`), where `.shell` is the column the editor fills: without it the editor drew at its content's height.
import '@hadoku/magic-ui/screens/screens.css';
import { DEFAULT_RULESET, deckAndGameLines, type DraftCard, type Ruleset } from '@hadoku/shared';
import { DeckScreen } from '@hadoku/magic-ui/screens/DeckScreen.tsx';
import poolData from '@hadoku/magic-ui/draft/pool.json';
import { deckFromPool, dckTextOf } from '@hadoku/magic-ui/draft/deckFromPool.ts';
import type { DeckStoreClient } from '@hadoku/magic-ui/deck/deckStore.ts';
import type { PodContext, PodSource } from '@hadoku/magic-ui/screens/pod/client.ts';
import type { PodView } from '@hadoku/magic-ui/screens/pod/wire.ts';
import { tablesClient } from '@hadoku/magic-ui/screens/tables.ts';
import { applyUiScale } from '@hadoku/ui-shell/settings';
import { composeGame } from '../composition.tsx';
composeGame();

const POD = 'r-fitdeck0001';
const params = new URLSearchParams(location.search);
const curve = (params.get('curve') ?? '0,2,6,4,1').split(',').map(Number);
const isLand = (c: DraftCard): boolean => /\bLand\b/.test(c.typeLine);
const all = (poolData as { cards: DraftCard[] }).cards.map((c, i) => ({ ...c, cardId: `draft:${POD}/p${i}` }));
const main = curve.flatMap((n, mv) => all.filter((c) => !isLand(c) && Math.min(6, c.manaValue) === mv).slice(0, n));
const pool = [...main, ...all.filter((c) => !main.includes(c)).slice(0, 45 - main.length)];
const rest = pool.filter((c) => !main.includes(c));
const dck = dckTextOf({ ...deckFromPool(POD, pool), main: deckFromPool(POD, main).sideboard, sideboard: deckFromPool(POD, rest).sideboard });

const store: DeckStoreClient = {
  mine: async () => ({ pool, deck: dck }),
  save: async (_id, saved) => ({ ok: true, deck: saved }),
};
const client = tablesClient(async () => new Response(JSON.stringify({ error: 'not here' }), { status: 404 }), '/cardtable/api/');

const drafters = Array.from({ length: Number(params.get('drafters') ?? 4) }, (_, i) => `m${i}`);
const pod = {
  phase: 'building',
  seats: [],
  round: 0,
  rounds: 0,
  results: [],
  standings: [],
  pairings: [],
  bye: null,
  drafters,
  built: drafters.slice(1, 2),
} as unknown as PodView;
const ruleset: Ruleset | null = params.has('rules')
  ? { ...DEFAULT_RULESET, deck: { command: 'commander', maxCopies: 1, banned: ['Sol Ring', 'Mana Crypt'] }, game: { startingLife: 30 } }
  : null;
const ctx = {
  pod,
  tables: [],
  games: {},
  away: {},
  names: Object.fromEntries(drafters.map((id, i) => [id, `Player ${10_000 + i * 7919}`])),
  members: [],
  leaderId: drafters[0]!,
  avatars: {},
  me: drafters[0]!,
  name: 'Fit pod',
  leader: true,
  gone: false,
  ...(ruleset === null ? {} : { rules: ruleset.deck, ruleLines: deckAndGameLines(ruleset) }),
} as PodContext;
const podMs = params.get('podMs');
const podSource: PodSource = {
  follow: (_id, onRead) => {
    if (podMs === null) return () => undefined;
    const timer = setTimeout(() => onRead(ctx), Number(podMs));
    return () => clearTimeout(timer);
  },
};

applyUiScale(document.documentElement, Number(params.get('scale') ?? 1));
ensureCosmeticsStyles();
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <StrictMode>
    <DeckScreen draftId={POD} store={store} client={client} podSource={podSource} checkDelayMs={0} saveDelayMs={60_000} />
  </StrictMode>,
);
