/*
 * The frame every prompt draws in: a title, Forge's message, the body, the
 * reasons the current answer cannot be sent yet, and the buttons. The ask
 * prompts and the selection sheet (`SelectionPrompt.tsx`) both draw in it, so
 * `prompts.css`'s three-part column — the body the only part that scrolls, the
 * buttons pinned under it — holds for every sheet.
 *
 * The submit button is disabled while `problems` is non-empty, and `problems`
 * always comes from `rules.ts`. That is the whole enforcement story: the rules
 * are pure and tested on their own, and the shell makes them the only way out.
 *
 * This is also where the lane's one shared piece lives: `promptCardTile`, the
 * card-as-tile every prompt below renders (operator, wave 20: *"prompts are
 * cards"* — a tutor choice is the board's card look, never a text list).
 */

import { Children, createContext, useContext, useRef, useState, type MouseEvent, type ReactNode } from 'react';

import { CardTile } from '../../components/CardTile.tsx';
import { PlayerMark } from '@hadoku/game-ui/components/PlayerMark.tsx';
import type { DraftCard } from '@hadoku/shared';
import type { AskSource } from '@hadoku/forge-wire';
import type { BoardCopy } from '../board-view.ts';

import { useConfirmKey } from '../live/keys.ts';
import './prompts.css';
import './prompt-list.css';
import './prompt-faces.css';
import './prompt-cards.css';
import './prompt-amounts.css';
import './prompt-zones.css';
import './prompt-answers.css';
import './prompt-slider.css';
import './reveal-notice.css';
import './prompt-naming.css';
import { useIdleMark } from './idle.ts';
import { plainRulesText, type PromptLookup } from './lookup.ts';
import { RulesText } from './RulesText.tsx';
import type { PromptMethod } from './types.ts';
import { choiceInput } from '@hadoku/game-ui/components/choice.ts';

export interface PromptShellProps {
  /** `data-prompt`: the ask's method, or `selection` for Forge's `setSelectables` sheet. */
  method: PromptMethod | 'selection';
  title: string;
  /** The dialog's accessible name when it is more than the title (a selection's whole prompt line). */
  label?: string;
  message?: ReactNode;
  problems?: readonly string[];
  /**
   * For a sheet whose body DRAWS why it cannot be answered yet instead of
   * writing it (the damage window's pool): OK is disabled while this is true,
   * and no reason line is written or reserved.
   */
  drawnBlock?: boolean;
  submitLabel?: string;
  /** Omit for a prompt that answers without a button (the zone prompts). */
  onSubmit?: () => void;
  /**
   * The other answers, after submit in the row (`AnswerRow`): an array, one
   * node per answer, affirmative first, so the row can count them.
   */
  actions?: ReactNode;
  /** `AnswerRow`'s own `aside`: a box beside the answers (a trigger target's "Same target for all"). */
  aside?: ReactNode;
  /**
   * `AnswerRow`'s own `yesNo`: set only by a caller whose `actions` are a real yes/no. A generic action
   * list (a selection's Cancel, a mode's options) leaves it unset and never splits left/right.
   */
  yesNo?: boolean;
  /** The card the whole question is about, drawn beside the title and the message (`promptThumb`). */
  face?: ReactNode;
  /**
   * False for a sheet whose body says what the effect does by itself (`MovePrompt.tsx`'s named zones):
   * the source card is still drawn in the head, its text is not.
   */
  effectText?: boolean;
  /**
   * The ability text a selection's question needs under it (`promptLines`), drawn as the ask's
   * effect line is. A selection is not an ask, so it has no ask source to draw one from.
   */
  context?: string | null;
  children?: ReactNode;
}

/**
 * The card the open ask was raised on behalf of, and Forge's own text for that effect (the
 * bridge's `askSource`: a replacement running, or the stack item resolving), with the lookup that
 * names it. `PromptFor` provides it for every ask, so every sheet draws it the same way without
 * each prompt passing it on: the card as the head's `face` (`promptThumb`) when the prompt has no
 * face of its own, and the effect's text under the title. The operator, 2026-10-15, on Cavern of
 * Souls' creature-type list: *"it should show the effect text of cavern of souls"*.
 */
