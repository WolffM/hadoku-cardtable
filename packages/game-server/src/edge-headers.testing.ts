/**
 * The edge's request headers, as a server test sends them. A test file sets `EDGE_AUTH_SECRET`
 * to {@link TEST_EDGE_SECRET} in a `vi.hoisted` block, before its static imports read `CONFIG`.
 */

/** The shared secret every server test seals its requests with. */
export const TEST_EDGE_SECRET = 'test-edge-auth-secret';

/** A sealed caller: user id `user-<user>`, key `friend-key-<user>`, at `tier`. */
export function edgeHeaders(user: string, tier = 'friend'): Record<string, string> {
	return {
		'x-edge-auth': TEST_EDGE_SECRET,
		// identity-model-disable-next-line G5: test support, not a request any shipped code sends.
		// Every importer is a `*.test.ts`, and the publish build drops `*.testing.*` files and
		// whatever imports one (scripts/publish/build.ts TEST_FILE).
		'x-hadoku-tier': tier,
		// identity-model-disable-next-line G5: same reason as the waiver above
		'x-user-id': `user-${user}`,
		'x-user-key': `friend-key-${user}`,
	};
}
