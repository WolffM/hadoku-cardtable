// @vitest-environment jsdom
/*
 * The two test kits every UI suite reads a stylesheet or fakes a layout with: what each helper
 * promises, so an adopter can lean on it without reading it.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { declarations, readSheet, styled, withoutComments } from './css-source.testing.ts';
import { fakeRect, stubBox, stubLayout } from './fake-layout.testing.ts';

describe('the CSS kit', () => {
  it('takes comments out, so prose about a rule never stands in for the rule', () => {
    const css = '/* .a { display: grid } */\n.a { display: block; /* not flex */ }\n/* a\nlong one */';
    expect(withoutComments(css)).toBe('\n.a { display: block;  }\n');
  });

  it('can keep every line and column where it was, for a failure that names one', () => {
    const css = '/* one\ntwo */.a { color: red }';
    const stripped = withoutComments(css, { keepLines: true });
    expect(stripped).toBe('      \n      .a { color: red }');
    expect(stripped.indexOf('.a')).toBe(css.indexOf('.a'));
  });

  it('reads a sheet beside the test with its comments kept, for a test that reads the prose on purpose', () => {
    const css = readSheet(import.meta.dirname ?? 'packages/game-ui/src', 'components/StatusPill.css');
    expect(css).toContain('/*');
    expect(css).toContain('.pill');
  });

  it("reads one rule's declarations by its exact selector, comments out and whitespace collapsed", () => {
    const css = '.a, .b { color: red; }\n/* .c { gap: 1px } */\n.c  >  .d {\n  gap: 2px; /* why */\n  padding: 0;\n}';
    expect(declarations(css, '.c > .d')).toBe('gap: 2px; padding: 0;');
    expect(declarations(css, '.a, .b')).toBe('color: red;');
    expect(() => declarations(css, '.c')).toThrow('.c');
  });

  describe('styled', () => {
    const sheets = (): number => document.head.querySelectorAll('style').length;
    let before = -1;

    it('puts the sheet on the document and gives the cascade’s value on a rendered element', () => {
      before = sheets();
      const css = styled('.kit-a { display: none; } .kit-a.kit-b { cursor: pointer; }');
      const el = document.createElement('div');
      el.className = 'kit-a kit-b';
      document.body.append(el);
      expect(css(el, 'display')).toBe('none');
      expect(css(el, 'cursor')).toBe('pointer');
      expect(sheets()).toBe(before + 1);
      el.remove();
    });

    it('takes its sheet off when the test that put it there ends', () => {
      expect(sheets()).toBe(before);
      const el = document.createElement('div');
      el.className = 'kit-a';
      document.body.append(el);
      expect(getComputedStyle(el).display).not.toBe('none');
      el.remove();
    });
  });
});

describe('the layout kit', () => {
  afterAll(() => {
    document.body.innerHTML = '';
  });

  it('fakes a whole box: its edges, its corner and its JSON', () => {
    const box = { left: 10, top: 20, width: 30, height: 40 };
    const r = fakeRect(box);
    expect([r.left, r.top, r.width, r.height, r.right, r.bottom, r.x, r.y]).toEqual([10, 20, 30, 40, 40, 60, 10, 20]);
    expect(r.toJSON()).toEqual(box);
  });

  it('stubs one element’s box', () => {
    const el = document.createElement('div');
    stubBox(el, { left: 1, top: 2, width: 3, height: 4 });
    expect(el.getBoundingClientRect().bottom).toBe(6);
  });

  it("stubs each selector's element under the root, and no other", () => {
    const root = document.createElement('div');
    root.innerHTML = '<p class="a"></p><p class="b"></p><p class="c"></p>';
    document.body.append(root);
    stubLayout(root, { '.a': { left: 0, top: 0, width: 100, height: 50 }, '.b': { left: 100, top: 0, width: 20, height: 10 } });
    const box = (selector: string): DOMRect => root.querySelector(selector)!.getBoundingClientRect();
    expect(box('.a').right).toBe(100);
    expect(box('.b').left).toBe(100);
    expect(box('.c').width).toBe(0);
  });

  it('throws on a selector that matches nothing, or more than one element', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p class="a"></p><p class="b"></p><p class="b"></p>';
    expect(() => stubLayout(root, { '.missing': { left: 0, top: 0, width: 1, height: 1 } })).toThrow('.missing');
    expect(() => stubLayout(root, { '.b': { left: 0, top: 0, width: 1, height: 1 } })).toThrow('.b');
  });
});
