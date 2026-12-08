/*
 * The scenario picker room's board chooser (`room/testing-rooms.ts`): every scenario the server
 * ships, searched by name and by its header's first line, the room's current one pressed. Pressing
 * one makes it the room's board and starts it against the AI, as entering a named board room does.
 * The search box is the deck grids' (`ChipFilterBar`), with no chips; each row is the sound
 * sandbox's scenario button.
 */
import { useEffect, useMemo, useState } from 'react';
import type { ShippedScenario } from '@hadoku/shared';

import type { RoomsClient } from '../rooms/api.ts';
import { ChipFilterBar } from './DeckFilterBar.tsx';
import './ScenarioPicker.css';

/** Every word of `query` in the scenario's name or its title, any case. */
export function scenarioMatches(scenario: ShippedScenario, query: string): boolean {
  const haystack = `${scenario.name} ${scenario.title}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

export function ScenarioPicker({
  roomId,
  rooms,
  current,
  disabled,
  onPicked,
}: {
  roomId: string;
  rooms: Pick<RoomsClient, 'scenarios' | 'pickScenario'>;
  /** The room's board now: a shipped scenario's name, or null before the first pick. */
  current: string | null;
  disabled: boolean;
  /** The board is the room's: start it. */
  onPicked: () => void;
}) {
  const [scenarios, setScenarios] = useState<ShippedScenario[] | null>(null);
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    rooms.scenarios(roomId).then(
      (found) => {
        if (live) setScenarios(found);
      },
      (err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      live = false;
    };
  }, [rooms, roomId]);

  const shown = useMemo(() => (scenarios ?? []).filter((s) => scenarioMatches(s, query)), [scenarios, query]);

  const pick = async (name: string): Promise<void> => {
    setPicking(true);
    setError(null);
    const outcome = await rooms.pickScenario(roomId, name);
    setPicking(false);
    if (outcome.ok) onPicked();
    else setError(outcome.message);
  };

  return (
    <div className="scenariopick" data-testid="scenario-picker">
      <ChipFilterBar
        testId="scenario-filter"
        label="Filter scenarios"
        sets={[]}
        search={{ testId: 'scenario-search', placeholder: 'Scenario', ariaLabel: 'Scenario', value: query, onChange: setQuery }}
      />
      {error !== null && (
        <p className="ct-error" role="alert" data-testid="scenario-error">
          {error}
        </p>
      )}
      <ul className="scenariopick__list" aria-label="Scenarios" aria-busy={scenarios === null}>
        {shown.map((s) => (
          <li key={s.name}>
            <button
              type="button"
              className="scenariopick__option ct-toggle"
              aria-pressed={s.name === current}
              data-testid="scenario-option"
              data-scenario={s.name}
              title={s.title}
              disabled={disabled || picking}
              onClick={() => void pick(s.name)}
            >
              <span className="scenariopick__name">{s.name}</span>
              <span className="scenariopick__title">{s.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
