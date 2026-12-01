/*
 * The corpus reader every CLI and the card index share: one parsed row per line of a JSON-lines
 * file, in file order, with blank lines (empty or whitespace only) skipped.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { corpusRows, loadCorpusCards } from './corpus-dir.ts';

interface Row {
  readonly id: string;
  readonly name: string;
}

const A: Row = { id: 'a', name: 'Fire // Ice' };
const B: Row = { id: 'b', name: 'Giver of Runes' };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'corpus-dir-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function file(text: string): Promise<string> {
  const path = join(dir, 'cards.jsonl');
  await writeFile(path, text, 'utf8');
  return path;
}

describe('loadCorpusCards', () => {
  it('every line parsed, in file order', async () => {
    expect(await loadCorpusCards<Row>(await file(`${JSON.stringify(A)}\n${JSON.stringify(B)}\n`))).toEqual([A, B]);
  });

  it('an empty line and a whitespace-only line are skipped, not parsed', async () => {
    expect(await loadCorpusCards<Row>(await file(`${JSON.stringify(A)}\n\n   \t\n${JSON.stringify(B)}`))).toEqual([A, B]);
  });

  it('CRLF line ends read the same as LF', async () => {
    expect(await loadCorpusCards<Row>(await file(`${JSON.stringify(A)}\r\n${JSON.stringify(B)}\r\n`))).toEqual([A, B]);
  });

  it('a line that is not JSON is an error, not a skipped row', async () => {
    await expect(loadCorpusCards<Row>(await file(`${JSON.stringify(A)}\n{not json\n`))).rejects.toThrow(SyntaxError);
  });

  it('a missing file is an error', async () => {
    await expect(loadCorpusCards<Row>(join(dir, 'absent.jsonl'))).rejects.toThrow(/ENOENT/);
  });
});

describe('corpusRows', () => {
  it('yields the same rows one at a time, so a caller can keep only the ones it wants', async () => {
    const path = await file(`${JSON.stringify(A)}\n  \n${JSON.stringify(B)}\n`);
    const kept: Row[] = [];
    for await (const row of corpusRows<Row>(path)) if (row.id === 'b') kept.push(row);
    expect(kept).toEqual([B]);
  });
});
