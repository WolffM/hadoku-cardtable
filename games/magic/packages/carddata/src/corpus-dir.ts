import { createReadStream } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

/**
 * The host's Scryfall corpus: `cards.jsonl` + `manifest.json`, one copy per host, shared by the
 * server's catalog refresh, `scripts/land.sh` and every CLI that reads or writes the corpus.
 * `CARDTABLE_SCRYFALL_DIR` overrides it.
 */
export function corpusDir(): string {
  return process.env.CARDTABLE_SCRYFALL_DIR ?? resolve(homedir(), '.local/share/cardtable/scryfall');
}

/**
 * A JSON-lines file's rows, one parsed line at a time; a line that is blank once trimmed is skipped.
 *
 * Streamed rather than read whole: `cards.jsonl` is ~180 MB of JSON, and `readFile` plus a parse
 * per line over one giant string is the difference between a peak of one card object and a peak
 * of the entire file plus its parsed form. `T` is the caller's own shape of a row; nothing checks it.
 */
export async function* corpusRows<T>(path: string): AsyncIterable<T> {
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim().length === 0) continue;
    yield JSON.parse(line) as T;
  }
}

/** Every row of a JSON-lines file, as {@link corpusRows} reads them. */
export async function loadCorpusCards<T>(path: string): Promise<T[]> {
  const rows: T[] = [];
  for await (const row of corpusRows<T>(path)) rows.push(row);
  return rows;
}
