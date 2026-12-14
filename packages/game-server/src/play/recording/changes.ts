/**
 * Who hears that a recording changed on disk. Every writer of the recordings directory says so here
 * once its write has landed: the recorder finishing a match and moving an earlier epoch aside
 * (`writer.ts`), retention removing a file (`retention.ts`), an account erase rewriting one
 * (`erase/recordings.ts`), a rebuild writing its stream back. A reader that keeps the directory in
 * memory (the replay list's index) listens and reads that one recording again. Nothing watches the
 * directory, so a file put there by anything else is seen at the next boot, never before.
 *
 * A listener may answer with a promise, and {@link recordingChanged} settles once every one has: the
 * replay index answers once it has read the recording again and saved itself, so an erase that awaits
 * its notice leaves no erased userId in the saved index. A listener's promise never rejects.
 */
import { resolve } from 'node:path';

type Listener = (id: string) => void | Promise<void>;

const listeners = new Map<string, Set<Listener>>();

/** `id` is the recording's own (`<matchId>` or `<matchId>-e<N>`): its files were written, moved or removed. */
export function recordingChanged(dir: string, id: string): Promise<void> {
	const settling = [...(listeners.get(resolve(dir)) ?? [])].map((listener) => listener(id));
	return Promise.all(settling).then(() => undefined);
}

export function onRecordingChanged(dir: string, listener: Listener): () => void {
	const key = resolve(dir);
	const set = listeners.get(key) ?? new Set();
	set.add(listener);
	listeners.set(key, set);
	return () => set.delete(listener);
}
