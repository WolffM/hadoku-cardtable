/**
 * What the watcher channel hears of the first human seat's stream, in order, live (`forge-session.ts`'s `toWatchers`)
 * and rebuilt (`rebuild.ts`): `openView`, then any state that came before it, then every state frame (the caller projects
 * it as every player); the game's end and the match-ended notice once each; nothing else. A projector's `learn`, the
 * active seat's reveals, dice and coins, and Forge's game log go around this gate, live only.
 */

export const isWatcherState = (frame: { method: string }): boolean => frame.method === 'setGameView' || frame.method === 'applyDelta';

/** The game's end, or the match's: the table's news, never one seat's input. */
export const endsTheTable = (frame: { method: string }): boolean =>
	frame.method === 'finishGame' || (frame.method === 'showErrorDialog' && (frame as { matchEnded?: unknown }).matchEnded === true);

export function createWatcherGate<T>(frameOf: (item: T) => { method: string }): (item: T) => T[] {
	let opened = false;
	const early: T[] = [];
	const ended = new Set<string>();
	return (item) => {
		const frame = frameOf(item);
		if (frame.method === 'openView') {
			opened = true;
			return [item, ...early.splice(0)];
		}
		if (!opened) {
			if (isWatcherState(frame)) early.push(item);
			return [];
		}
		if (isWatcherState(frame)) return [item];
		if (!endsTheTable(frame) || ended.has(frame.method)) return [];
		ended.add(frame.method);
		return [item];
	};
}
