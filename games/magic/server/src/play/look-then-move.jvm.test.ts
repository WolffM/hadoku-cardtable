/**
 * A look at the top of a library whose resolution goes on to move those cards opens a window, against
 * real Forge. thyeggman, playtest 2026-11-28 (`m-02d09683e926`): *"Lim-Dûl's Vault: doesn't open a
 * window to look at the top 5 (cards are shown over the graveyard); after paying life once it breaks
 * completely."*
 *
 * Lim-Dûl's Vault looks (`PeekAndReveal`, `NoReveal$ True`), then asks "Do you want to pay 1 life?"
 * (an `UnlessCost` confirm: a prompt and a Yes/No bar, not an ask); each Yes puts the five on the
 * bottom (`Dig`, `LibraryPosition$ -1`, an `order` ask) and looks again, inside a `Repeat`. Forge's
 * look reaches the seat as a reveal the server shows (`displayOnly`). The board drew its five as the
 * library's known top, so the seat answered the question with no window to read them in, and the
 * next look's five were fanned there again.
 *
 * The bridge reads the resolving ability, its `Repeat` and its sub-abilities, for a look followed by
 * a part that moves library cards (`PlayBridge.java`'s `looksThenMoves`): such a reveal does not stay
 * at the top (`staysVisible: false`), and the server marks it `forceNotice`, so the seat draws it as
 * a notice. A confirm opens no input the reveal ends on (`opensAnInput`): the notice stays through the
 * question and closes on the `order` ask. A look nothing moves (Mishra's Bauble) is unchanged.
 *
 *   CARDTABLE_FORGE_JAR=… CARDTABLE_FORGE_RES=… CARDTABLE_PLAY_WORK_DIR=… \
 *   pnpm exec vitest run games/magic/server/src/play/look-then-move.jvm.test.ts
 */

import { describe, expect, it } from 'vitest';

import { available, deck, finishMulligan, inOwnMain, landPayer, startScenario, waitUntil, type Scenario, type Stamped } from './scenario.js';

const title = available.ok
	? 'a look the same resolution moves opens a window, against real Forge'
	: `a look the same resolution moves opens a window, against real Forge — SKIPPED: ${available.reason}`;

const DECKS: [string, string] = [deck('Islands', ['40 Island']), deck('Islands', ['40 Island'])];

/** Fifteen cards of different names, so each look's five can be told apart. */
const LIBRARY = [
	'Plains',
	'Mountain',
	'Forest',
	'Wastes',
	'Swamp',
	'Snow-Covered Plains',
	'Snow-Covered Island',
	'Snow-Covered Swamp',
	'Snow-Covered Mountain',
	'Snow-Covered Forest',
	'Snow-Covered Wastes',
	'Island',
	'Island',
	'Island',
	'Island',
].join(';');

function state(hand0: string, field0: string): string {
	return [
		'turn=1',
		'activeplayer=human',
		'activephase=MAIN1',
		'humanlife=20',
		'ailife=20',
		`humanhand=${hand0}`,
		`humanbattlefield=${field0}`,
		`humanlibrary=${LIBRARY}`,
		'humangraveyard=',
		'aihand=',
		'aibattlefield=Island',
		'ailibrary=Island;Island;Island;Island;Island;Island',
		'aigraveyard=',
	].join('\n');
}

type Env = Stamped['envelope'] & { displayOnly?: true; forceNotice?: true; revealOver?: string };
type Frame = { kind?: string; method?: string; callId?: string; message?: string; choices?: { ref?: { id: number } | null }[] };

/** Seat 0's wire from `from` on: each frame with its envelope's marks. */
function wire(s: Scenario, from: number): { env: Env; f: Frame }[] {
	return s.sent.slice(from).filter((x) => x.seat === 0).map((x) => ({ env: x.envelope as Env, f: x.envelope.frame as unknown as Frame }));
}

const isReveal = (w: { env: Env; f: Frame }): boolean => w.env.displayOnly === true && w.f.method === 'getChoices';

