// @vitest-environment jsdom
/*
 * `mute.ts` against the fleet's preference service, faked in memory. The
 * app's own wiring test (`games/magic/ui/src/sound/sound.test.ts`) covers the
 * interplay with `playRole`; what belongs here is `mute.ts` alone, and that
 * every key it writes is built from `appId()`, not a literal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureShell } from '../app-id/index.ts';
import { fakePrefs as prefs } from '../prefs/fake-prefs.testing.ts';

vi.mock('@wolffm/prefs-client', async () => ({
  createPrefsClient: (await import('../prefs/fake-prefs.testing.ts')).fakePrefs.createPrefsClient,
}));

beforeEach(() => {
  prefs.reset();
  configureShell({ appId: 'cardtable' });
});

afterEach(async () => {
  const { resetMutedForTests } = await import('./mute.ts');
  resetMutedForTests();
});

describe('mute and the levels', () => {
  it('is off by default, full volume, music at half', async () => {
    const { getLevel, isMuted } = await import('./mute.ts');
    expect(isMuted()).toBe(false);
    expect(getLevel('volume')).toBe(1);
    expect(getLevel('music')).toBe(0.5);
  });

  it('saves mute and volume in the fleet-shared "games" row, and the music level in this game’s own row', async () => {
    const { connectSoundPrefs, setLevel, setMuted } = await import('./mute.ts');
    await connectSoundPrefs().ready;
    setMuted(true);
    setLevel('volume', 0.4);
    setLevel('music', 0.15);
    expect(prefs.saves).toEqual([
      { appId: 'games', patch: { muted: true }, scope: 'device' },
      { appId: 'games', patch: { volume: 0.4 }, scope: 'device' },
      { appId: 'cardtable-sound', patch: { music: 0.15 }, scope: 'device' },
    ]);
  });

  it('a music pick is saved per player, not per device', async () => {
    const { connectSoundPrefs, setMusicPick } = await import('./mute.ts');
    await connectSoundPrefs().ready;
    setMusicPick('role-a', 'take-1.ogg');
    expect(prefs.saves).toEqual([{ appId: 'cardtable-sound', patch: { musicPicks: { 'role-a': 'take-1.ogg' } }, scope: 'user' }]);
  });
});

describe('the rows are built from appId()', () => {
  it('a different game saves its music in its own row: the shell holds no game-specific literal', async () => {
    const { connectSoundPrefs, setMusicPick } = await import('./mute.ts');
    configureShell({ appId: 'bomberman' });
    await connectSoundPrefs().ready;
    setMusicPick('role-a', 'take-1.ogg');
    expect(prefs.saves).toEqual([{ appId: 'bomberman-sound', patch: { musicPicks: { 'role-a': 'take-1.ogg' } }, scope: 'user' }]);
  });
});