export const AskSourceContext = createContext<{ source: AskSource; lookup: PromptLookup } | null>(null);

/**
 * The title, broken where Forge already broke it.
 *
 * The operator, 2026-09-28: *"theres no newline here: 'Seat 1 activated Slagstorm
 * - Choose a mode' i think choose a mode should be on its own line."*
 *
 * The STRING is Forge's — it composes `<what happened> - <what you must do>` and
 * hands it over as one line — and the line break is ours to render. So this
 * splits on Forge's own separator, the first spaced hyphen, and draws the two
 * halves as two lines: what happened, quieter, and then the instruction, which is
 * the part the player has to act on.
 *
 * Nothing is added, removed or reworded: `aria-label` on the dialog is still the
 * whole original string, and a title with no separator draws exactly as it did.
 * The separator itself goes, because that is what a line break is for.
 */
const TITLE_SPLIT = /^(.+?) - (.+)$/s;

function PromptTitle({ title }: { title: string }) {
  const split = TITLE_SPLIT.exec(title);
  if (split === null)
    return (
      <h3 className="prompt__title ct-panel__title">
        <RulesText text={title} />
      </h3>
    );
  return (
    <h3 className="prompt__title ct-panel__title" data-split="">
      <span className="prompt__title-source">
        <RulesText text={split[1]!} />
      </span>
      <span className="prompt__title-task">
        <RulesText text={split[2]!} />
      </span>
    </h3>
  );
}

/** Words compared as a reader compares them: case, spacing and a closing full stop do not count. */
function wordsOf(text: string): string {
  return plainRulesText(text).toLowerCase().replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
}

/**
 * The ask's effect line as the sheet draws it, or null when it would say nothing new.
 *
 * The stack's own description leads with the card's name (`Ponder - Look at the top 3 cards …`);
 * when the head draws that card (`drawsCard`) the name is said once, by the card, and the line
 * keeps only the effect. And Forge often writes the effect into the question itself — an optional
 * trigger asks *"Use triggered ability of X? (When X enters, …)"* — so a title, dialog label or
 * plain-text message that already holds the effect leaves no line at all.
 */
function effectLine(asked: { source: AskSource; lookup: PromptLookup }, drawsCard: boolean, words: readonly ReactNode[]): string | null {
  const { text: said } = asked.source;
  const name = asked.lookup.card(asked.source.card.id)?.name;
  const lead = name === undefined ? '' : `${name} - `;
  const named = lead !== '' && said.toLowerCase().startsWith(lead.toLowerCase());
  const text = (named ? said.slice(lead.length) : said).trim();
  const effect = wordsOf(text);
  if (effect === '' || words.some((w) => typeof w === 'string' && wordsOf(w).includes(effect))) return null;
  return drawsCard ? text : said;
}

