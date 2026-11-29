/*
 * A delay any `setTimeout` on this server can actually hold.
 *
 * Node keeps a timer's delay in a 32-bit signed integer. A longer one is not
 * rounded down or refused: it is **clamped to 1 ms**, with a
 * `TimeoutOverflowWarning` on stderr, so a timer meant for weeks away fires on
 * the next tick — the opposite of what the caller asked for. Prod and PPE
 * warned `TimeoutOverflowWarning: 7776000000 does not fit into a 32-bit signed
 * integer. Timeout duration was set to 1.` four or five times per boot, which
 * was a closed room's 90-day chat wipe happening immediately
 * (`room/serve.ts`'s `CHAT_RETENTION_MS` reaching `@hadoku/rooms-server`'s own
 * `setTimeout` through `roomLifeMs`).
 *
 * So every delay computed from a retention, a lifetime or a TTL — anything
 * that can outgrow 24.8 days — goes through `timerDelay` on its way to a
 * timer. Capping it makes the timer LATE at worst; not capping it makes it
 * immediate, which is a different behaviour entirely.
 */

/** The longest delay `setTimeout` keeps as given: 2^31 - 1 ms, a shade under 24.9 days. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** `ms` as a delay a timer keeps: never negative, never absent, never past what a 32-bit int holds. */
export function timerDelay(ms: number): number {
	if (!Number.isFinite(ms) || ms <= 0) return 0;
	return Math.min(Math.floor(ms), MAX_TIMER_DELAY_MS);
}
