/*
 * A format era's id, read as its year alone, where the family is already said (a year slider beside
 * its format's tabs). The family-and-year label is `@hadoku/shared`'s `eraLabel`, the operator's
 * ruling 5 (2026-10-27): "legacy-2011-07-15" -> "Legacy 2011", "2018-07-13" -> "Standard 2018".
 *
 * The id shapes are `@hadoku/shared`'s `eraOf`: a Standard id IS its bare `YYYY-MM-DD` date, and any
 * other family's is `<family>-<date>`. Anything this does not recognise (Free pick, an empty string,
 * a label already) is returned unchanged rather than mangled.
 */

import { eraOf } from '@hadoku/shared';

/** A format era's id, read as its year alone ("modern-2011-07-15" -> "2011"); anything else unchanged. */
export function formatEraYear(id: string): string {
  const era = eraOf(id);
  return era === null ? id : String(era.year);
}
