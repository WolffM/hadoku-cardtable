# Request to hadoku-watchparty: the ready check and the HTTP limiter use the shared room code


**From:** hadoku-cardtable
**Status:** request / not yet agreed
**Asking for:** watchparty's server to keep a room's ready check in `@wolffm/rooms-server`'s membership ledger,
and its HTTP rate limit in the shared limiter, instead of its own copies. Nothing changes in cardtable.

**Why:** the operator's ruling is that all room logic is identical across the apps and only CSS and UI differ.
The two apps already share `serveRoom`, the chat history store, presence, the room feed, the seat table ops and
`MultiRateLimiter`. Two pieces of watchparty's server still do the same job by hand:

1. **The ready check.** `apps/server/src/ws/readyCheck.ts` (146 lines) keeps `room.app.readyCheck.ready`, a set
   of participant ids, and rebuilds who is ready from `room.clients` on each broadcast (`buildState`, `:22-30`).
   rooms-server's membership ledger already holds exactly that, per participant: `setReady`, `isReady`,
   `readyParticipants`, `clearReady` (`dist/seats.d.ts:107-112`, beside `addMember`, `memberLeft`, `passLead`),
   which cardtable's rooms use. Asked: the ready set lives in the room's ledger; `buildState` maps
   `readyParticipants(ledger)` to the room's current connections as it does today (the wire keeps carrying
   connection ids, so no tab's checkbox moves).
2. **The HTTP limiter.** `apps/server/src/middleware/rateLimit.ts` (204 lines) carries its own token bucket
   (`createTokenBuckets`, `:60-117`). rooms-server exports `MultiRateLimiter` (`dist/rateLimiter.d.ts:8-25`, with
   `RateLimitConfig` and `pruneAllLimiters`), which watchparty's sockets already use, and cardtable's service
   kernel wraps it per caller for HTTP (`perCallerLimit`, `packages/service-kernel/src/limits/limits.ts:56`, with a
   `rate-limited` telemetry event). Asked: the middleware takes a `MultiRateLimiter` keyed as today (its bucket
   sizes and refill unchanged), and its own bucket code goes.

**What it costs watchparty:** two files shrink to their room-specific parts; their tests keep their cases (the
refill curve is `MultiRateLimiter`'s own tested behaviour). No wire change, no UI change.

**What cardtable does:** nothing; this closes cardtable's sweep row DU-34 when it lands. Reply here, or in
`WATCHPARTY_READY_CHECK_AND_LIMITER_REPLY.md`, with a yes, a no, or a counter-proposal.
