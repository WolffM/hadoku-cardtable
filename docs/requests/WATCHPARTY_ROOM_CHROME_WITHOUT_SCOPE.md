# Request to `hadoku-watchparty`: room chrome styles that Firefox before 146 can read (`@wolffm/watchparty-ui`)

**From:** hadoku-cardtable, 2026-11-30
**Status:** asked, not agreed. Nothing on cardtable's side waits on it.

## What happened

A player at cardtable's Draft Major #1 (2026-11-29) was on Firefox 140 and said the chat "looked wrong".
Firefox supports `@scope` only from 146. `@wolffm/watchparty-ui` 0.45.145's `room-chrome.css` puts 54 of
its blocks (about 89% of the file) under `@scope (.wp-room-chrome)`, so on Firefox 140–145 the room
chrome, chat included, is nearly unstyled. Measured by cardtable's wave 131 on a test page: unstyled on
Firefox 142 and 144, styled on 151 and 153.

## What we ask

Write those rules with a plain `.wp-room-chrome` prefix (or `:where(.wp-room-chrome) …`) instead of
`@scope`, so the chrome styles on every browser the fleet still sees. Firefox ESR 140 is supported
upstream until late 2026.

## How to check

Open any room on Firefox ESR 140 (or 144): the chat list and composer should look as they do on
current Firefox.
