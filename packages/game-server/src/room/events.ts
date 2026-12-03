/*
 * Scheduled events and attached Rally forms (`@hadoku/shared`'s `events.ts`): what the front
 * page's calendar and polls list. One JSON file, read at boot and rewritten whole on each change,
 * like `tournaments.ts` — a friend group schedules a handful at a time.
 *
 * An event keeps its room's id and its schedule, nothing else: what the room is called, plays and
 * how are the lobby's (`Lobby.create` with `scheduledFor`), read from it each time. A form keeps
 * only its Rally id and who attached it; its title and status are Rally's.
 */

import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

import { z } from 'zod';
import { atomicWriteFile } from '@hadoku/service-kernel/state';

import { moveIds, replaceIds, type IdMove } from '../erase/anonymise.js';

const EventRecordSchema = z.object({
	id: z.string(),
	roomId: z.string(),
	startsAt: z.number(),
	organizerId: z.string(),
	/** Who organized it, by registry userId (R12): their name is looked up when the event is shown. null when the edge named nobody. */
	organizerUserId: z.string().nullable().optional(),
	/** Read only, from a record written before `organizerUserId`: never written again. */
	organizerName: z.string().optional(),
	/** The Rally sign-up form it was made from: whoever submitted it is signed up (`EventView.signups`). */
	formId: z.string().optional(),
	/** What the Discord server's calendar holds for it, as last sent (`discord-events.ts`): absent while it has none. */
	discord: z.object({ eventId: z.string(), sent: z.string() }).optional(),
	/**
	 * Sign-ups the organizer removed, by `EventSignup.id`: a form answer under one of these is not
	 * listed. Someone removed from the room who joins it again is signed up again, as a member.
	 */
	removed: z.array(z.string()).optional(),
	createdAt: z.number(),
});
export type EventRecord = z.infer<typeof EventRecordSchema>;

const FormRecordSchema = z.object({
	formId: z.string(),
	attachedById: z.string(),
	/** Who attached it, by registry userId (R12), as `EventRecord.organizerUserId`. */
	attachedByUserId: z.string().nullable().optional(),
	/** Read only, from a record written before `attachedByUserId`: never written again. */
	attachedByName: z.string().optional(),
	attachedAt: z.number(),
});
export type FormRecord = z.infer<typeof FormRecordSchema>;

/** An event stays listed this long after it starts: it is still on while people play it. */
export const EVENT_LISTED_AFTER_START_MS = 6 * 60 * 60_000;
/** Forgotten this long after it starts. */
const EVENT_KEPT_AFTER_START_MS = 7 * 24 * 60 * 60_000;

export type NewEvent = Omit<EventRecord, 'id' | 'createdAt'>;
export type NewForm = Omit<FormRecord, 'attachedAt'>;

export type EventChange = { ok: true; event: EventRecord } | { ok: false; reason: 'no-event' | 'not-organizer' };
export type FormChange = { ok: true } | { ok: false; reason: 'no-form' | 'not-attacher' };

export interface Events {
	/** Every event not yet `EVENT_LISTED_AFTER_START_MS` past its start, soonest first. */
	upcoming(now: number): EventRecord[];
	get(id: string): EventRecord | undefined;
	create(event: NewEvent, now: number): EventRecord;
	reschedule(id: string, callerId: string, startsAt: number): EventChange;
	cancel(id: string, callerId: string): EventChange;
	/** The organizer takes `signupId` off the event's sign-ups (`EventRecord.removed`). */
	removeSignup(id: string, callerId: string, signupId: string): EventChange;
	/** Record what Discord's calendar now holds for an event, or that it holds nothing (`undefined`). No-op for an event since cancelled. */
	setDiscord(id: string, discord: EventRecord['discord']): void;
	/** Every attached form, oldest first. */
	forms(): FormRecord[];
	/** False when the form was already attached. */
	attachForm(form: NewForm, now: number): boolean;
	detachForm(formId: string, callerId: string): FormChange;
	/** Forget forms Rally says are gone, or closed and done with: nobody lists them again. */
	forgetForms(formIds: readonly string[]): void;
	/** Account erase: an event they organised and a form they attached keep going under `to`, with no name. Answers how many changed, once saved. */
	anonymise(ids: ReadonlySet<string>, to: string): Promise<{ events: number; forms: number }>;
	/**
	 * Account merge: an event they organised and a form they attached are the kept account's
	 * (`moveIds`), under the name they gave; one that already names the kept account is left to the
	 * erase sweep. Answers how many changed, once saved.
	 */
	merge(move: IdMove): Promise<{ events: number; forms: number }>;
	/** Once every change made so far is on disk, or its write has failed (logged). */
	settled(): Promise<void>;
}

const mintEventId = (): string => `e-${randomBytes(6).toString('hex')}`;

