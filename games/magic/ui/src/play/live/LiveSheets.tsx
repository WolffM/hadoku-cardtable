/*
 * The sheets the live board opens over the table: the decision in portrait's bar (`BarAnswer`), the
 * other seat's turn (`WaitingPop`), one of Forge's asks behind its boundary (`LivePrompt`,
 * `PromptBoundary`), the payment window, and this side's own questions — mana floating, Concede and the
 * other seat's take-back ask. Each is a pure function of its props and the match; the board decides when
 * each is up.
 */
import { Component, useId, useLayoutEffect, useRef, type ReactNode } from 'react';

import type { TakeBackKind } from '@hadoku/shared';
import { colorWordToken, ManaPip } from '../../components/ManaPip.tsx';
import { ConfirmPrompt, type ConfirmPromptButton } from '../prompts/ConfirmPrompt.tsx';
import { useIdleMark } from '../prompts/idle.ts';
import { isPromptMethod, PromptFor, type AskOf, type PromptMethod } from '../prompts/index.ts';
import { lookupFromState, offeredAbilityLabel, promptLines, withAbilityLabels } from '../prompts/lookup.ts';
import { AnswerRow } from '../prompts/PromptShell.tsx';
import { RulesText } from '../prompts/RulesText.tsx';
import { pressWithSound } from './live-report.ts';
import {
  answerAsk,
  answerConfirm,
  declaringAttackers,
  lifePayable,
  lifePayer,
  lifePerPress,
  liveBar,
  payWithLife,
  previewDamage,
  type LiveAsk,
  type LiveMatch,
} from './match.ts';
import { offsetToPoint, pointerAt, QuestionHost } from './movable.tsx';

/** An open decision, as portrait's bottom bar draws it (`BarAnswer`) and its sheet does on desktop. */
export interface BarAnswerProps {
  /** The sheet's own testid (`live-decision`, `live-confirm`): the bar draws the same decision, so its readers find it there. */
  testId: string;
  message: string;
  context: string | null;
  button1: ConfirmPromptButton | undefined;
  button2: ConfirmPromptButton | undefined;
  /** Button two is a step on the way to button one ("All" before "Done Attacking"): drawn first, further apart. */
  secondFirst?: boolean;
}

/**
 * The open decision in portrait's bottom bar (Mockup 2: "the decision's button replaces OK, with its
 * prompt as one line"): Forge's question, and its ability text after it where it has one, clamped to
 * the bar's height, then its buttons, the second before the first so the first stands where OK stood.
 */
export function BarAnswer({ testId, message, context, button1, button2, secondFirst }: BarAnswerProps) {
  const slot = useRef<HTMLDivElement>(null);
  useIdleMark(slot);
  return (
    <div ref={slot} className="action-bar__slot" data-testid={testId} data-second-first={secondFirst || undefined}>
      <p className="action-bar__prompt">
        <span className="confirm__message">{message}</span>
        {context !== null && context !== '' && <span className="action-bar__context"> {context}</span>}
      </p>
      {[button2, button1].map((b, i) => {
        if (b === undefined) return null;
        const button = (
          <button
            key={i}
            type="button"
            className={i === 1 ? 'action-bar__answer action-bar__answer--go' : 'action-bar__answer'}
            data-testid={b.testId}
            data-highlight={b.highlight || undefined}
            data-confirm-key={i === 1 && b.danger !== true ? '' : undefined}
            aria-label={b.label}
            disabled={!b.enabled}
            onClick={b.onClick}
          >
            {colorWordToken(b.label) === null ? b.label : <ManaPip token={colorWordToken(b.label)!} />}
          </button>
        );
        // A disabled button takes no pointer, so its words ride on a wrapper the board's tooltip finds.
        return b.tip === undefined ? button : (
          <span key={i} className="action-bar__tip" data-tip={b.tip}>
            {button}
          </span>
        );
      })}
    </div>
  );
}

/**
 * The operator: *"the 'Waiting for Hadoku to decide for
 * Serum Visions...' text at the top is a bit easy to miss. can we instead
 * move text like that to the 'decision popout' area? similar to how it shows
 * 'Waiting for {opponent}...' during the mulligan phase? i think that would
 * be cleaner."*
 *
 * One component, one testid, for BOTH uses the old code drew separately: the
 * ordinary mid-game wait (the deleted `live__waiting` top line, out of flow
 * over the board) and the pregame wait (the coin toss, either seat's opening
 * mulligan — W1's own `live-pregame-wait`). Both now draw the exact same
 * `section.confirm[role=status]` shape, in the SAME `.live__prompt` slot every
 * other decision pop-up uses, carrying whatever sentence the caller already
 * computed (`waitingSentence`'s verb table for the mid-game case, or the
 * plain "Waiting for {name}…" pregame has no Forge text to extend). No
 * buttons: there is nothing on this seat's wire to answer with either way.
 *
 * **Made dead, deleted**: the top-line `live__waiting` element and its CSS
 * (`live.css`'s breathing dot); the two testids `live-pregame-wait` and
 * `live-pregame-wait-host` (collapsed into this component's one,
 * `live-waiting-pop`).
 *
 * It stands where every question does, and never moves itself: `QuestionHost` opens it clear of the stack's
 * cards, as it opens any other.
 */
