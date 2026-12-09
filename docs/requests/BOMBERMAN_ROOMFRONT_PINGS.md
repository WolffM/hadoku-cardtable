# Request to `hadoku-bomberman`: mock the room list's pings, not its feed (`@wolffm/game-ui`)

**From:** hadoku-cardtable
**Status:** done 2026-12-09. hadoku-bomberman ff5cde1 bumped every `@wolffm/*` package to latest and mocks
`roomPings` as a `PingSource` beside the real exports (option (a) below), after reproducing the 10/10 red first.

## What changed in game-ui

`RoomFront` (`@wolffm/game-ui/front/RoomFront.tsx`) no longer follows the list through `roomFeed()`. It
reads it with rooms-client's `useRoomList('list', …)`, which aborts a superseded read and keeps the list on
an error, on the page's one feed socket's pings: `roomPings()`, now exported from
`@wolffm/game-ui/rooms/feed.ts`, with `FALLBACK_MS` (120 s) from the same file as its resilience read.
`RoomFrontFeed`, the type of its `feed` prop, is now a `PingSource`
(`{ subscribe(target, onPing): () => void }`) instead of a `RoomFeed` (`{ follow(target, refresh) }`).

Nothing a player sees changes, and nothing in bomberman's own code needs to: `LobbyScreen.tsx` passes no
`feed`, and `game/connection.ts:603`'s `roomFeed().follow({ room: roomId }, …)` still works, since `roomFeed`
and `createRoomFeed` stay for the per-room followers.

## What it breaks

One test file, read on bomberman `a837490` (game-ui 0.1.315):
`apps/ui/src/screens/LobbyScreen.test.tsx:34` mocks the module as

```ts
vi.mock('@wolffm/game-ui/rooms/feed.ts', () => ({ roomFeed: () => feed.one }));
```

so `RoomFront`'s default `feed = roomPings()` (and its `FALLBACK_MS`) are not on the mock, and vitest throws
`No "roomPings" export is defined on the mock` on the first render. All 10 cases in that file render
`<LobbyScreen />`, so all 10 go red, and the file's `follow`-shaped `feed.one` (`:21-33`) is never called
again.

## What we ask

Either of:

- **Mock `roomPings` beside `roomFeed`**, keeping the module's real exports, and make the fake a
  `PingSource`. `useRoomList` reads once by itself when it starts, so the fake no longer calls a refresh:

  ```ts
  const feed = vi.hoisted(() => {
    const heard = new Set<() => void>();
    const targets: unknown[] = [];
    const one = {
      subscribe(target: unknown, onPing: (why: 'changed' | 'heard') => void) {
        targets.push(target);
        const ping = (): void => onPing('changed');
        heard.add(ping);
        return () => heard.delete(ping);
      },
    };
    return { one, targets, ping: () => heard.forEach((p) => p()) };
  });
  vi.mock('@wolffm/game-ui/rooms/feed.ts', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    roomPings: () => feed.one,
  }));
  ```

- **Or pass `RoomFront` a `PingSource` through `feed`** (a `feed?: PingSource` prop on `LobbyScreen` that
  tests set and production leaves unset, as cardtable's own `LobbyScreen` does), and drop the module mock.

"The list follows the room feed"'s case keeps its assertions under either: `feed.targets` still holds
`'list'`, 10 s of fake timers still read nothing (the fallback is 120 s), and a ping still reads again.

## How to check

After the bump, `pnpm vitest run apps/ui/src/screens/LobbyScreen.test.tsx`: 10 passed.
