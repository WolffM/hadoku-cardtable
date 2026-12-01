/*
 * A format era's id, read as a short label — the operator's rulings (2026-10-27), ruling 5:
 *
 *   "legacy-2011-07-15"  -> "Legacy 2011"
 *   "modern-2011-07-15"  -> "Modern 2011"
 *   "vintage-2011-07-15" -> "Vintage 2011"
 *   "2018-07-13"         -> "Standard 2018"   (a bare date is always a Standard era)
 *
 * and, where the family is already said (a year slider beside its format's tabs), the year alone.
 *
 * The id shapes are `@hadoku/shared`'s `eraOf`: a Standard id IS its bare `YYYY-MM-DD` date, and any
 * other family's is `<family>-<date>`. Free pick (`FREE_PICK`, `'free'`) is never passed here — callers
 * keep saying "Free pick" themselves — and anything else this does not recognise (an empty string, a
 * label already) is returned unchanged rather than mangled.
 */

import { FORMAT_FAMILY_LABELS, eraOf } from '@hadoku/shared';

/** A format era's id, as a one- or two-word label: the family's name plus its year. */
export function formatEraLabel(id: string): string {
  const era = eraOf(id);
  return era === null ? id : `${FORMAT_FAMILY_LABELS[era.family]} ${String(era.year)}`;
}

/** A format era's id, read as its year alone ("modern-2011-07-15" -> "2011"); anything else unchanged. */
export function formatEraYear(id: string): string {
  const era = eraOf(id);
  return era === null ? id : String(era.year);
}
