/*
 * A ruleset's editor (`@hadoku/shared`'s `ruleset.ts`): the deck part, the game part, and which of the
 * cube's draft formats a draft deals: one chosen, or the one the seats at the deal fit. One component wherever a
 * ruleset is edited: a Cube Cobra import's confirm step (`../draft/ImportCube.tsx`, the primer's
 * suggestions filled in), a cube in the Library, and a room's settings (`MatchRules.tsx`).
 *
 * A blank field is the format's own rule, and is left out of the ruleset. Save stays off while a
 * field holds something the schema refuses; that field is marked. Canadian Highlander, Commander,
 * Duel Commander and Oathbreaker are presets: their deck rules (`@hadoku/carddata/casual-formats`, through
 * `casualRules`), over the deck part. A command zone format's preset sets the starting life too, its
 * own (Duel Commander's 20) or none, which Forge's Commander makes 40. Default, the first, is no
 * format: it blanks every field a preset sets and the starting life, so the room's own format rules.
 *
 * The preset the fields hold is drawn pressed, so a room shows which format it plays at a glance.
 *
 * The shared commander (`game.sharedCommander`) is the table's one card for every seat's command zone, so it
 * is offered only while the deck has no command zone of its own: choosing one clears it. A Commander command
 * zone has its own (`deck.commander`): the card every deck's commander is, under the rest of Commander's
 * deck rules, which no deck sits without (`plainDecks`). It, and the cards
 * the banned, restricted and banned-as-commander lists add, are named from the catalog's matches
 * (`CardNamePicker.tsx`), never typed blind; a list's box still takes a pasted list as it is.
 *
 * A command zone is offered only where the decks are the players' own (`commandZone`): a draft's, Classic's,
 * Free play's. A room that deals library decks has no deck to build one into, so neither the zone's tabs nor
 * its presets are drawn there, unless the rules already set one, which can then be turned off.
 */

import { useId, useMemo, useState, type ReactNode } from 'react';
import { CANADIAN_HIGHLANDER, COMMANDER, DUEL_COMMANDER, OATHBREAKER, type CasualFormat } from '@hadoku/carddata/casual-formats';
import { FormatTabs } from '../screens/constructed-mode/FormatTabs.tsx';
import { casualRules } from '../deck/build.ts';
import { cardSearch, type CardSearch } from '../deck/builtDecks.ts';
import { CardNamePicker } from './CardNamePicker.tsx';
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
  /** The deck's command zone: blank for none. */
  command: '' | 'commander' | 'oathbreaker';
  /** `'yes'`: decks without a command zone sit too (`deck.plainDecks`); blank, only the zone's. */
  plainDecks: '' | 'yes';
  bannedAsCommander: string;
  /** Under a Commander command zone, the card every deck's commander is (`deck.commander`): blank for each deck's own. */
  commander: string;
  /** The one card every seat's command zone starts with (`game.sharedCommander`): blank for none. */
  sharedCommander: string;
  /** The chosen format's index in the draft's formats; blank for the one the seats fit (`draft.choice`). */
  choice: string;
}
type TextKey = keyof RulesetText;

const NUMBERS: readonly { key: Exclude<TextKey, 'banned' | 'restricted' | 'points' | 'choice' | 'command' | 'plainDecks' | 'bannedAsCommander' | 'commander' | 'sharedCommander'>; label: string }[] = [
  { key: 'minMain', label: 'Minimum deck' },
  { key: 'maxMain', label: 'Maximum deck' },
  { key: 'maxSideboard', label: 'Sideboard' },
  { key: 'maxCopies', label: 'Copies' },
  { key: 'maxPoints', label: 'Points cap' },
  { key: 'startingLife', label: 'Starting life' },
];
/** The lists, each one card a line; `picks`: a card found by name joins it (the points list's lines carry a number too). */
const LISTS: readonly { key: 'banned' | 'restricted' | 'points' | 'bannedAsCommander'; label: string; picks: boolean }[] = [
  { key: 'banned', label: 'Banned', picks: true },
  { key: 'restricted', label: 'Restricted', picks: true },
  { key: 'points', label: 'Points', picks: false },
  { key: 'bannedAsCommander', label: 'Banned as commander', picks: true },
];

const COMMAND_TABS: readonly { id: 'none' | 'commander' | 'oathbreaker'; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'commander', label: 'Commander' },
  { id: 'oathbreaker', label: 'Oathbreaker' },
];

