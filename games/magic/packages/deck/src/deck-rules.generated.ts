/*
 * GENERATED FILE — do not edit by hand. Regenerate with:
 *   node games/magic/packages/deck/src/cli/gen-deck-rules.ts [--res=<forge-gui/res at the pin>]
 *
 * Source: Forge's card scripts (copies: a basic land, "any number of cards named", DeckLimit; as a
 * commander: DeckRule lines and "choose a color before the game begins"). 44 cards.
 * `deck-rules.ts` is the one place that reads it.
 *
 * Forge is GPL-3.0-or-later and so is this repo.
 */

import type { CardDeckRules } from './deck-rules.ts';

/** Each card that changes how a deck is built, by its main face's name, to what it changes. */
export const FORGE_DECK_RULES: ReadonlyMap<string, CardDeckRules> = new Map<string, CardDeckRules>([
  ["Arvad of the Weatherlight", {"commander":[{"kind":"identity","exempt":[{"types":["Legendary"],"subtypes":[],"stats":[],"permanent":true}]}]}],
  ["Cid, Timeless Artificer", {"copies":null}],
  ["Clara Oswald", {"commander":[{"kind":"identity","extraColors":{"count":1}}]}],
  ["Daxiver, Izzet Electromancer", {"commander":[{"kind":"identity","exempt":[{"types":["Instant"],"subtypes":[],"stats":[],"permanent":false},{"types":["Sorcery"],"subtypes":[],"stats":[],"permanent":false}]}]}],
  ["Dragon's Approach", {"copies":null}],
  ["Faceless One", {"commander":[{"kind":"identity","extraColors":{"count":1}}]}],
  ["Forest", {"copies":null}],
  ["Gleemox", {"copies":0}],
  ["Grizzlegom, Hurloon Hero", {"commander":[{"kind":"identity","exempt":[{"types":["Land"],"subtypes":[],"stats":[],"permanent":false}]}]}],
  ["Hadran, Naya Sunseeder", {"commander":[{"kind":"identity","exempt":[{"types":["Creature"],"subtypes":[],"stats":[{"field":"power","op":"GE","value":4}],"permanent":false}]}]}],
  ["Hare Apparent", {"copies":null}],
  ["Island", {"copies":null}],
  ["Maular, the Next Evolution", {"commander":[{"kind":"identity","exempt":[{"types":["Creature"],"subtypes":[],"stats":[{"field":"manaValue","op":"GE","value":7}],"permanent":false},{"types":["Basic","Land"],"subtypes":[],"stats":[],"permanent":false}]}]}],
  ["Mountain", {"copies":null}],
  ["Nazgûl", {"copies":9}],
  ["Once More with Feeling", {"copies":1}],
  ["Persistent Petitioners", {"copies":null}],
  ["Plains", {"copies":null}],
  ["Rat Colony", {"copies":null}],
  ["Relentless Rats", {"copies":null}],
  ["Seluma, Light of Aysen", {"commander":[{"kind":"identity","exempt":[{"types":[],"subtypes":[{"name":"Angel","creature":true}],"stats":[],"permanent":false},{"types":["Basic","Land"],"subtypes":[],"stats":[],"permanent":false}]}]}],
  ["Seven Dwarves", {"copies":7}],
  ["Shadowborn Apostle", {"copies":null}],
  ["Slime Against Humanity", {"copies":null}],
  ["Snow-Covered Forest", {"copies":null}],
  ["Snow-Covered Island", {"copies":null}],
  ["Snow-Covered Mountain", {"copies":null}],
  ["Snow-Covered Plains", {"copies":null}],
  ["Snow-Covered Swamp", {"copies":null}],
  ["Snow-Covered Wastes", {"copies":null}],
  ["Sphinx's Approach", {"copies":null}],
  ["Swamp", {"copies":null}],
  ["Tempest Hawk", {"copies":null}],
  ["Templar Knight", {"copies":null}],
  ["The Covert Blue Mage", {"commander":[{"kind":"size","adjustMax":"unlimited"}]}],
  ["The Everforger", {"commander":[{"kind":"identity","exempt":[{"types":["Artifact","Creature"],"subtypes":[],"stats":[],"permanent":false},{"types":[],"subtypes":[{"name":"Equipment","creature":false}],"stats":[],"permanent":false},{"types":["Basic","Land"],"subtypes":[],"stats":[],"permanent":false}]}]}],
  ["The Prismatic Piper", {"commander":[{"kind":"identity","extraColors":{"count":1}}]}],
  ["The Unluckiest Planeswalker", {"commander":[{"kind":"identity","exempt":[{"types":[],"subtypes":[{"name":"Aura","creature":false}],"stats":[],"permanent":false},{"types":["Basic","Land"],"subtypes":[],"stats":[],"permanent":false}]}]}],
  ["Tolabow, Loch Rascal", {"commander":[{"kind":"identity","exempt":[{"types":["Basic","Land"],"subtypes":[],"stats":[],"permanent":false}],"extraColors":{"count":1,"for":[{"types":["Instant"],"subtypes":[],"stats":[],"permanent":false},{"types":["Sorcery"],"subtypes":[],"stats":[],"permanent":false}]}}]}],
  ["Valko Indorian", {"commander":[{"kind":"identity","exempt":[{"types":[],"subtypes":[{"name":"Phyrexian","creature":true}],"stats":[],"permanent":false},{"types":["Basic","Land"],"subtypes":[],"stats":[],"permanent":false}]}]}],
  ["Valko Indorian, Researcher", {"commander":[{"kind":"identity","exempt":[{"types":["Artifact"],"subtypes":[],"stats":[],"permanent":false},{"types":["Enchantment"],"subtypes":[],"stats":[],"permanent":false}]}]}],
  ["Vazal, the Compleat", {"copies":1}],
  ["Wastes", {"copies":null}],
  ["Whtz, the Bibliophile", {"commander":[{"kind":"size","adjustMax":"unlimited"}]}],
]);
