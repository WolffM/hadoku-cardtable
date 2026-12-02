/*
 * The Upcoming card's Polls page: the Rally forms attached to events (`GET /api/events/forms`,
 * `games/magic/server/src/http/events.ts`), each Rally's own summary of it plus who attached it
 * (`AttachedForm`). The server decides which are listed: the open ones, and to whoever attached it
 * a closed one still waiting for its event. Its Open button goes to the form on Rally.
 */

import { AttachedFormSchema, type AttachedForm } from '@hadoku/platform-wire/events';

import { apiUrl, bodyOf, getJson, isRecord, serverMessage, type Fetch } from '../http.ts';
import { createSharedList } from './shared-list.ts';

export type Poll = AttachedForm;

const defaultFetch: Fetch = (input, init) => fetch(input, init);

export function pollsClient(fetchImpl: Fetch = defaultFetch) {
  return {
    /** The listed forms; one the page cannot read is skipped, never the whole list. A refused read throws. */
    async list(): Promise<Poll[]> {
      const res = await getJson(apiUrl('events/forms'), fetchImpl);
      const body = await bodyOf(res);
      if (!res.ok) throw new Error(serverMessage(body, res.status));
      const forms = isRecord(body) && Array.isArray(body.forms) ? body.forms : [];
      return forms.flatMap((f) => {
        const poll = AttachedFormSchema.safeParse(f);
        return poll.success ? [poll.data] : [];
      });
    },
  };
}

/** Soonest to close first; a form with no closing time last. */
export function bySoonestClose(polls: readonly Poll[]): Poll[] {
  const closes = (p: Poll): number => (p.closesAt === null ? Infinity : Date.parse(p.closesAt));
  return [...polls].sort((a, b) => closes(a) - closes(b));
}

/* ── the shared store ────────────────────────────────────────────────── */

type PollsClient = Pick<ReturnType<typeof pollsClient>, 'list'>;

let client: PollsClient = pollsClient();
/** How often a mounted reader re-reads the polls, so another organizer's form shows without a reload (as `./events.ts` does). */
const REFRESH_MS = 60_000;
const polls = createSharedList<Poll>(async () => bySoonestClose(await client.list()), REFRESH_MS);

/** Tests swap the client (and reset the store) here. */
export function setPollsClient(next: PollsClient): void {
  client = next;
  polls.reset();
}

/** Tell `listener` the polls now and on every change; answers the unsubscribe. */
export const subscribePolls = polls.subscribe;

/** Re-read the polls and tell every reader. A failed read keeps what they have; a read overtaken by a newer one changes nothing. */
export const refreshPolls = polls.refresh;

/**
 * A form just attached (Create event's Load form, or Rally's return trip): it shows at once, and
 * the list is re-read behind it, never left to the next tick.
 */
export async function pollAttached(form: Poll): Promise<void> {
  polls.publish(bySoonestClose([...(polls.current() ?? []).filter((p) => p.id !== form.id), form]));
  await refreshPolls();
}

/** The open polls, kept fresh while mounted and shown (`../visible.ts`): `null` until the first read answers. */
export const usePolls = polls.use;
