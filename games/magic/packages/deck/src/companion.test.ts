/*
 * A deck's companion, over real cards as the catalog has them (`companion.fixture.json`, copied from
 * it, since a test never reads the host's catalog).
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ART_INDEX,
  parseDck,
  type DeckEntry,
} from "@hadoku/carddata/dck";

import type { CommandCard } from "./command.ts";
import { companionIssues, isCompanion } from "./companion.ts";
import { deckFromDeckFile, toDeckFile, type Deck } from "./deck.ts";
import { writeDck } from "./dck-write.ts";
import cardsData from "./companion.fixture.json" with { type: "json" };

const CARDS = cardsData as Record<string, CommandCard>;
const facts = (name: string): CommandCard | undefined =>
  CARDS[name.toLowerCase()];
const entry = (name: string, count = 1): DeckEntry => ({
  count,
  card: {
    name,
    set: null,
    artIndex: DEFAULT_ART_INDEX,
    collectorNumber: null,
    foil: false,
    backFace: false,
    flags: null,
  },
});
const deckOf = (
  companion: string,
  main: string[],
  more: Partial<Deck> = {},
): Deck => ({
  name: "T",
  main: main.map((n) => entry(n)),
  sideboard: [entry(companion)],
  basics: [entry("Forest", 20)],
  companion,
  ...more,
});
const faults = (deck: Deck, min = 40): string[] =>
  companionIssues(deck, facts, min).map(
    (i) => `${i.kind}${i.cardName === null ? "" : ` ${i.cardName}`}`,
  );

describe("which cards are companions", () => {
  it("is the keyword, not a type", () => {
    expect(isCompanion(facts("Lurrus of the Dream-Den")!)).toBe(true);
    expect(isCompanion(facts("Thalia, Guardian of Thraben")!)).toBe(false);
  });
});

describe("a companion’s condition", () => {
  it("no companion is nothing to check", () => {
    expect(
      companionIssues(
        { name: "T", main: [], sideboard: [], basics: [] },
        facts,
        40,
      ),
    ).toEqual([]);
  });

  it("Lurrus: each permanent card has mana value 2 or less; instants, sorceries and basics pass", () => {
    expect(
      faults(
        deckOf("Lurrus of the Dream-Den", [
          "Llanowar Elves",
          "Lightning Bolt",
          "Wrath of God",
          "Counterspell",
          "Wasteland",
        ]),
      ),
    ).toEqual([]);
    expect(
      faults(
        deckOf("Lurrus of the Dream-Den", [
          "Llanowar Elves",
          "Smokestack",
          "Mirror Entity",
        ]),
      ),
    ).toEqual([
      "breaks-companion Smokestack",
      "breaks-companion Mirror Entity",
    ]);
  });

  it("a commander is in the starting deck (CR 903.5), so a mana value 3 commander breaks Lurrus", () => {
    expect(
      faults(
        deckOf("Lurrus of the Dream-Den", ["Llanowar Elves"], {
          command: [entry("Smokestack")],
        }),
      ),
    ).toEqual(["breaks-companion Smokestack"]);
  });

  it("the companion must be one of the sideboard’s cards, a companion, and one the table knows", () => {
    expect(
      faults(deckOf("Lurrus of the Dream-Den", [], { sideboard: [] })),
    ).toEqual(["illegal-companion Lurrus of the Dream-Den"]);
    expect(faults(deckOf("Thalia, Guardian of Thraben", []))).toEqual([
      "illegal-companion Thalia, Guardian of Thraben",
    ]);
    expect(faults(deckOf("Nobody Knows", []))).toEqual([
      "illegal-companion Nobody Knows",
    ]);
  });

  it("Gyruda: even mana values only; a land is 0", () => {
    expect(
      faults(
        deckOf("Gyruda, Doom of Depths", [
          "Counterspell",
          "Wasteland",
          "Mulldrifter",
          "Ornithopter",
        ]),
      ),
    ).toEqual(["breaks-companion Mulldrifter"]);
  });

  it("Obosh: odd mana values and lands", () => {
    expect(
      faults(
        deckOf("Obosh, the Preypiercer", [
          "Lightning Bolt",
          "Mulldrifter",
          "Wasteland",
          "Counterspell",
        ]),
      ),
    ).toEqual(["breaks-companion Counterspell"]);
  });

  it("Keruga: mana value 3 or greater and lands", () => {
    expect(
      faults(
        deckOf("Keruga, the Macrosage", [
          "Mulldrifter",
          "Smokestack",
          "Wasteland",
          "Lightning Bolt",
        ]),
      ),
    ).toEqual(["breaks-companion Lightning Bolt"]);
  });

  it("Kaheera: every creature a Cat, Elemental, Nightmare, Dinosaur or Beast; noncreatures pass", () => {
    expect(
      faults(
        deckOf("Kaheera, the Orphanguard", [
          "Savannah Lions",
          "Mulldrifter",
          "Lightning Bolt",
          "Smokestack",
          "Grizzly Bears",
        ]),
      ),
    ).toEqual(["breaks-companion Grizzly Bears"]);
  });

  it("Zirda: every permanent has an activated ability; a basic land type’s mana ability and Equip count", () => {
    expect(
      faults(
        deckOf("Zirda, the Dawnwaker", [
          "Mirror Entity",
          "Bonesplitter",
          "Wasteland",
          "Tundra",
          "Llanowar Elves",
          "Lightning Bolt",
          "Ornithopter",
        ]),
      ),
    ).toEqual(["breaks-companion Ornithopter"]);
  });

  it("Jegantha: no repeated symbol in a cost, a split card’s halves read together", () => {
    expect(
      faults(
        deckOf("Jegantha, the Wellspring", [
          "Lightning Bolt",
          "Counterspell",
          "Fire // Ice",
          "Mulldrifter",
        ]),
      ),
    ).toEqual([
      "breaks-companion Counterspell",
      "breaks-companion Fire // Ice",
    ]);
  });

  it("Lutri: every nonland card a different name; lands repeat freely", () => {
    expect(
      faults(
        deckOf("Lutri, the Spellchaser", [
          "Lightning Bolt",
          "Counterspell",
          "Wasteland",
          "Wasteland",
        ]),
      ),
    ).toEqual([]);
    expect(
      faults(
        deckOf("Lutri, the Spellchaser", ["Lightning Bolt", "Lightning Bolt"]),
      ),
    ).toEqual(["breaks-companion Lightning Bolt"]);
  });

  it("Yorion: twenty cards over the format’s floor, counted as the deck size counts", () => {
    const at = (forests: number): Deck =>
      deckOf("Yorion, Sky Nomad", ["Lightning Bolt"], {
        basics: [entry("Forest", forests)],
      });
    expect(faults(at(58), 60)).toEqual(["breaks-companion"]);
    expect(faults(at(79), 60)).toEqual([]);
  });

  it("Umori: every nonland card shares a card type", () => {
    expect(
      faults(
        deckOf("Umori, the Collector", [
          "Lightning Bolt",
          "Counterspell",
          "Fire // Ice",
          "Wasteland",
        ]),
      ),
    ).toEqual([]);
    expect(
      faults(
        deckOf("Umori, the Collector", ["Lightning Bolt", "Grizzly Bears"]),
      ),
    ).toEqual(["breaks-companion"]);
  });
});

describe("a companion in a .dck", () => {
  it("is a sideboard card and a metadata key, and reads back as the deck’s companion", () => {
    const deck = deckOf("Lurrus of the Dream-Den", ["Lightning Bolt"]);
    const text = writeDck(toDeckFile(deck));
    expect(text).toMatch(/^companion=Lurrus of the Dream-Den$/m);
    expect(text).toMatch(/\[Sideboard\]\n1 Lurrus of the Dream-Den/);
    const back = deckFromDeckFile(parseDck(text));
    expect(back.companion).toBe("Lurrus of the Dream-Den");
    expect(back.sideboard.map((e) => e.card.name)).toEqual([
      "Lurrus of the Dream-Den",
    ]);
  });
});