export function WaitingPop({ sentence }: { sentence: string }) {
  return (
    <QuestionHost>
      <section className="confirm" data-testid="live-waiting-pop" role="status" aria-live="polite">
        <p className="confirm__message">{sentence}</p>
      </section>
    </QuestionHost>
  );
}

interface BoundaryProps {
  onError: (error: unknown) => void;
  children: ReactNode;
}

/** Catches a prompt component's throw; see the module header. Keyed by callId, so it resets per ask. */
export class PromptBoundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export function LivePrompt({ match, ask }: { match: LiveMatch; ask: LiveAsk }) {
  if (ask.method === 'showConfirmDialog') {
    const yes = ask.yesButtonText === '' ? 'Yes' : ask.yesButtonText;
    const no = ask.noButtonText === '' ? 'No' : ask.noButtonText;
    return (
      <ConfirmPrompt
        testId="confirm-dialog"
        role="alertdialog"
        title={ask.title === '' ? 'A question' : ask.title}
        message={ask.message}
        callId={ask.callId}
        button1={{ label: yes, enabled: true, answer: 'yes', isDefault: ask.defaultYes, onClick: () => answerConfirm(match, ask.callId, true) }}
        button2={{ label: no, enabled: true, answer: 'no', isDefault: !ask.defaultYes, onClick: () => answerConfirm(match, ask.callId, false) }}
      />
    );
  }
  if (!isPromptMethod(ask.method)) {
    // Unreachable while forge-wire's blocking set is the fifteen; a sixteenth
    // would land here, and throwing makes the boundary abort it.
    throw new Error(`no prompt component for ${ask.method}`);
  }
  return (
    <PromptFor
      ask={ask as AskOf<PromptMethod>}
      // `getAbilityToPlay` is the one ask whose options carry their own label
      // (the bridge sends Forge's description, and a spell's cost beside it:
      // `offeredAbilityLabel`; the state channel has no SpellAbilityView to read). Layered over the fold so an
      // unlabelled offer still draws its "ability #id" fallback.
      lookup={withAbilityLabels(lookupFromState(match.state), abilityLabelsOf(ask))}
      onAnswer={(reply) => answerAsk(match, ask.callId, ask.method, reply)}
      onPreview={(amounts) => previewDamage(match, ask.callId, amounts)}
    />
  );
}

/** The labels a `getAbilityToPlay` offer carries, its withheld abilities' too, keyed by ability id. */
function abilityLabelsOf(ask: LiveAsk): Record<number, string> {
  if (ask.method !== 'getAbilityToPlay') return {};
  const out: Record<number, string> = {};
  for (const ab of [...ask.abilities, ...(ask.withheld ?? [])]) {
    const label = offeredAbilityLabel(ab);
    if (label !== undefined) out[ab.id] = label;
  }
  return out;
}

/* ── Forge's second button, and the two labels we refuse ───────────────── */

/**
 * Whether Forge's SECOND button is offered at all.
 *
 * The operator, 2026-09-28: *"i hate the 'alpha strike' button just delete it."*
 * There is no alpha-strike affordance in this repo and there never was —
 * `grep -rni alpha` over `apps/`, `packages/` and `e2e/` finds two doc lines
 * about Forge's protocol and nothing else. What the operator saw is **Forge's own
 * label, painted by us**:
 *
 *     InputAttack.java:89
 *       String alphaLabel = canCallBackAttackers() ? localizer.getMessage("lblCallBack")
 *                                                  : localizer.getMessage("lblAlphaStrike");
 *     res/languages/en-US.properties:472   lblAlphaStrike=Alpha Strike
 *
 * and the two call sites below, which render `bar.label2` verbatim. So the button
 * is Forge's and the fix is ours: during declare-attackers we do not offer it.
 *
 * **`Call Back` is refused too, on the operator's own instruction, and the cost
 * is real and named rather than hidden:** `Call Back` is Forge's `lblCallBack`,
 * offered exactly when `InputAttack.canCallBackAttackers()` is true, and it was
 * the only way this UI ever let a player UN-DECLARE attackers they had already
 * committed to. `declaringAttackers` alone decides it, so the button is refused
 * for the whole of declare-attackers and never unlocks partway through.
 *
 * Off `declaringAttackers` — structured state Forge already tells this client,
 * never off the label's TEXT, because the label is localized and a client that
 * reads Forge's prose to decide what a button means is a client that breaks in
 * French.
 *
 * The decision pop-up does not draw Forge's second button at all
 * while this is false. The payment window's own cancel button
 * (`live-payment-cancel`) stays in the DOM disabled instead — it has its own
 * fixed sheet, so there is nothing there for a vanishing child to break.
 */
