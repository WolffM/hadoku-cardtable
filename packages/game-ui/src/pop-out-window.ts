import { useEffect, useState } from 'react';

/**
 * A panel's own browser window (`window.open`'s `name` and `features`): `open` opens it or brings the open one
 * forward (null where the browser refused one). Forgotten on its `pagehide`, closed when its holder unmounts.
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
