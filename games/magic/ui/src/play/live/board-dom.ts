/*
 * Where the board's own elements are, by the attributes `Board.tsx` draws: the one place a layer
 * over the board spells a selector for one.
 */

/** The overlay the layers draw into: it covers the board exactly and takes no pointer. */
export function overlayOf(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>('[data-board-overlay]');
}

/**
 * A card's box on the board: its `data-board-card` `<li>`. Never `data-card-id`
 * alone — the board's `<li>` carries both, and every other element with a bare
 * `data-card-id` is a picture of the card somewhere else: a decision sheet's
 * face of the spell it asks for (`promptThumb`), a selection's tile, a reveal.
 * An arrow drawn from one of those leaves from the sheet, not the card.
 */
export function cardBox(root: ParentNode, id: number): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-board-card="${id}"]`);
}

/** A player's face. Lane A's `data-player-face`, with the seat section as the fallback. */
export function faceBox(root: ParentNode, id: number): HTMLElement | null {
  return (
    root.querySelector<HTMLElement>(`[data-player-face][data-player-id="${id}"]`) ??
    root.querySelector<HTMLElement>(`[data-testid="player"][data-player-id="${id}"]`)
  );
}

/** A zone of a player's that the board draws off the battlefield: a pile, a hand, or the library's count. */
export type SeatZone = 'library' | 'hand' | 'graveyard' | 'exile' | 'command';

/**
 * Where a player's `zone` is drawn: the one place every layer finds it, to fly a card into or out of it.
 * In the player's seat; on a phone, where the seat draws no piles, the zone's button on the seat chip
 * its face sits in (the seat or chip around the face, either way); else the same zone by side (a board drawing no seats); else the player's face. A
 * library is its count mark (`library-count` in a seat, the chip's `library` count), never the strip of
 * known top cards under the avatar: that is a few cards of it, and absent most of the game.
 */
export function zoneBoxOf(root: ParentNode, playerId: number, zone: SeatZone): HTMLElement | null {
  const sel = zone === 'library' ? '[data-testid="library-count"], [data-count="library"]' : `[data-zone="${zone}"], [data-count="${zone}"]`;
  const face = faceBox(root, playerId);
  const side = face?.hasAttribute('data-viewer') === true ? 'you' : 'them';
  return (
    root.querySelector<HTMLElement>(`[data-testid="player"][data-player-id="${playerId}"]`)?.querySelector<HTMLElement>(sel) ??
    face?.closest('.seat, .seat-chip')?.querySelector<HTMLElement>(sel) ??
    (zone === 'library' ? null : zoneOf(root, side, zone)) ??
    face
  );
}

/** A card drawn in a player's `zone` (a pile card, a hand card), else anywhere off a battlefield. */
export function zoneCard(root: ParentNode, playerId: number, zone: SeatZone, cardId: number): HTMLElement | null {
  const sel = `[data-zone="${zone}"] [data-board-card="${cardId}"]`;
  return zoneBoxOf(root, playerId, zone)?.querySelector<HTMLElement>(`[data-board-card="${cardId}"]`) ?? root.querySelector<HTMLElement>(sel);
}

/** One side's zone: `you` is the seat drawn at the bottom, `them` the one across. */
export function zoneOf(root: ParentNode, owner: 'you' | 'them', zone: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-zone="${zone}"][data-owner="${owner}"]`);
}

/** A card on a battlefield: either side's, or `owner`'s alone. */
export function battlefieldCard(root: ParentNode, id: number, owner?: 'you' | 'them'): HTMLElement | null {
  const zone = owner === undefined ? '[data-zone="battlefield"]' : `[data-zone="battlefield"][data-owner="${owner}"]`;
  return root.querySelector<HTMLElement>(`${zone} [data-board-card="${id}"]`);
}