export async function openEvents(file: string, log: (entry: Record<string, unknown>) => void, now: () => number = Date.now): Promise<Events> {
	let events: EventRecord[] = [];
	let forms: FormRecord[] = [];
	try {
		const parsed = z.object({ events: z.array(z.unknown()), forms: z.array(z.unknown()) }).parse(JSON.parse(await readFile(file, 'utf8')));
		events = parsed.events.flatMap((e) => EventRecordSchema.safeParse(e).data ?? []);
		forms = parsed.forms.flatMap((f) => FormRecordSchema.safeParse(f).data ?? []);
		const dropped = parsed.events.length - events.length + parsed.forms.length - forms.length;
		if (dropped > 0) log({ event: 'events-dropped', dropped });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log({ event: 'events-unreadable', err: String(err) });
	}

	// One write at a time, each of the whole store as it then is. Resolves false, logged, when it failed.
	let writing: Promise<boolean> = Promise.resolve(true);
	const save = (): Promise<boolean> => {
		const cutoff = now() - EVENT_KEPT_AFTER_START_MS;
		events = events.filter((e) => e.startsAt > cutoff);
		const body = JSON.stringify({ events, forms });
		writing = writing.then(async () => {
			try {
				await atomicWriteFile(file, body);
				return true;
			} catch (err) {
				log({ event: 'events-write-failed', err: String(err) });
				return false;
			}
		});
		return writing;
	};

	const owned = (id: string, callerId: string): EventChange => {
		const event = events.find((e) => e.id === id);
		if (event === undefined) return { ok: false, reason: 'no-event' };
		if (event.organizerId !== callerId) return { ok: false, reason: 'not-organizer' };
		return { ok: true, event };
	};

	return {
		upcoming(at) {
			const cutoff = at - EVENT_LISTED_AFTER_START_MS;
			return events.filter((e) => e.startsAt > cutoff).sort((a, b) => a.startsAt - b.startsAt || (a.id < b.id ? -1 : 1));
		},
		get(id) {
			return events.find((e) => e.id === id);
		},
		create(input, at) {
			let id = mintEventId();
			while (events.some((e) => e.id === id)) id = mintEventId();
			const event: EventRecord = { id, ...input, createdAt: at };
			events = [...events, event];
			log({ event: 'event-created', id, roomId: event.roomId });
			void save();
			return event;
		},
		reschedule(id, callerId, startsAt) {
			const found = owned(id, callerId);
			if (!found.ok) return found;
			const event: EventRecord = { ...found.event, startsAt };
			events = events.map((e) => (e.id === id ? event : e));
			log({ event: 'event-updated', id });
			void save();
			return { ok: true, event };
		},
		cancel(id, callerId) {
			const found = owned(id, callerId);
			if (!found.ok) return found;
			events = events.filter((e) => e.id !== id);
			log({ event: 'event-cancelled', id });
			void save();
			return found;
		},
		removeSignup(id, callerId, signupId) {
			const found = owned(id, callerId);
			if (!found.ok) return found;
			const removed = found.event.removed ?? [];
			if (removed.includes(signupId)) return found;
			const event: EventRecord = { ...found.event, removed: [...removed, signupId] };
			events = events.map((e) => (e.id === id ? event : e));
			log({ event: 'event-signup-removed', id });
			void save();
			return { ok: true, event };
		},
		setDiscord(id, discord) {
			const found = events.find((e) => e.id === id);
			if (found === undefined) return;
			const { discord: _, ...rest } = found;
			const event: EventRecord = discord === undefined ? rest : { ...rest, discord };
			events = events.map((e) => (e.id === id ? event : e));
			void save();
		},
		forms() {
			return forms;
		},
		attachForm(input, at) {
			if (forms.some((f) => f.formId === input.formId)) return false;
			forms = [...forms, { ...input, attachedAt: at }];
			log({ event: 'event-form-attached', formId: input.formId });
			void save();
			return true;
		},
		detachForm(formId, callerId) {
			const form = forms.find((f) => f.formId === formId);
			if (form === undefined) return { ok: false, reason: 'no-form' };
			if (form.attachedById !== callerId) return { ok: false, reason: 'not-attacher' };
			forms = forms.filter((f) => f !== form);
			log({ event: 'event-form-detached', formId });
			void save();
			return { ok: true };
		},
		forgetForms(formIds) {
			const gone = new Set(formIds);
			if (!forms.some((f) => gone.has(f.formId))) return;
			forms = forms.filter((f) => !gone.has(f.formId));
			log({ event: 'event-forms-forgotten', formIds });
			void save();
		},
		async anonymise(ids, to) {
			let changedEvents = 0;
			for (const e of events) {
				if (replaceIds(e, ids, to) === 0) continue;
				if (e.organizerId === to) e.organizerName = '';
				changedEvents++;
			}
			let changedForms = 0;
			for (const f of forms) {
				if (replaceIds(f, ids, to) === 0) continue;
				if (f.attachedById === to) f.attachedByName = '';
				changedForms++;
			}
			if (changedEvents + changedForms > 0 && !(await save())) throw new Error('events: the anonymised store was not saved');
			return { events: changedEvents, forms: changedForms };
		},
		async merge(move) {
			const movedEvents = events.filter((e) => moveIds(e, move) > 0).length;
			const movedForms = forms.filter((f) => moveIds(f, move) > 0).length;
			if (movedEvents + movedForms > 0 && !(await save())) throw new Error('events: the merged store was not saved');
			return { events: movedEvents, forms: movedForms };
		},
		async settled() {
			await writing;
		},
	};
}