export function PromptShell({
  method,
  title,
  label,
  message,
  problems = [],
  drawnBlock,
  submitLabel = 'OK',
  onSubmit,
  actions,
  aside,
  yesNo,
  face,
  effectText = true,
  context = null,
  children,
}: PromptShellProps) {
  const sheet = useRef<HTMLElement>(null);
  useIdleMark(sheet);
  useConfirmKey();
  const asked = useContext(AskSourceContext);
  const head = face ?? (asked === null ? undefined : promptThumb(asked.lookup, asked.source.card, 'prompt-source'));
  const said = context ?? (asked === null || !effectText ? null : effectLine(asked, face === undefined, [title, label, message]));
  const effect = said === null ? null : (
    <p className="prompt__source" data-testid="prompt-source-text">
      <RulesText text={said} />
    </p>
  );
  return (
    <section ref={sheet} className="prompt ct-panel" data-prompt={method} role="dialog" aria-label={plainRulesText(label ?? title)}>
      {head === undefined ? (
        <>
          <PromptTitle title={title} />
          {effect}
          {message !== undefined && message !== '' && <p className="prompt__message">{message}</p>}
        </>
      ) : (
        <div className="prompt__head">
          {head}
          <div className="prompt__head-text">
            <PromptTitle title={title} />
            {effect}
            {message !== undefined && message !== '' && <p className="prompt__message">{message}</p>}
          </div>
        </div>
      )}
      <div className="prompt__body">{children}</div>
      {/*
       * Kept in the layout, empty, on any sheet with an OK: the sheet is centred
       * in its host, so a reason line coming and going moved every row under the
       * pointer — the second click of a double click landed beside the row it
       * meant (measured on a real Cryptic Command's mode sheet).
       */}
      {((onSubmit !== undefined && drawnBlock === undefined) || problems.length > 0) && (
        <ul className="prompt__problems" data-testid="prompt-problems" data-empty={problems.length === 0 || undefined} aria-live="polite">
          {problems.length === 0 ? (
            <li aria-hidden="true">{'\u00a0'}</li>
          ) : (
            problems.map((p) => <li key={p}>{p}</li>)
          )}
        </ul>
      )}
      {(onSubmit !== undefined || actions !== undefined || aside !== undefined) && (
        <AnswerRow className="prompt__actions" yesNo={yesNo} aside={aside}>
          {onSubmit !== undefined && (
            <button
              type="button"
              className="prompt__submit"
              data-testid="prompt-submit"
              disabled={problems.length > 0 || drawnBlock === true}
              onClick={onSubmit}
            >
              {submitLabel}
            </button>
          )}
          {actions}
        </AnswerRow>
      )}
    </section>
  );
}

/**
 * A card a prompt was asked about, as the board's own `CardTile` draws it.
 *
 * An ask never carries a card — it carries a `{ kind: 'card', id }` ref and the
 * name, printing and art id come from `lookup.ts`, off the face the server sent
 * this seat — so the tile is built here from those facts. The art id is the
 * face's own `ScryfallId`, the one the board draws: a card this seat was sent no
 * id for draws the text tile, which is the same fallback the board makes.
 *
 * What the board has and this has not — cost, type line, oracle text, stats —
 * the lookup does not carry (it is a prompt's seam, not a board's). Nothing here
 * invents a fact the wire did not send.
 *
 * `cardId` is `w<forge id>` on purpose: that is the draft's namespace
 * `CardTile` stamps its own `data-card-id` in, which the DOM contract
 * (`Board.tsx`) already accounts for — the prompt's tile wrapper carries the
 * bare forge id beside it.
 *
 * **`name` is the card's IDENTITY; `label` is what the tile SAYS (wave 25 §F).**
 * For a reveal Forge pre-renders each option with `CardView.toString()` —
 * `zoneText + name + " (" + id + ")"` (`CardView.java:1214-1232`) — so the
 * caller's label is `Mox Opal (130)`; `label`, when a caller has one, only
 * replaces the words on the tile.
 */
export function promptCardTile(forgeId: number, name: string, setCode = '', label?: string, scryfallId?: string): DraftCard {
  const card: DraftCard = {
    cardId: `w${forgeId}`,
    // What the tile says. Forge's own wording wins where a caller has it — it
    // may carry a zone or a qualifier the lookup cannot know — but it is never
    // the key the art is resolved by.
    name: label ?? name,
    manaCost: [],
    manaValue: 0,
    colors: [],
    typeLine: '',
    oracleText: '',
    setCode,
    collectorNumber: '',
    // The rarity letter the board's tiles draw for a card whose rarity the
    // wire did not carry (`adapter.ts` maps unknown the same way).
    rarity: 'special',
  };
  if (scryfallId !== undefined) card.scryfallId = scryfallId;
  return card;
}

