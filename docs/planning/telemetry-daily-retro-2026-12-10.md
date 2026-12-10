# The daily telemetry report: retrospective, 2026-12-10

The daily security watch (`scripts/telemetry/daily.sh`, hadoku's crontab, 06:00 Pacific)
ran from 2026-11-02 to 2026-12-10 and posted a digest to Discord every morning. The operator
closed it on 2026-12-10: it now runs **weekly** (`scripts/telemetry/weekly.sh`, Mondays) and
posts **only when something needs a look**. This is what its 39 reports said, read from
`~/.local/state/cardtable/telemetry/2026-11-02.txt` … `2026-12-10.txt` (they age out at 90 days).

## What it ran

39 runs. 14 exited 2 (`ALERT`), 2 failed (11-06: monitoring-api 500 while paging, which
c2b55e713 turned into an "incomplete" report; 11-29: the Discord post, during the tournament's
tunnel outage). The first four reports (11-02..04) predate the "Needs a look" section.

## What the alerts were

| Cause | Days | What came of it |
| --- | --- | --- |
| `seal-refused` | 9 (11-05..11-14) | All scanners and our own curl probes hitting the tunnel hostname directly, never a hole. 103d8667e (11-14) stopped alerting on refusals that never came through the edge; none has fired since. |
| critical hosting alert | 5 (11-09, 11-21, 11-22, 11-27, 11-29) | Failovers and lost matches on the claws (Forge exceptions, heartbeat loss). Real, and already posted live by the hosting alerts themselves; the report repeated them a day later. |
| stale backup | 0 | `cardtable:state-backup` succeeded every night. |
| gate breach | 0 | No anonymous caller ever reached the app. |

## What it missed

**No outage raised the alert.** Edge 5xx are listed under "Needs a look" but never counted
towards it; four of these five reports exited 0:

| Report | Edge 5xx | When |
| --- | --- | --- |
| 11-28 | 1 106 | 1 100 of them in the hour from 11-28 09:00Z |
| 11-29 | 2 925 | 11-29 12:00–14:00Z, the tournament weekend; this report alerted only for its two critical events |
| 11-30 | 6 021 | 11-29 16:00–18:00Z: the PM2 MemoryHigh stall (~17:36Z) during the tournament |
| 12-01 | 68 | all in the hour from 11-30 23:00Z |
| 12-09 | 203 | 192 of them in the hour from 12-08 22:00Z |

Nearly all are `530`, Cloudflare's "the tunnel did not answer": the server or `cloudflared` was
down or stalled while signed-in players were connected.

Outside those five, no report held more than 17 (11-07: 17, 11-27: 13), short bursts
of the kind a restart leaves. So the weekly watch
alerts at **50 or more edge 5xx on prod** in its window (`OUTAGE_5XX`, `watch.ts`), which
catches all five and none of the restarts.

## What was noise

- **`forge-flaky` warns**: 291 lines on 33 of 39 days, the largest share of "Needs a look" on
  every quiet day. They are CI's flaky shards, a work item for the findings triage, not
  something a person reads in a security digest.
- **Frame rate `DEGRADED`**: 16 lines on 8 of the 18 days since it landed (11-23), on a player
  base where one person's evening is the whole sample (prod peaked at 1–2 people in a 5-minute
  window on most days, 11 on the tournament night). Advisory, and nothing was ever acted on
  from it.
- **The anonymous spike** on 11-24/25 (33 551, then 11 945 requests) was one browser at one
  address retrying a signed-out socket against the edge's 401: the edge answered every one, so
  not a breach.
- **The digest itself**: posted every day whatever it said; on the 25 days that exited 0 it
  said nothing to act on.

## What changed

- `weekly.sh` replaces `daily.sh`: `watch.ts --hours 168 --post`, Mondays 06:00.
- `watch.ts --post` posts only when the run exits 2; a quiet week posts nothing.
- The alert also fires on an outage (`OUTAGE_5XX` edge 5xx on prod).
- Unchanged: the report file, `latest.txt`, `ALERTS`, the 36 h backup check (it still catches
  `cardtable:state-backup` not running at all, a week later at worst), and the frame rate,
  which stays advisory.
