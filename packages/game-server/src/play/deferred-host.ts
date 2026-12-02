/**
 * A host that stands in for one that does not exist yet, or that may be swapped underneath its
 * match: a queued start's host until its JVM is asked for (`start-queue.ts`), and the host a
 * placed match talks to while a failed start is placed again (`placement/coordinator.ts`).
 */

import type { MatchHost } from './match-host.js';

type Remembered = Parameters<NonNullable<MatchHost<{ t: string }>['remember']>>[0];

export class DeferredHost<C extends { t: string }> implements MatchHost<C> {
	private readonly held: C[] = [];
	private remembered: Remembered | null = null;

	/** `onStopWithoutTarget`: what `stop` does while there is no target to stop. */
	constructor(
		private target: MatchHost<C> | null = null,
		private readonly onStopWithoutTarget: () => void = () => {},
	) {}

	/** The real host: the latest remembered state goes to it, then every held command, in order. */
	become(target: MatchHost<C>): void {
		this.target = target;
		if (this.remembered !== null) target.remember?.(this.remembered);
		for (const command of this.held.splice(0)) target.send(command);
	}

	send(command: C): void {
		if (this.target !== null) this.target.send(command);
		else this.held.push(command);
	}

	stop(): void {
		if (this.target !== null) this.target.stop();
		else this.onStopWithoutTarget();
	}

	remember(state: Remembered): void {
		this.remembered = state;
		this.target?.remember?.(state);
	}

	/** With no target there is no JVM to leave running. */
	handOver(): boolean {
		return this.target?.handOver?.() ?? false;
	}
}