/** The presets after Default, in order: the casual formats a room's deck rules can be set to at one press. */
const PRESETS: readonly { id: string; format: CasualFormat }[] = [
  { id: 'chl', format: CANADIAN_HIGHLANDER },
  { id: 'commander', format: COMMANDER },
  { id: 'duel-commander', format: DUEL_COMMANDER },
  { id: 'oathbreaker', format: OATHBREAKER },
];

const numText = (n: number | null | undefined): string => (typeof n === 'number' ? String(n) : '');

/** The fields a preset sets: the deck part's, and the life its game starts at. */
const PRESET_KEYS: readonly TextKey[] = ['minMain', 'maxMain', 'maxSideboard', 'maxCopies', 'maxPoints', 'banned', 'restricted', 'points', 'command', 'bannedAsCommander'];

/** `text` with `format`'s preset over it: its deck part, and for a command zone format its life too, which takes the table's commander away. */
export function withPreset(text: RulesetText, format: CasualFormat): RulesetText {
  const own = format.deck.command !== undefined;
  const startingLife = own ? numText(format.startingLife) : text.startingLife;
  const commander = format.deck.command === 'commander' ? text.commander : '';
  return { ...text, ...rulesetText({ ...DEFAULT_RULESET, deck: casualRules(format) }), startingLife, plainDecks: own ? text.plainDecks : '', commander, sharedCommander: own ? '' : text.sharedCommander, choice: text.choice };
}

/** `text` with Default over it: every field a preset sets blank, and the starting life; the table's commander and the draft choice kept. */
export function withDefault(text: RulesetText): RulesetText {
  return { ...rulesetText(null), sharedCommander: text.sharedCommander, choice: text.choice };
}

/** Whether `text` holds Default as pressed: every field it blanks, blank. */
export function holdsDefault(text: RulesetText): boolean {
  const blank = withDefault(text);
  return (Object.keys(blank) as TextKey[]).every((key) => text[key].trim() === blank[key]);
}

