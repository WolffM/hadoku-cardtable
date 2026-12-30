/*
 * The draft room's pool picker — Cube (wave 73 §B), Set and Custom (wave 74
 * §F), redesigned as a card gallery (AF305 §B, "Cube Gallery" — the operator:
 * "ok new UI looking better i like B - Cube Gallery the best").
 *
 * All three tabs build the same `DraftPlan` (`packages/shared/src/pool.ts`):
 * Cube and Set each fill all three rounds with one source, Custom fills each
 * round with its own (ruling 5: "shards of alara + alara reborn in one
 * draft" — one source per pack round, cube or set, mixed freely).
 *
 * ## The gallery (Cube/Set tabs)
 *
 * Every cube or set is a card in a responsive grid (`.pool-picker__gallery`,
 * `repeat(auto-fill, minmax(…, 1fr))`); the chosen one wears a primary
 * border, a tinted fill and a check badge (`data-verdict` flips that to the
 * danger token while the chosen source is refused — the operator's "the
 * cube cobra import field is looking pretty ugly" plus "oh boy does the
 * draft room look ugly" is what AF305 answers). The Cube Cobra import box is
 * the grid's own LAST card, dashed — no longer a loose field under the list.
 *
 * `RadioCards` draws every card (its `renderRow` is what lets a card carry a
 * size, an importer badge and its own refresh/delete beside the radio); the
 * grid is CSS only — `.pool-picker__gallery > .radio-cards { display:
 * contents }` lets `RadioCards`' own cards and the import card share one grid
 * as siblings, with no change to that component.
 *
 * The tab itself is LIVE too (Acceptance 1: Bob, who never touches a tab,
 * sees Alice land on Set the moment she picks one) — `tab` is a prop, not
 * state here. `DraftLobby.tsx` derives it from the room's own plan for
 * everyone, and additionally lets the LEADER override it locally (so
 * clicking "Set" shows the Set tab's own controls before any pick has
 * written anything yet — the same ephemeral, local-only pattern `attempt`
 * already uses for a refused cube pick).
 *
 * Every gallery (Cube, Set, and Custom's active pack) has the bar above it
 * (`PoolSortBar.tsx`, wave 127 §D): one search box and one Sort select. The
 * person's starred cubes and sets come first, then the chosen order
 * (`poolSort.ts`); Newest, the default, is the order `GET /api/pools/cubes` and
 * `GET /api/pools/sets` answer in, kept, so nothing moves until someone picks
 * another sort. Every card has a star (`PoolStar`), the person's own, so it is
 * live for everyone, the leader or not. Any friend may import or refresh; only
 * the importer deletes (ruling 4).
 *
 * The leader edits; everyone else sees the same gallery, read-only and live —
 * the picker draws straight off the room's own feed (`pod.plan`), so a
 * change lands on every seated screen without a reload.
 *
 * ## Custom: three pack slots, ONE shared picker (AF305 §B)
 *
 * Earlier this drew three independent `CustomRound`s, each mounting its own
 * full picker at once — three Cube/Set toggles and three galleries stacked,
 * which is what made Custom "where it gets complicated" (the operator). Now
 * the three rounds are PACK SLOTS (`pool-picker-custom-round-<n>`, a
 * `RadioCards` group of its own: picking a slot only changes which one is
 * being edited, locally, for every viewer — never gated on leadership, since
 * reading what a round holds is not an edit) and exactly one gallery is
 * mounted at a time, for whichever slot is active. A round's own
 * Cube/Set-type choice (`customType`) is remembered per slot so switching
 * slots and back does not lose it.
 *
 * This is why a test id addressed AT a round — `pool-picker-custom-round-
 * <n>-sets-<code>` — only resolves once that round's slot is the active one:
 * the contract (AF305's brief) is that the id still names the same job, not
 * that every round's picker is mounted simultaneously.
 *
 * `PoolSource` carries no per-round verdict of its own, so each slot (and the
 * active picker below it) shows that round's OWN chosen source's cached
 * verdict (`CubeSummary.verdict` / `SetSummary.verdict`, the same cache the
 * contract already keeps per source at this Forge pin, "listing never
 * triggers a check") — independent of the shared verdict line at the foot of
 * the card, which still gates Ready off the real `PUT …/pod/plan` round trip
 * for the combined plan, same as every tab.
 */
import { useEffect, useState, type ReactNode } from 'react';

