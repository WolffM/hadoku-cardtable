/**
 * The game log in a window of its own (Draft Major #1: "pop the match log out into its own window"):
 * whatever the board hands it, drawn in `win` as part of the board's own tree, so it is as current as the
 * board is, wearing this page's stylesheets and theme. The board opens and closes the window
 * (`../LiveBoard.tsx`).
 */
import { useMemo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** `children` drawn in `win`, a window of their own, wearing this page's stylesheets and theme. */
export function LogWindow({ win, children }: { win: Window; children: ReactNode }) {
  const host = useMemo(() => {
    const doc = win.document;
    doc.title = document.title;
    for (const { name, value } of document.documentElement.attributes) doc.documentElement.setAttribute(name, value);
    const sheets = [...document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>('link[rel="stylesheet"], style')].map((el) => {
      const copy = doc.importNode(el, true);
      if (el instanceof HTMLLinkElement) copy.setAttribute('href', el.href);
      return copy;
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