/** Whether `text` holds `format`'s preset as pressed: every field the preset sets, as it set them, its list lines in any order. */
export function holdsPreset(text: RulesetText, format: CasualFormat): boolean {
  const preset = withPreset(text, format);
  const same = (key: TextKey): boolean => [...lines(text[key])].sort().join('\n') === [...lines(preset[key])].sort().join('\n');
  return [...PRESET_KEYS, 'startingLife' as const].every(same);
}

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
    command: deck.command ?? '',
    plainDecks: deck.plainDecks === true ? 'yes' : '',
    bannedAsCommander: (deck.bannedAsCommander ?? []).join('\n'),
    commander: deck.commander ?? '',
    sharedCommander: ruleset?.game.sharedCommander ?? '',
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
      command: text.command === '' ? undefined : text.command,
      plainDecks: text.plainDecks === 'yes' ? true : undefined,
      bannedAsCommander: lines(text.bannedAsCommander).length > 0 ? lines(text.bannedAsCommander) : undefined,
      commander: text.commander.trim() === '' ? undefined : text.commander.trim(),
    }).filter(([, v]) => v !== undefined),
  );
  const life = num('startingLife');
  const choice = text.choice === '' ? null : Number(text.choice);
  const shared = text.sharedCommander.trim();
  const game = { ...(life === undefined ? {} : { startingLife: life }), ...(shared === '' ? {} : { sharedCommander: shared }) };
  const candidate = { deck, game, draft: { ...(base?.draft ?? DEFAULT_RULESET.draft), choice } };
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
  search,
  commandZone = true,
  disabled = false,
}: {
  text: RulesetText;
  onChange: (next: RulesetText) => void;
  formats: readonly DraftFormat[];
  invalid: ReadonlySet<TextKey>;
  /** The catalog the card pickers ask. */
  search: CardSearch;
  /** Whether the room's decks are the players' own, which a command zone can be built into. */
  commandZone?: boolean;
  disabled?: boolean;
}) {
  const set = (key: TextKey, value: string): void => onChange({ ...text, [key]: value });
  const group = useId();
  const command = (id: 'none' | 'commander' | 'oathbreaker'): void =>
    onChange(id === 'none' ? { ...text, command: '', plainDecks: '', commander: '' } : { ...text, command: id, sharedCommander: '', commander: id === 'commander' ? text.commander : '' });
  /** A card found by name onto a list's end, unless the list has it already. */
  const add = (key: TextKey, name: string): void => {
    if (lines(text[key]).includes(name)) return;
    set(key, [...lines(text[key]), name].join('\n'));
  };
  const zone = commandZone || text.command !== '';
  return (
    <div className="ruleset" data-testid="ruleset-fields">
      <div className="ruleset__presets">
        <button type="button" className="button ct-toggle" data-testid="ruleset-preset-default" aria-pressed={holdsDefault(text)} disabled={disabled} onClick={() => onChange(withDefault(text))}>
          Default
        </button>
        {PRESETS.filter(({ format }) => zone || format.deck.command === undefined).map(({ id, format }) => (
          <button
            key={id}
            type="button"
            className="button ct-toggle"
            data-testid={`ruleset-preset-${id}`}
            aria-pressed={holdsPreset(text, format)}
            disabled={disabled}
            onClick={() => onChange(withPreset(text, format))}
          >
            {format.name}
          </button>
        ))}
      </div>
      {zone && (
        <div className="ruleset__field" data-testid="ruleset-command">
          <span>Command zone</span>
          <FormatTabs tabs={COMMAND_TABS} value={text.command === '' ? 'none' : text.command} disabled={disabled} testId="ruleset-command" onChoose={command} />
          {text.command !== '' && text.commander.trim() === '' && (
            <button
              type="button"
              className="button ct-toggle ruleset__plain"
              data-testid="ruleset-plainDecks"
              aria-pressed={text.plainDecks === 'yes'}
              disabled={disabled}
              onClick={() => set('plainDecks', text.plainDecks === 'yes' ? '' : 'yes')}
            >
              {text.command === 'oathbreaker' ? 'Decks with no oathbreaker too' : 'Decks with no commander too'}
            </button>
          )}
        </div>
      )}
      {text.command === 'commander' && (
        <label className="ruleset__field">
          <span>Commander</span>
          <CardNamePicker
            search={search}
            value={text.commander}
            keep
            testId="ruleset-commander"
            label="Commander"
            invalid={invalid.has('commander')}
            disabled={disabled}
            onPick={(name) => onChange({ ...text, commander: name, plainDecks: name.trim() === '' ? text.plainDecks : '' })}
          />
        </label>
      )}
      {text.command === '' && (
        <label className="ruleset__field">
          <span>Shared commander</span>
          <CardNamePicker
            search={search}
            value={text.sharedCommander}
            keep
            testId="ruleset-sharedCommander"
            label="Shared commander"
            invalid={invalid.has('sharedCommander')}
            disabled={disabled}
            onPick={(name) => set('sharedCommander', name)}
          />
        </label>
      )}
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
      {LISTS.filter(({ key }) => key !== 'bannedAsCommander' || text.command !== '').map(({ key, label, picks }) => (
        <div key={key} className="ruleset__field ruleset__field--list">
          <span>
            {label}
            {lines(text[key]).length > 0 && <span className="ruleset__count">{lines(text[key]).length}</span>}
          </span>
          {picks && <CardNamePicker search={search} value="" testId={`ruleset-${key}-add`} label={label} disabled={disabled} onPick={(name) => add(key, name)} />}
          <textarea rows={3} aria-label={label} data-testid={`ruleset-${key}`} aria-invalid={invalid.has(key) || undefined} value={text[key]} disabled={disabled} onChange={(e) => set(key, e.target.value)} />
        </div>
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
  commandZone = true,
  search,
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
  /** `RulesetFields`' own: whether the room's decks can hold a command zone. */
  commandZone?: boolean;
  /** The catalog the card pickers ask: the server's own unless a test hands one in. */
  search?: CardSearch;
  disabled?: boolean;
  busy?: boolean;
  error?: string | null;
  onSave: (ruleset: Ruleset) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(() => rulesetText(initial));
  const result = useMemo(() => rulesetOf(text, initial), [text, initial]);
  const [catalog] = useState(() => search ?? cardSearch());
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
      <RulesetFields text={text} onChange={setText} formats={initial?.draft.formats ?? []} invalid={result.ok ? new Set() : result.invalid} search={catalog} commandZone={commandZone} disabled={disabled || busy} />
      {primer !== null && primer !== undefined && (
        <details className="ruleset__primer" data-testid={`${testId}-primer`}>
          <summary>Primer</summary>
          <pre>{primer}</pre>
        </details>
      )}
    </Modal>
  );
}