import { cubePoolKey, rulesetLines, setPoolKey, type CubeSummary, type DraftPreset, type ImportCubeBody, type PoolSource, type PoolVerdict, type SetSummary } from '@hadoku/shared';
import { formatFor } from '@hadoku/draft';

import { SetSymbol } from '../components/ManaPip.tsx';
import { FormatTabs, type FormatTab } from '../screens/constructed-mode/FormatTabs.tsx';
import { Modal } from '@hadoku/game-ui/components/Modal.tsx';
import { Popover, usePopover } from '@hadoku/game-ui/components/Popover.tsx';
import { RadioCards, type RadioCard } from '@hadoku/game-ui/components/RadioCards.tsx';
import { Icon } from '@wolffm/themes';
import { uiLength } from '@hadoku/ui-shell/settings';
import { CubeArt } from './CubeArt.tsx';
import type { CubeImport } from '../rooms/api.ts';
import { ImportCube, type SaveCubeRules } from './ImportCube.tsx';
import { usePoolFavourites, type PoolFavourites } from './poolFavourites.ts';
import { DEFAULT_POOL_SORT, sortPools, type PoolSort } from './poolSort.ts';
import { PoolSortBar, PoolStar } from './PoolSortBar.tsx';
import './PoolPicker.css';

/** "1 card", "540 cards" — every card-count label in this file and `InventoryScreen.tsx` goes through this, never a bare `${n} cards`. */
export function cardsCount(n: number): string {
  return `${n} ${n === 1 ? 'card' : 'cards'}`;
}

/**
 * Why the plan cannot be drafted: the cards Forge cannot play and the cards the catalog has no text
 * for, or a message when none could be checked.
 */
export type Refusal = Extract<PoolVerdict, { ok: false }>;

/** The refusal of a plan write: its verdict, or the server's message when it gave none. */
export function refusalOf(verdict: PoolVerdict | null, message: string): Refusal {
  return verdict !== null && !verdict.ok ? verdict : { ok: false, unplayable: [], missingText: [], message };
}
export type PoolTab = 'cube' | 'set' | 'custom';
export type SourceStyle = Extract<PoolSource, { kind: 'set' }>['style'];
/** The shared verdict line's own three states — also used to flip the chosen gallery card's border/fill. */
type VerdictState = 'checking' | 'ready' | 'refused';

const STYLE_OPTIONS: readonly RadioCard<SourceStyle>[] = [
  { value: 'realistic', label: 'Realistic' },
  { value: 'set-cube', label: 'Set-cube' },
];

const TABS: readonly FormatTab<PoolTab>[] = [
  { id: 'cube', label: 'Cube' },
  { id: 'set', label: 'Set' },
  { id: 'custom', label: 'Custom' },
];

export interface PoolPickerProps {
  tab: PoolTab;
  /** Only the leader may switch tabs; a non-leader's is driven entirely by the room's own plan. */
  onTabChange: (tab: PoolTab) => void;

  cubes: readonly PickerCube[];
  /** Could not load the cube list at all — a reachability problem, not a cube's own refusal. */
  cubesError: string | null;
  sets: readonly SetSummary[];
  setsError: string | null;
  presets: readonly DraftPreset[];
  presetsError: string | null;

  /**
   * The Cube/Set tab's one source: the last attempted pick while it is still
   * refused (ephemeral, local — the server never stores a refused plan),
   * else the room's own current plan's round 1 (both tabs fill every round
   * identically, so round 1 names the whole plan).
   */
  selected: PoolSource | null;
  /** Custom's three rounds, independently — `null` for a round nothing has chosen yet. */
  customRounds: readonly [PoolSource | null, PoolSource | null, PoolSource | null];
  /** Each of those rounds' bare name from the pod (`PodView.roundNames`) while it is still the room's plan; `null` for one picked here. */
  customNames: readonly [string | null, string | null, string | null];

  /** Only the leader edits; everyone else reads the same picker, disabled. */
  leader: boolean;
  /** A write (a pick, an import, a preset save/delete) is in flight. */
  busy: boolean;
  /** The selected plan's verdict has not come back yet. */
  checking: boolean;
  /** The last attempted plan's own refusal, or null. */
  refusal: Refusal | null;
  /** The accepted plan's card count, once a verdict says ok. */
  readyCards: number | null;
  /** My own friend id — whose presets get a Delete button. */
  myId: string;
  /** The pod's seats, bots included: how many drafters a Cube tab deal is for. */
  seats: number;