describe.skipIf(!available.ok)(title, () => {
	it("Lim-Dûl's Vault: each look is a notice that stays through \"pay 1 life?\" and closes on the order; paid twice, then declined", async () => {
		if (!available.ok) return;
		const s = await startScenario(available.config, { seed: 1128, decks: DECKS, scenario: state("Lim-Dûl's Vault", 'Island;Swamp') });
		try {
			await finishMulligan(s);
			await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, 'seat 0 main', 60_000, s);
			const sentFrom = s.sent.length;
			const vault = s.zone(0, 'Hand').find((c) => c.name === "Lim-Dûl's Vault")!;
			s.select(0, vault.id);
			const pay = landPayer(s, 0);
			let paid = 0;
			let pressedAt = -1;
			await waitUntil(
				() => {
					s.answerAsks();
					pay();
					if (s.buttons(1)?.enable1 === true && /Priority/.test(s.prompt(1)) && !/Stack: Empty/.test(s.prompt(1))) s.ok(1);
					const at = s.sent.findLastIndex((x) => x.seat === 0 && x.envelope.frame.method === 'showPromptMessage');
					if (/pay 1 life/i.test(s.prompt(0)) && s.buttons(0)?.enable1 === true && at !== pressedAt) {
						pressedAt = at;
						if (paid < 2) {
							paid += 1;
							s.ok(0);
						} else s.cancel(0);
					}
					return s.zone(0, 'Graveyard').some((c) => c.id === vault.id) && inOwnMain(s, 0, 1) && /Stack: Empty/.test(s.prompt(0));
				},
				'the Vault to resolve: paid twice, then declined',
				90_000,
				s,
			);
			const w = wire(s, sentFrom);
			const reveals = w.flatMap((x, i) => (isReveal(x) ? [i] : []));
			console.log(
				`[look-then-move] vault: ${w
					.filter((x) => x.f.kind === 'ask' || x.f.method === 'showPromptMessage')
					.map((x) => `${x.f.method}${isReveal(x) ? ` reveal${x.env.forceNotice === true ? ' forceNotice' : ''}` : ''}${x.env.revealOver !== undefined ? ' revealOver' : ''} ${String(x.f.message ?? '').slice(0, 40)}`)
					.join(' | ')}`,
			);
			expect(paid, 'the life was paid twice and then declined').toBe(2);
			expect(reveals, 'three looks: the first, and one after each life paid').toHaveLength(3);
			for (const at of reveals) {
				const look = w[at]!;
				expect(look.env.forceNotice, 'each look is drawn as a notice, not on the library').toBe(true);
				const rest = w.slice(at + 1);
				const question = rest.findIndex((x) => x.f.method === 'showPromptMessage' && /pay 1 life/i.test(String(x.f.message)));
				const closed = rest.findIndex((x) => x.env.revealOver === look.f.callId);
				expect(question, 'the question follows the look').toBeGreaterThanOrEqual(0);
				expect(closed, 'the look is still open when the question is asked').toBeGreaterThan(question);
				expect(rest[closed]?.f.kind, 'an ask (the order) closes the look').toBe('ask');
			}
		} finally {
			await s.stop();
		}
	}, 200_000);

	it("Mishra's Bauble: a look nothing moves stays on the library, no notice forced", async () => {
		if (!available.ok) return;
		const s = await startScenario(available.config, { seed: 1128, decks: DECKS, scenario: state('', "Mishra's Bauble") });
		try {
			await finishMulligan(s);
			await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, 'seat 0 main', 60_000, s);
			const sentFrom = s.sent.length;
			const bauble = s.zone(0, 'Battlefield').find((c) => c.name === "Mishra's Bauble")!;
			s.select(0, bauble.id);
			await waitUntil(
				() => {
					s.answerAsks();
					const me = s.match.seats[0]?.playerId;
					if (/target/i.test(s.prompt(0)) && me !== null && me !== undefined) {
						s.match.session.fromClient(0, { kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: me }, triggerEvent: null } as never);
					}
					if (s.buttons(1)?.enable1 === true && /Priority/.test(s.prompt(1)) && !/Stack: Empty/.test(s.prompt(1))) s.ok(1);
					return wire(s, sentFrom).some(isReveal) && inOwnMain(s, 0, 1) && /Stack: Empty/.test(s.prompt(0));
				},
				"the Bauble's look",
				60_000,
				s,
			);
			const look = wire(s, sentFrom).find(isReveal)!;
			expect(look.env.forceNotice, 'nothing moves the looked-at card: the board draws it').toBeUndefined();
		} finally {
			await s.stop();
		}
	}, 120_000);
});
