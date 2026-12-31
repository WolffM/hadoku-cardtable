/*
 * The reads behind a Rally view page: `GET /api/rally/views/{kind}/{id}/{cards|pack|about}`
 * (`games/magic/server/src/http/rally.ts`). Each answers Rally's `{ success, data }` wrapper; a refusal's
 * `error` is a sentence for the page to show as it is ("This draft preset has been deleted.").
 */

import {
  RallyAboutViewSchema,
  RallyCardsViewSchema,
  RallyPackViewSchema,
  rallyEnvelope,
  type RallyAboutView,
  type RallyCardsView,
  type RallyPackView,
} from '@hadoku/shared';

import { apiUrl, bodyOf, getJson, serverMessage, type Fetch } from '@hadoku/game-ui/http.ts';

export type RallyViewData = { view: 'cards'; data: RallyCardsView } | { view: 'pack'; data: RallyPackView } | { view: 'about'; data: RallyAboutView };

const BODIES = {
  cards: rallyEnvelope(RallyCardsViewSchema),
  pack: rallyEnvelope(RallyPackViewSchema),
  about: rallyEnvelope(RallyAboutViewSchema),
};

/** The page's data, or a thrown `Error` whose message is what the page says instead. */
export async function fetchRallyView(catalogue: string, id: string, view: string, fetchImpl?: Fetch): Promise<RallyViewData> {
  const res = await getJson(apiUrl(`rally/views/${catalogue}/${encodeURIComponent(id)}/${view}`), fetchImpl);
  const body = await bodyOf(res);
  const which = view === 'cards' || view === 'about' ? view : 'pack';
  const parsed = BODIES[which].safeParse(body);
  if (!parsed.success) throw new Error(serverMessage(body, res.status));
  if (!parsed.data.success) throw new Error(parsed.data.error);
  return { view: which, data: parsed.data.data } as RallyViewData;
}
