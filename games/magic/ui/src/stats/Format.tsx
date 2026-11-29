/*
 * What a tournament drafted, on the Tournaments page and the front page's podium card (the operator,
 * 2026-11-29: *"this should have the same info as on the tournament page"*).
 */

import type { TournamentFormat } from '@hadoku/shared';

import { SetSymbol } from '../components/ManaPip.tsx';
import './Format.css';

/** What a tournament drafted: its set's symbol and style, a custom mix's sets, or its cube's name (the operator, 2026-11-29). */
export function Format({ format }: { format: TournamentFormat }) {
  const style = format.kind === 'set' ? (format.style === 'realistic' ? 'Realistic' : 'Set-cube') : format.kind === 'custom' ? 'Custom' : 'Cube';
  return (
    <span className="tournament-format" data-testid="tournament-format" data-kind={format.kind}>
      {format.kind === 'set' && <SetSymbol code={format.code} />}
      {format.kind === 'custom' && format.codes.map((code) => <SetSymbol key={code} code={code} />)}
      {format.kind === 'cube' && <span>{format.name}</span>}
      <span className="tournament-format__style">{style}</span>
    </span>
  );
}
