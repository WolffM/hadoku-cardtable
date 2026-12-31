/*
 * The order of simultaneous abilities, drawn as the stack they are about to become. The operator,
 * 2026-12-30: *"it should behave somewhat like how scry works where you can drag things around to
 * choose the order, but instead of left/right it should be stacking them top/bottom … there should
 * also be a way to defer and let it auto stack."*
 *
 * Forge asks it as an `order` with the remember checkbox and every item an ability
 * (`PlayerControllerHuman.orderSimultaneousSa`); the server sends it only when two of the abilities
 * say different things (`stop-policy.ts`'s `orderSimultaneous`). Forge labels each one with its
 * words alone; the bridge sends the card it is of beside it (`host`). Each item is the board's own
 * ability chip (`../live/AbilityChip.tsx`: its source's art band and name, its words), one column,
 * the top one resolving first, as the stack resolves its top first: the answer's first item is the
 * one Forge resolves first (`PlayerControllerHuman.orderAndPlaySimultaneousSa` plays the list from
 * its end). Each chip carries its place, and the top one is lit.
 *
 * A chip is dragged to its place (`./row-drag.ts`, the scry's drag, read down the column); the arrow
 * keys move a focused one. OK answers the column; Auto answers the order Forge's AI would stack them
 * in (`aiOrder`, the bridge's `AiController.orderPlaySa`: Smokestack's sacrifice before its soot
 * counter), or the order Forge offered when the bridge sent none.
 */

import { useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';

import { aiOrderOf } from '@hadoku/forge-wire';

import { AbilityChip } from '../live/AbilityChip.tsx';
import { promptTileFor, PromptShell } from './PromptShell.tsx';
import { orderProblems, moveItem } from './rules.ts';
import { useRowDrag } from './row-drag.ts';
import { assertAnswerable, checkedReply, type AskOf, type PromptProps } from './types.ts';
import './trigger-stack.css';

type OrderAsk = AskOf<'order'>;

const STACK_TESTID = 'trigger-stack';

/** An order of simultaneous abilities: the remember checkbox, everything to place, every item an ability. */
export function isAbilityOrder(ask: OrderAsk): boolean {
  const all = [...ask.sourceChoices, ...ask.destChoices];
  return ask.showRememberCheckbox && ask.remainingObjectsMax === 0 && all.length > 1 && all.every((c) => c.ref?.kind === 'spellAbility');
}

/** Forge's tag on a trigger's label (`[Phase: A]`), which no player reads. */
const FORGE_TAG = /\s*\[[A-Z][A-Za-z ]*: [^\]]*\]/g;

/** An ability's words as the chip says them: Forge's label for a trigger is its words alone, with its own tag on the end. */
export function abilityWords(label: string): string {
  return label.replace(FORGE_TAG, '').trim();
}

export function TriggerStackPrompt({ ask, onAnswer, lookup }: PromptProps<'order'>) {
  // The first ask holds every item in `sourceChoices`, the re-order ask (a remembered order) in `destChoices`.
  const offered = [...ask.destChoices, ...ask.sourceChoices];
  const byKey = new Map(offered.map((c) => [c.key, c]));
  /** Every row's drag id: a small per-mount negative number, never a Forge card id (the source's id is the chip's). */
  const liftIdOf = new Map(offered.map((c, i) => [c.key, -(i + 1)]));
  const keyOfLiftId = new Map([...liftIdOf].map(([key, id]) => [id, key]));

  const [order, setOrder] = useState<readonly string[]>(() => offered.map((c) => c.key));
  const [remember, setRemember] = useState(false);

  const answer = (ordered: readonly string[], rememberDecision: boolean) => {
    const reply = { ordered: [...ordered], rememberDecision };
    assertAnswerable('order', orderProblems(ask, reply));
    onAnswer(checkedReply('order', reply));
  };

  const drag = useRowDrag({
    targets: [{ testid: STACK_TESTID, rows: true }],
    canLift: () => true,
    onDrop: (liftId, slot) => {
      const key = keyOfLiftId.get(liftId);
      if (key === undefined) return false;
      const before = slot.before === null ? null : (keyOfLiftId.get(slot.before) ?? null);
      const rest = order.filter((k) => k !== key);
      const at = before === null ? rest.length : rest.indexOf(before);
      const next = [...rest.slice(0, at), key, ...rest.slice(at)];
      if (next.join() === order.join()) return false;
      setOrder(next);
      return true;
    },
  });

  const onKey = (i: number) => (e: ReactKeyboardEvent) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (step === undefined) return;
    const to = i + step;
    if (to < 0 || to >= order.length) return;
    e.preventDefault();
    setOrder((o) => moveItem(o, i, to));
  };

  return (
    <PromptShell
      method="order"
      title="Order triggers"
      effectText={false}
      onSubmit={() => answer(order, ask.showRememberCheckbox && remember)}
      actions={
        <button type="button" data-testid="trigger-stack-auto" onClick={() => answer(aiOrderOf(ask.aiOrder, offered) ?? offered.map((c) => c.key), false)}>
          Auto
        </button>
      }
    >
      <ol className="trigger-stack" data-testid={STACK_TESTID} data-over={drag.over === STACK_TESTID || undefined}>
        {order.map((key, i) => {
          const choice = byKey.get(key)!;
          const card = choice.host === undefined ? null : promptTileFor(lookup, choice.host.id);
          const name = card?.name ?? '';
          return (
            <li
              key={key}
              className="trigger-stack__item"
              data-key={key}
              data-card-id={liftIdOf.get(key)}
              data-first={i === 0 || undefined}
              data-dragging={drag.liftedId === liftIdOf.get(key) || undefined}
              role="button"
              tabIndex={0}
              aria-label={`${i + 1}. ${name || choice.label}`}
              onPointerDown={drag.onRowPointerDown(liftIdOf.get(key)!)}
              onKeyDown={onKey(i)}
            >
              <span className="trigger-stack__place" aria-hidden="true">
                {i + 1}
              </span>
              <AbilityChip source={card} name={name} text={abilityWords(choice.label)} />
            </li>
          );
        })}
      </ol>
      {ask.showRememberCheckbox && (
        <label className="prompt__hint">
          <input type="checkbox" data-testid="zone-remember" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Remember this order
        </label>
      )}
    </PromptShell>
  );
}
