/*
 * Rally's pick catalogues (cardtable#24, hadoku-rally `docs/requests/CARDTABLE_PICK_CATALOGUES.md`).
 *
 * A Rally form's "Pick from a catalogue" question can offer Cardtable's drafts: the organizer picks
 * a catalogue (`RallyCatalogue`), searches it, and every option Rally stores is a snapshot of one
 * `RallySuggestion`. A respondent opens an option's sample pack, and each of its lines opens that
 * source's cards, in a frame; those pages read `RallyPackView` and `RallyCardsView`.
 *
 * Rally checks `RallySource` and `RallySuggestion` against its own rules, so the patterns and caps
 * here are Rally's, copied: a kind or view id is `^[a-z][a-z0-9-]{0,31}$`, an option id
 * `^[A-Za-z0-9._:-]{1,64}$`, a label at most 200 characters. An image must be null, same-origin,
 * or under one of `RALLY_IMAGE_HOSTS`, because the site's CSP draws nothing else and Rally refuses
 * a form that names anything else.
 */

import { z } from 'zod';

import { DraftCardSchema } from './draft.ts';

/**
 * Cardtable's catalogues. `draft` is the one `/sources` lists: presets, cubes and sets searched
 * together, its option ids prefixed by kind (`cube:<id>`, `set:<code>`, `preset:<id>`) — the
 * operator, 2026-12-30: three entries in Rally's "Options from" read as one thing three times.
 * The other three are what forms made before then store, and keep answering for them.
 */
export const RALLY_CATALOGUES = ['draft', 'draft-preset', 'set', 'cube'] as const;
export const RallyCatalogueSchema = z.enum(RALLY_CATALOGUES);
export type RallyCatalogue = z.infer<typeof RallyCatalogueSchema>;

/**
 * Each catalogue's pages, `#/embed/{kind}/{id}/{view}`. Only `pack` is listed as a source's view;
 * `cards` opens from an option's lines, one source at a time (round 2), and `about` (its rules and
 * its Cube Cobra primer) from the (i) Rally draws on a line that names one.
 */
export const RALLY_VIEWS = ['cards', 'pack', 'about'] as const;
export const RallyViewSchema = z.enum(RALLY_VIEWS);
export type RallyView = z.infer<typeof RallyViewSchema>;

/** An option id as Rally stores it, and as it rides in a view page's address. */
export const RALLY_OPTION_ID = /^[A-Za-z0-9._:-]{1,64}$/;

/** Where an option's cover may come from: what the site CSP's `img-src` allows. */
export const RALLY_IMAGE_HOSTS = ['https://cards.scryfall.io/', 'https://cdn.hadoku.me/'] as const;

export const RallySourceSchema = z.strictObject({
  kind: RallyCatalogueSchema,
  label: z.string().min(1).max(200),
  views: z
    .array(z.strictObject({ id: RallyViewSchema, label: z.string().min(1).max(40) }))
    .min(1)
    .max(4),
});
export type RallySource = z.infer<typeof RallySourceSchema>;

/** A line's page, `{kind}/{id}/{view}`, as Rally checks it. */
const RALLY_LINE_VIEW = /^[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9._:-]{1,64}\/[a-z][a-z0-9-]{0,31}$/;

/**
 * One source an option drafts from, `3x Bloomburrow packs`, opening that source's cards page. A cube
 * with rules of its own or a Cube Cobra primer names its `about` page too, which Rally opens from an
 * (i) in the line's row.
 */
const RallyLineSchema = z.strictObject({
  text: z.string().min(1).max(80),
  view: z.string().regex(RALLY_LINE_VIEW),
  about: z.string().regex(RALLY_LINE_VIEW).optional(),
});
export type RallyLine = z.infer<typeof RallyLineSchema>;

export const RallySuggestionSchema = z.strictObject({
  id: z.string().regex(RALLY_OPTION_ID),
  label: z.string().min(1).max(200),
  /** The draft kind: `Cube`, `Set cube`, `Realistic`, or a preset's kinds joined with ` + `. */
  detail: z.string().max(200).nullable(),
  /** What it drafts from, a line per source in first-round order. */
  lines: z.array(RallyLineSchema).min(1).max(4),
  image: z
    .string()
    .refine((url) => RALLY_IMAGE_HOSTS.some((host) => url.startsWith(host)), 'an image Rally can draw')
    .nullable(),
});
export type RallySuggestion = z.infer<typeof RallySuggestionSchema>;

/** One labelled run of cards: a round's pool on the cards page, a pack on the pack page. */
export const RallyCardGroupSchema = z.strictObject({
  /** Null when the option has only the one group, so there is nothing to tell apart. */
  label: z.string().nullable(),
  cards: z.array(DraftCardSchema),
});
export type RallyCardGroup = z.infer<typeof RallyCardGroupSchema>;

/** Where a source's own list lives: a Cube Cobra cube on Cube Cobra, a set on Scryfall. */
export const RALLY_LINK_HOSTS = ['https://cubecobra.com/', 'https://scryfall.com/'] as const;

/** A button on a view page that opens a source's own list in a new tab: `Cube Cobra`, `Scryfall`. */
export const RallyLinkSchema = z.strictObject({
  label: z.string().min(1),
  url: z.string().refine((u) => RALLY_LINK_HOSTS.some((h) => u.startsWith(h)), 'a link goes to Cube Cobra or Scryfall'),
});
export type RallyLink = z.infer<typeof RallyLinkSchema>;

/** `GET /api/rally/views/{kind}/{id}/cards`: every card the option drafts from, one group per distinct pool. */
export const RallyCardsViewSchema = z.strictObject({
  name: z.string(),
  groups: z.array(RallyCardGroupSchema).min(1),
  links: z.array(RallyLinkSchema),
});
export type RallyCardsView = z.infer<typeof RallyCardsViewSchema>;

/** `GET /api/rally/views/{kind}/{id}/pack`: a fresh pack, or one per round when the rounds draw from different pools. */
export const RallyPackViewSchema = z.strictObject({
  name: z.string(),
  packs: z.array(RallyCardGroupSchema).min(1),
});
export type RallyPackView = z.infer<typeof RallyPackViewSchema>;

/**
 * `GET /api/rally/views/{kind}/{id}/about`: the rules a room drafting it plays by, a line each
 * (`3 packs of 11`, `Starting life 3`), and its Cube Cobra primer as Cube Cobra has it now (markdown,
 * shown as written), or null for a cube with none.
 */
export const RallyAboutViewSchema = z.strictObject({
  name: z.string(),
  rules: z.array(z.string()),
  primer: z.string().nullable(),
  links: z.array(RallyLinkSchema),
});
export type RallyAboutView = z.infer<typeof RallyAboutViewSchema>;

/** Every Rally route answers in Rally's own wrapper. */
export function rallyEnvelope<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion('success', [
    z.strictObject({ success: z.literal(true), data }),
    z.strictObject({ success: z.literal(false), error: z.string() }),
  ]);
}
