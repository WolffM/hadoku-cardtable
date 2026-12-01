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
		'x-hadoku-tier': tier,
		'x-user-id': `user-${user}`,
		'x-user-key': `friend-key-${user}`,
	};
}