/**
 * The tile for a card an ask named, built from the lookup alone — the one place
 * a prompt turns a `{ kind: 'card', id }` into a face.
 *
 * Every card-drawing prompt goes through this rather than reaching for the
 * name and the set code separately, so "a prompt resolves art the way the board
 * does" is one function instead of a convention.
 *
 * ## A tile's name is not its label (wave 25 §F)
 *
 * `label` is Forge's pre-rendered wording for the asks that have one —
 * `getChoices` (so: every `reveal`, `AbstractGuiGame.java:786`) and `order`,
 * both of which reach `PlayBridge`'s `choices()` with a null display function
 * and therefore label each option `String.valueOf(item)`, i.e.
 * `CardView.toString()`. This function used to hand that string on as the card's
 * NAME, so the art key became `Mox Opal (130)` and every revealed card drew the
 * text tile with no art at all — the operator's report, and the `(130)` in the
 * name was its fingerprint.
 *
 * So: **identity comes from the lookup, the label is display only.** The art is
 * the face's own `ScryfallId`, exactly as `adapter.ts` reads it for the board,
 * and it is the same whether a caller passed a label or not.
 *
 * The lookup does hold those facts for a revealed card: Forge calls
 * `tempShowCards` → `addMayLookTemp` before revealing
 * (`PlayerControllerHuman.java:182-195`), so the card projects as `full` to the
 * seat being shown it — measured against the real jar in
 * `../live/prompts.jvm.test.ts` (§F.2), which prints what the lookup held for
 * every id a reveal labelled.
 *
 * When the lookup knows nothing, the label is the only name there is: the tile
 * says it with Forge's decoration removed (`nameFromForgeLabel`), and draws no art.
 */
export function promptTileFor(lookup: PromptLookup, forgeId: number, label?: string): DraftCard & { copyOf?: BoardCopy } {
  const facts = lookup.card(forgeId);
  const identity = facts?.name ?? (label === undefined ? `card #${forgeId}` : nameFromForgeLabel(label, forgeId));
  // Forge's wording, without the " (id)" its `CardView.toString()` ends in: an id is never a card's name.
  const card = promptCardTile(forgeId, identity, facts?.setCode ?? '', label === undefined ? undefined : nameFromForgeLabel(label, forgeId), facts?.scryfallId);
  // Its other faces, the board's own (`lookup.faces`: the one on show first), for the inspector's wheel.
  const faces = lookup.faces?.(forgeId).slice(1) ?? [];
  if (faces.length > 0) card.faces = [...faces];
  // A copy says so, as on the board: its tile wears the copy mark (Heirloom Epic's tap choice, Draft Major #1).
  const copyOf = facts?.copyOf;
  return copyOf === undefined ? card : { ...card, copyOf };
}

/**
 * The card name inside a `CardView.toString()` label: Forge renders
 * `(zoneText + ' ' + name + " (" + id + ")").trim()` (`CardView.java:1215-1233`),
 * where `zoneText` is a bracketed `[Main game: Library]` only for a card in a
 * subgame's sideboard (`CardView.java:1189-1211`). The suffix is stripped only
 * when its id is this card's own, so a label that merely ends in a parenthesis is
 * left alone.
 */
export function nameFromForgeLabel(label: string, forgeId: number): string {
  const suffix = ` (${forgeId})`;
  if (!label.endsWith(suffix)) return label;
  return label.slice(0, -suffix.length).replace(/^\[[^\]]*\] /, '');
}

/**
 * A row's face: the board's `CardTile` when it stands for a card, the words
 * otherwise: `MovePrompt.tsx`'s zones hold either.
 */
export function cardOrWordsFace(lookup: PromptLookup, cardId: number | undefined, label?: string): ReactNode {
  if (cardId !== undefined) return <CardTile card={promptTileFor(lookup, cardId, label)} />;
  return <span className="prompt__item">{label}</span>;
}

/**
 * A card or a player a prompt names, as a small face: the board's own
 * `CardTile` (art through the same lookup as every prompt tile,
 * `promptTileFor`) or the seat's own `PlayerMark`. The wrapper carries the bare
 * forge id, so hovering it opens the one expanded card view as a grid tile does.
 */
export function promptThumb(lookup: PromptLookup, ref: { kind: string; id: number }, testId?: string): ReactNode {
  if (ref.kind === 'player') {
    return (
      <span className="prompt__thumb" data-thumb="player" data-player-id={ref.id} data-testid={testId}>
        <PlayerMark />
      </span>
    );
  }
  return (
    <span className="prompt__thumb" data-thumb="card" data-card-id={ref.id} data-testid={testId}>
      <CardTile card={promptTileFor(lookup, ref.id)} />
    </span>
  );
}

