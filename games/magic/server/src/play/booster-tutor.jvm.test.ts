/**
 * Booster Tutor, against real Forge: "Open a sealed Magic booster pack, reveal the cards, and put one of
 * them into your hand." In a cube draft's match it opens a pack of that cube (`ForgeSpecFields.cubePack`,
 * `bridge/CubePack.java`, the fork's `Game.setBoosterSource`), and either way the pack reaches the seat as
 * its cards (`faces`, `SeatGui.java`'s `facesAreCards`, stamped by `name-faces.ts`), never as a name search.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=$HOME/.cache/cardtable-play-work/bt \
 *   pnpm exec vitest run games/magic/server/src/play/booster-tutor.jvm.test.ts --pool=forks --poolOptions.forks.singleFork=true
 */

import { expect, it } from 'vitest';

import type { CubePack } from './forge-spec.js';
import { deck, finishMulligan, forgeDescribe, inOwnMain, scenarioText, startScenario, waitUntil, type Scenario } from './scenario.js';

const DECKS: [string, string] = [deck('BT A', ['40 Swamp']), deck('BT B', ['40 Mountain'])];

const CUBE: CubePack = {
	cards: ['Lightning Bolt', 'Counterspell', 'Dark Ritual', 'Llanowar Elves', 'Swords to Plowshares', 'Brainstorm', 'Sol Ring', 'Wrath of God', 'Giant Growth', 'Hymn to Tourach', 'Serra Angel', 'Shivan Dragon'],
	size: 5,
};

type Frame = Record<string, unknown>;
const isPack = (f: Frame): boolean => f.method === 'getChoices' && Array.isArray(f.names);

/** Casts Booster Tutor and answers the pack with its first card; the pack as the seat was sent it. */
async function openPack(s: Scenario): Promise<{ names: string[]; faces: { name: string; scryfallId?: string }[] | undefined; picked: string }> {
	await finishMulligan(s);
	await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, 'seat 0 holds priority in its first main', 30_000, s);
	s.select(0, s.card(0, 'Hand', 'Booster Tutor').id);
	const packAsk = (): Frame | undefined => s.sent.map((x) => x.envelope.frame as Frame).find((f) => f.kind === 'ask' && isPack(f));
	await waitUntil(
		() => {
			s.answerAsks();
			if (s.buttons(0)?.enable1 === true) s.ok(0);
			if (s.buttons(1)?.enable1 === true) s.ok(1);
			return packAsk() !== undefined;
		},
		"Booster Tutor's pack",
		60_000,
		s,
	);
	const ask = packAsk()!;
	const names = ask.names as string[];
	const picked = names[0]!;
	expect(s.match.session.fromClient(0, { kind: 'reply', callId: ask.callId, method: 'getChoices', result: [picked] } as never)).toEqual({ ok: true });
	await waitUntil(() => { s.answerAsks(); return s.zone(0, 'Hand').some((c) => c.name === picked); }, `the picked ${picked} in seat 0's hand`, 30_000, s);
	return { names, faces: ask.faces as { name: string; scryfallId?: string }[] | undefined, picked };
}

forgeDescribe('Booster Tutor, against real Forge', (config) => {
	it("in a cube draft's match, opens a pack of that cube, drawn as its cards, and puts the pick in hand", async () => {
		const s = await startScenario(config, { seed: 2612, decks: DECKS, scenario: scenarioText('booster-tutor'), cubePack: CUBE, hold: isPack });
		try {
			const { names, faces, picked } = await openPack(s);
			console.log(`[booster-tutor] cube pack: ${names.join(', ')}; picked ${picked}`);
			expect(names).toHaveLength(CUBE.size);
			expect(new Set(names).size, 'a pack of distinct cube cards').toBe(CUBE.size);
			for (const name of names) expect(CUBE.cards, `${name} is a card of the cube`).toContain(name);
			expect(faces?.map((f) => f.name), 'the pack is its cards').toEqual(names);
			expect(faces?.every((f) => typeof f.scryfallId === 'string'), 'each card drawn by its art').toBe(true);
		} finally {
			await s.stop();
		}
	}, 180_000);

	it("with no cube, opens Forge's own booster, still drawn as its cards", async () => {
		const s = await startScenario(config, { seed: 2613, decks: DECKS, scenario: scenarioText('booster-tutor'), hold: isPack });
		try {
			const { names, faces, picked } = await openPack(s);
			console.log(`[booster-tutor] Forge booster: ${names.length} cards; picked ${picked}`);
			expect(names.length).toBeGreaterThan(0);
			expect(faces?.map((f) => f.name)).toEqual(names);
		} finally {
			await s.stop();
		}
	}, 180_000);
});
