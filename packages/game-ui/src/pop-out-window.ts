import { useEffect, useState } from 'react';

/**
 * A panel popped out into a browser window of its own, made by `window.open` from `name` and `features`.
 * `open` opens it, or brings the open one forward rather than opening another, and answers null where the
 * browser refused one; `win` is the open one. It is forgotten when its page goes (`pagehide`: its player
 * closed it) and closed when the component holding it unmounts.
 */
export function usePopOutWindow(name: string, features: string): { win: Window | null; open: () => Window | null } {
  const [win, setWin] = useState<Window | null>(null);
  useEffect(() => {
    if (win === null) return undefined;
    const gone = (): void => setWin(null);
    win.addEventListener('pagehide', gone);
    return () => {
      win.removeEventListener('pagehide', gone);
      win.close();
    };
  }, [win]);
  const open = (): Window | null => {
    const next = win ?? window.open('', name, features);
    if (next === null) return null;
    next.focus();
    setWin(next);
    return next;
  };
  return { win, open };
}
