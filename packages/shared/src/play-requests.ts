/**
 * What `POST /api/play/matches` accepts. Every refusal's text lives on the
 * schema that raises it, and the server answers the first one: a field nobody
 * named, then each field in the order this shape lists them.
 */

import { z } from 'zod';

import { MAX_DCK_BYTES } from './draft.ts';
import { ClockStartSchema, GAME_CLOCK_MS } from './room-requests.ts';

/**
 * `reason` on a 409 from `POST /api/play/matches` that refused only because the table's OTHER seat
 * is not ready: a seat still empty, a deck not loaded, a Ready not pressed. Both players' table
 * pages start the game by themselves when their player reaches it, so the first of the two to
 * arrive always meets one of these; nobody did anything wrong, there is nothing to retry, and it
 * self-corrects when the other seat finishes. The client reads this word instead of the sentence
 * (`games/magic/ui/src/screens/pod/client.ts`'s `startTableMatch`), so a new refusal of the same
 * kind joins the class by carrying it rather than by matching a new phrase.
 */
export const WAITING_ON_SEAT = 'waiting';

/** A puzzle `[state]` section is bounded like a deck. */
export const SCENARIO_MAX = 64 * 1024;
export const FORMAT_ID_MAX = 200;

const DECK_ERROR = 'each deck is .dck text (at most 64 KiB) or null';
const SCENARIO_ERROR = 'scenario is the text of a puzzle [state] section (at most 64 KiB)';
const FORMAT_ERROR = 'format is a format id';
const STARTING_LIFE_ERROR = 'startingLife is a whole number 1..999';
const SHARED_COMMANDER_ERROR = 'sharedCommander is one card name';
const CLOCK_ERROR = `clockMs is each seat's time left, two whole numbers of ms 0..${GAME_CLOCK_MS}`;
const clockLeft = z.int({ error: CLOCK_ERROR }).min(0, { error: CLOCK_ERROR }).max(GAME_CLOCK_MS, { error: CLOCK_ERROR });

const AVATARS_ERROR = 'avatars is a two-element array of sprite ids or null';
/** A watchparty sprite id (`mage`, `herald`): the seat's portrait for a match no room started. */
const avatar = z.string({ error: AVATARS_ERROR }).regex(/^[a-z0-9-]{1,40}$/, { error: AVATARS_ERROR }).nullable();

const deck = z.string({ error: DECK_ERROR }).min(1, { error: DECK_ERROR }).max(MAX_DCK_BYTES, { error: DECK_ERROR }).nullable();

/**
 * `{ opponent?, decks?, names?, scenario?, format?, handSmoothing?, chooser?, startingLife?, clockMs?, clockStart?, avatars? }`.
 * `startingLife` is both seats' (a room ruleset's `game.startingLife`); absent is Forge's 20.
 * `command` plays the match as Forge's Commander or Oathbreaker (a room ruleset's `deck.command`).
 * `sharedCommander` is the one card every seat's command zone starts with (a room ruleset's
 * `game.sharedCommander`), in a `command: 'commander'` match.
 * `clockMs` runs the chess clock from each seat's time left; absent, there is none. `clockStart`
 * is when it may first run (the room's `clockStart` setting); absent is `'ready'`.
 * `avatars` is each seat's portrait for a match no room started: a probe-only test hatch
 * (the server refuses it without `CARDTABLE_PLAY_PROBE`), so trailer footage of a scenario shows faces.
 * No body, a `null` opponent and `null` decks read as a human opponent and two
 * precon seats. `names` are taken as sent; the server cleans them.
 */
export const StartMatchBodySchema = z.preprocess(
  (body) => body ?? {},
  z.strictObject(
    {
      opponent: z
        .enum(['human', 'ai'], { error: "opponent is 'human' or 'ai'" })
        .nullish()
        .transform((v) => v ?? 'human'),
      decks: z
        .tuple([deck, deck], { error: 'decks is a two-element array' })
        .nullish()
        .transform((v) => v ?? [null, null]),
      names: z.tuple([z.unknown(), z.unknown()], { error: 'names is a two-element array' }).optional(),
      scenario: z.string({ error: SCENARIO_ERROR }).min(1, { error: SCENARIO_ERROR }).max(SCENARIO_MAX, { error: SCENARIO_ERROR }).optional(),
      format: z.string({ error: FORMAT_ERROR }).min(1, { error: FORMAT_ERROR }).max(FORMAT_ID_MAX, { error: FORMAT_ERROR }).optional(),
      handSmoothing: z.boolean({ error: 'handSmoothing is a boolean' }).optional(),
      chooser: z.union([z.literal(0), z.literal(1)], { error: 'chooser is 0 or 1' }).optional(),
      startingLife: z.int({ error: STARTING_LIFE_ERROR }).min(1, { error: STARTING_LIFE_ERROR }).max(999, { error: STARTING_LIFE_ERROR }).optional(),
      command: z.enum(['commander', 'oathbreaker'], { error: "command is 'commander' or 'oathbreaker'" }).optional(),
      sharedCommander: z.string({ error: SHARED_COMMANDER_ERROR }).regex(/^[^\r\n]{1,200}$/, { error: SHARED_COMMANDER_ERROR }).optional(),
      clockMs: z.tuple([clockLeft, clockLeft], { error: CLOCK_ERROR }).optional(),
      clockStart: ClockStartSchema.optional(),
      avatars: z.tuple([avatar, avatar], { error: AVATARS_ERROR }).optional(),
    },
    { error: (iss) => (iss.code === 'unrecognized_keys' ? `unknown field ${iss.keys[0]}` : 'body must be an object') },
  ),
);
export type StartMatchBody = z.output<typeof StartMatchBodySchema>;
