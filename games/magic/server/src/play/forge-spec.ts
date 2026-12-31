/**
 * The four fields `host.ts`'s `MatchSpec<G>`/`SeatSpec` carried before w120 §K even though only
 * Forge ever set or read them — `.dck` text, puzzle scenarios, and coin-toss rigging — moved here,
 * off the platform's generic base (C's w119 remainder: "a fuller split … would need edits to files
 * outside this lane's ownership", `host.ts`'s own history has the deferral). `host.ts` and
 * `play/placement/coordinator.ts` now carry only the generic shape (`seats.length`,
 * `headless`'s presence) — neither ever read any of these four, so nothing there changes
 * behaviourally; what changes is that a Magic match's real spec TYPE now says so, instead of
 * leaning on fields the base type happened to declare.
 *
 * Every Magic reader of a real match's spec (not a toy/relay one) imports {@link ForgeMatchSpec}/
 * {@link ForgeSeatSpec} from here instead of the bare `MatchSpec`/`SeatSpec`: `match.ts`
 * (`SeatSpecWithIdentity`/`MatchSpecWithIdentity` build on these), `botgames.ts`, `parked.ts`,
 * `deck-colors.ts`, `table-game.ts`, `art.ts`, `recording/{recorder,rebuild}.ts`,
 * `match/{registry,forge-session}.ts`, `socket.ts`, `http/routes.ts`.
 */

import type { MatchSpec, SeatSpec } from '@hadoku/game-server/play/match-host';

/** A seat's art pins: a card's canonical normalised name (`normaliseName` of the catalog's full name) → the Scryfall id to draw it as. */
export type ArtPins = Readonly<Record<string, string>>;

/** `host.ts`'s `SeatSpec`, with the fields only Forge ever sets or reads. */
export interface ForgeSeatSpec extends SeatSpec {
	/** `.dck` text, or null for a random Forge precon. */
	deck: string | null;
	/**
	 * The printing each of this seat's cards is drawn as, resolved from its player's art rules once,
	 * at match start (`play/art-pins.ts`), while the JVM boots. It rides the spec so the recording's
	 * header carries it and a replay draws exactly what the match drew. Absent: every card its default
	 * (an AI seat, a tournament-locked drafted deck, a player with no rules, a document not read in time).
	 * Forge never reads it.
	 */
	artPins?: ArtPins;
}

/**
 * The fields of `host.ts`'s old `MatchSpec` that were Forge-specific in principle AND in practice
 * — nothing outside this package ever set or read one. Used as `MatchSpec`'s own `G` parameter
 * (see {@link ForgeMatchSpec}), so `bridgeConfig`'s `...spec` spread onto `config.json` still
 * carries every one of these, byte-identical to before this file existed.
 */
export interface ForgeSpecFields {
	/**
	 * Wave 33 §S — a TEST-only starting position: the text of a Forge puzzle file's
	 * `[state]` section (`humanlife=`, `humanhand=`, `humanbattlefield=`,
	 * `activephase=`, … — `GameState.parseLine` in the deploy tree's forge-build
	 * cache has the full key list), with `human…` keys applying to seat 0 and
	 * `ai…` keys to seat 1. `bridgeConfig` spreads it onto `config.json` like every
	 * other field; `MatchContext.java`'s constructor reads it and
	 * `BridgeGui.hostMatch` applies it from `HostedMatch`'s own start-game hook —
	 * see that method's doc. Omitted in play: `socket.ts`'s `parseStartBody`
	 * accepts this key only behind `CARDTABLE_PLAY_PROBE=1` and refuses it
	 * otherwise, so production never sends one.
	 */
	scenario?: string;
	/**
	 * Start on {@link scenario}'s board with no coin toss and no mulligan — Forge's
	 * own Puzzle game type, which skips both (`GameAction.startGame`). Set only by
	 * `socket.ts` for a board-state room's own scenario; a test's scenario keeps the
	 * ordinary opening its drivers click through.
	 */
	skipOpening?: boolean;
	/**
	 * {@link scenario} is this match's own turn-start snapshot (`restoredSpec`): its board goes back
	 * as it was, running no replacement effect ("enters tapped", "you may pay 2 life"), where a
	 * board room's scenario plays each permanent's entry. Implies {@link skipOpening}.
	 */
	restore?: boolean;
	/**
	 * With {@link restore}: the snapshot's `rng`, the state of the match's random as its turn began. The bridge
	 * puts it back at the restored game's first upkeep, so the turn shuffles and rolls as it did the first time.
	 */
	rng?: number;
	/**
	 * Wave 71 §E — names the seat Forge asks to choose play or draw. Every game we
	 * host is a fresh Forge `Match`, so Forge always treats it as the FIRST game of
	 * that match and tosses a coin (`GameAction.determineFirstTurnPlayer`,
	 * `forge/forge-game/src/main/java/forge/game/GameAction.java:2364-2416`) rather
	 * than asking the previous loser — this field is how the room still names that
	 * player. `PlayBridge.java`'s `startMatch` rigs the coin toss so the named seat
	 * is the one Forge asks (`SeatGui`'s `updateButtons` with `label1:'Play',
	 * label2:'Draw'`), which makes the published `coinToss.winner` (`match.ts:1055`)
	 * that seat too — the client's existing flip/notice needs no change. Omitted:
	 * byte-identical to today, an unrigged coin toss. Never set alongside a change
	 * to `forge/` — a fork change is a jar switch, and that switch is the operator's.
	 */
	chooser?: 0 | 1;
	/**
	 * Both seats' starting life, a room ruleset's `game.startingLife`. `PlayBridge.java` sets it on
	 * every `RegisteredPlayer` before Forge builds the game (`Game` reads `getStartingLife`). A
	 * {@link restore} keeps its snapshot's own life and ignores it. Omitted: Forge's 20.
	 */
	startingLife?: number;
	/**
	 * The game type: Forge's Commander or Oathbreaker (`GameLobby.applyVariant`, which deals each deck's
	 * `[Commander]` section into the command zone and, for Commander, adds 20 life), a room ruleset's
	 * `deck.command`. A {@link startingLife} is set after, so Duel Commander's 20 wins. Omitted: Constructed.
	 */
	command?: 'commander' | 'oathbreaker';
	/**
	 * The table's commander, a room ruleset's `game.sharedCommander`: the one card `PlayBridge.java` puts in
	 * every deck's command zone, in place of whatever the deck had there, in a {@link command} `'commander'`
	 * match. By name and not as a `[Commander]` line in each deck's text, because Forge's deck reader moves a
	 * card that could lead no deck (an artifact, say) from that section into the main deck
	 * (`Deck.normalizeDeferredSections`, Deck.java:385-409).
	 */
	sharedCommander?: string;
	/**
	 * What Booster Tutor opens: `size` cards at random from `cards`, the cube this match's decks were
	 * drafted from (`bridge/CubePack.java`; `play/cube-pack.ts` derives it). Set only from a room start's
	 * `res.locals` (`http/table-start.ts`), never a client's body. Omitted: Forge's random booster of a
	 * random edition.
	 */
	cubePack?: CubePack;
}

/** {@link ForgeSpecFields.cubePack}: a cube's card names, and how many a pack holds. */
export interface CubePack {
	cards: string[];
	size: number;
}

/** `MatchSpec`, with Forge's own fields back and `seats` widened to {@link ForgeSeatSpec}[]. Every real Magic match's spec is this type. */
export type ForgeMatchSpec = Omit<MatchSpec<ForgeSpecFields>, 'seats'> & { seats: ForgeSeatSpec[] };
