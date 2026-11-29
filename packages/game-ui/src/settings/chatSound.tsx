/*
 * The room chat's "Chat sound" on/off (watchparty's chime after a quiet minute), placed among a game's
 * settings tabs. Its own module, apart from the fleet header, so the chat toolbar's popout can use it in a
 * page that draws no header (the embed among them) without the header and its sheets coming along.
 */
import { lazy, Suspense, type ReactNode } from 'react';
import type { AppSettingsTab } from '@wolffm/task-ui-components';

/** The `appTabs` id the chat sound switch goes in. */
export const SOUND_TAB_ID = 'sound';

/**
 * Watchparty's own switch, from the same room-chrome module `RoomShell` loads, so it writes the store that
 * chrome's chime reads. Lazy: a popout renders a tab only while it is open, so the chunk is fetched then
 * (and usually already is, for the room).
 */
const ChatSoundSetting = lazy(() => import('@wolffm/watchparty-ui/room-chrome').then((m) => ({ default: m.ChatSoundSetting })));
const chatSound = (
  <Suspense fallback={null}>
    <ChatSoundSetting />
  </Suspense>
);

/**
 * A game's settings tabs with the chat sound switch placed: beside the game's own sound settings when it has
 * a Sound tab, else as `app`, for the App tab, never a tab of its own for one row. Every popout that draws
 * the game's tabs (the header's, the room chat toolbar's) places it here.
 */
export function withChatSound(appTabs: AppSettingsTab[] | undefined): { appTabs: AppSettingsTab[] | undefined; app: ReactNode | null } {
  if (!(appTabs?.some((t) => t.id === SOUND_TAB_ID) ?? false)) return { appTabs, app: chatSound };
  return { appTabs: appTabs!.map((t) => (t.id === SOUND_TAB_ID ? { ...t, render: () => <>{t.render()}{chatSound}</> } : t)), app: null };
}
