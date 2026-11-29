---
"@systemfsoftware/timescale-drizzle": minor
---

`timescale-drizzle check` fails when a hypertable keeps too many chunks.

- The chunk count is `(ceil(span / chunkTimeInterval) + 1 + compressed) × numberPartitions`. The `+ 1` is the live chunk. `compressed` repeats the chunks older than the columnstore `after` interval, or all of them when a columnstore has no `after`, because each compressed chunk is a second relation. A month counts as 31 days and a year as 366 in the span, and as 30 and 365 in the chunk interval, so the estimate never undercounts. The limit is 500, set with `--max-chunks`.
- A hypertable with no `retention` fails unless it declares `retention: 'unbounded'`.
- A continuous aggregate is checked the same way, with its `chunkInterval` and `retention`. A continuous aggregate with no `retention` is reported as a note, not a failure, since permanent rollups are normal. It has no `'unbounded'` option.
- `expectedHistory` on an unbounded hypertable lets `check` count its chunks over that span.
