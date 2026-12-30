/*
 * The app's one HTTP client: where `/api/` is, and how a request goes out and a reply is read. Every
 * call sends the session cookie (`credentials: 'same-origin'`), because every `/api` route is gated at
 * the edge: a request carries a signed-in account.
 */

import type { ZodType } from 'zod';

/** `fetch`, narrowed to what the clients call, so a test can pass a stub. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The page's own transport: every client's default, and what a page-long read is kept for (`readOnce`). */
export const pageFetch: Fetch = (input, init) => fetch(input, init);

const pageReads = new WeakMap<Fetch, Map<string, Promise<unknown>>>();

/**
 * `read()`'s answer for `url`, read once for the page and shared by every caller, in flight or
 * landed: for what changes only with a deploy, or with a write this page makes (`forgetRead`). A
 * read that fails, or answers `null`, is not kept, so the next caller asks again. Kept per transport,
 * so a test's own stub keeps its own answers.
 */
export function readOnce<T>(fetchImpl: Fetch, url: string, read: () => Promise<T>): Promise<T> {
  const reads = pageReads.get(fetchImpl) ?? new Map<string, Promise<unknown>>();
  pageReads.set(fetchImpl, reads);
  const kept = reads.get(url);
  if (kept !== undefined) return kept as Promise<T>;
  const reading = read();
  reads.set(url, reading);
  const forget = (): void => {
    if (reads.get(url) === reading) reads.delete(url);
  };
  // The caller hears the failure; this only stops keeping it.
  reading.then((answer) => {
    if (answer === null) forget();
  }, forget);
  return reading;
}

/** What `url` reads has changed: the next `readOnce` of it asks the server. */
export function forgetRead(fetchImpl: Fetch, url: string): void {
  pageReads.get(fetchImpl)?.delete(url);
}

/** Where this build is served from (the bundler's `BASE_URL`): `/cardtable/` in production, `/` in a test or with none. */
export function appBase(): string {
  const base = import.meta.env?.BASE_URL;
  return typeof base === 'string' && base !== '' ? base : '/';
}

/** `segment`'s directory under `base`: (`/cardtable`, `api`) → `/cardtable/api/`; an empty base is the root. */
export function underBase(base: string, segment: string): string {
  return `${base.endsWith('/') ? base : `${base}/`}${segment}/`;
}

/** `/cardtable/` → `/cardtable/api/`. */
export function apiBase(base: string = appBase()): string {
  return underBase(base, 'api');
}

/**
 * An `/api` path, `rooms/r-1`, under this build's base. A leading `/` is the same path: the base
 * already ends in one, and `/api//rooms` matches no route, so the server answers the app's page.
 */
export function apiUrl(path: string): string {
  return `${apiBase()}${path.replace(/^\/+/, '')}`;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The reply's JSON, or null when it has none (a proxy's error page, a 204). */
export async function bodyOf(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** The server's own `{ error }`, or the status when the body has none. */
export function serverMessage(body: unknown, status: number): string {
  if (isRecord(body) && typeof body.error === 'string' && body.error !== '') return body.error;
  return `the server answered HTTP ${status}`;
}

/** A GET of an `/api` URL that wants JSON back. */
export function getJson(url: string, fetchImpl: Fetch = pageFetch): Promise<Response> {
  return fetchImpl(url, { credentials: 'same-origin', headers: { accept: 'application/json' } });
}

/** A JSON body to an `/api` URL. `init` adds to the request, never replaces the cookie or the content type. */
export function sendJson(url: string, method: string, body: unknown, fetchImpl: Fetch = pageFetch, init: RequestInit = {}): Promise<Response> {
  return fetchImpl(url, {
    ...init,
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...init.headers },
    body: JSON.stringify(body),
  });
}

/** What every call says when the request never got an answer. */
const UNREACHABLE = 'Could not reach the server.';

/** A write's answer: the reply's body, or the sentence a person reads instead. */
export type Written<T> = { ok: true; data: T } | { ok: false; message: string };

/**
 * How a read's failures read: a refusal is "<failed>: <the server's sentence>." (the sentence alone
 * when `failed` is null), and a reply its schema refuses is `miss`, whole.
 */
export interface Wording {
  failed: string | null;
  miss: string;
}

/** The request, then its body; a refusal led by `failed` (null: the server's sentence alone). */
async function answer(request: () => Promise<Response>, failed: string | null): Promise<Written<unknown>> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, message: UNREACHABLE };
  }
  const body = await bodyOf(res);
  if (res.ok) return { ok: true, data: body };
  return { ok: false, message: failed === null ? serverMessage(body, res.status) : `${failed}: ${serverMessage(body, res.status)}.` };
}

/**
 * A write to an `/api` URL: `payload` as JSON (`undefined`: no body, as a DELETE sends), answered with
 * its reply's body unread, or the sentence to show — unreachable, or the server's refusal led by
 * `failed` (null: its sentence alone). `replyAs` reads the body.
 */
export function writeJson(url: string, method: string, payload: unknown, failed: string | null, fetchImpl: Fetch = pageFetch): Promise<Written<unknown>> {
  return answer(
    () => (payload === undefined ? fetchImpl(url, { method, credentials: 'same-origin', headers: { accept: 'application/json' } }) : sendJson(url, method, payload, fetchImpl)),
    failed,
  );
}

/** A write's answer as `schema` reads its body: a body it refuses is `miss`. */
export function replyAs<T>(written: Written<unknown>, schema: ZodType<T>, miss: string): Written<T> {
  if (!written.ok) return written;
  const parsed = schema.safeParse(written.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, message: miss };
}

/**
 * A GET of an `/api` URL, its body as `schema` reads it; throws the sentence a person reads. A string
 * `what` names what is read: "Could not load <what>: <the server's sentence>." and "The server sent
 * something this app cannot read as <what>.".
 */
export async function readJson<T>(url: string, schema: ZodType<T>, what: string | Wording, fetchImpl: Fetch = pageFetch): Promise<T> {
  const { failed, miss } = typeof what === 'string' ? { failed: `Could not load ${what}`, miss: `The server sent something this app cannot read as ${what}.` } : what;
  const read = replyAs(await answer(() => getJson(url, fetchImpl), failed), schema, miss);
  if (!read.ok) throw new Error(read.message);
  return read.data;
}
