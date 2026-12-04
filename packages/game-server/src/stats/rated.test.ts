/** The platform's rated rule, one case per clause. */
import { describe, expect, it } from 'vitest';

import { ratedSeats, TEST_IDENTITY } from './rated.ts';

const user = (displayName: string) => ({ kind: 'user' as const, displayName });
const bot = { kind: 'bot' as const, displayName: 'Knight' };
const guest = { kind: 'guest' as const, displayName: 'Visitor' };

describe('ratedSeats', () => {
	it('needs two signed-in people', () => {
		expect(ratedSeats([user('Ada'), user('Bo')])).toBe(true);
		expect(ratedSeats([user('Ada')])).toBe(false);
		expect(ratedSeats([])).toBe(false);
	});

	it('a bot neither counts nor blocks', () => {
		expect(ratedSeats([user('Ada'), bot])).toBe(false);
		expect(ratedSeats([user('Ada'), user('Bo'), bot, bot, bot])).toBe(true);
	});

	it('a guest neither counts nor blocks', () => {
		expect(ratedSeats([user('Ada'), guest])).toBe(false);
		expect(ratedSeats([user('Ada'), user('Bo'), guest])).toBe(true);
	});

	it('a test identity unrates the match, and is not one of the two', () => {
		expect(TEST_IDENTITY.test('wp-ada')).toBe(true);
		expect(ratedSeats([user('Ada'), user('Bo'), user('wp-cy')])).toBe(false);
		expect(ratedSeats([user('Ada'), user('wpcy')])).toBe(true);
	});

	it('a game names its own test identities', () => {
		const isTest = (name: string) => name === 'Bella';
		expect(ratedSeats([user('Ada'), user('Bella')], isTest)).toBe(false);
		expect(ratedSeats([user('Ada'), user('wp-bo')], isTest)).toBe(true);
	});
});
