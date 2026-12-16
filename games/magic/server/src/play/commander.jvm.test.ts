/**
 * A Commander, Duel Commander or Oathbreaker room's match, against a real Forge.
 *
 * `POST /api/play/matches`'s body carries `command` (a room ruleset's `deck.command`, `StartMatchBodySchema`),
 * `parseStartBody` puts it on the spec, and `MatchContext.java` reads it as Forge's `GameType`, which
 * `PlayBridge.play` applies to the lobby before it starts (`GameLobby.applyVariant`). Forge's own
 * `RegisteredPlayer.forVariants` then deals each deck's `[Commander]` section into its command zone and,
 * for Commander, adds 20 life; a ruleset's `startingLife` is set after, so Duel Commander's 20 wins.
 *
 * Read off the first state Forge sends seat 0, folded as a client folds it, before anyone answers the
 * coin toss (`starting-life.jvm.test.ts` says why, not `match.live()`).
 *
 * And a game played: a commander cast from its command zone by the same select a card in hand takes,
 * and the two counts the board draws, both on the player's view as a map of card id to number
 * (`PlayerView.CommanderCast`, the casts its tax is 2 a cast on; `PlayerView.CommanderDamage`, the
 * combat damage each commander has dealt that player).
 *
 * SKIPS without a Forge build, like every `*.jvm.test.ts`. A skip is not a pass. To run it:
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/commander.jvm.test.ts \
 *     --pool=forks --maxWorkers=1
 */

import { expect, it } from 'vitest';

import { jvmHostConfig, liveJvmCount, type JvmHostConfig } from '@hadoku/game-server/play/local-jvm';
import { cardName, DELTA_TYPE, idsOf, intMapOf, intOf } from '@hadoku/forge-wire';
import { PRINTINGS_CHOSEN, PRINTINGS_KEY } from '@hadoku/carddata/dck';
import type { BridgeLine } from './bridge-protocol.js';
import { rawStatesOf } from './fixtures/transcript.js';
import { createMatchRegistry } from './match.js';
import { parseStartBody } from './socket.js';
import { BRIDGE_SOURCE } from '../root.js';
import { finishMulligan, forgeDescribe, forgeJvmHostFactory, inOwnMain, passUntil, startScenario, toDeclareAttackers, waitUntil } from './scenario.js';

const available = jvmHostConfig(BRIDGE_SOURCE);

/**
 * A deck with `command` in its `[Commander]` section and Mountains to 100 (Forge checks no legality: the gate does).
 * Written as the builder writes one: its cards by name alone, and the key that says its printings are
 * chosen (`@hadoku/carddata/dck`'s `PRINTINGS_KEY`), which is ours and which Forge must read past.
 */
function deck(name: string, command: readonly string[], size: number): string {
	return ['[metadata]', `Name=${name}`, `${PRINTINGS_KEY}=${PRINTINGS_CHOSEN}`, '[Commander]', ...command.map((c) => `1 ${c}`), '[Main]', `${size - command.length} Mountain`, ''].join('\n');
}

interface Seen {
	lives: (number | null)[];
	/** Each player's command zone, by card name, in player-id order. */
	command: string[][];
}

function seenOf(raw: readonly BridgeLine[]): Seen | null {
	const state = rawStatesOf(raw, 0).at(-1);
	if (state === undefined) return null;
	const players = [...state.values()].filter((o) => o._type === DELTA_TYPE.player).sort((a, b) => a._id - b._id);
	return {
		lives: players.map((p) => intOf(p, 'Life')),
		command: players.map((p) => idsOf(p, 'Command').map((id) => cardName(state, id) ?? `#${id}`).sort()),
	};
}

/** One cold match started from `body`, run to the first state that names both players' life and command zones. */
async function firstSeen(config: JvmHostConfig, body: Record<string, unknown>): Promise<Seen> {
	const parsed = parseStartBody(body);
	if (!parsed.ok) throw new Error(parsed.error);
	const raw: BridgeLine[] = [];
	const jvm = forgeJvmHostFactory(config, { warm: false, log: () => {} });
	try {
		const registry = createMatchRegistry({
			host: (id, s, events) =>
				jvm(id, s, {
					...events,
					line: (l) => {
						raw.push(l);
						events.line(l);
					},
				}),
			log: () => {},
			overGraceMs: 60_000,
			emit: () => {},
		});
		const match = registry.create({ ...parsed.spec, seed: 20261215 });
		expect(await match.whenRunning(120_000)).toEqual({ ok: true });
		await waitUntil(() => {
			const seen = seenOf(raw);
			return seen !== null && seen.lives.length === 2 && seen.lives.every((n) => n !== null) && seen.command.every((c) => c.length > 0);
		}, "both players' life and command zones in seat 0's state", 60_000);
		match.stop();
		return seenOf(raw)!;
	} finally {
		jvm.reapOnExit();
		await waitUntil(() => liveJvmCount() === 0, 'the JVM to exit', 20_000);
	}
}

