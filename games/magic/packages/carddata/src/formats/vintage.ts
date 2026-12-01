/*
 * "Was this card Vintage-legal on a date?"
 *
 * Vintage (Type 1 until September 2004) does not rotate — it is every paper
 * set ever, a ban list, and the one thing no other family here has every
 * year: a restricted list, cards a deck may play one copy of. All three change
 * dated file by dated file, so the same transcribe-don't-derive approach
 * applies as Legacy's: `vintage-history.generated.ts` is transcribed from
 * Forge's `Archived/Vintage/*.txt` by `gen-format-history.ts`, and this module
 * is thin wiring over `generic-format.ts`'s engine. The restricted list rides
 * on every row, and the deck gate reads it from the era's pool fixture.
 *
 * mtgtop8 has Vintage events from 2002, so that is its first power summer; the
 * transcribed table reaches back to 1993 for completeness and for
 * `formatAt`'s binary search.
 */

import { VINTAGE_HISTORY, VINTAGE_SANCTIONED_MATCHES_NEWEST } from './vintage-history.generated.ts';
import type { VintageSnapshot } from './vintage-history.generated.ts';
import {
  formatAt,
  poolAt,
  type FormatAnswer,
  type FormatAtOptions,
  type FormatUnsupported,
  type GenericFormatPool,
  type GenericPoolAtOptions,
} from './generic-format.ts';
import type { PrintingIndex } from './standard.ts';

export { VINTAGE_HISTORY, VINTAGE_SANCTIONED_MATCHES_NEWEST };
export type { VintageSnapshot };

export function vintageFormatAt(
  date: string,
  options: FormatAtOptions = {},
): FormatAnswer | FormatUnsupported {
  return formatAt(VINTAGE_HISTORY, date, options);
}

export function vintagePoolAt(
  date: string,
  index: PrintingIndex,
  options: GenericPoolAtOptions = {},
): GenericFormatPool | FormatUnsupported {
  return poolAt(VINTAGE_HISTORY, date, index, options);
}
