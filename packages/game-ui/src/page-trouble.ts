/**
 * A board's trouble, live or replayed, told to the server log as a page event (`kind: 'trouble'`)
 * over HTTP: the socket is what is in trouble, so it cannot carry it. The server keeps a page event's
 * facts flat and short, so the facts are made so here: a long error arrives clipped, never refused.
 */
import { CLIENT_FIELDS_MAX, CLIENT_KEY_MAX, CLIENT_TEXT_MAX, PAGE_EVENT_PATH, type PageEvent } from '@hadoku/platform-wire/telemetry';

import { apiUrl, pageFetch, sendJson, type Fetch } from './http.ts';

export type TroublePage = Extract<PageEvent['page'], 'match' | 'replay'>;

/** Who reports: the match it is about, when there is one, and the page's own build. */
export type TroubleSource = { matchId: string | null; ui: string };

/** One fact as a page event holds it: a number or a flag as it is, anything else as its text, clipped. */
function scalar(value: unknown): string | number | boolean {
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  return text.slice(0, CLIENT_TEXT_MAX);
}

/**
 * `what`, the match, the build and then `detail`'s facts, as a page event's `data`: at most its field
 * count, names clipped, an absent fact left out. The first three go first so no detail crowds them out.
 */
export function troubleData(what: string, detail: Record<string, unknown>, source: TroubleSource): PageEvent['data'] {
  const facts: [string, unknown][] = [['what', what], ['matchId', source.matchId], ['ui', source.ui], ...Object.entries(detail)];
  const data = new Map<string, string | number | boolean>();
  for (const [name, value] of facts) {
    const key = name.slice(0, CLIENT_KEY_MAX);
    if (data.size >= CLIENT_FIELDS_MAX) break;
    if (key === '' || data.has(key) || value === null || value === undefined) continue;
    data.set(key, scalar(value));
  }
  return Object.fromEntries(data);
}

/** Posts `what` and its facts to the page-event route; the page shows nothing either way. */
export function sendPageTrouble(page: TroublePage, what: string, detail: Record<string, unknown>, source: TroubleSource, fetchImpl: Fetch = pageFetch): void {
  const event: PageEvent = { page, kind: 'trouble', data: troubleData(what, detail, source) };
  void sendJson(apiUrl(PAGE_EVENT_PATH), 'POST', event, fetchImpl, { keepalive: true }).catch((err: unknown) =>
    console.warn(`[${page}] could not report`, what, err),
  );
}