const KRENKO = deck('Goblins', ['Krenko, Mob Boss'], 100);
const ZADA = deck('Zada', ['Zada, Hedron Grinder'], 100);

forgeDescribe('a command zone room, against real Forge', (config) => {
	it('Commander deals each commander into its command zone, at 40 life', async () => {
		await expect(firstSeen(config, { decks: [KRENKO, ZADA], command: 'commander' })).resolves.toEqual({
			lives: [40, 40],
			command: [['Krenko, Mob Boss'], ['Zada, Hedron Grinder']],
		});
	}, 180_000);

	it("Duel Commander is the same game at the ruleset's 20", async () => {
		await expect(firstSeen(config, { decks: [KRENKO, ZADA], command: 'commander', startingLife: 20 })).resolves.toMatchObject({ lives: [20, 20] });
	}, 180_000);

	it('Oathbreaker deals the Oathbreaker and its signature spell, at 20', async () => {
		const chandra = deck('Chandra', ['Chandra, Torch of Defiance', 'Lightning Bolt'], 60);
		const koth = deck('Koth', ["Koth, Fire of Resistance", 'Fiery Impulse'], 60);
		await expect(firstSeen(config, { decks: [chandra, koth], command: 'oathbreaker' })).resolves.toEqual({
			lives: [20, 20],
			command: [['Chandra, Torch of Defiance', 'Lightning Bolt'], ['Fiery Impulse', 'Koth, Fire of Resistance']],
		});
	}, 180_000);

	it('casts a commander from its command zone, counts the cast, and counts the damage it deals in combat', async () => {
		const ISAMARU = 'Isamaru, Hound of Konda';
		const plains = ['[metadata]', 'Name=Isamaru', '[Commander]', `1 ${ISAMARU}`, '[Main]', '99 Plains', ''].join('\n');
		const s = await startScenario(config, { seed: 20261216, decks: [plains, ZADA], command: 'commander' });
		try {
			await finishMulligan(s);
			// Seat 0's first turn is the first or the second, as the coin toss fell.
			await passUntil(s, () => inOwnMain(s, 0, 1) || inOwnMain(s, 0, 2), "seat 0's first main phase", 90_000);
			const first = s.turn(0)!.n;
			s.select(0, s.card(0, 'Hand', 'Plains').id);
			await waitUntil(() => {
				s.answerAsks();
				return s.zone(0, 'Battlefield').some((c) => c.name === 'Plains') && inOwnMain(s, 0, first);
			}, 'a Plains played', 20_000, s);
			// {W}, from the command zone as from a hand, its tax nothing yet.
			s.select(0, s.card(0, 'Command', ISAMARU).id);
			await waitUntil(() => {
				s.answerAsks();
				return s.zone(0, 'Battlefield').some((c) => c.name === ISAMARU);
			}, `${ISAMARU} to resolve onto the battlefield`, 30_000, s);
			const isamaru = s.card(0, 'Battlefield', ISAMARU);
			expect(s.zone(0, 'Command')).toEqual([]);
			await waitUntil(() => intMapOf(s.player(0), 'CommanderCast').get(isamaru.id) === 1, 'the cast counted on seat 0', 10_000, s);

			await passUntil(s, () => inOwnMain(s, 0, first + 2), "seat 0's next turn", 90_000);
			await toDeclareAttackers(s, 0);
			s.select(0, isamaru.id);
			await waitUntil(() => {
				s.answerAsks();
				return s.buttons(0)?.label2 === 'Call Back';
			}, `${ISAMARU} to be declared`, 10_000, s);
			s.ok(0);
			await passUntil(s, () => intMapOf(s.player(0, 1), 'CommanderDamage').get(isamaru.id) === 2, `${ISAMARU}'s two damage counted on seat 1`, 60_000);
			expect(s.life(0, 1)).toBe(38);
		} finally {
			await s.stop();
		}
	}, 240_000);
}, { jvm: available });
