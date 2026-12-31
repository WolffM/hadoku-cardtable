/**
 * A pack's names are cards.
 *
 * Forge asks every card-name question as a list of faces (`PlayerControllerHuman.chooseSingleCardFace`),
 * which the bridge sends as bare `names`: one search box, built for Cabal Therapy's tens of thousands.
 * Booster Tutor's pack and a spellbook (`MakeCardEffect`) are a handful of real cards, and the operator
 * (2026-12-30): *"it needs to display the cards not a list of names … the way 'rampant growth' might
 * display cards"*. The bridge marks those asks (`faces`, `SeatGui.java`'s `facesAreCards`). The cards
 * are in no zone, so the board knows nothing to draw them by: each is stamped here with the art
 * {@link ArtIds.card} decides for its name, the one place art is decided, and the browser draws the row.
 * A pack is offered whole, never narrowed to the format (`names.ts` narrows a name search).
 */

import type { ServerFrame } from '@hadoku/forge-wire';
import type { ArtIds } from './art-ids.js';

/** `frame` with each of its `faces` stamped with its art; `frame` itself when it carries none. */
export function withNameFaces(frame: ServerFrame, art: ArtIds): ServerFrame {
	if (frame.kind !== 'ask' || frame.method !== 'getChoices' || frame.faces === undefined) return frame;
	const faces = frame.faces.map(({ name }) => {
		const scryfallId = art.card(name)?.scryfallId;
		return scryfallId === undefined ? { name } : { name, scryfallId };
	});
	return { ...frame, faces };
}
