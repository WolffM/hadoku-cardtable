/*
 * An animation that never ends runs on every frame the page draws, for as long as its element stands. One
 * that animates a property the compositor cannot take — a filter, a shadow, a position, a size, a
 * background, a custom property — has the browser draw its element again on every one of those frames,
 * on the main thread. The stack's float breathed its shadow in `filter` that way: 22 triggers on the
 * stack ran the operator's own game at 7 fps for fifteen seconds (2026-10-23).
 *
 * So an `infinite` animation names keyframes that move only what the compositor moves (`transform`,
 * `translate`, `rotate`, `scale`, `opacity`), or it is listed below with why it is not yet.
 */
// @reads games/magic/ui/src/ apps/ui/src/ packages/ui-shell/src/ packages/game-ui/src/
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withoutComments } from '@hadoku/game-ui/css-source.testing.ts';

import { uiPath, uiSheets } from './ui-sources.testing.ts';

/** What an endless animation may move: the compositor's own properties. */
const COMPOSITED = new Set(['transform', 'translate', 'rotate', 'scale', 'opacity', 'offset', 'animation-timing-function']);

/** Endless animations that still draw on the main thread, each with why — to be worked off, never added to. */
const NOT_YET: Record<string, string> = {
  'skeleton-sheen': 'a loading placeholder, gone once its content draws',
  // The operator chose to keep it (2026-10-28) over still dashes: one arrow's dashes, only while a
  // player is aiming, ~0.2 s of paint per 8 s on the crowded board (`scripts/fps`, crowded/aim).
  'arrow-travel-core': 'a ghost arrow’s travelling dashes, only while someone aims',
  'arrow-travel-rim': 'a ghost arrow’s travelling dashes, only while someone aims',
};

/** Every `@keyframes` block's name and the properties its frames set, across the given sheets. */
function keyframes(texts: readonly string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const text of texts) {
    for (const m of text.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      let i = m.index + m[0].length;
      for (let depth = 1; depth > 0; i += 1) depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
      const props = out.get(m[1]!) ?? new Set<string>();
      for (const p of text.slice(m.index + m[0].length, i).matchAll(/([\w-]+)\s*:/g)) props.add(p[1]!);
      out.set(m[1]!, props);
    }
  }
  return out;
}

/** An animation list's animations: split at its own commas, never at a timing function's (`cubic-bezier(0.45, 0, …)`). */
function topLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === '(') depth += 1;
    else if (list[i] === ')') depth -= 1;
    else if (list[i] === ',' && depth === 0) {
      parts.push(list.slice(from, i));
      from = i + 1;
    }
  }
  return [...parts, list.slice(from)];
}

describe('endless animations move only what the compositor moves', () => {
  const files = uiSheets();
  const texts = files.map((f) => readFileSync(f, 'utf8'));
  const frames = keyframes(texts);

  it('names every keyframe an endless animation runs, and each one is compositor-only or listed with why', () => {
    const offenders: string[] = [];
    texts.forEach((text, n) => {
      // `animation` itself, and a custom property holding an animation list (`--stack-hover`).
      for (const decl of text.matchAll(/(?:animation|--[\w-]+)\s*:([^;]*);/g)) {
        for (const part of topLevel(decl[1]!)) {
          if (!/\binfinite\b/.test(part)) continue;
          for (const name of part.match(/[\w-]+/g) ?? []) {
            const props = frames.get(name);
            if (props === undefined || name in NOT_YET) continue;
            const drawn = [...props].filter((p) => !COMPOSITED.has(p));
            if (drawn.length > 0) offenders.push(`${uiPath(files[n]!)}: ${name} animates ${drawn.join(', ')}`);
          }
        }
      }
    });
    expect([...new Set(offenders)]).toEqual([]);
  });

  it('never adds an animation onto what it animates: Chromium runs no effect that composites `add` on the compositor', () => {
    // `animation-composition: add` (or `accumulate`) puts the animation back on the main thread: the
    // trace's `compositeFailed` 16 (kEffectHasNonReplaceCompositeMode), and a restyle of the element on
    // every frame. The flyers' loops were added onto each part's resting lift, so every Thopter a combo
    // made cost every frame more (`play/card.css`, the flight loop).
    const offenders: string[] = [];
    texts.forEach((text, n) => {
      for (const m of withoutComments(text).matchAll(/animation-composition\s*:\s*([^;}]*)/g)) {
        if (m[1]!.split(',').some((v) => v.trim() !== 'replace')) offenders.push(`${uiPath(files[n]!)}: animation-composition: ${m[1]!.trim()}`);
      }
    });
    expect(offenders).toEqual([]);
  });

  it('lists only keyframes that still exist and still need it', () => {
    for (const [name, why] of Object.entries(NOT_YET)) {
      const props = frames.get(name);
      expect(props, `${name}: ${why}`).toBeDefined();
      expect([...props!].some((p) => !COMPOSITED.has(p)), `${name} moves only composited properties now: take it off the list`).toBe(true);
    }
  });
});
