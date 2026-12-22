/**
 * The operator, 2026-12-17: *"pincher token is missing art."* No Pincher token was ever printed, so no
 * table holds a picture of one. It is drawn with a picture of our own, the `art-manifest.json` row
 * naming `t:c_2_2_pincher`, and until that row exists it has no art and the board draws its text tile.
 * Never the card that made it (operator, 2026-12-21: a maker's art on its token "is confusing").
 *
 * Scenario `w187b-pincher`, two seats in real Forge: alice taps her Summoning Station, the ability
 * resolves, and the Pincher on her battlefield draws its own art, or none, on her screen and on bob's.
 * `[w187b]` lines are the evidence: what each screen draws the Station and the Pincher as.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one this SKIPS and the
 * title says why.
 */
import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import { ownTokenArt, type ArtManifestFile } from '../games/magic/packages/carddata/src/art/index.ts';
import { ART_ROUTE } from './art.ts';
import { clickPermanent, isTapped, makeTitled, ownNamed, passOverStack } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const MAKER = 'Summoning Station';
const MANIFEST = JSON.parse(readFileSync(new URL('../games/magic/server/src/play/art-manifest.json', import.meta.url), 'utf8')) as ArtManifestFile;
/** The Pincher's own picture, or '' (no art, its text tile) while the manifest has none. */
const OWN = ownTokenArt(MANIFEST.entries).get('t:c_2_2_pincher') ?? '';

/** Every art request answered at once with a stand-in: the claim is which id each tile asks for, not the CDN. */
const ART_STAND_IN = '<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680"><rect width="488" height="680" fill="#2a3a5a"/></svg>';
const standIn = async (page: Page): Promise<void> => {
  await page.route(ART_ROUTE, (route) => route.fulfill({ contentType: 'image/svg+xml', body: ART_STAND_IN }));
};

/** The art id a tile's image asks for (`/api/art/<id>`), or '' for a tile drawn without art. */
const artIdOf = (src: string): string => /\/api\/art\/([^/?#]+)/.exec(src)?.[1] ?? '';

/** Alice's battlefield as `page` draws it (`you` on her own screen, `them` on bob's): each card's name and the art id it draws. */
async function battlefield(page: Page, owner: 'you' | 'them'): Promise<{ name: string; art: string }[]> {
  const cards = await page
    .locator(`[data-zone="battlefield"][data-owner="${owner}"] [data-board-card]`)
    .evaluateAll((els) => els.map((el) => ({ name: el.querySelector('.card__name')?.textContent?.trim() ?? '', src: el.querySelector('img.card__art')?.getAttribute('src') ?? '' })));
  return cards.map(({ name, src }) => ({ name, art: artIdOf(src) }));
}

const pinchers = async (page: Page, owner: 'you' | 'them') => (await battlefield(page, owner)).filter((c) => /pincher/i.test(c.name));

forgeTest(titled('a Pincher, a token nobody printed, is drawn with its own art or none, never the Summoning Station that made it, on both screens'), async ({ browser, stack }) => {
  test.setTimeout(3 * 60_000);

  const { alice, bob } = await startScenarioMatch(browser, stack, 'w187b-pincher', { beforeAlice: standIn, beforeBob: standIn });
  let station: number | undefined;
  await expect.poll(async () => (station = (await ownNamed(alice.page, MAKER))[0]), { timeout: 30_000, message: `${MAKER} is on alice's battlefield` }).not.toBeUndefined();

  // {T}: create a Pincher. Pressed until the Station is tapped (the first act after a scenario's start can be dropped), then both seats pass over the stack.
  await expect
    .poll(
      async () => {
        if ((await pinchers(alice.page, 'you')).length > 0) return true;
        if (!(await isTapped(alice.page, station!))) await clickPermanent(alice.page, station!, 5_000);
        for (const page of [alice.page, bob.page]) await passOverStack(page);
        return false;
      },
      { timeout: 90_000, message: 'the Station made its Pincher' },
    )
    .toBe(true);
  await expect.poll(async () => (await pinchers(bob.page, 'them')).length, { timeout: 30_000, message: 'bob sees the Pincher' }).toBe(1);

  for (const [who, page, owner] of [['alice', alice.page, 'you'], ['bob', bob.page, 'them']] as const) {
    const maker = (await battlefield(page, owner)).find((c) => c.name === MAKER);
    expect(maker?.art, `${who}'s screen draws the ${MAKER} with its art`).toMatch(/^[0-9a-f-]{36}$/);
    // The art is stamped with the face, but the tile's image is drawn a frame after it: polled.
    await expect.poll(async () => (await pinchers(page, owner))[0]?.art, { timeout: 10_000, message: `the Pincher on ${who}'s screen draws ${OWN === '' ? 'no art' : 'its own art'}` }).toBe(OWN);
    const [pincher] = await pinchers(page, owner);
    console.log(`[w187b] ${JSON.stringify({ screen: who, maker, pincher })}`);
    expect(pincher!.art, `${who}'s screen never draws the Pincher as the card that made it`).not.toBe(maker!.art);
  }
});
