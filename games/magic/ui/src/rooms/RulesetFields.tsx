/*
 * A ruleset's editor (`@hadoku/shared`'s `ruleset.ts`): the deck part, the game part, and which of the
 * cube's draft formats a draft deals: one chosen, or the one the seats at the deal fit. One component wherever a
 * ruleset is edited: a Cube Cobra import's confirm step (`../draft/ImportCube.tsx`, the primer's
 * suggestions filled in), a cube in the Library, and a room's settings (`MatchRules.tsx`).
 *
 * A blank field is the format's own rule, and is left out of the ruleset. Save stays off while a
 * field holds something the schema refuses; that field is marked. Canadian Highlander is a preset:
 * Forge's deck rules for it (`@hadoku/carddata/casual-formats`), over the deck part.
 */

import { useId, useMemo, useState, type ReactNode } from 'react';
import { CANADIAN_HIGHLANDER } from '@hadoku/carddata/casual-formats';
import { DEFAULT_RULESET, RulesetSchema, type CubePrimer, type DraftFormat, type DraftPack, type DraftStep, type Ruleset } from '@hadoku/shared';
import { Icon } from '@wolffm/themes';

import { Modal } from '@hadoku/game-ui/components/Modal.tsx';
import { StepGlyph } from '../components/BurnPile.tsx';
import './RulesetFields.css';

/** The form's own text, one string a field. */
export interface RulesetText {
  minMain: string;
  maxMain: string;
  maxSideboard: string;
  maxCopies: string;
  maxPoints: string;
  startingLife: string;
  banned: string;
  restricted: string;
  /** One `Card name = n` a line. */
  points: string;
  /** The chosen format's index in the draft's formats; blank for the one the seats fit (`draft.choice`). */
  choice: string;
}
type TextKey = keyof RulesetText;

const NUMBERS: readonly { key: Exclude<TextKey, 'banned' | 'restricted' | 'points' | 'choice'>; label: string }[] = [
  { key: 'minMain', label: 'Minimum deck' },
  { key: 'maxMain', label: 'Maximum deck' },
  { key: 'maxSideboard', label: 'Sideboard' },
  { key: 'maxCopies', label: 'Copies' },
  { key: 'maxPoints', label: 'Points cap' },
  { key: 'startingLife', label: 'Starting life' },
];
const LISTS: readonly { key: 'banned' | 'restricted' | 'points'; label: string }[] = [
  { key: 'banned', label: 'Banned' },
  { key: 'restricted', label: 'Restricted' },
  { key: 'points', label: 'Points' },
];

const numText = (n: number | null | undefined): string => (typeof n === 'number' ? String(n) : '');

export function rulesetText(ruleset: Ruleset | null): RulesetText {
  const deck = ruleset?.deck ?? {};
  return {
    minMain: numText(deck.minMain),
    maxMain: numText(deck.maxMain),
    maxSideboard: numText(deck.maxSideboard),
    maxCopies: numText(deck.maxCopies),
    maxPoints: numText(deck.maxPoints),
    startingLife: numText(ruleset?.game.startingLife),
    banned: (deck.banned ?? []).join('\n'),
    restricted: (deck.restricted ?? []).join('\n'),
    points: Object.entries(deck.points ?? {})
      .map(([name, n]) => `${name} = ${n}`)
      .join('\n'),
    choice: numText(ruleset?.draft.choice),
  };
}

const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
const POINTS_LINE = /^(.+?)\s*=\s*(\S+)$/;

/**
 * The form's text over `base` (whose draft part it keeps), as a ruleset, or the fields it refuses.
 * A number that is not one, and a points line that is not `name = n`, are refused like a value
 * out of range.
 */
