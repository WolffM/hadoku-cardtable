# Request to hadoku-watchparty: the chat toolbar's settings take `appTabs`

**From:** hadoku-cardtable, 2026-11-28 (operator playtest item 6)
**Owner of the change:** hadoku-watchparty (`apps/ui/src/roomChrome/RoomChrome.tsx`,
`apps/ui/src/components/ChatToolbar.tsx`).
**Status:** request. Cardtable's half is built on branch `settings-unify` and waits on this and on the
operator's look ([artifact](https://claude.ai/artifact/EiW4ASBp3TTtG1TbbKvD79)).

## Why

The operator: *"In-game settings are organised differently from the website's settings. Unify: same
groups, names and order, one source of the list."* On the website cardtable's settings are
`ConnectedSettings`' own `appTabs` (Gameplay, Display, Sound) through `AppHeader`. In a game the gear is
the chat toolbar's, and `RoomChromeToolbar.settings` takes only `section`, drawn as one "App" tab
with watchparty's Chat sound on top. So the same settings read as one long tab there.

## The change (additive, no host changes behaviour unless it passes the new field)

`RoomChromeToolbar.settings: boolean | { section?: ReactNode; appTabs?: AppSettingsTab[] }`,
passed through to `ConnectedSettings`' `appTabs`. With `appTabs` the host places the Chat sound
switch itself (`ChatSoundSetting` is already exported), so the toolbar draws no App tab of its own
unless `section` is also given:

```tsx
// ChatToolbar.tsx
{settings && (
  <ConnectedSettings appTabs={settingsTabs}>
    {settingsTabs ? settingsSection : <><ChatSoundSetting />{settingsSection ?? null}</>}
  </ConnectedSettings>
)}
// RoomChrome.tsx, beside settingsSection
settingsTabs={typeof toolbar.settings === 'object' ? toolbar.settings.appTabs : undefined}
```

Proven against a local copy of watchparty-ui 0.45.143 with exactly this in `dist/room-chrome.js`:
the toolbar's popout then reads Account · Gameplay · Display · Sound, the same as the website's.
