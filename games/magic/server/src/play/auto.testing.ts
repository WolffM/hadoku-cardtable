/**
 * Shortcuts over `auto.ts`'s decisions that only its suites ask: production reads {@link judgeStop}
 * whole (`forge-session.ts`).
 */

import type { ServerFrame } from '@hadoku/forge-wire';

import { isStopPhase, judgeStop } from './auto.js';
import { readPromptFacts, type PromptFacts } from './prompt-facts.js';
import { DEFAULT_STOP_POLICY, type StopPolicy } from './stop-policy.js';

/** {@link judgeStop}'s answer alone: the phase label to pass, or null when the player must be asked. */
export function decideStop(facts: PromptFacts, policy: StopPolicy): string | null {
	return judgeStop(facts, policy).pass;
}

/**
 * "You hold priority, in your own main phase, with an empty stack" — the entry
 * to a turn's main phase, which {@link DEFAULT_STOP_POLICY} never passes (#7).
 *
 * Kept because `auto.jvm.test.ts` counts those windows with it. It is now a
 * question about the POLICY rather than a rule of its own: a main phase is a
 * stop because `stopOnMyTurn` says so.
 */
export function isOwnMainPhaseEntry(message: string, policy: StopPolicy = DEFAULT_STOP_POLICY): boolean {
	const facts = readPromptFacts({
		playerId: 0,
		prompt: {
			kind: 'notify',
			method: 'showPromptMessage',
			player: { kind: 'player', id: 0 },
			message,
			card: null,
		} as ServerFrame,
		buttons: {
			kind: 'notify',
			method: 'updateButtons',
			owner: { kind: 'player', id: 0 },
			label1: 'OK',
			label2: '',
			enable1: true,
			enable2: false,
			focus1: true,
		} as ServerFrame,
		actionable: null,
		openAsks: 0,
	});
	return facts.window === 'priority' && facts.stackEmpty && isStopPhase(policy, facts);
}