export function rulesetOf(text: RulesetText, base: Ruleset | null): { ok: true; ruleset: Ruleset } | { ok: false; invalid: ReadonlySet<TextKey> } {
  const invalid = new Set<TextKey>();
  const num = (key: TextKey): number | undefined => {
    const t = text[key].trim();
    if (t === '') return undefined;
    const n = Number(t);
    if (!Number.isFinite(n)) invalid.add(key);
    return n;
  };
  const points: Record<string, number> = {};
  for (const line of lines(text.points)) {
    const m = POINTS_LINE.exec(line);
    if (m === null) invalid.add('points');
    else points[m[1]!] = Number(m[2]);
  }
  const deck = Object.fromEntries(
    Object.entries({
      minMain: num('minMain'),
      maxMain: num('maxMain'),
      maxSideboard: num('maxSideboard'),
      maxCopies: num('maxCopies'),
      maxPoints: num('maxPoints'),
      banned: lines(text.banned).length > 0 ? lines(text.banned) : undefined,
      restricted: lines(text.restricted).length > 0 ? lines(text.restricted) : undefined,
      points: Object.keys(points).length > 0 ? points : undefined,
    }).filter(([, v]) => v !== undefined),
  );
  const life = num('startingLife');
  const choice = text.choice === '' ? null : Number(text.choice);
  const candidate = { deck, game: life === undefined ? {} : { startingLife: life }, draft: { ...(base?.draft ?? DEFAULT_RULESET.draft), choice } };
  const parsed = RulesetSchema.safeParse(candidate);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[1];
      if (typeof key === 'string' && key in text) invalid.add(key as TextKey);
    }
  }
  return invalid.size === 0 && parsed.success ? { ok: true, ruleset: parsed.data } : { ok: false, invalid };
}

/** A cube's ruleset with its primer's suggestions where the ruleset says nothing of its own. */
export function withSuggestions(ruleset: Ruleset | null, primer: CubePrimer | null | undefined): Ruleset | null {
  if (primer === null || primer === undefined || (primer.startingLife === undefined && primer.minMain === undefined)) return ruleset;
  const base = ruleset ?? DEFAULT_RULESET;
  return {
    ...base,
    deck: primer.minMain === undefined || base.deck.minMain !== undefined ? base.deck : { ...base.deck, minMain: primer.minMain },
    game: primer.startingLife === undefined || base.game.startingLife !== undefined ? base.game : { ...base.game, startingLife: primer.startingLife },
  };
}

const STEP_LABEL: Record<DraftStep['kind'], string> = { pick: 'Pick', burn: 'Burn', 'burn-random': 'Burn at random', pass: 'Pass' };
const stepText = (step: DraftStep): string => (step.kind === 'pass' ? STEP_LABEL.pass : `${STEP_LABEL[step.kind]} ${step.n}`);
const seatsText = ([min, max]: readonly [number, number]): string => (min === max ? `${min}` : `${min}–${max}`);

/** The packs as `size × count`, a run of one size at a time: `8 × 8`, `15 × 2 + 11 × 1`. */
export function packsText(packs: readonly DraftPack[]): string {
  const runs: { size: number; count: number }[] = [];
  for (const { size } of packs) {
    const last = runs.at(-1);
    if (last?.size === size) last.count += 1;
    else runs.push({ size, count: 1 });
  }
  return runs.map((r) => `${r.size} × ${r.count}`).join(' + ');
}

/** One choosable row: its radio, then what it shows. */
function ChoiceRow({ name, value, checked, disabled, testId, label, onChoose, children }: { name: string; value: string; checked: boolean; disabled: boolean; testId: string; label: string; onChoose: (value: string) => void; children: ReactNode }) {
  return (
    <label className="ruleset__format" data-testid={testId} data-chosen={checked ? '' : undefined}>
      <input type="radio" name={name} value={value} checked={checked} disabled={disabled} aria-label={label} data-testid={`ruleset-choice-${value === '' ? 'seats' : value}`} onChange={() => onChoose(value)} />
      {children}
    </label>
  );
}

