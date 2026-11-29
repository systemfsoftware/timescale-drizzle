---
"@systemfsoftware/timescale-drizzle": minor
---

A hypertable is read through a time bound, so one query cannot plan every chunk.

- `hypertable()` returns a declaration that is not a Drizzle table, so `db.select().from(hypertable)` does not compile. Its `table` and the aggregate's `view` properties are gone.
- `hypertable.within({ gte, lt })` returns a Drizzle subquery that filters `time >= gte AND time < lt`, with each Date bound written into the SQL as a literal typed to the time column.
- `hypertable.latest(db, { where, maxLookbackChunks, until })` finds the newest row with probes that widen from the chunk interval, and returns `{ found, row }` or `{ found: false, searchedFrom }`.
- `hypertable.unsafeUnbounded()` returns the plain table for migrations and admin code.
- `latest` without `where` reads the whole lookback in one query. `maxLookbackChunks` is at most 100,000, and an interval below 1 ms is refused.
- `hypertableRelation` and `continuousAggregateView` are exported from the package root.
- `hypertable.insert(db, values)`, `hypertable.update(db)` and `hypertable.delete(db)` write through the table, so application code needs no Drizzle table.
- `@systemfsoftware/timescale-drizzle/drizzle-kit` exports `hypertableTable(hypertable)`, for a drizzle-kit schema file that exports the table.
- `continuousAggregate(view, { bucketColumn })` adds the same `within` and `unsafeUnbounded` to an aggregate. `bucketColumn` must be a date or timestamp column.

Breaking: read `hypertable.table` and `aggregate.view` through your own Drizzle table and view.
