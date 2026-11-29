/*
 * My own deck, from the room (the operator's playtest, 2026-11-28: no way to see your own deck in
 * the lobby, between the draft and the matches or in a tournament room). Beside Close and Room
 * settings, one of their family; pressed, it asks the room for the deck its next table seats me with
 * (`GET …/my-deck`: a pod's saved build, a locked tournament's list) and opens it as the board's own
 * deck peek (`OwnDeckPeek`) beside the button. A press again, anywhere outside it, or Escape closes it.
 */
import { useCallback, useState } from 'react';

import '@hadoku/game-ui/components/Button.css';
import { fetchRoomDeck, OwnDeckPeek, type OwnDeck } from '../play/live/own-deck.tsx';
import './CloseRoom.css';

export function RoomDeck({ roomId, fetchDeck = fetchRoomDeck }: { roomId: string; fetchDeck?: (roomId: string) => Promise<OwnDeck | null> }) {
  const [open, setOpen] = useState<{ deck: OwnDeck; from: Element } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  return (
    <>
      <button
        type="button"
        className="room-close ct-action"
        data-testid="room-my-deck"
        aria-expanded={open !== null}
        onClick={(event) => {
          if (open !== null) return close();
          const from = event.currentTarget;
          void fetchDeck(roomId).then(
            (deck) => setOpen(deck === null ? null : { deck, from }),
            (error: unknown) => console.warn('[room] could not read my deck', error),
          );
        }}
      >
        <span className="ct-action__label">Deck</span>
      </button>
      {open !== null && <OwnDeckPeek deck={open.deck} from={open.from} onClose={close} />}
    </>
  );
}
