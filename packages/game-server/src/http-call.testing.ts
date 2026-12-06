import { edgeHeaders } from './edge-headers.testing.ts';

/** What a call answered: its status, its text, that text parsed (`{}` when empty, `{ text }` when not JSON), and its own headers. */
export type HttpReply<B = Record<string, unknown>> = { status: number; body: B; text: string; headers: Headers };

/**
 * A server test's one HTTP call, sealed as the edge names `as` at `tier` (alice, friend); `as: null` sends no
 * seal. `headers` are merged over the seal; `body` is sent as JSON, `raw` as it is with JSON's content type.
 */
export async function httpCall<B = Record<string, unknown>>(
	base: string,
	method: string,
	path: string,
	{ as = 'alice', tier, body, raw, headers }: { as?: string | null; tier?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {},
): Promise<HttpReply<B>> {
	const sent = raw ?? (body === undefined ? undefined : JSON.stringify(body));
	const seal = as === null ? {} : edgeHeaders(as, tier);
	const res = await fetch(`${base}${path}`, { method, headers: { ...seal, ...(sent === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: sent });
	const text = await res.text();
	return { status: res.status, body: (text === '' ? {} : parsed(text)) as B, text, headers: res.headers };
}

function parsed(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return { text };
	}
}
