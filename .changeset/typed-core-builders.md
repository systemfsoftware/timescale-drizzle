---
"@systemfsoftware/timescale-drizzle": minor
---

The structured query builders take typed values only, and runtime values bind as parameters.

- `interval({ days: 7 })` returns a branded `PgInterval` built from whole parts (`years`, `months`, `weeks`, `days`, `hours`, `minutes`, `seconds`). A string, a bare object, or a fractional whole part is refused. It replaces `interval(amount, unit)` and `timeInterval(value, unit)`; `TimeInterval`, `TimeIntervalUnit` and `IntervalLiteralUnit` are removed.
- `timeBucket(interval, column, { origin })`, `first(value, time)` and `last(value, time)` take typed columns and return the column's value type. `ColumnOf<T>` ties a column to its table, so a column of another table fails to compile, and `SqlData` is replaced by `ColumnValue`.
- Intervals, origins, and series bounds bind as parameters (`$n::interval`, `$n::timestamptz`) instead of being inlined as literals. `addInterval` and `subInterval` accept a `PgInterval`, and `filterWhere` takes a boolean expression.
- SQL serialization lives in one internal emitter module; `quote` and `render-sql` are gone.