export function offersSecondButton(match: LiveMatch): boolean {
  return !declaringAttackers(match);
}

/** How far over a finger's press the mana-floating ask's bottom edge stands, in px. */
const OVER_FINGER_PX = 16;

/**
 * A pass with mana floating, held for a word first (the operator, 2026-11-05, after a seat tapped an
 * Island in its draw step and passed: *"if they tapped a land to make mana and try to go next phase,
 * let's warn them with a prompt and give them a chance to untap"*). The pool empties when the step
 * ends. `Untap` is offered only while Forge can still take the tap back (its own `Undo (N)`); without
 * it the choice is to pass anyway or stay. Forge's own warning (`InputPassPriority.passPriority`,
 * `UI_MANA_LOST_PROMPT`) only ever asks Forge's local GUI player, which a seat here never is.
 *
 * It opens at the press that opened it (the operator, 2026-11-05: *"the position should be centered on
 * where the players cursor is"*): centred on the pointer, or just above a finger, held whole inside its host
 * (the match box; above the bar on a phone). The press is the pointer's spot on the board as the ask opens
 * (`pointerAt`): a click's own, or where the pointer rests for a press from a key. With no pointer yet it
 * stays where `.live__ask` centres it.
 */
export function ManaFloatingAsk({ canUntap, onUntap, onPass, onStay }: { canUntap: boolean; onUntap: () => void; onPass: () => void; onStay: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    const sheet = host?.firstElementChild;
    const at = host === null ? null : pointerAt(host);
    if (host === null || !(sheet instanceof HTMLElement) || at === null) return undefined;
    const place = (): void => {
      sheet.style.removeProperty('translate');
      const by = offsetToPoint(at, sheet.getBoundingClientRect(), host.getBoundingClientRect(), at.finger ? OVER_FINGER_PX : null);
      sheet.style.translate = `${Math.round(by.x)}px ${Math.round(by.y)}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, []);
  return (
    <div
      ref={hostRef}
      className="live__ask"
      data-testid="live-mana-ask"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onStay();
      }}
    >
      <ConfirmPrompt
        testId="live-mana-sheet"
        role="alertdialog"
        title="Mana floating"
        message="It empties when this step ends."
        button1={{ label: 'Pass anyway', enabled: true, testId: 'live-mana-pass', onClick: onPass }}
        button2={
          canUntap
            ? { label: 'Untap', enabled: true, testId: 'live-mana-untap', isDefault: true, onClick: onUntap }
            : { label: 'Cancel', enabled: true, testId: 'live-mana-stay', isDefault: true, onClick: onStay }
        }
      />
    </div>
  );
}

/* ── Concede, behind a confirmation ─────────────────────────────────── */

/**
 * The confirmation Concede opens. It sends nothing itself: `onConcede` is the
 * only path to `concede`, and `onCancel` is the only other way out.
 *
 * `role="alertdialog"` with the safe button focused: Enter on a dialog nobody
 * read must not end the game. Escape is the same as Cancel, which is what a
 * dialog is expected to do and costs one handler.
 */
export function ConcedeAsk({ onConcede, onCancel }: { onConcede: () => void; onCancel: () => void }) {
  return (
    <div
      className="live__ask"
      data-testid="live-concede-ask"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel();
      }}
    >
      <ConfirmPrompt
        testId="live-concede-sheet"
        role="alertdialog"
        title="Concede"
        message="You lose this game."
        button1={{ label: 'Concede', enabled: true, testId: 'live-concede-yes', danger: true, onClick: onConcede }}
        button2={{ label: 'Cancel', enabled: true, testId: 'live-concede-no', isDefault: true, onClick: onCancel }}
      />
    </div>
  );
}

/* ── Restart turn, the other seat's answer ──────────────────────────── */

/**
 * The other seat's answer to a take-back ask: a restart of the turn
 * (`docs/planning/restart-turn-plan.md`) or an undo of the asker's last action
 * (`docs/planning/undo-plan.md`), one sheet for both. Decline is the default, as
 * Concede's Cancel is: Enter on a sheet nobody read must not undo a turn.
 * Escape declines. Answerable with a Forge decision open: it is not an answer to Forge.
 */
export function RestartAsk({ who, turn, kind, onAllow, onDecline }: { who: string; turn: number; kind: TakeBackKind; onAllow: () => void; onDecline: () => void }) {
  return (
    <div
      className="live__ask"
      data-testid="live-restart-ask"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onDecline();
      }}
    >
      <ConfirmPrompt
        testId="live-restart-sheet"
        role="alertdialog"
        title={kind === 'undo' ? 'Undo?' : 'Restart turn'}
        message={kind === 'undo' ? who : `${who} asks to restart turn ${turn}.`}
        button1={{ label: 'Allow', enabled: true, testId: 'live-restart-allow', onClick: onAllow }}
        button2={{ label: 'Decline', enabled: true, testId: 'live-restart-decline', isDefault: true, onClick: onDecline }}
      />
    </div>
  );
}

/* ── A payment is a question ────────────────────────────────────────── */

/**
 * The payment window: Forge's own message, and Forge's own two labels.
 *
 * The operator, on a Mana Leak: *"if an effect happens that is necessary, it
 * should popout into its own popover modal on top of the game not in some
 * text box."* A payment is no ask, so nothing in `../prompts/` draws it.

 *
 * It is drawn in the same KIND of host the asks are drawn in — `.live__prompt`,
 * so it inherits the placement the operator asked for: centred, above the
 * cluster, clear of the canvas.
 *
 * Its test id is its OWN (`live-payment-host`) and deliberately not
 * `live-prompt`, because `live-prompt` means *"one of Forge's fifteen asks is
 * open"* to three e2e readers that would all get this wrong: `answerPrompt`
 * (`e2e/play/prompts.ts`) switches on `data-method` and throws on a host that
 * has none, `e2e/arrow.spec.ts` looks for that host's `prompt-submit`, and
 * `e2e/table-fit.spec.ts`'s stuck-detector treats an open prompt as "a person is
 * being asked, leave it alone" — which is the opposite of what a payment needs.
 * `table-fit` measures this host under its own id instead.
 *
 * The buttons send through `pressButton`, the one sender for Forge's two
 * buttons, and it refuses a bar Forge has disabled whichever button was pressed. Button one is the default only while Forge has ENABLED it:
 * `InputPayMana` enables its `Auto` when it has sources to pay with
 * (`InputPayMana.java:405`), and a cost that cannot be auto-paid has no default
 * answer at all — the player taps sources on the board instead.
 *
 * A cost Forge lets the payer pay with life (a Phyrexian shard, black mana
 * under "pay life instead", or Channel's life-for-{C}) gets a third button,
 * labelled with what one press pays: `payWithLife`, one shard or one activation
 * per press, refused while the last press is unanswered.
 *
 * No title. Forge's message is the question, and a heading here would be this
 * lane inventing a word for a window whose whole point is that it says what
 * Forge said.
 */
export function PaymentWindow({ match }: { match: LiveMatch }) {
  const messageId = useId();
  const bar = liveBar(match);
  const { question, context } = promptLines(match.prompt ?? '', match.promptParts, match.promptTrigger !== null);
  return (
    <QuestionHost data-testid="live-payment-host">
      <section className="confirm live__payment" data-testid="live-payment" role="dialog" aria-labelledby={messageId}>
        <p className="confirm__message" id={messageId}>
          <RulesText text={question} />
        </p>
        {context !== null && (
          <p className="confirm__context" data-testid="prompt-source-text">
            <RulesText text={context} />
          </p>
        )}
        <AnswerRow
          aside={
            lifePayable(match) && (
              <button
                type="button"
                className="button confirm__button"
                data-testid="live-payment-life"
                disabled={bar === null || lifePayer(match) === null}
                onClick={() => payWithLife(match)}
              >
                <ManaPip token="P" /> {lifePerPress(match)} life
              </button>
            )
          }
        >
          <button
            type="button"
            className="button confirm__button"
            data-testid="live-payment-ok"
            data-default={bar !== null && bar.enable1 ? '' : undefined}
            disabled={bar === null || !bar.enable1}
            onClick={() => pressWithSound(match, 'ok')}
          >
            {bar === null || bar.label1 === '' ? 'OK' : bar.label1}
          </button>
          <button
            type="button"
            className="button confirm__button"
            data-testid="live-payment-cancel"
            disabled={bar === null || !bar.enable2 || !offersSecondButton(match)}
            onClick={() => pressWithSound(match, 'cancel')}
          >
            {bar === null || bar.label2 === '' ? 'Cancel' : bar.label2}
          </button>
        </AnswerRow>
      </section>
    </QuestionHost>
  );
}