  onPickCube: (cubeId: string) => void;
  /** Open a cube's rules for editing, on the cubes this viewer may edit; absent, no card offers it. */
  onEditCube?: (cube: PickerCube) => void;
  onPickSet: (code: string, style: SourceStyle) => void;
  onPickCustomRound: (round: 0 | 1 | 2, source: PoolSource) => void;
  onImport: (source: ImportCubeBody) => Promise<CubeImport>;
  /** A Cube Cobra import's confirm step: the cube's rules, saved on the cube (`ImportCube`). */
  onSaveRules: SaveCubeRules;
  onSavePreset: (name: string) => void;
  onLoadPreset: (preset: DraftPreset) => void;
  onDeletePreset: (id: string) => void;
  /**
   * The leader's answer to a refusal that names its cards: deal the same pool less them. Absent for
   * everybody else, and where leaving cards out cannot help (a realistic round is Forge's boosters).
   */
  onDraftWithout?: () => void;
}

/** A source's own cached verdict, read off whichever list carries it — never a round trip (see the file header). */
function sourceVerdict(source: PoolSource | null, cubes: readonly CubeSummary[], sets: readonly SetSummary[]): PoolVerdict | null {
  if (source === null) return null;
  if (source.kind === 'cube') return cubes.find((c) => c.id === source.cubeId)?.verdict ?? null;
  return sets.find((s) => s.code === source.code)?.verdict ?? null;
}

/** A pack slot's one-line summary: what it holds, and what kind — `null` for a round nothing has chosen yet. */
/** `known` is the pod's own name for a round still on the room's plan, so the slot never waits on the lists. */
function sourceSummary(source: PoolSource | null, known: string | null, cubes: readonly CubeSummary[], sets: readonly SetSummary[]): { name: string; kind: string } | null {
  if (source === null) return null;
  if (source.kind === 'cube') {
    const cube = cubes.find((c) => c.id === source.cubeId);
    return { name: known ?? cube?.name ?? source.cubeId, kind: 'Cube' };
  }
  const set = sets.find((s) => s.code === source.code);
  return { name: known ?? set?.name ?? source.code, kind: `Set · ${source.style === 'realistic' ? 'Realistic' : 'Set-cube'}` };
}

/**
 * One cube's gallery card: art, name and "N cards" — nothing else. The
 * operator, 2026-10-22: "when i'm in a room i wouldn't want to mess with the
 * refresh state of the cube… also i dont need a cube cobra pill" — refresh,
 * delete and the importer badge moved to `#/inventory` (`InventoryScreen.tsx`),
 * which is where cube MANAGEMENT lives now; a room card is a choice, not a
 * management panel.
 */
function CubeRow({
  cube,
  input,
  checked,
  verdictState,
  repeats,
  stars,
  onEdit,
}: {
  cube: CubeSummary;
  input: ReactNode;
  checked: boolean;
  verdictState: VerdictState | undefined;
  /** Null when the pod's size is not known. */
  repeats: ReturnType<typeof cubeRepeats> | null;
  stars: PoolFavourites;
  onEdit?: () => void;
}) {
  const key = cubePoolKey(cube.id);
  const rules = rulesetLines(cube.ruleset);
  return (
    <label key={cube.id} className="radio-cards__card pool-picker__card poolsort__card" data-verdict={checked ? verdictState : undefined}>
      <CubeArt artId={cube.artId} name={cube.name} />
      {input}
      <span className="pool-picker__body">
        <span className="pool-picker__name">{cube.name}</span>
        <span className="pool-picker__size">
          {cardsCount(cube.size)}
          {repeats !== null && repeats.repeats > 0 && <RepeatNote size={cube.size} repeats={repeats.repeats} packs={repeats.packs} />}
          {rules.length > 0 && <RulesNote lines={rules} />}
          {onEdit !== undefined && (
            <button
              type="button"
              className="pool-picker__edit ct-action"
              aria-label="Edit cube"
              data-testid="pool-picker-edit"
              onClick={(event) => {
                event.preventDefault();
                onEdit();
              }}
            >
              <Icon name="edit" size={uiLength('0.8rem')} />
            </button>
          )}
        </span>
      </span>
      <PoolStar name={cube.name} on={stars.favourites.has(key)} onToggle={() => stars.toggle(key)} />
    </label>
  );
}