/** A format's title, seat range, packs and steps (the first pack's that has any: a cube's formats step every pack alike). */
function FormatFacts({ format }: { format: DraftFormat }) {
  const steps = format.packs.find((p) => p.steps !== null)?.steps ?? null;
  return (
    <>
      <span className="ruleset__format-title">{format.title}</span>
      <span className="ruleset__format-meta">
        <span className="ruleset__format-seats" data-testid="ruleset-format-seats">
          <Icon name="users" />
          {seatsText(format.seats)}
        </span>
        <span data-testid="ruleset-format-packs">{packsText(format.packs)}</span>
      </span>
      {steps !== null && (
        <span className="ruleset__format-steps">
          <span className="ruleset__said">{steps.map(stepText).join(' · ')}</span>
          {steps.map((step, i) => (
            <span key={i} className="ruleset__step" data-testid="ruleset-step" data-kind={step.kind} data-n={step.kind === 'pass' ? undefined : step.n} aria-hidden="true">
              <StepGlyph kind={step.kind} />
              {step.kind === 'pass' ? null : step.n}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

/** The fields over `text`; `onChange` answers the whole text. */
export function RulesetFields({
  text,
  onChange,
  formats,
  invalid,
  disabled = false,
}: {
  text: RulesetText;
  onChange: (next: RulesetText) => void;
  formats: readonly DraftFormat[];
  invalid: ReadonlySet<TextKey>;
  disabled?: boolean;
}) {
  const set = (key: TextKey, value: string): void => onChange({ ...text, [key]: value });
  const group = useId();
  const preset = (): void => {
    const deck = CANADIAN_HIGHLANDER.deck;
    onChange({ ...text, ...rulesetText({ ...DEFAULT_RULESET, deck: { ...deck, banned: [...deck.banned], restricted: [...(deck.restricted ?? [])], points: { ...deck.points } } }), startingLife: text.startingLife, choice: text.choice });
  };
  return (
    <div className="ruleset" data-testid="ruleset-fields">
      <div className="ruleset__presets">
        <button type="button" className="button" data-testid="ruleset-preset-chl" disabled={disabled} onClick={preset}>
          {CANADIAN_HIGHLANDER.name}
        </button>
      </div>
      <div className="ruleset__numbers">
        {NUMBERS.map(({ key, label }) => (
          <label key={key} className="ruleset__field">
            <span>{label}</span>
            <input
              type="text"
              inputMode="numeric"
              data-testid={`ruleset-${key}`}
              aria-invalid={invalid.has(key) || undefined}
              value={text[key]}
              disabled={disabled}
              onChange={(e) => set(key, e.target.value)}
            />
          </label>
        ))}
      </div>
      {LISTS.map(({ key, label }) => (
        <label key={key} className="ruleset__field ruleset__field--list">
          <span>
            {label}
            {lines(text[key]).length > 0 && <span className="ruleset__count">{lines(text[key]).length}</span>}
          </span>
          <textarea rows={3} data-testid={`ruleset-${key}`} aria-invalid={invalid.has(key) || undefined} value={text[key]} disabled={disabled} onChange={(e) => set(key, e.target.value)} />
        </label>
      ))}
      {formats.length > 0 && (
        <div className="ruleset__formats" role="radiogroup" aria-label="Draft format" data-testid="ruleset-formats">
          <ChoiceRow name={group} value="" checked={text.choice === ''} disabled={disabled} testId="ruleset-format-by-seats" label="By seats" onChoose={(v) => set('choice', v)}>
            <Icon name="users" className="ruleset__by-seats" />
          </ChoiceRow>
          {formats.map((format, i) => (
            <ChoiceRow key={`${format.title}-${i}`} name={group} value={String(i)} checked={text.choice === String(i)} disabled={disabled} testId={`ruleset-format-${i}`} label={format.title} onChoose={(v) => set('choice', v)}>
              <FormatFacts format={format} />
            </ChoiceRow>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The editor in a dialog with Save: a cube's (import, Library) or a room's. `primer`, when given, is
 * shown beside the fields; `disabled` reads the rules without changing them.
 */
export function RulesetDialog({
  title,
  testId,
  initial,
  primer,
  disabled = false,
  busy = false,
  error = null,
  onSave,
  onClose,
}: {
  title: string;
  testId: string;
  initial: Ruleset | null;
  primer?: string | null;
  disabled?: boolean;
  busy?: boolean;
  error?: string | null;
  onSave: (ruleset: Ruleset) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(() => rulesetText(initial));
  const result = useMemo(() => rulesetOf(text, initial), [text, initial]);
  return (
    <Modal
      title={title}
      testId={testId}
      wide
      onClose={onClose}
      actions={
        disabled ? undefined : (
          <>
            <button type="button" className="button" data-testid={`${testId}-cancel`} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="button ct-modal__primary" data-testid={`${testId}-save`} disabled={busy || !result.ok} onClick={() => result.ok && onSave(result.ruleset)}>
              Save
            </button>
          </>
        )
      }
    >
      {error !== null && (
        <p className="ct-error" role="alert" data-testid={`${testId}-error`}>
          {error}
        </p>
      )}
      <RulesetFields text={text} onChange={setText} formats={initial?.draft.formats ?? []} invalid={result.ok ? new Set() : result.invalid} disabled={disabled || busy} />
      {primer !== null && primer !== undefined && (
        <details className="ruleset__primer" data-testid={`${testId}-primer`}>
          <summary>Primer</summary>
          <pre>{primer}</pre>
        </details>
      )}
    </Modal>
  );
}
