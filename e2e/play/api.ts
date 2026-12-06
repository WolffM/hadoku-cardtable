/**
 * Calling the app's own API from a spec: as a friend's browser context (`apiCall`, the context's
 * cookies on Playwright's request client) or from inside a page (`pageJson`, the page's own `fetch`;
 * `readRoom`, the room as the server answers this page's own session).
 */

import type { Page } from '@playwright/test';

import type { Friend } from './browser.ts';

const PREFIX = '/cardtable';

/** One call to `/cardtable/api<path>` as `f`; a non-GET always carries a JSON body (`{}` when none is given). */
export async function apiCall<T>(f: Friend, origin: string, method: 'GET' | 'POST' | 'PATCH', path: string, data?: unknown): Promise<{ status: number; body: T }> {
  const res = await f.context.request.fetch(`${origin}${PREFIX}/api${path}`, { method, ...(method === 'GET' ? {} : { data: data ?? {} }) });
  return { status: res.status(), body: (await res.json().catch(() => null)) as T };
}

/** A fetch from inside the page, with the page's cookies; a body that is not a JSON object reads as `{ text }`. */
export async function pageJson(page: Page, method: 'GET' | 'POST', url: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  return page.evaluate(
    async ({ method, url, body }) => {
      const res = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      return { status: res.status, body: text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : { text } };
    },
    { method, url, body },
  );
}

/** The room record as the server answers this page's own identity: an in-page fetch on the page's own path, with its cookies. */
export async function readRoom<T>(page: Page, roomId: string): Promise<T> {
  return (await page.evaluate(
    (id) => fetch(`${window.location.pathname.replace(/(\/room\/[^/]+)?\/?$/, '/')}api/rooms/${id}`).then((r) => r.json()),
    roomId,
  )) as T;
}