/**
 * Every decision box's answers, as one row along its bottom: the prompt
 * sheet's (`PromptShell`), `ConfirmPrompt`'s, and the board's own concede and
 * payment boxes. The operator, 2026-10-21: *"a question with yes/no must put
 * yes/no on opposite ends of the decision box. anchor one bottom left, the
 * other bottom right."* and, 2026-10-22: *"yes always bottom right."*
 *
 * Pairing is the caller's word, never the count of answers: Forge puts a colour pick, Keep/Mulligan or
 * Top/Bottom on the same two-button bar a real yes/no uses, and split left/right those read as a yes/no
 * (the operator, 2026-10-24: *"let's keep the left/right decisions only for yes/no"*). So a pair
 * (`data-pair`, `prompt-answers.css`) needs `yesNo` and two answers: the affirmative — Forge's button one, the
 * sheet's OK — anchored bottom-RIGHT,
 * the other bottom-left, and `aside` (the "Always" box, the payment's life
 * button) between them. Every other row — `yesNo` false or absent, any other
 * count, or a caller that cannot say what its answers mean (`PromptShell`'s
 * own `actions` row below, which never knows) — stays at the right edge, with
 * `aside` leading. Children are the answers, affirmative first; the row
 * counts them, so a caller hands each one as its own child (an array, never
 * one fragment). Every answer is a real button with one look and one height:
 * a sheet's Cancel used to be a text link pinned to the row's top beside a
 * filled OK, and its other answers the browser's own grey face.
 */
export function AnswerRow({
  className,
  aside,
  yesNo,
  start,
  secondFirst,
  children,
}: {
  className?: string;
  aside?: ReactNode;
  /** The caller's own word that these two answers are a real yes/no — never inferred from their count. */
  yesNo?: boolean;
  /**
   * The answers sit where a No goes, bottom-left: the caller's word that answering ends the player's own
   * choosing rather than agreeing to a step (Done Attacking, Done Blocking).
   */
  start?: boolean;
  /**
   * The second answer is drawn first, and the two stand further apart (`prompt-answers.css`): the caller's word
   * that its second answer is a step on the way to its first (declare-attackers' "All" before "Done
   * Attacking"). Only the drawing moves: the first answer is still the affirmative its caller handed in.
   */
  secondFirst?: boolean;
  children: ReactNode;
}) {
  const given = Children.toArray(children);
  const pair = yesNo === true && given.length === 2;
  const reorder = !pair && secondFirst === true && given.length === 2;
  const answers = reorder ? [given[1], given[0]] : given;
  const side = aside === undefined || aside === null || aside === false ? null : <span className="answers__aside">{aside}</span>;
  return (
    <div
      className={className === undefined ? 'answers' : `${className} answers`}
      data-pair={pair || undefined}
      data-start={(!pair && start === true) || undefined}
      data-second-first={reorder || undefined}
    >
      {pair ? (
        <>
          {answers[1]}
          {side}
          {answers[0]}
        </>
      ) : (
        <>
          {side}
          {answers}
        </>
      )}
    </div>
  );
}

/**
 * One answer button in a row of them — `showOptionDialog`'s options,
 * `confirm`'s yes/no (`DialogPrompts.tsx`) and `GetAbilityToPlayPrompt`'s
 * abilities (`ChoicePrompts.tsx`) rendered this same shape under three
 * separate hands before T1 folded them into one. The content (plain text, a
 * `ManaPip`, `RulesText`) and the markers that make sense for it are the
 * caller's; this owns only the button itself.
 */
