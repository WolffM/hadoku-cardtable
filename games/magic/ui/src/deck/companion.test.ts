// @vitest-environment jsdom
/*
 * A drafted deck's companion: a companion in the pool opens the command zone, dragged there it is the
 * deck's companion, kept in its sideboard, and every card that breaks its condition is marked and
 * named until it moves; under a room that gives every deck its commander, the commander counts too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { parseDck } from "@hadoku/carddata/dck";
import { cardRequestOf, deckFromDeckFile, moveToMain } from "@hadoku/deck";

import { dckTextOf, deckFromPool } from "../draft/deckFromPool.ts";

import type { DraftCard } from "../draft/types.ts";
import { serveNamedArt } from "../play/art.testing.ts";
import { DeckEditor } from "./DeckEditor.tsx";
import type { CardLookup } from "./builtDecks.ts";
import { dragCard } from "./dragMove.testing.ts";

beforeEach(serveNamedArt);
afterEach(cleanup);

const card = (
  name: string,
  typeLine: string,
  manaCost: string[],
  manaValue: number,
  oracleText = "",
): DraftCard => ({
  cardId: name,
  name,
  manaCost,
  manaValue,
  colors: [],
  typeLine,
  oracleText,
  setCode: "TST",
  collectorNumber: "1",
  rarity: "rare",
});
const LURRUS = card(
  "Lurrus of the Dream-Den",
  "Legendary Creature — Cat Nightmare",
  ["1", "W/B", "W/B"],
  3,
  "Companion — Each permanent card in your starting deck has mana value 2 or less. (If this card is your chosen companion, you may put it into your hand from outside the game for {3} as a sorcery.)\nLifelink",
);
const BEARS = card("Grizzly Bears", "Creature — Bear", ["1", "G"], 2);
const OGRE = card("Hill Giant", "Creature — Giant", ["3", "R"], 4);
const SMOKESTACK = card(
  "Smokestack",
  "Artifact",
  ["4"],
  4,
  "At the beginning of your upkeep, you may put a soot counter on Smokestack.",
);

const zone = (): HTMLElement => screen.getByTestId("command-pile");
const named = (root: HTMLElement): string[] =>
  within(root)
    .queryAllByTestId("card")
    .map((c) => c.closest<HTMLElement>("[data-name]")!.dataset["name"]!);
const tileOf = (root: HTMLElement, name: string): HTMLElement =>
  within(root)
    .getAllByTestId("card")
    .find(
      (c) => c.closest<HTMLElement>("[data-name]")!.dataset["name"] === name,
    )!;
const faulted = (): string[] =>
  [...document.querySelectorAll<HTMLElement>("[data-fault]")].map(
    (e) => e.dataset["name"]!,
  );

function editor(
  main: readonly DraftCard[],
  rules?: Record<string, unknown>,
  lookup?: CardLookup,
) {
  const onSave = vi.fn(async (_text: string) => ({ ok: true as const }));
  const pool = [...main, LURRUS];
  let deck = deckFromPool("d-companion", pool);
  for (const c of main) deck = moveToMain(deck, cardRequestOf(c));
  const savedDeck = dckTextOf(deck);
  render(
    createElement(DeckEditor, {
      mode: "limited",
      draftId: "d-companion",
      pool,
      savedDeck,
      rules: { minMain: 1, ...rules },
      seatOf: () => null,
      onPlay: () => undefined,
      onSave,
      saveDelayMs: 0,
      ...(lookup === undefined ? {} : { lookup }),
    }),
  );
  return { onSave };
}

describe("a drafted deck's companion", () => {
  it("a companion in the pool opens the command zone; dragged there it is the companion, and a deck that meets it is legal", async () => {
    const { onSave } = editor([BEARS]);
    expect(named(zone())).toEqual([]);
    dragCard(tileOf(screen.getByTestId("side-grid"), LURRUS.name), zone());
    expect(named(zone())).toEqual([LURRUS.name]);
    expect(
      within(screen.getByTestId("side-grid")).queryAllByTestId("card"),
    ).toHaveLength(0);
    expect(screen.queryByTestId("deck-rules")).toBeNull();
    expect(screen.getByTestId("play-deck").dataset["verdict"]).toBe("legal");
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const saved = deckFromDeckFile(parseDck(onSave.mock.calls.at(-1)![0]));
    expect(saved.companion).toBe(LURRUS.name);
    expect(saved.sideboard.map((e) => e.card.name)).toEqual([LURRUS.name]);
  });

  it("marks and names each card that breaks its condition, and Play waits until it leaves the deck", () => {
    editor([BEARS, OGRE]);
    dragCard(tileOf(screen.getByTestId("side-grid"), LURRUS.name), zone());
    expect(faulted()).toEqual([OGRE.name]);
    expect(screen.getByTestId("deck-rules").textContent).toContain(
      `${OGRE.name} breaks ${LURRUS.name}'s condition`,
    );
    expect(screen.getByTestId("play-deck").dataset["verdict"]).toBe("illegal");
    expect(
      (screen.getByTestId("play-deck") as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(tileOf(screen.getByTestId("main-grid"), OGRE.name));
    expect(faulted()).toEqual([]);
    expect(screen.getByTestId("play-deck").dataset["verdict"]).toBe("legal");
  });

  it("pressed in the command zone, it goes back to the pool and the deck has none", () => {
    editor([BEARS, OGRE]);
    dragCard(tileOf(screen.getByTestId("side-grid"), LURRUS.name), zone());
    fireEvent.click(tileOf(zone(), LURRUS.name));
    expect(named(zone())).toEqual([]);
    expect(named(screen.getByTestId("side-grid"))).toEqual([LURRUS.name]);
    expect(faulted()).toEqual([]);
  });

  it("sits beside a commander the room gives every deck, and that commander is in its starting deck: Smokestack breaks Lurrus", async () => {
    const lookup = vi.fn<CardLookup>(async (names) =>
      names.map((n) => (n === SMOKESTACK.name ? SMOKESTACK : null)),
    );
    editor(
      [BEARS],
      { command: "commander", commander: SMOKESTACK.name, minMain: 2 },
      lookup,
    );
    dragCard(tileOf(screen.getByTestId("side-grid"), LURRUS.name), zone());
    expect(named(zone())).toEqual([SMOKESTACK.name, LURRUS.name]);
    await waitFor(() => expect(faulted()).toEqual([SMOKESTACK.name]));
    expect(screen.getByTestId("deck-rules").textContent).toContain(
      `${SMOKESTACK.name} breaks ${LURRUS.name}'s condition`,
    );
  });
});
