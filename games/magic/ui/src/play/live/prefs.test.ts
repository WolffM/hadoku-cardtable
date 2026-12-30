/*
 * The settings panel's persisted shape (item 6, wave 30) — proved without a
 * `PrefsClient` involved at all, because the cross-zod-instance cast
 * `getPlayPrefsClient` needs (see that function's own doc comment) puts the
 * SCHEMA itself, not the client, in the one place a test can still say
 * something real: `PlayPrefsSchema` is a genuine zod v4 object built from
 * `@hadoku/forge-wire` / `@hadoku/shared`'s own schema instances, and it
 * parses and rejects exactly what it should — the cast that follows only
 * changes what TYPESCRIPT believes about the same running values.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { FAST_MODE_DEFAULT_GLOBAL, PLAY_PREFS_DEFAULTS, PlayPrefsSchema, dropPersonalTrim, dropRetiredStopAtEndStep, fastModeToGameSpeed } from './prefs.ts';

describe('PlayPrefsSchema', () => {
  it('accepts a full, valid blob', () => {
    const result = PlayPrefsSchema.safeParse({ boardLayout: 'single', endStepStop: true, gameSpeed: 'fast', cardMotion: false, screenShake: false, ambientMotion: true, frontMatch: false });
    expect(result.success).toBe(true);
  });

  it('accepts the other board layout too', () => {
    expect(PlayPrefsSchema.safeParse({ boardLayout: 'type-separated', endStepStop: false }).success).toBe(true);
  });

  it('accepts an empty blob — every field is optional, a fresh viewer has none', () => {
    expect(PlayPrefsSchema.safeParse({}).success).toBe(true);
  });

  it('rejects a boardLayout that is not one of the two layouts', () => {
    const result = PlayPrefsSchema.safeParse({ boardLayout: 'three-column' });
    expect(result.success).toBe(false);
  });

  it('holds "Always stop at their end step", a plain boolean', () => {
    expect(PlayPrefsSchema.safeParse({ endStepAlways: true }).success).toBe(true);
    expect(PlayPrefsSchema.safeParse({ endStepAlways: 'on' }).success).toBe(false);
  });

  it('rejects a non-boolean endStepStop', () => {
    expect(PlayPrefsSchema.safeParse({ endStepStop: 'on' }).success).toBe(false);
  });

  it('a blob saved with the retired stopAtEndStep parses once migrated, its other fields kept and the End step stop at its default', () => {
    const saved = { boardLayout: 'type-separated', stopAtEndStep: false, gameSpeed: 'instant' };
    expect(PlayPrefsSchema.safeParse(saved).success).toBe(false);
    const migrated = PlayPrefsSchema.safeParse({ ...PLAY_PREFS_DEFAULTS, ...dropRetiredStopAtEndStep(saved) });
    expect(migrated.success && migrated.data).toEqual({
      boardLayout: 'type-separated',
      endStepStop: true,
      endStepAlways: false,
      gameSpeed: 'instant',
      mistakeBubbles: true,
      autoStack: false,
      uiScale: 1,
      packLayout: 'fan',
      experimental: false,
    });
  });

  it('holds "Always stack the same cards", a plain boolean', () => {
    expect(PlayPrefsSchema.safeParse({ autoStack: true }).success).toBe(true);
    expect(PlayPrefsSchema.safeParse({ autoStack: 'on' }).success).toBe(false);
  });

  it('holds "Say my mistakes", a plain boolean', () => {
    expect(PlayPrefsSchema.safeParse({ mistakeBubbles: false }).success).toBe(true);
    expect(PlayPrefsSchema.safeParse({ mistakeBubbles: 'on' }).success).toBe(false);
  });

  it('holds a draft pack’s fan or grid, and nothing else', () => {
    expect(PlayPrefsSchema.safeParse({ packLayout: 'grid' }).success).toBe(true);
    expect(PlayPrefsSchema.safeParse({ packLayout: 'fan' }).success).toBe(true);
    expect(PlayPrefsSchema.safeParse({ packLayout: 'list' }).success).toBe(false);
  });

  it('holds the board’s keys the player chose, by action, and keeps their other prefs beside them', () => {
    // Strict: before the schema knew `keys`, a saved key choice failed the whole parse and every pref went back to its default.
    const saved = { gameSpeed: 'instant', boardLayout: 'single', packLayout: 'grid', keys: { confirm: ['K'], ok: [] } };
    expect(PlayPrefsSchema.safeParse(saved)).toEqual({ success: true, data: saved });
    expect(PlayPrefsSchema.safeParse({ keys: { confirm: [''] } }).success, 'an empty key is no key').toBe(false);
    expect(PlayPrefsSchema.safeParse({ keys: { confirm: 'K' } }).success, 'a list of keys, never one bare').toBe(false);
  });

  it('holds Game speed as one of its three, and nothing else', () => {
    for (const gameSpeed of ['normal', 'fast', 'instant']) expect(PlayPrefsSchema.safeParse({ gameSpeed }).success).toBe(true);
    expect(PlayPrefsSchema.safeParse({ gameSpeed: 'turbo' }).success).toBe(false);
  });

  it('holds each motion switch, and the front page match, as plain booleans', () => {
    for (const name of ['cardMotion', 'screenShake', 'ambientMotion', 'frontMatch']) {
      expect(PlayPrefsSchema.safeParse({ [name]: false }).success, name).toBe(true);
      expect(PlayPrefsSchema.safeParse({ [name]: 'off' }).success, name).toBe(false);
    }
  });

  it('a saved Fast Mode on becomes Game speed instant; off is dropped for the default; a chosen speed stands', () => {
    expect(fastModeToGameSpeed({ fastMode: true, boardLayout: 'single' })).toEqual({ gameSpeed: 'instant', boardLayout: 'single' });
    expect(fastModeToGameSpeed({ fastMode: false })).toEqual({});
    expect(fastModeToGameSpeed({ fastMode: true, gameSpeed: 'fast' })).toEqual({ gameSpeed: 'fast' });
    expect(PlayPrefsSchema.safeParse({ fastMode: true }).success, 'strict: the retired field alone fails the parse').toBe(false);
  });

  it('a blob saved with the retired personal trim parses once migrated, everything else kept', () => {
    const saved = { gameSpeed: 'instant', trim: { frame: 'scoop' } };
    expect(PlayPrefsSchema.safeParse(saved).success, 'strict: the old field alone fails the parse').toBe(false);
    expect(PlayPrefsSchema.safeParse(dropPersonalTrim(saved))).toEqual({ success: true, data: { gameSpeed: 'instant' } });
  });

  it('rejects an unknown field — .strict(), like every other schema in this lane', () => {
    expect(PlayPrefsSchema.safeParse({ boardLayout: 'single', theme: 'dark' }).success).toBe(false);
  });
});

describe('PLAY_PREFS_DEFAULTS', () => {
  it('matches Board’s own default (item 11: single), the End step stop’s (on), Game speed normal (paced), "Say my mistakes" (on), "Always stack the same cards" (off), a draft pack fanned, and Experimental features off — and no motion switch, each of which follows the system until set', () => {
    expect(PLAY_PREFS_DEFAULTS).toEqual({ boardLayout: 'single', endStepStop: true, endStepAlways: false, gameSpeed: 'normal', mistakeBubbles: true, autoStack: false, uiScale: 1, packLayout: 'fan', experimental: false });
  });

  it('parses through its own schema — the defaults are themselves valid prefs', () => {
    expect(PlayPrefsSchema.safeParse(PLAY_PREFS_DEFAULTS).success).toBe(true);
  });
});

describe('FAST_MODE_DEFAULT_GLOBAL — the e2e override seam', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>)[FAST_MODE_DEFAULT_GLOBAL];
    vi.resetModules();
  });

  it('is the exact key e2e/play/browser.ts sets', () => {
    expect(FAST_MODE_DEFAULT_GLOBAL).toBe('__CARDTABLE_FAST_MODE_DEFAULT__');
  });

  it('flips PLAY_PREFS_DEFAULTS.gameSpeed to instant when set before the module evaluates — a FRESH module, the way a bundle loaded after an init script sees it, not this already-loaded one', async () => {
    (globalThis as Record<string, unknown>)[FAST_MODE_DEFAULT_GLOBAL] = true;
    vi.resetModules();
    const fresh = await import('./prefs.ts');
    expect(fresh.PLAY_PREFS_DEFAULTS.gameSpeed).toBe('instant');
  });

  it('a non-true value (string "true", 1, …) does not count — only the literal boolean', async () => {
    (globalThis as Record<string, unknown>)[FAST_MODE_DEFAULT_GLOBAL] = 'true';
    vi.resetModules();
    const fresh = await import('./prefs.ts');
    expect(fresh.PLAY_PREFS_DEFAULTS.gameSpeed).toBe('normal');
  });
});
