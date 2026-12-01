/*
 * The import box — a dashed card holding one field and a button, shared by the
 * draft room's Cube tab/Custom picker and `#/inventory` (AF305 §B: the
 * operator picked a one-shared-component import over a second copy of the
 * same little form). It is always the LAST tile in whichever gallery grid
 * draws it — a sibling of the gallery's other cards, never a separate
 * section — so both call sites wrap it in their own `.pool-picker__gallery`/
 * `.inventory__gallery` and lay it out identically.
 *
 * The one field takes either import: a single line is a Cube Cobra link or
 * id; several lines are a card list, which grows the field and asks its name
 * (a list has none of its own; a Cube Cobra cube brings one).
 *
 * A Cube Cobra cube that brings rules (its draft formats, or a primer) is confirmed after its import:
 * its rules open in the ruleset editor, the primer's suggestions filled in and the primer beside
 * them, and Save keeps them on the cube. Closing keeps the cube as it was imported.
 */
import { useState } from 'react';

import type { CubeListing, CubePrimer, ImportCubeBody, Ruleset } from '@hadoku/shared';

import type { CubeImport } from '../rooms/api.ts';
import { RulesetDialog, withSuggestions } from '../rooms/RulesetFields.tsx';
import './ImportCube.css';

/** The most lines the field grows to before it scrolls. */
const MAX_ROWS = 6;

/** Saves a confirmed import's rules on the cube; `kept` is told the cube of a rules step closed unsaved. */
export interface SaveCubeRules {
  (id: string, ruleset: Ruleset): Promise<{ ok: true } | { ok: false; message: string }>;
  kept?: (id: string) => void;
}

/** Whether an import opens its rules to confirm: a Cube Cobra cube that brings rules or a primer. */
export function confirmsRules(r: CubeImport): r is Extract<CubeImport, { ok: true }> {
  return r.ok && r.cube.origin === 'cubecobra' && (r.cube.ruleset != null || r.primer != null);
}

export function ImportCube({ busy, onImport, onSaveRules }: { busy: boolean; onImport: (source: ImportCubeBody) => Promise<CubeImport>; onSaveRules: SaveCubeRules }) {
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<{ cube: CubeListing; primer: CubePrimer | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const trimmed = text.trim();
  const isList = trimmed.includes('\n');
  const ready = trimmed !== '' && (!isList || name.trim() !== '');

  const submit = (): void => {
    if (!ready) return;
    void onImport(isList ? { name: name.trim(), list: trimmed } : { link: trimmed }).then((r) => {
      if (confirmsRules(r)) setConfirm({ cube: r.cube, primer: r.primer ?? null });
    });
    setText('');
    setName('');
  };
  const save = (ruleset: Ruleset): void => {
    if (confirm === null) return;
    setSaving(true);
    setSaveError(null);
    void onSaveRules(confirm.cube.id, ruleset).then((r) => {
      setSaving(false);
      if (r.ok) setConfirm(null);
      else setSaveError(r.message);
    });
  };

  return (
    <>
      <form
        className="import-cube"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor="import-cube-source">Import</label>
        <div className="import-cube__row">
          <textarea
            id="import-cube-source"
            rows={Math.min(Math.max(text.split('\n').length, 1), MAX_ROWS)}
            placeholder="Cube Cobra link or card list"
            data-testid="pool-picker-import-link"
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends a link, as it did when this was a one-line field; in anything with a space it is a list's next line.
              if (e.key !== 'Enter' || e.shiftKey || isList || /\s/.test(trimmed) || trimmed === '') return;
              e.preventDefault();
              submit();
            }}
          />
          {isList && (
            <input
              type="text"
              aria-label="Name"
              placeholder="Name"
              maxLength={60}
              data-testid="pool-picker-import-name"
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
            />
          )}
          <button type="submit" data-testid="pool-picker-import-go" disabled={busy || !ready}>
            Import
          </button>
        </div>
      </form>
      {confirm !== null && (
        <RulesetDialog
          title={confirm.cube.name}
          testId="import-rules"
          initial={withSuggestions(confirm.cube.ruleset ?? null, confirm.primer)}
          primer={confirm.primer?.text ?? null}
          busy={saving}
          error={saveError}
          onSave={save}
          onClose={() => {
            onSaveRules.kept?.(confirm.cube.id);
            setConfirm(null);
            setSaveError(null);
          }}
        />
      )}
    </>
  );
}
