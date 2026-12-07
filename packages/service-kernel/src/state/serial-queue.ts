/**
 * Steps that must not overlap (a store's read-then-write) wait their turn here. A step that fails
 * rejects its own caller only; the queue goes on to the next.
 */

/** One step at a time, in call order. */
export function serialQueue(): <T>(step: () => Promise<T>) => Promise<T> {
	let tail: Promise<unknown> = Promise.resolve();
	return (step) => {
		const run = tail.then(step);
		tail = run.catch(() => undefined);
		return run;
	};
}

/** Steps keyed by what they touch (a person, an event): a step runs after every earlier step for each of its keys. */
export interface KeyedQueue {
	<T>(keys: readonly string[], step: () => Promise<T>): Promise<T>;
	/** How many keys have a step waiting or running: an idle key is forgotten. */
	busyKeys(): number;
}

export function keyedQueue(): KeyedQueue {
	const tails = new Map<string, Promise<unknown>>();
	const inTurn = <T>(keys: readonly string[], step: () => Promise<T>): Promise<T> => {
		const run = Promise.all(keys.map((key) => tails.get(key))).then(step);
		const tail = run.catch(() => undefined);
		for (const key of keys) tails.set(key, tail);
		void tail.then(() => {
			for (const key of keys) if (tails.get(key) === tail) tails.delete(key);
		});
		return run;
	};
	return Object.assign(inTurn, { busyKeys: () => tails.size });
}
