/*
 * A reversible card is a printing of another card, not a card of its own.
 *
 * Scryfall's `reversible_card` layout is one card printed on both sides of the
 * cardboard with different art: `Sol Ring // Sol Ring` (SLD 1512) is Sol Ring.
 * Its record has no gameplay fields at the top level; `card_faces` carries
 * them, and each face says in its own `layout` what the card is.
 *
 * Read from the host's bulk cache (2026-12-20, 87 English records), the faces
 * come in three shapes:
 *
 *   - 83 `normal` + `normal`, both the same name: the two sides.
 *   - 3 `adventure` + `adventure` (Tarkir: Dragonstorm's Regents): the two
 *     parts of ONE side, under the name `Marang River Regent // Coil and Catch
 *     // Marang River Regent`. The card is `Marang River Regent // Coil and
 *     Catch`.
 *   - 1 `token` + `token` (Mechtitan): a token, which is no deck card.
 *
 * So the card's name is its faces' names with a repeat dropped, and its layout
 * is its front face's. Indexed under the doubled name it was a second card
 * beside the real one, which Forge has no script for and refuses.
 */

import type { GameplayCard } from './scryfall/project.ts';

/** What a face holds for the card when the card is single-faced. Never `name`, `layout` or `artist`. */
const FRONT_FIELDS = ['oracle_id', 'mana_cost', 'cmc', 'type_line', 'oracle_text', 'power', 'toughness', 'loyalty', 'defense', 'colors', 'color_indicator'];

/**
 * `card` as the card it is a printing of: itself, unless it is a reversible
 * card, which comes back under that card's name and layout, with the front
 * face's gameplay fields at the top level where every other layout has them.
 * A card whose sides are one face keeps no `card_faces`.
 */
export function printedCard(card: GameplayCard): GameplayCard {
  if (card['layout'] !== 'reversible_card' || !Array.isArray(card['card_faces'])) return card;
  const faces = (card['card_faces'] as unknown[]).filter((f): f is Record<string, unknown> => typeof f === 'object' && f !== null);
  const front = faces[0];
  if (front === undefined || typeof front['name'] !== 'string') return card;

  const parts = faces.filter((face, i) => faces.findIndex((f) => f['name'] === face['name']) === i);
  const out: Record<string, unknown> = { ...card };
  out['name'] = parts.map((f) => f['name']).join(' // ');
  out['layout'] = typeof front['layout'] === 'string' ? front['layout'] : 'normal';
  for (const field of FRONT_FIELDS) {
    if (!(field in out) && field in front) out[field] = front[field];
  }
  if (parts.length > 1) out['card_faces'] = parts;
  else delete out['card_faces'];
  return out as GameplayCard;
}
