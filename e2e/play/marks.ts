/**
 * Evidence for a green run: `forge.yml` uploads the evidence artifact only on a failure, so a line the list
 * reporter prints on stdout is what survives one.
 */
import type { Locator } from '@playwright/test';

/** The computed marks on one card's `<li>`, as ONE structured line under `prefix`: real computed styles, never the stylesheet text. */
export async function logMarks(card: Locator, label: string, prefix: string): Promise<void> {
  const data = await card.evaluate((li: Element) => {
    const face = li.querySelector('.board-card__face');
    const art = li.querySelector('.card');
    const badge = li.querySelector('.board-card__picked');
    const faceCs = face === null ? null : getComputedStyle(face);
    const artCs = art === null ? null : getComputedStyle(art);
    const badgeCs = badge === null ? null : getComputedStyle(badge);
    return {
      outlineStyle: faceCs?.outlineStyle ?? null,
      outlineWidth: faceCs?.outlineWidth ?? null,
      outlineColor: faceCs?.outlineColor ?? null,
      outlineOffset: faceCs?.outlineOffset ?? null,
      boxShadow: faceCs?.boxShadow ?? null,
      transform: artCs?.transform ?? null,
      badgePresent: badge !== null,
      badgeBackground: badgeCs?.backgroundColor ?? null,
    };
  });
  console.log(`${prefix} ${JSON.stringify({ case: label, ...data })}`);
}
