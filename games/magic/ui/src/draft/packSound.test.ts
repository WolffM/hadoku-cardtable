// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';

import { setRolePlayer } from '@hadoku/game-ui/sound/index.ts';
import type { SoundEvent } from '@hadoku/ui-shell/sound';
import pick1 from './fixtures/seat0-pack1-pick1.json';
import pick2 from './fixtures/seat0-pack1-pick2.json';
import spectator from './fixtures/spectator-pack2-pick5.json';
import { newPackKey, useNewPackSound } from './packSound.ts';
import type { DraftView } from './types.ts';
import { expectDraftView } from './validate.ts';

afterEach(() => setRolePlayer(null));

const view = (raw: unknown): DraftView => expectDraftView(raw, 'fixture');

function recorded(): string[] {
  const roles: string[] = [];
  setRolePlayer({ play: (e: SoundEvent) => void roles.push(e.role) });
  return roles;
}

describe('the New pack sound', () => {
  it('names a whole booster in front of a seat that still owes a pick from it, and nothing for a passed pack or a spectator', () => {
    expect(newPackKey(view(pick1))).not.toBeNull();
    expect(newPackKey(view(pick2)), 'a pack passed to it').toBeNull();
    expect(newPackKey(view(spectator))).toBeNull();
    const fresh = view(pick1);
    expect(newPackKey({ ...fresh, waitingOn: fresh.waitingOn.filter((s) => s !== 0) }), 'already picked from it').toBeNull();
    if (fresh.viewer.kind !== 'seat') throw new Error('expected a seat fixture');
    expect(newPackKey({ ...fresh, viewer: { ...fresh.viewer, pack: [], packHidden: fresh.packSize } }), 'a booster it may not look at').toBe(newPackKey(fresh));
    expect(newPackKey({ ...fresh, viewer: { ...fresh.viewer, pack: [] } }), 'no pack at all').toBeNull();
    const passed = view(pick2);
    expect(newPackKey({ ...passed, viewer: fresh.viewer }), 'a booster added mid-round').not.toBeNull();
  });

  it('plays once for each booster opened, not again for a re-render, a passed pack or while waiting on the table', () => {
    const roles = recorded();
    const first = view(pick1);
    const { rerender } = renderHook((v: DraftView) => useNewPackSound(v), { initialProps: first });
    expect(roles).toEqual(['ui.draft-pack']);
    rerender({ ...first });
    rerender({ ...first, waitingOn: first.waitingOn.filter((s) => s !== 0) });
    rerender(view(pick2));
    expect(roles).toEqual(['ui.draft-pack']);
    rerender({ ...first, packNumber: 2 });
    expect(roles).toEqual(['ui.draft-pack', 'ui.draft-pack']);
  });
});
