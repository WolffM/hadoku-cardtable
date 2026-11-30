/**
 * The game log in a window of its own (Draft Major #1: "pop the match log out into its own window"):
 * whatever the board hands it, drawn in `win` as part of the board's own tree, so it is as current as the
 * board is, wearing this page's stylesheets and theme. The board opens and closes the window
 * (`../LiveBoard.tsx`).
 */
import { useMemo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** `children` drawn in `win`, a window of their own, wearing this page's rules and theme. */
export function LogWindow({ win, children }: { win: Window; children: ReactNode }) {
  const host = useMemo(() => {
    const doc = win.document;
    doc.title = document.title;
    for (const { name, value } of document.documentElement.attributes) doc.documentElement.setAttribute(name, value);
    // The page's own rules, written into the window rather than fetched again; a sheet from elsewhere
    // keeps its rules to itself, so the window links that one.
    const sheets = [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])].map((sheet) => {
      const owner = sheet.ownerNode;
      if (sheet.href !== null && new URL(sheet.href).origin !== location.origin && owner instanceof Element) return doc.importNode(owner, true);
      const style = doc.createElement('style');
      style.media = sheet.media.mediaText;
      style.textContent = Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n');
      return style;
    });
    doc.head.replaceChildren(...sheets);
    const box = doc.createElement('div');
    box.className = 'game-log-window ct-panel';
    doc.body.style.margin = '0';
    doc.body.replaceChildren(box);
    return box;
  }, [win]);
  return createPortal(children, host);
}