export function OptionButton({
  testId,
  className,
  dataDefault,
  dataAnswer,
  autoFocus,
  ariaLabel,
  disabled,
  onClick,
  children,
}: {
  testId: string;
  className?: string;
  /** `data-default` — Forge's own default for this ask, where one exists. */
  dataDefault?: boolean;
  /** `data-answer` — `confirm`'s own true/false shape, read by `LiveBoard.test.ts`. */
  dataAnswer?: string;
  autoFocus?: boolean;
  ariaLabel?: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={className}
      data-testid={testId}
      data-default={dataDefault || undefined}
      data-answer={dataAnswer}
      data-confirm-key=""
      aria-label={ariaLabel}
      autoFocus={autoFocus === true}
      disabled={disabled === true}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** `item` ticked or unticked; a one-pick list holds at most the one. */
export function togglePick<T>(list: readonly T[], item: T, single: boolean): T[] {
  if (list.includes(item)) return list.filter((x) => x !== item);
  return single ? [item] : [...list, item];
}

/**
 * The picks of a pick-then-OK prompt, and the two ways to answer with them.
 *
 * `submit` is the OK button: the picks as they stand. `confirm` is a double
 * click on one row (the operator, 2026-10-13: *"double click to confirm without
 * needing to click ok"*): the picks WITH that row — the row alone in a one-pick
 * list — answer at once when `problemsOf` has nothing against them, and
 * otherwise stay picked for the player to finish, so a double click never sends
 * what OK would refuse. `answer` is the prompt's own reply for a set of picks.
 *
 * `tick`, when given, is how a row joins the picks: the picks it leaves (kept in tick order, so it
 * may drop what the new row made redundant), or null when the row may not be ticked. Unticking a
 * row only ever removes it.
 */
export function usePicks<T>(
  initial: () => T[],
  single: boolean,
  problemsOf: (picks: readonly T[]) => readonly string[],
  answer: (picks: readonly T[]) => void,
  tick: (picks: readonly T[], item: T) => T[] | null = (picks, item) => togglePick(picks, item, single),
) {
  const [chosen, setChosen] = useState<T[]>(initial);
  return {
    chosen,
    setChosen,
    problems: problemsOf(chosen),
    pick: (item: T) => setChosen((prev) => (prev.includes(item) ? togglePick(prev, item, single) : (tick(prev, item) ?? prev))),
    submit: () => answer(chosen),
    confirm: (item: T) => {
      const next = single ? [item] : chosen.includes(item) ? chosen : (tick(chosen, item) ?? chosen);
      if (problemsOf(next).length === 0) answer(next);
      else setChosen(next);
    },
  };
}

/**
 * One pickable row of a prompt: the tick (`prompt-choice`, a checkbox or a
 * radio) and the row's face in one `<label>`, so a click anywhere on the face
 * ticks it.
 *
 * A click on a picked row unpicks it, a radio's too (the operator, 2026-10-22: *"i don't need a
 * 'clear choice' button to appear when choosing things. just clicking on the selected choice
 * should 'unselect' it"*): every click is `onPick`, the one toggle, made on the click itself and never
 * on a change (`@hadoku/game-ui/components/choice.ts` has why: a browser fires no `change` for a radio
 * that is already checked, and a render during the click can swallow the one it does fire).
 *
 * A double click is `onConfirm`. Its first click ticks the row as any click
 * does; the second click of the pair is not a second toggle (it would untick
 * what the first just ticked), so the row stays picked for `onConfirm` to answer
 * with. Nothing here drags, so the ordering prompts' row drag is untouched.
 */
export function PickChoice({
  type,
  checked,
  disabled = false,
  onPick,
  onConfirm,
  data,
  children,
}: {
  type: 'checkbox' | 'radio';
  checked: boolean;
  disabled?: boolean;
  onPick: () => void;
  onConfirm: () => void;
  /** The input's own `data-*` markers (`data-key`, `data-ref`, `data-card-id`). */
  data: Record<`data-${string}`, string | number>;
  children: ReactNode;
}) {
  return (
    <label
      onClick={(e: MouseEvent) => {
        if (e.detail > 1) e.preventDefault();
      }}
      onDoubleClick={onConfirm}
    >
      <input
        type={type}
        name={type === 'radio' ? 'prompt-single' : undefined}
        data-testid="prompt-choice"
        {...data}
        checked={checked}
        disabled={disabled}
        {...choiceInput(onPick)}
      />
      {children}
    </label>
  );
}
