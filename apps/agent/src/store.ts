/**
 * The artifacts a JVM runs on (the JDK, the Forge jar, a trimmed `res` and the
 * compiled bridge) and the draft bot service's installed tree, each named by its
 * sha256 and checked against it before it is kept. The coordinator pushes them (`PUT /blob/<sha>`), so no path CI can
 * write ever becomes code the agent runs (forge-hosting-plan §6).
 *
 *   blobs/<sha>              what arrived, verified
 *   <kind>/<sha>/            a tarball kind, unpacked (jdk, res, bridge, draftbot)
 *   artifacts.json           { kind: [{ sha, at }] }, newest last
 *
 * A jar is used as its blob. Each kind keeps its two most recent installs
 * (and anything a live JVM or the draft bot still runs on); older ones are deleted.
 */

import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { ARTIFACT_KINDS, SHA256, hashFile, run, writeFileAtomic, type ArtifactKind } from '@hadoku/host-wire';

export const KEEP_PER_KIND = 2;

type Manifest = Record<ArtifactKind, { sha: string; at: number }[]>;
/** What one running thing uses, by kind: a JVM's artifacts, or the draft bot's. */
export type InUse = Partial<Record<ArtifactKind, string>>;

export class Store {
	private readonly blobs: string;
	private readonly manifestFile: string;
	/** The last manifest change queued; the next one starts from what it wrote. */
	private changes: Promise<void> = Promise.resolve();

	constructor(
		private readonly home: string,
		private readonly now: () => number = Date.now,
	) {
		this.blobs = join(home, 'blobs');
		this.manifestFile = join(home, 'artifacts.json');
		mkdirSync(this.blobs, { recursive: true });
	}

	/** Stream a blob in; it is kept only if its bytes hash to `sha`. A failed read or write rejects and keeps nothing. */
	async put(sha: string, body: Readable): Promise<void> {
		if (!SHA256.test(sha)) throw new Error('blob name is not a sha256');
		const part = join(this.blobs, `${sha}.part`);
		const hash = createHash('sha256');
		const hashing = async function* (chunks: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
			for await (const c of chunks) {
				hash.update(c);
				yield c;
			}
		};
		try {
			await pipeline(body, hashing, createWriteStream(part));
		} catch (err) {
			rmSync(part, { recursive: true, force: true });
			throw err;
		}
		const got = hash.digest('hex');
		if (got !== sha) {
			rmSync(part, { force: true });
			throw new Error(`blob hashed to ${got}, not ${sha}`);
		}
		renameSync(part, join(this.blobs, sha));
	}

	has(sha: string): boolean {
		return existsSync(join(this.blobs, sha));
	}

	/**
	 * Make blob `sha` usable as a `kind`. The blob is hashed again first: a file
	 * on disk is not trusted because it was trusted when it arrived. A tarball's
	 * blob is deleted once unpacked.
	 */
	async install(kind: ArtifactKind, sha: string, inUse: InUse[] = []): Promise<string> {
		if (!ARTIFACT_KINDS.includes(kind)) throw new Error(`unknown artifact kind ${kind}`);
		if (!SHA256.test(sha)) throw new Error('not a sha256');
		const at = this.path(kind, sha);
		if (this.installed(kind, sha) === null || !existsSync(at)) {
			const blob = join(this.blobs, sha);
			if (!existsSync(blob)) throw new Error(`no blob ${sha}`);
			const got = await hashFile(blob);
			if (got !== sha) {
				rmSync(blob, { force: true });
				throw new Error(`blob ${sha} on disk hashes to ${got}; deleted`);
			}
			if (kind !== 'jar') {
				await this.unpack(blob, at);
				// The unpacked tree is what runs; the tarball would only double the disk it takes.
				rmSync(blob, { force: true });
			}
		}
		const pruned = await this.change((manifest) => {
			const entries = [...manifest[kind].filter((e) => e.sha !== sha), { sha, at: this.now() }];
			// The newest `KEEP_PER_KIND` of `kind` stay, and whatever is still running on it.
			const keep = new Set([...entries.slice(-KEEP_PER_KIND).map((e) => e.sha), ...inUse.flatMap((a) => a[kind] ?? [])]);
			manifest[kind] = entries.filter((e) => keep.has(e.sha));
			return entries.filter((e) => !keep.has(e.sha)).map((e) => e.sha);
		});
		// Deleted once the manifest no longer names them, so it never lists one that is gone.
		for (const gone of pruned) {
			await rm(join(this.home, kind, gone), { recursive: true, force: true });
			await rm(join(this.blobs, gone), { force: true });
		}
		return at;
	}

	/** Where an installed artifact is, or null when it is not installed. */
	installed(kind: ArtifactKind, sha: string): string | null {
		return this.manifest()[kind].some((e) => e.sha === sha) ? this.path(kind, sha) : null;
	}

	list(): Manifest {
		return this.manifest();
	}

	private path(kind: ArtifactKind, sha: string): string {
		return kind === 'jar' ? join(this.blobs, sha) : join(this.home, kind, sha);
	}

	private manifest(): Manifest {
		const empty = Object.fromEntries(ARTIFACT_KINDS.map((k) => [k, []])) as unknown as Manifest;
		if (!existsSync(this.manifestFile)) return empty;
		return { ...empty, ...(JSON.parse(readFileSync(this.manifestFile, 'utf8')) as Partial<Manifest>) };
	}

	/**
	 * One change to the manifest, on disk before it resolves: artifacts outlive a reboot, so the
	 * manifest is flushed, and off the event loop (`writeFileAtomic`), which a flush on a claw's
	 * saturated disk would otherwise hold for seconds, heartbeats and all. Changes queue, so each
	 * reads what the one before it wrote. One that fails rejects to its caller and leaves the queue
	 * to the next.
	 */
	private change<T>(edit: (m: Manifest) => T): Promise<T> {
		const done = this.changes.then(async () => {
			const m = this.manifest();
			const out = edit(m);
			await writeFileAtomic(this.manifestFile, JSON.stringify(m));
			return out;
		});
		this.changes = done.then(
			() => undefined,
			() => undefined,
		);
		return done;
	}

	/** A gzipped tarball with one top directory, unpacked into `into` whole or not at all. */
	private async unpack(blob: string, into: string): Promise<void> {
		const next = `${into}.next`;
		rmSync(next, { recursive: true, force: true });
		mkdirSync(next, { recursive: true });
		try {
			await run('tar', ['-xzf', blob, '-C', next, '--strip-components=1', '--no-same-owner']);
		} catch (err) {
			rmSync(next, { recursive: true, force: true });
			throw err;
		}
		rmSync(into, { recursive: true, force: true });
		renameSync(next, into);
	}

	/** Bytes held, for status. */
	size(sha: string): number {
		return statSync(join(this.blobs, sha)).size;
	}
}
