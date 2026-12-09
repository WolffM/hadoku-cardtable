/*
 * The chat toolbar the standalone page hands its room chrome (`./toolbarPage.tsx` says when it is drawn).
 * Its own module, apart from the toolbar-page hooks the embed shares: its settings bring watchparty's
 * room chrome along (the chat sound switch), which a page inside watchparty never draws.
 */
import type { RoomChromeToolbar } from '@wolffm/watchparty-ui/room-chrome';

import { navigate } from '../screens/route.ts';
import { withChatSound } from '../settings/chatSound.tsx';
import { settingsTabs } from '../settings/Settings.tsx';
import { PAGE_LINKS } from './HeaderLinks.tsx';

/** What the chat toolbar carries for the page: the top bar's own Home, settings and links; the settings are the top bar's tabs, so both popouts are one list, read as the chrome draws (this module loads before the game registers its parts). */
export const PAGE_TOOLBAR: RoomChromeToolbar = {
  // Only goes home, as the top bar's own Home does: the room drawn keeps you (`rooms/screen/room-exit.tsx`).
  onHome: () => navigate({ kind: 'lobby' }),
  settings: { get appTabs() { return withChatSound(settingsTabs()).appTabs; } },
  extra: PAGE_LINKS,
};
