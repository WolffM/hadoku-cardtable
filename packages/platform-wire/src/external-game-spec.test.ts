/**
 * A host's list of the games it hosts, entry by entry: what a list file may say, what it may not,
 * and the spec an entry and its game's manifest make together.
 */
import { describe, expect, it } from 'vitest';

import { ExternalGameConfigSchema, externalGameSpec, HostedGameEntrySchema } from './external-game-spec.ts';

describe('ExternalGameConfigSchema', () => {
	it('reads a game on its own server, a friends-only relay game, and a fixture with its manifest inline (the hold defaulted)', () => {
		const list = ExternalGameConfigSchema.array().parse([
			{ id: 'own-server-game', embedSrc: '/own-server/embed/own-server-embed.js' },
			{ id: 'friends-game', runtime: 'relay', embedSrc: '/games/friends-game/embed.js', minTier: 'friend' },
			{ id: 'toy', runtime: 'relay', embedSrc: '/e2e/toy.js', e2eOnly: true, manifest: { label: 'Toy', seats: { min: 2, max: 4 } } },
		]);
		expect(list.map((g) => g.id)).toEqual(['own-server-game', 'friends-game', 'toy']);
		expect(list[2]!.manifest).toEqual({ label: 'Toy', seats: { min: 2, max: 4 }, seatRejoinGraceMs: 120_000 });
	});

	it('refuses a field it does not read, a floor below friend, a runtime it does not have, and a bundle not on its own origin', () => {
		const ok = { id: 'g', embedSrc: '/g/embed.js' };
		expect(ExternalGameConfigSchema.safeParse(ok).success).toBe(true);
		expect(ExternalGameConfigSchema.safeParse({ ...ok, seats: { min: 1, max: 2 } }).success).toBe(false);
		expect(ExternalGameConfigSchema.safeParse({ ...ok, minTier: 'member' }).success).toBe(false);
		expect(ExternalGameConfigSchema.safeParse({ ...ok, runtime: 'own' }).success).toBe(false);
		expect(ExternalGameConfigSchema.safeParse({ ...ok, embedSrc: 'https://elsewhere.example/embed.js' }).success).toBe(false);
		expect(ExternalGameConfigSchema.safeParse({ ...ok, manifest: { label: 'G', seats: { min: 3, max: 2 } } }).success).toBe(false);
	});
});

describe('HostedGameEntrySchema', () => {
	it('needs every field a browser draws a hosted room from', () => {
		const entry = { id: 'g', label: 'G', embedSrc: '/g/embed.js', relay: true, friendsOnly: false };
		expect(HostedGameEntrySchema.parse(entry)).toEqual(entry);
		for (const key of Object.keys(entry)) {
			const without = Object.fromEntries(Object.entries(entry).filter(([k]) => k !== key));
			expect(HostedGameEntrySchema.safeParse(without).success, key).toBe(false);
		}
	});
});

describe('externalGameSpec', () => {
	it("takes the host's id, runtime and floor, and the game's seats and hold, never the other way round", () => {
		const manifest = { label: 'G', seats: { min: 1, max: 4 }, seatRejoinGraceMs: 30_000 };
		expect(externalGameSpec({ id: 'g', runtime: 'relay', minTier: 'friend' }, manifest)).toEqual({ id: 'g', runtime: 'relay', minTier: 'friend', seats: { min: 1, max: 4 }, seatRejoinGraceMs: 30_000 });
		expect(externalGameSpec({ id: 'g' }, manifest)).toEqual({ id: 'g', seats: { min: 1, max: 4 }, seatRejoinGraceMs: 30_000 });
	});
});
