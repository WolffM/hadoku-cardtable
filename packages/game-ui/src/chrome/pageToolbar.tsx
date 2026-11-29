/*
 * The chat toolbar the standalone page hands its room chrome (`./toolbarPage.tsx` says when it is drawn).
 * Its own module, apart from the toolbar-page hooks the embed shares: its settings bring watchparty's
 * room chrome along (the chat sound switch), which a page inside watchparty never draws.
 */
import type { RoomChromeToolbar } from '@wolffm/watchparty-ui/room-chrome';

import { navigate } from '../screens/route.ts';
import { leaveRoomThen } from '../rooms/screen/room-exit.tsx';
import { withChatSound } from '../settings/chatSound.tsx';
import { CARDTABLE_SETTINGS_TABS } from '../settings/Settings.tsx';
import { PAGE_LINKS } from './HeaderLinks.tsx';

/** What the chat toolbar carries for the page: the top bar's own Home, settings and links; the settings are the top bar's tabs, so both popouts are one list. */
export const PAGE_TOOLBAR: RoomChromeToolbar = {
  // Leaves the room drawn, if any, as the top bar's own Home does (`rooms/screen/room-exit.tsx`).
  onHome: () => void leaveRoomThen(() => navigate({ kind: 'lobby' })),
  settings: { appTabs: withChatSound(CARDTABLE_SETTINGS_TABS).appTabs },
  extra: PAGE_LINKS,
};
