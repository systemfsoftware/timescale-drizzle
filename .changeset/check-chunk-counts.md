---
"@systemfsoftware/timescale-drizzle": minor
---

`timescale-drizzle check` fails when a hypertable keeps too many chunks.

- The steady-state chunk count is `ceil(dropAfter / chunkTimeInterval) × numberPartitions`; the limit is 500, set with `--max-chunks`.
- A hypertable with no `retention` fails unless it declares `retention: 'unbounded'`.
- A continuous aggregate is checked the same way, with its `chunkInterval` and `retention`. A continuous aggregate with no `retention` is reported as a note, not a failure, since permanent rollups are normal. It has no `'unbounded'` option.
- `expectedHistory` on an unbounded hypertable lets `check` count its chunks over that span.