/** A whole-cube deal's packs: the cube's own format for this many seats (`formatFor`, as the room deals), else three of 15. */
function cubePacks(cube: Pick<CubeSummary, 'ruleset'>, seats: number): readonly number[] {
  return formatFor(cube.ruleset?.draft, seats)?.packs.map((pack) => pack.size) ?? DEFAULT_PACKS;
}

const DEFAULT_PACKS: readonly number[] = [15, 15, 15];

/**
 * Cards a whole-cube deal takes past the cube's end, each coming round again in a later pack
 * (`deal.ts`): every seat opens the cube's packs, Bolt Cube's three of 11 or three of 15.
 */
export function cubeRepeats(cube: Pick<CubeSummary, 'size' | 'ruleset'>, seats: number): { repeats: number; packs: string } {
  const packs = cubePacks(cube, seats);
  const dealt = seats * packs.reduce((sum, size) => sum + size, 0);
  const same = packs.every((size) => size === packs[0]);
  return { repeats: Math.max(0, dealt - cube.size), packs: `${countOf(packs.length, 'pack')} of ${same ? String(packs[0]) : packs.join(', ')}` };
}

/** An (i) beside a cube's size, opening `title` as a popover: the cube card's one way to say more about it. */
function InfoNote({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  const { trigger, toggle, close } = usePopover();
  return (
    <>
      <button
        type="button"
        className="pool-picker__info"
        aria-label={title}
        aria-expanded={trigger !== null}
        data-testid={testId}
        onClick={(event) => {
          event.preventDefault();
          toggle(event.currentTarget);
        }}
      >
        i
      </button>
      {trigger !== null && (
        <Popover trigger={trigger} onClose={close} title={title} testId={`${testId}-popover`}>
          {children}
        </Popover>
      )}
    </>
  );
}

/** The (i) on a cube too small for the pod: the operator asked for it (2026-11-21), after a repeat read as a bug. */
function RepeatNote({ size, repeats, packs }: { size: number; repeats: number; packs: string }) {
  return (
    <InfoNote title="Repeated cards" testId="pool-picker-repeats">
      <p className="pool-picker__info-text">
        Each player opens {packs}, so this table drafts {cardsCount(size + repeats)} from a cube of {size}.{' '}
        {countOf(repeats, 'card')} will appear twice, in different packs.
      </p>
    </InfoNote>
  );
}

/** The (i) on a cube whose rules are its own (the operator, 2026-12-25): what it changes, one rule a line. */
function RulesNote({ lines }: { lines: readonly string[] }) {
  return (
    <InfoNote title="Cube rules" testId="pool-picker-rules">
      <ul className="pool-picker__info-text pool-picker__rules" data-testid="pool-picker-rules-lines">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </InfoNote>
  );
}

/** A cube as the list holds it: `canEdit` when this viewer may change its rules (its importer, or an admin). */
export type PickerCube = CubeSummary & { canEdit?: boolean };

/** The bar's own state: the query and the sort, each gallery its own. */
function usePoolSort(): { query: string; setQuery: (q: string) => void; sort: PoolSort; setSort: (s: PoolSort) => void } {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<PoolSort>(DEFAULT_POOL_SORT);
  return { query, setQuery, sort, setSort };
}

const CUBE_SEARCH = { placeholder: 'Search cubes', ariaLabel: 'Search cubes' } as const;
const SET_SEARCH = { placeholder: 'Search sets', ariaLabel: 'Search sets' } as const;

/** The cube gallery under its bar, reused by the Cube tab and by Custom's active picker — one implementation, per the file header. */
function CubeList({
  name,
  testId,
  cubes,
  stars,
  value,
  disabled,
  verdictState,
  seats,
  after,
  onEdit,
  onChange,
}: {
  name: string;
  testId: string;
  cubes: readonly PickerCube[];
  stars: PoolFavourites;
  value: string | null;
  disabled: boolean;
  /** Flips the CHOSEN card's border/fill to the danger token while refused. Only the Cube tab passes this (its one source gates the shared verdict); a Custom round shows its own cached verdict underneath instead. */
  verdictState?: VerdictState;
  /** The Cube tab's seats, for each card's repeat note; a Custom round's demand is its own, so it passes none. */
  seats?: number;
  /** An extra, non-radio tile at the gallery's end (the Cube tab's import card). */
  after?: ReactNode;
  /** The Cube tab's edit, on each card the viewer may edit. */
  onEdit?: (cube: PickerCube) => void;
  onChange: (cubeId: string) => void;
}) {
  const { query, setQuery, sort, setSort } = usePoolSort();
  const ordered = sortPools(cubes, (c) => cubePoolKey(c.id), { sort, query, favourites: stars.favourites });
  const byId = new Map(ordered.map((c) => [c.id, c]));

  return (
    <>
      <PoolSortBar testId={testId} query={query} onQuery={setQuery} sort={sort} onSort={setSort} search={CUBE_SEARCH} />
      <div className="pool-picker__gallery">
        <RadioCards
          name={name}
          label="Cube"
          testId={testId}
          options={ordered.map((c) => ({ value: c.id, label: c.name }))}
          value={value}
          disabled={disabled}
          onChange={onChange}
          renderRow={(option, input) => {
            const cube = byId.get(option.value)!;
            return (
              <CubeRow
                key={cube.id}
                cube={cube}
                input={input}
                checked={option.value === value}
                verdictState={verdictState}
                repeats={seats === undefined ? null : cubeRepeats(cube, seats)}
                stars={stars}
                onEdit={onEdit !== undefined && cube.canEdit === true ? () => onEdit(cube) : undefined}
              />
            );
          }}
        />
        {after}
      </div>
    </>
  );
}

/** The set gallery under its bar, the Realistic/Set-cube style toggle in the bar's row — reused by the Set tab and Custom's active picker. */
function SetList({
  namePrefix,
  testId,
  sets,
  stars,
  code,
  style,
  disabled,
  verdictState,
  onPick,
}: {
  namePrefix: string;
  testId: string;
  sets: readonly SetSummary[];
  stars: PoolFavourites;
  code: string | null;
  style: SourceStyle | null;
  disabled: boolean;
  verdictState?: VerdictState;
  onPick: (code: string, style: SourceStyle) => void;
}) {
  const { query, setQuery, sort, setSort } = usePoolSort();
  const ordered = sortPools(sets, (s) => setPoolKey(s.code), { sort, query, favourites: stars.favourites });
  const byCode = new Map(ordered.map((s) => [s.code, s]));

  return (
    <div className="pool-picker__set-list">
      {/* The style sits above the list, never under a long gallery (the operator, 2026-10-22). */}
      <PoolSortBar testId={testId} query={query} onQuery={setQuery} sort={sort} onSort={setSort} search={SET_SEARCH}>
        <RadioCards
          name={`${namePrefix}-style`}
          label="Style"
          testId={`${testId.replace('-sets', '')}-style`}
          options={STYLE_OPTIONS}
          value={style}
          disabled={disabled || code === null}
          onChange={(picked) => {
            if (code !== null) onPick(code, picked);
          }}
        />
      </PoolSortBar>
      <div className="pool-picker__gallery">
        <RadioCards
          name={`${namePrefix}-set`}
          label="Set"
          testId={testId}
          options={ordered.map((s) => ({ value: s.code, label: s.name }))}
          value={code}
          disabled={disabled}
          onChange={(picked) => onPick(picked, style ?? 'realistic')}
          renderRow={(option, input) => {
            const set = byCode.get(option.value)!;
            const key = setPoolKey(set.code);
            return (
              <label key={set.code} className="radio-cards__card pool-picker__card poolsort__card" data-verdict={option.value === code ? verdictState : undefined}>
                {input}
                <span className="pool-picker__body">
                  <SetSymbol code={set.code} />
                  <span className="pool-picker__name">{set.name}</span>
                  <span className="pool-picker__size">{set.date.slice(0, 4)} · {cardsCount(set.cards)}</span>
                </span>
                <PoolStar name={set.name} on={stars.favourites.has(key)} onToggle={() => stars.toggle(key)} />
              </label>
            );
          }}
        />
      </div>
    </div>
  );
}

/** A source's own cached verdict, drawn the same way the shared verdict line is — used only by a Custom round (see the file header). */
function RoundVerdict({ round, source, cubes, sets }: { round: number; source: PoolSource | null; cubes: readonly CubeSummary[]; sets: readonly SetSummary[] }) {
  const verdict = sourceVerdict(source, cubes, sets);
  if (verdict === null) return null;
  const state = verdict.ok ? 'ready' : 'refused';
  return (
    <p className="pool-picker__verdict pool-picker__round-verdict" data-testid={`pool-picker-custom-round-${round}-verdict`} data-state={state}>
      {verdict.ok ? cardsCount(verdict.cards) : [...verdict.unplayable, ...verdict.missingText].join(', ')}
    </p>
  );
}

/** Custom's active pack: a Cube/Set type switch, then whichever gallery is active, and that round's own cached verdict. */
function CustomActivePicker({
  round,
  source,
  type,
  cubes,
  sets,
  stars,
  disabled,
  onTypeChange,
  onPick,
}: {
  round: 0 | 1 | 2;
  source: PoolSource | null;
  type: 'cube' | 'set';
  cubes: readonly CubeSummary[];
  sets: readonly SetSummary[];
  stars: PoolFavourites;
  disabled: boolean;
  onTypeChange: (round: 0 | 1 | 2, type: 'cube' | 'set') => void;
  onPick: (round: 0 | 1 | 2, source: PoolSource) => void;
}) {
  const testId = `pool-picker-custom-round-${round}`;

  return (
    <div className="pool-picker__active-pack">
      <RadioCards
        name={`${testId}-type`}
        label="Source type"
        testId={`${testId}-type`}
        options={[
          { value: 'cube', label: 'Cube' },
          { value: 'set', label: 'Set' },
        ]}
        value={type}
        disabled={disabled}
        onChange={(v) => onTypeChange(round, v)}
      />
      {type === 'cube' ? (
        <CubeList
          name={`${testId}-cube`}
          testId={`${testId}-cubes`}
          cubes={cubes}
          stars={stars}
          value={source?.kind === 'cube' ? source.cubeId : null}
          disabled={disabled}
          onChange={(cubeId) => onPick(round, { kind: 'cube', cubeId })}
        />
      ) : (
        <SetList
          namePrefix={testId}
          testId={`${testId}-sets`}
          sets={sets}
          stars={stars}
          code={source?.kind === 'set' ? source.code : null}
          style={source?.kind === 'set' ? source.style : null}
          disabled={disabled}
          onPick={(code, style) => onPick(round, { kind: 'set', code, style })}
        />
      )}
      <RoundVerdict round={round} source={source} cubes={cubes} sets={sets} />
    </div>
  );
}

function PresetRow({ preset, myId, busy, onLoad, onDelete }: { preset: DraftPreset; myId: string; busy: boolean; onLoad: (preset: DraftPreset) => void; onDelete: (id: string) => void }) {
  return (
    <div className="pool-picker__preset" data-testid={`pool-picker-preset-${preset.id}`}>
      <button type="button" className="pool-picker__preset-load" data-testid={`pool-picker-preset-${preset.id}-load`} disabled={busy} onClick={() => onLoad(preset)}>
        {preset.name}
      </button>
      {preset.createdBy === myId && (
        <button
          type="button"
          className="pool-picker__preset-delete"
          data-testid={`pool-picker-preset-${preset.id}-delete`}
          aria-label={`Delete preset ${preset.name}`}
          disabled={busy}
          onClick={() => onDelete(preset.id)}
        >
          ×
        </button>
      )}
    </div>
  );
}

function countOf(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** The verdict line's word on a refusal: how many cards, or the server's own message. */
function refusalSummary(refusal: Refusal): string {
  if (refusal.message !== undefined) return refusal.message;
  const n = refusal.unplayable.length + refusal.missingText.length;
  return `${countOf(n, 'card')} can’t be drafted`;
}

/** One named list in the refusal's modal, or nothing when it is empty. */
function RefusalList({ lead, names, testId }: { lead: string; names: readonly string[]; testId: string }) {
  if (names.length === 0) return null;
  return (
    <>
      <p className="pool-picker__refusal-lead">{lead}</p>
      <ul className="pool-picker__refusal-list" data-testid={testId}>
        {names.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </>
  );
}

export function PoolPicker({
  tab,
  onTabChange,
  cubes,
  cubesError,
  sets,
  setsError,
  presets,
  presetsError,
  selected,
  customRounds,
  customNames,
  leader,
  busy,
  checking,
  refusal,
  readyCards,
  myId,
  seats,
  onPickCube,
  onEditCube,
  onPickSet,
  onPickCustomRound,
  onImport,
  onSaveRules,
  onSavePreset,
  onLoadPreset,
  onDeletePreset,
  onDraftWithout,
}: PoolPickerProps) {
  const [presetName, setPresetName] = useState('');
  const stars = usePoolFavourites();
  const disabled = !leader || busy;
  const verdictState: VerdictState = checking ? 'checking' : refusal !== null ? 'refused' : 'ready';
  /**
   * A refusal opens as a modal, not a line at the page's foot (the operator, 2026-10-22: "this error
   * should appear as a popout modal, not at the bottom of the page"). Closed, it stays closed until a
   * DIFFERENT refusal arrives — the room's own verdict is re-read on every poll — and the line keeps a
   * way back to it, since Ready stays off while it stands.
   */
  const refusalKey = refusal === null ? null : JSON.stringify(refusal);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const refusalOpen = refusalKey !== null && dismissed !== refusalKey;

  /** Which pack slot is being edited — a local, view-only choice; never gated on leadership (see the file header). */
  const [activeRound, setActiveRound] = useState<0 | 1 | 2>(0);
  /**
   * Each round's own Cube/Set toggle: purely local UI state once mounted —
   * clicking it is never overridden by `customRounds` (which, since the
   * merge fix below `DraftLobby.tsx` now makes, is populated from the
   * room's CURRENT plan even for a round nobody has edited yet; treating a
   * mere fallback value as "the user's own pick wins" made the toggle
   * un-clickable — found live, same AF305 session).
   *
   * It still RESYNCS to match `customRounds`' own kind whenever that
   * actually changes (a concrete pick, or a preset loaded whole) — `kinds`
   * below is the three rounds' kinds alone, so a value change within the
   * same kind (a different cube, say) never re-fires this.
   */
  const [customType, setCustomType] = useState<['cube' | 'set', 'cube' | 'set', 'cube' | 'set']>(() => [
    customRounds[0]?.kind ?? 'cube',
    customRounds[1]?.kind ?? 'cube',
    customRounds[2]?.kind ?? 'cube',
  ]);
  const kinds = `${customRounds[0]?.kind ?? ''}|${customRounds[1]?.kind ?? ''}|${customRounds[2]?.kind ?? ''}`;
  useEffect(() => {
    setCustomType((prev) => [customRounds[0]?.kind ?? prev[0], customRounds[1]?.kind ?? prev[1], customRounds[2]?.kind ?? prev[2]]);
    // `kinds` IS the dependency on purpose: `customRounds` changing shape (a different cube, same kind) must not re-fire this.
  }, [kinds]);
  const setRoundType = (round: 0 | 1 | 2, type: 'cube' | 'set'): void => {
    setCustomType((prev) => {
      const next = [...prev] as typeof prev;
      next[round] = type;
      return next;
    });
  };
  const typeOf = (round: 0 | 1 | 2): 'cube' | 'set' => customType[round];

  return (
    <div className="pool-picker" data-testid="pool-picker">
      <FormatTabs testId="pool-picker" tabs={TABS} value={tab} disabled={!leader} onChoose={onTabChange} />

      {tab === 'cube' && (
        <>
          <CubeList
            name="pool-picker-cube"
            testId="pool-picker-cubes"
            cubes={cubes}
            stars={stars}
            value={selected?.kind === 'cube' ? selected.cubeId : null}
            disabled={disabled}
            verdictState={verdictState}
            seats={seats}
            onEdit={onEditCube}
            after={leader ? <ImportCube busy={busy} onImport={onImport} onSaveRules={onSaveRules} /> : undefined}
            onChange={onPickCube}
          />
          {cubesError !== null && (
            <p className="lobby__error" role="alert" data-testid="pool-picker-list-error">
              {cubesError}
            </p>
          )}
        </>
      )}

      {tab === 'set' && (
        <>
          <SetList
            namePrefix="pool-picker-set"
            testId="pool-picker-sets"
            sets={sets}
            stars={stars}
            code={selected?.kind === 'set' ? selected.code : null}
            style={selected?.kind === 'set' ? selected.style : null}
            disabled={disabled}
            verdictState={verdictState}
            onPick={onPickSet}
          />
          {setsError !== null && (
            <p className="lobby__error" role="alert" data-testid="pool-picker-set-list-error">
              {setsError}
            </p>
          )}
        </>
      )}

      {tab === 'custom' && (
        <>
          <RadioCards
            name="pool-picker-custom-slot"
            label="Pack being edited"
            testId="pool-picker-custom-round"
            className="pool-picker__packs"
            options={(['0', '1', '2'] as const).map((v) => ({ value: v, label: `Pack ${Number(v) + 1}` }))}
            value={String(activeRound) as '0' | '1' | '2'}
            disabled={false}
            onChange={(v) => setActiveRound(Number(v) as 0 | 1 | 2)}
            renderRow={(option, input) => {
              const round = Number(option.value) as 0 | 1 | 2;
              const source = customRounds[round];
              const summary = sourceSummary(source, customNames[round], cubes, sets);
              const verdict = sourceVerdict(source, cubes, sets);
              return (
                <label key={option.value} className="radio-cards__card pool-picker__pack" data-verdict={verdict === null ? undefined : verdict.ok ? 'ready' : 'refused'}>
                  {input}
                  <span className="pool-picker__pack-n">{`Pack ${round + 1}`}</span>
                  {summary !== null && (
                    <>
                      <span className="pool-picker__pack-name">{summary.name}</span>
                      <span className="pool-picker__pack-kind">
                        {summary.kind}
                        {verdict !== null && (
                          <span className="pool-picker__pack-verdict" data-state={verdict.ok ? 'ready' : 'refused'}>
                            {verdict.ok ? `✓ ${verdict.cards}` : '✗'}
                          </span>
                        )}
                      </span>
                    </>
                  )}
                </label>
              );
            }}
          />

          {leader && (
            <div className="pool-picker__presets">
              {presets.map((preset) => (
                <PresetRow key={preset.id} preset={preset} myId={myId} busy={busy} onLoad={onLoadPreset} onDelete={onDeletePreset} />
              ))}
              <form
                className="pool-picker__preset-save"
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = presetName.trim();
                  if (trimmed === '') return;
                  onSavePreset(trimmed);
                  setPresetName('');
                }}
              >
                <label htmlFor="pool-picker-preset-name">Save as preset</label>
                <input
                  id="pool-picker-preset-name"
                  type="text"
                  data-testid="pool-picker-preset-name"
                  value={presetName}
                  disabled={busy}
                  onChange={(e) => setPresetName(e.target.value)}
                />
                <button type="submit" data-testid="pool-picker-preset-save" disabled={busy || presetName.trim() === ''}>
                  Save
                </button>
              </form>
              {presetsError !== null && (
                <p className="lobby__error" role="alert" data-testid="pool-picker-presets-error">
                  {presetsError}
                </p>
              )}
            </div>
          )}

          <CustomActivePicker
            round={activeRound}
            source={customRounds[activeRound]}
            type={typeOf(activeRound)}
            cubes={cubes}
            sets={sets}
            stars={stars}
            disabled={disabled}
            onTypeChange={setRoundType}
            onPick={onPickCustomRound}
          />
        </>
      )}

      {stars.error !== null && (
        <p className="lobby__error" role="alert" data-testid="pool-star-error">
          {stars.error}
        </p>
      )}

      <p className="pool-picker__verdict" data-testid="pool-picker-verdict" data-state={verdictState}>
        {verdictState === 'checking' && 'Checking…'}
        {verdictState === 'ready' && readyCards !== null && cardsCount(readyCards)}
        {verdictState === 'refused' && refusal !== null && (
          <>
            {refusalSummary(refusal)}{' '}
            <button type="button" className="pool-picker__why" data-testid="pool-picker-refusal-show" onClick={() => setDismissed(null)}>
              Show
            </button>
          </>
        )}
      </p>
      {refusalOpen && refusal !== null && (
        <Modal
          title="This pool can’t be drafted"
          testId="pool-picker-refusal"
          onClose={() => setDismissed(refusalKey)}
          actions={
            onDraftWithout === undefined || refusal.message !== undefined ? undefined : (
              <>
                <button type="button" className="button" data-testid="pool-picker-refusal-cancel" onClick={() => setDismissed(refusalKey)}>
                  Cancel
                </button>
                <button type="button" className="button ct-modal__primary" data-testid="pool-picker-refusal-without" disabled={busy} onClick={onDraftWithout}>
                  Draft without them
                </button>
              </>
            )
          }
        >
          {refusal.message !== undefined ? (
            <p className="pool-picker__refusal-lead">{refusal.message}</p>
          ) : (
            <>
              <RefusalList lead={`Forge can’t play ${countOf(refusal.unplayable.length, 'card')} in it:`} names={refusal.unplayable} testId="pool-picker-refusal-unplayable" />
              <RefusalList lead={`The card catalog has no text yet for ${countOf(refusal.missingText.length, 'card')}:`} names={refusal.missingText} testId="pool-picker-refusal-missing" />
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
