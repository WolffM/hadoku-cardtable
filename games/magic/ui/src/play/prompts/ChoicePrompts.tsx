/*
 * Choosing from a list: `getChoices`, `chooseSingleEntityForEffect`,
 * `chooseEntitiesForEffect`, `getAbilityToPlay`.
 *
 * Forge sends the list and the bounds; these draw it and count. A CARD in the
 * list is a tile — the board's own `CardTile`, art ids and all (operator, wave
 * 20 item 12: a Stoneforge-style tutor choice is a grid of cards, never a
 * concatenated text list). What renders is what the seat was sent: the ids the
 * ask carries, named by `lookup`, and nothing else.
 *
 * A player keeps their name and the `player` tag; an ability is a button in
 * rules text WITH its symbols — "{T}: Add {B}." draws the tap and the mana
 * glyph (`RulesText`), the plain words kept as the button's accessible name
 * (the operator, 2026-10-08, after Z10 and Y23: "in this place we should be
 * showing mana icons not letters"). The tick that chooses a tile is the tile's
 * border; the input itself stays in the DOM (visually hidden) so the keyboard
 * path and the live driver see exactly what they saw before.
 */

import { useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

import { CardTile } from '../../components/CardTile.tsx';

import { OptionButton, PickChoice, PromptShell, promptCardTile, promptTileFor, usePicks } from './PromptShell.tsx';
import { isZoneDividerLabel, plainRulesText, promptText, refName, translateTargetWords, type PromptLookup } from './lookup.ts';
import { ModesPrompt } from './ModesPrompt.tsx';
import { nameIndex, searchNames } from './name-search.ts';
import { RulesText } from './RulesText.tsx';
import { SlotBadges, SlotChips, slotRuleOf } from './SlotKinds.tsx';
import {
  abilityProblems,
  choiceBounds,
  chooseEntitiesProblems,
  chooseSingleProblems,
  getChoicesProblems,
  numericChoiceRange,
  pileChoiceOf,
  revealCaption,
  searchRows,
  type NumericChoiceRange,
  type PileChoice,
  type SearchRow,
} from './rules.ts';
import { assertAnswerable, checkedReply, type AskOf, type PromptProps } from './types.ts';
import { breaksSearchRule, SLOT_PROBLEM, tickPick, type CardRef, type EntityRef } from '@hadoku/forge-wire';
import type { TileCard } from '../../components/faceCrop.ts';

/** The card an option stands for, when it stands for one. */
function cardOfOption(ref: EntityRef | null): CardRef | null {
  return ref !== null && ref.kind === 'card' ? ref : null;
}

/**
 * The bound, as a LABEL. Not a sentence: the board states things, it does not
 * explain them (operator, 2026-09-24). A prompt that takes more than one counts
 * what is picked against it. An ask with nothing to choose never gets here: the
 * server answers it and sends it as a reveal (`RevealNotice.tsx`).
 */
function boundsText(picked: number, min: number, max: number): string {
  if (max > 1) return min > 0 && min < max ? `${picked} / ${min}–${max}` : `${picked} / ${max}`;
  return min === max ? `Choose ${min}` : `Up to ${max}`;
}

/**
 * One card in a choosing grid: the tile, stamped with the forge id the ask
 * carried (the wrapper `<li>` carries `data-card-id`; the inspector finds tiles
 * by that value — see the DOM contract at `Board.tsx`). The input that chooses
 * it is rendered by the caller inside the same `<label>`.
 */
function ChoiceTile({ cardRef, lookup, label }: { cardRef: CardRef; lookup: PromptLookup; label?: string }) {
  return <CardTile card={promptTileFor(lookup, cardRef.id, label)} />;
}

/**
 * The face of one row in a choosing list: a card is a tile, a player is their
 * name plus the `player` tag, anything else is the words `lookup` has for it.
 */
function RowFace({ entity, lookup }: { entity: EntityRef; lookup: PromptLookup }) {
  if (entity.kind === 'card') return <ChoiceTile cardRef={entity} lookup={lookup} />;
  return (
    <>
      {refName(lookup, entity)}
      {entity.kind === 'player' && <span className="prompt__tag">player</span>}
    </>
  );
}

/**
 * A row Forge did NOT offer: drawn, in its place, and not selectable.
 *
 * Two signals, never colour alone: no tick (so no border can light up) and the
 * word Forge's own frame implies — it was revealed, not offered. `data-choosable`
 * is what `prompt-cards.css` dims and what `search.jvm.test.ts` reads.
 */
function UnofferedRow({ row, lookup }: { row: SearchRow; lookup: PromptLookup }) {
  return (
    <span className="prompt__tile" data-testid="prompt-unoffered">
      <RowFace entity={row.ref} lookup={lookup} />
      <span className="prompt__tag">not offered</span>
    </span>
  );
}

/**
 * A search's one grid (§D.2): choosable first, in Forge's order; then what Forge only revealed.
 * `rules.ts` owns the order and the flag. A radio for one choice, a checkbox for several.
 * A `blocked` option breaks one of the search's rules beside what is ticked: greyed, not tickable.
 */
function SearchRows({
  ask,
  type,
  checked,
  blocked = () => false,
  badge,
  pick,
  confirm,
  lookup,
}: {
  ask: AskOf<'chooseSingleEntityForEffect'> | AskOf<'chooseEntitiesForEffect'>;
  type: 'radio' | 'checkbox';
  checked: (option: number) => boolean;
  blocked?: (option: number) => boolean;
  /** Drawn on an option's tile: what a ticked card answers. */
  badge?: (option: number) => ReactNode;
  pick: (option: number) => void;
  confirm: (option: number) => void;
  lookup: PromptLookup;
}) {
  const rows = searchRows(ask);
  const anyCards = rows.some((r) => r.ref.kind === 'card');
  return (
    <ul className={anyCards ? 'prompt__cards' : 'prompt__list'} data-testid={anyCards ? 'prompt-cards' : undefined}>
      {rows.map((row) => (
        <li
          key={`${row.ref.kind}:${row.ref.id}`}
          data-card-id={row.ref.kind === 'card' ? row.ref.id : undefined}
          data-choosable={row.choosable ? undefined : 'false'}
          data-blocked={row.option !== null && blocked(row.option) ? 'true' : undefined}
        >
          {row.option === null ? (
            <UnofferedRow row={row} lookup={lookup} />
          ) : (
            <PickChoice
              type={type}
              data={{ 'data-ref': `${row.ref.kind}:${row.ref.id}` }}
              checked={checked(row.option)}
              disabled={blocked(row.option)}
              onPick={() => pick(row.option!)}
              onConfirm={() => confirm(row.option!)}
            >
              <RowFace entity={row.ref} lookup={lookup} />
              {badge?.(row.option)}
            </PickChoice>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * "Choose X" — and `NumTimes`, and a keyword-cost count — as a DRAG, not a
 * radio list (first list item 13). Forge's own choices are the integers
 * `range.min..range.max`; this reads the one chosen (default its minimum, so
 * the slider always shows a value, never the "nothing ticked yet" of a radio
 * list) and answers with that choice's own key, byte-identical to what the
 * radio rendering would have sent.
 *
 * The drag reports a raw integer string (the DOM range input's own `value`);
 * `range.keys[n - range.min]` is what turns that into the wire key Forge
 * actually offered for `n` — measured against a real match (wave 34 §G item
 * 1) to never be the integer itself (`NumericChoiceRange.keys`'s own doc).
 *
 * `range.affordable`, on a mana X, is the most X the seat can pay: a notch
 * on the track at that value, the thumb's centre when it sits there.
 */
function NumberChoiceSlider({
  range,
  value,
  onChange,
}: {
  range: NumericChoiceRange;
  value: number | null;
  onChange: (key: string) => void;
}) {
  const span = range.max - range.min;
  const afford = range.affordable === undefined ? undefined : Math.min(Math.max(range.affordable, range.min), range.max);
  return (
    <div className="prompt__slider">
      <span className="prompt__slider-track">
        <input
          type="range"
          data-testid="prompt-slider"
          min={range.min}
          max={range.max}
          step={1}
          value={value ?? range.min}
          aria-label={`between ${range.min} and ${range.max}`}
          onChange={(e) => onChange(range.keys[Number.parseInt(e.target.value, 10) - range.min]!)}
        />
        {afford !== undefined && (
          <span
            className="prompt__slider-afford"
            data-testid="prompt-slider-afford"
            data-value={afford}
            aria-hidden="true"
            style={{ '--at': (afford - range.min) / span } as CSSProperties}
          />
        )}
      </span>
      <output className="prompt__slider-value" data-testid="prompt-slider-value">
        {value ?? range.min}
      </output>
    </div>
  );
}

export function GetChoicesPrompt(props: PromptProps<'getChoices'>) {
  if (props.ask.modes?.repeat === true) return <ModesPrompt {...props} />;
  const piles = pileChoiceOf(props.ask);
  if (piles !== null) return <PileChoicePrompt {...props} piles={piles} />;
  if (props.ask.faces !== undefined) return <FacePickPrompt {...props} faces={props.ask.faces} />;
  return props.ask.names !== undefined ? <NamePickPrompt {...props} /> : <ListChoicesPrompt {...props} />;
}

/**
 * A short card-name ask drawn as its cards (Booster Tutor's pack, a spellbook): one row of tiles,
 * picked as a library search's are, each answering with its name. The cards are in no zone, so each
 * tile is built from the name and the art the server stamped (`games/magic/server/src/play/name-faces.ts`),
 * under its own `n<index>` id, which the inspector enlarges like any tile.
 */
function FacePickPrompt({ ask, onAnswer, faces }: PromptProps<'getChoices'> & { faces: NonNullable<AskOf<'getChoices'>['faces']> }) {
  const bounds = choiceBounds(ask.min, ask.max);
  const { chosen, problems, pick, submit, confirm } = usePicks<string>(
    () => [],
    bounds.max === 1,
    (picks) => getChoicesProblems(ask, [...picks]),
    (picks) => {
      assertAnswerable('getChoices', getChoicesProblems(ask, [...picks]));
      onAnswer(checkedReply('getChoices', [...picks]));
    },
  );
  return (
    <PromptShell method="getChoices" title={promptText(ask.message)} problems={problems} onSubmit={submit}>
      <ul className="prompt__cards" data-testid="prompt-cards">
        {faces.map((face, i) => (
          <li key={face.name}>
            <PickChoice type={bounds.max === 1 ? 'radio' : 'checkbox'} data={{ 'data-key': face.name }} checked={chosen.includes(face.name)} onPick={() => pick(face.name)} onConfirm={() => confirm(face.name)}>
              <CardTile card={{ ...promptCardTile(0, face.name, '', undefined, face.scryfallId), cardId: `n${i}` }} />
            </PickChoice>
          </li>
        ))}
      </ul>
    </PromptShell>
  );
}

/**
 * Fact or Fiction's "choose a pile" (and the other 31 `TwoPilesEffect` cards):
 * two piles side by side, each the real card tiles the rest of the prompts
 * draw, with one button underneath — "Pile 1" / "Pile 2" — rather than two
 * more selectable "cards" in the grid (the operator, 2026-10-27: *"it's
 * strange to represent them as cards... why not just show the piles and then
 * a button underneath each"*).
 *
 * The cards between the two headers are never wrapped in a `PickChoice`: no
 * tick, no click handler, so a click on one of them does nothing at all —
 * picking a real card used to make Forge's own `chooseCardsPile` loop
 * (`PlayerControllerHuman.java:2604-2613`) re-ask, which read on screen as the
 * decision window briefly "erroring" before it came back (the operator's
 * second report). The button answers with the pile's own header key, exactly
 * what picking that header always meant.
 */
function PileChoicePrompt({ ask, onAnswer, lookup, piles }: PromptProps<'getChoices'> & { piles: readonly PileChoice[] }) {
  const answer = (key: string) => {
    const problems = getChoicesProblems(ask, [key]);
    assertAnswerable('getChoices', problems);
    onAnswer(checkedReply('getChoices', [key]));
  };
  return (
    <PromptShell method="getChoices" title={promptText(ask.message)}>
      <div className="prompt__piles" data-testid="prompt-piles">
        {piles.map((pile) => (
          <div className="prompt__pile" key={pile.key}>
            <ul className="prompt__cards" data-testid="prompt-cards">
              {pile.cards.map((c) => (
                <li key={c.id} data-card-id={c.id}>
                  <CardTile card={promptTileFor(lookup, c.id)} />
                </li>
              ))}
            </ul>
            <OptionButton testId="prompt-pile-choice" className="prompt__pile-button" ariaLabel={pile.label} onClick={() => answer(pile.key)}>
              {pile.label}
            </OptionButton>
          </div>
        ))}
      </div>
    </PromptShell>
  );
}

/**
 * A card-name ask (Cabal Therapy, Pithing Needle): a search over the names, never
 * the whole list drawn — 33,659 rows froze the tab long enough to drop its socket
 * (the operator, 2026-10-11). Typing narrows the matches; arrows move through
 * them, Enter or a click names the card.
 */
function NamePickPrompt({ ask, onAnswer }: PromptProps<'getChoices'>) {
  const names = ask.names ?? [];
  const index = useMemo(() => nameIndex(names), [names]);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const matches = useMemo(() => searchNames(index, query), [index, query]);
  const at = Math.min(active, Math.max(0, matches.length - 1));
  const pick = (name: string) => {
    const problems = getChoicesProblems(ask, [name]);
    assertAnswerable('getChoices', problems);
    onAnswer(checkedReply('getChoices', [name]));
  };
  const decline = choiceBounds(ask.min, ask.max).min === 0 ? () => onAnswer(checkedReply('getChoices', [])) : undefined;
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(Math.min(Math.max(at + step, 0), Math.max(0, matches.length - 1)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const name = matches[at];
      if (name !== undefined) pick(name);
    }
  };
  return (
    <PromptShell method="getChoices" title={promptText(ask.message)} onSubmit={decline}>
      <input
        className="prompt__input prompt__name-search"
        data-testid="prompt-name-search"
        type="search"
        role="combobox"
        aria-label={promptText(ask.message)}
        aria-expanded={matches.length > 0}
        aria-controls={`names-${ask.callId}`}
        aria-activedescendant={matches.length > 0 ? `names-${ask.callId}-${at}` : undefined}
        autoComplete="off"
        spellCheck={false}
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
      />
      <ul className="prompt__list prompt__names" id={`names-${ask.callId}`} role="listbox">
        {matches.map((name, i) => (
          <li
            key={name}
            id={`names-${ask.callId}-${i}`}
            role="option"
            aria-selected={i === at}
            data-testid="prompt-name-option"
            data-active={i === at || undefined}
            onMouseEnter={() => setActive(i)}
            onClick={() => pick(name)}
          >
            {name}
          </li>
        ))}
      </ul>
    </PromptShell>
  );
}

function ListChoicesPrompt({ ask, onAnswer, lookup }: PromptProps<'getChoices'>) {
  const bounds = choiceBounds(ask.min, ask.max);
  const known = new Set(ask.choices.map((c) => c.key));
  const range = bounds.max > 0 ? numericChoiceRange(ask) : null;
  // Reply in the order Forge listed the options, not the order they were clicked.
  const replyOf = (picks: readonly string[]) => ask.choices.map((c) => c.key).filter((k) => picks.includes(k));
  const { chosen, setChosen, problems, pick, submit, confirm } = usePicks<string>(
    () => {
      const selected = ask.selected.filter((k) => known.has(k));
      // A slider always shows a value; Forge's own default reading for `getInteger`
      // (`AbstractGuiGame.java:791-813`) is the range's minimum — `range.keys[0]`
      // is the WIRE KEY that answers it, never `String(range.min)` (wave 34 §G
      // item 1: Forge's own key is never the integer — see `NumericChoiceRange`).
      if (selected.length === 0 && range !== null) return [range.keys[0]!];
      return selected;
    },
    bounds.max === 1,
    (picks) => getChoicesProblems(ask, replyOf(picks)),
    (picks) => {
      const reply = replyOf(picks);
      assertAnswerable('getChoices', getChoicesProblems(ask, reply));
      onAnswer(checkedReply('getChoices', reply));
    },
  );

  if (range !== null) {
    const key = chosen[0] ?? null;
    // The key is never the integer (wave 34 §G item 1) — its VALUE is its
    // position in `range.keys`, offset by `range.min`.
    const index = key === null ? -1 : range.keys.indexOf(key);
    const value = index >= 0 ? range.min + index : null;
    return (
      <PromptShell method="getChoices" title={promptText(ask.message)} problems={problems} onSubmit={submit}>
        <NumberChoiceSlider range={range} value={value} onChange={(k) => setChosen([k])} />
      </PromptShell>
    );
  }

  const anyCards = ask.choices.some((c) => cardOfOption(c.ref) !== null);

  return (
    <PromptShell method="getChoices" title={promptText(ask.message)} problems={problems} onSubmit={submit}>
      <p className="prompt__hint" data-testid="prompt-bounds">
        {boundsText(chosen.length, bounds.min, bounds.max)}
      </p>
      <ul className={anyCards ? 'prompt__cards' : 'prompt__list'} data-testid={anyCards ? 'prompt-cards' : undefined}>
        {ask.choices.map((c) => {
          // Y18, second half: `TargetSelection.chooseCardFromList` splices a
          // zone-group marker ("--CARDS ON BATTLEFIELD:--", …) into Forge's
          // own choice list (`lookup.ts`'s own header has the citation chain).
          // Drawn as a rule line between the real groups — never a tick, never
          // counted, never reachable by Tab (`lookup.ts`'s `isZoneDividerLabel`).
          if (c.ref === null && isZoneDividerLabel(c.label)) {
            return <li key={c.key} className="prompt__divider" role="separator" aria-hidden="true" />;
          }
          const cardRef = cardOfOption(c.ref);
          // NOT `plainRulesText` (T4 stripped its card-id suffix): this label
          // is an IDENTITY `ChoiceTile` can fall back to (`nameFromForgeLabel`,
          // `PromptShell.tsx`), which only strips the suffix when it matches
          // THIS card's own id — blindly stripping it first would let a
          // mismatched id's art be guessed (`choices.test.ts`'s own safety
          // case: "a label whose parenthesis is not this card's id").
          const name = translateTargetWords(c.label);
          return (
            <li key={c.key} data-card-id={cardRef !== null ? cardRef.id : undefined}>
              <PickChoice type="checkbox" data={{ 'data-key': c.key }} checked={chosen.includes(c.key)} onPick={() => pick(c.key)} onConfirm={() => confirm(c.key)}>
                {cardRef !== null ? <ChoiceTile cardRef={cardRef} lookup={lookup} label={name} /> : <RulesText text={c.label} />}
              </PickChoice>
            </li>
          );
        })}
      </ul>
    </PromptShell>
  );
}

export function ChooseSingleEntityPrompt({ ask, onAnswer, lookup }: PromptProps<'chooseSingleEntityForEffect'>) {
  const replyOf = (picks: readonly number[]) => (picks[0] === undefined ? null : (ask.optionList[picks[0]] ?? null));
  const { chosen: picks, problems, pick, submit, confirm } = usePicks<number>(
    () => [],
    true,
    (p) => chooseSingleProblems(ask, replyOf(p)),
    (p) => {
      const reply = replyOf(p);
      assertAnswerable('chooseSingleEntityForEffect', chooseSingleProblems(ask, reply));
      onAnswer(checkedReply('chooseSingleEntityForEffect', reply));
    },
  );
  const chosen = picks[0] ?? null;
  const reply = replyOf(picks);

  return (
    <PromptShell
      method="chooseSingleEntityForEffect"
      title={promptText(ask.title)}
      problems={problems}
      onSubmit={submit}
      submitLabel={reply === null && ask.isOptional ? 'Choose none' : 'OK'}
    >
      <DelayedRevealNote reveal={ask.delayedReveal} lookup={lookup} />
      <SearchRows ask={ask} type="radio" checked={(option) => chosen === option} pick={pick} confirm={confirm} lookup={lookup} />
    </PromptShell>
  );
}

export function ChooseEntitiesPrompt({ ask, onAnswer, lookup }: PromptProps<'chooseEntitiesForEffect'>) {
  const bounds = choiceBounds(ask.min, ask.max);
  const replyOf = (picks: readonly number[]) => ask.optionList.filter((_, i) => picks.includes(i));
  /** The ticked cards' ids in tick order, which a slot rule drops its oldest by. */
  const cardsOf = (picks: readonly number[]) => picks.flatMap((p) => {
    const ref = ask.optionList[p]!;
    return ref.kind === 'card' ? [ref.id] : [];
  });
  const breaks = (picks: readonly number[], option: number) => {
    const ref = ask.optionList[option]!;
    return ref.kind === 'card' && breaksSearchRule(ask.rules, cardsOf(picks), ref.id);
  };
  const optionOfCard = (id: number) => ask.optionList.findIndex((r) => r.kind === 'card' && r.id === id);
  /** Ticks as the rules tick (`tickPick`): the picks keep their tick order, so a slot rule can drop what the new pick made redundant. */
  const tick = (picks: readonly number[], option: number): number[] | null => {
    const ref = ask.optionList[option]!;
    if (bounds.max === 1) return [option];
    if (ref.kind !== 'card') return [...picks, option];
    const ids = tickPick(ask.rules, cardsOf(picks), ref.id);
    return ids === null ? null : [...picks.filter((p) => ask.optionList[p]!.kind !== 'card'), ...ids.map(optionOfCard)];
  };
  const { chosen, problems, pick, submit, confirm } = usePicks<number>(
    () => [],
    bounds.max === 1,
    (picks) => chooseEntitiesProblems(ask, replyOf(picks)),
    (picks) => {
      const reply = replyOf(picks);
      assertAnswerable('chooseEntitiesForEffect', chooseEntitiesProblems(ask, reply));
      onAnswer(checkedReply('chooseEntitiesForEffect', reply));
    },
    tick,
  );
  const slots = slotRuleOf(ask.rules);
  // The kinds draw what a slot rule still needs (and, filled, how many cards it takes): those lines are not written.
  const written = slots === undefined ? problems : problems.filter((p) => p !== SLOT_PROBLEM && !(slots.fill && p.startsWith('choose at least')));
  const pickedCards = cardsOf(chosen);

  return (
    <PromptShell
      method="chooseEntitiesForEffect"
      title={promptText(ask.title)}
      problems={written}
      drawnBlock={slots === undefined ? undefined : problems.length > written.length}
      onSubmit={submit}
    >
      <DelayedRevealNote reveal={ask.delayedReveal} lookup={lookup} />
      <p className="prompt__hint" data-testid="prompt-bounds">
        {boundsText(chosen.length, bounds.min, bounds.max)}
      </p>
      {slots !== undefined && <SlotChips rule={slots} picks={pickedCards} />}
      <SearchRows
        ask={ask}
        type="checkbox"
        checked={(option) => chosen.includes(option)}
        blocked={(option) => breaks(chosen, option)}
        badge={(option) => {
          const ref = ask.optionList[option]!;
          return slots !== undefined && ref.kind === 'card' && chosen.includes(option) ? <SlotBadges rule={slots} picks={pickedCards} id={ref.id} /> : null;
        }}
        pick={(option) => {
          if (!breaks(chosen, option)) pick(option);
        }}
        confirm={(option) => {
          if (!breaks(chosen, option)) confirm(option);
        }}
        lookup={lookup}
      />
    </PromptShell>
  );
}

/**
 * "Which ability?" Each ability is a button that answers; "none" is always
 * allowed, as it is in Forge (`CMatchUI.java:1016-1024`, `oneOrNone`, and the
 * popup menu can be dismissed). An ability is not a card — it draws in words,
 * braces said out loud, never a symbol.
 */
export function GetAbilityToPlayPrompt({ ask, onAnswer, lookup }: PromptProps<'getAbilityToPlay'>) {
  const answer = (reply: (typeof ask.abilities)[number] | null) => {
    assertAnswerable('getAbilityToPlay', abilityProblems(ask, reply));
    onAnswer(checkedReply('getAbilityToPlay', reply));
  };
  const faces = facedAbilities(ask, lookup);
  if (faces !== null) {
    // Left and right move between the faces; Enter or a click plays the one in focus.
    const step = (event: KeyboardEvent<HTMLUListElement>) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
      const at = buttons.findIndex((b) => b === document.activeElement);
      const next = event.key === 'ArrowLeft' ? Math.max(0, at - 1) : Math.min(buttons.length - 1, at + 1);
      buttons[next]?.focus();
      event.preventDefault();
    };
    return (
      <PromptShell
        method="getAbilityToPlay"
        title="Choose a face"
        message={refName(lookup, ask.hostCard)}
        actions={
          <button type="button" data-testid="prompt-cancel" onClick={() => answer(null)}>
            None
          </button>
        }
      >
        <ul className="prompt__faces" data-testid="prompt-faces" onKeyDown={step}>
          {faces.map(({ ability, card }, i) => (
            <li key={ability.id}>
              <button
                type="button"
                className="prompt__face"
                data-testid="prompt-face"
                data-face={card.name}
                aria-label={card.name}
                autoFocus={i === 0}
                onClick={() => answer(ability)}
              >
                <CardTile card={card} />
              </button>
            </li>
          ))}
        </ul>
      </PromptShell>
    );
  }
  return (
    <PromptShell
      method="getAbilityToPlay"
      title="Choose ability to play"
      message={refName(lookup, ask.hostCard)}
      actions={
        <button type="button" data-testid="prompt-cancel" onClick={() => answer(null)}>
          None
        </button>
      }
    >
      <ul className="prompt__list">
        {listedAbilities(ask).map(({ ability: ab, offered }) => (
          <li key={ab.id}>
            <OptionButton
              testId="prompt-choice"
              className="prompt__choice"
              ariaLabel={plainRulesText(refName(lookup, ab))}
              disabled={!offered}
              onClick={() => {
                if (offered) answer(ab);
              }}
            >
              <RulesText text={refName(lookup, ab)} />
            </OptionButton>
          </li>
        ))}
      </ul>
    </PromptShell>
  );
}

/**
 * The offer's abilities with its `withheld` ones (`SeatGui.java`'s `withheld`: a planeswalker's loyalty
 * abilities, a land's abilities it cannot take now) put back at their places, so the picker lists them all
 * in card order and greys the ones Forge cannot take now. Never offered, so never an answer.
 */
export function listedAbilities(
  ask: PromptProps<'getAbilityToPlay'>['ask'],
): { ability: (typeof ask.abilities)[number]; offered: boolean }[] {
  const out = ask.abilities.map((ability) => ({ ability, offered: true }));
  for (const { at, ...ability } of [...(ask.withheld ?? [])].sort((a, b) => a.at - b.at)) {
    out.splice(Math.min(at, out.length), 0, { ability, offered: false });
  }
  return out;
}

/**
 * The offer as faces to pick from — each ability with the card face it is on — when the bridge named
 * a face for every ability (`SeatGui.java`'s `faceAbilities`), each face has exactly one, and this
 * seat holds every one of those faces. Null otherwise: the offer is drawn as its list of abilities.
 */
export function facedAbilities(
  ask: PromptProps<'getAbilityToPlay'>['ask'],
  lookup: PromptLookup,
): { ability: (typeof ask.abilities)[number]; card: TileCard }[] | null {
  const named = ask.abilities.map((a) => a.face);
  if (named.some((f) => f === undefined) || new Set(named).size !== named.length) return null;
  const faces = lookup.faces?.(ask.hostCard.id) ?? [];
  const out = ask.abilities.map((ability) => ({ ability, card: faces.find((c) => c.name === ability.face) }));
  return out.every((x): x is { ability: (typeof ask.abilities)[number]; card: TileCard } => x.card !== undefined) ? out : null;
}

/**
 * `DelayedReveal`: the CAPTION of a search — one sentence, one style, naming
 * the source and whose zone the seat is looking at (`rules.ts` `revealCaption`).
 * The cards live in the ONE grid the prompt draws (`rules.ts` `searchRows`), so
 * this is the line that names the pile and nothing more.
 */
function DelayedRevealNote({
  reveal,
  lookup,
}: {
  reveal: PromptProps<'chooseEntitiesForEffect'>['ask']['delayedReveal'];
  lookup: PromptProps<'chooseEntitiesForEffect'>['lookup'];
}) {
  if (reveal === null) return null;
  return (
    <p className="prompt__reveal" data-testid="prompt-reveal">
      {revealCaption(reveal, refName(lookup, reveal.owner))}
    </p>
  );
}
