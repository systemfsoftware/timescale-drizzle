---
"@systemfsoftware/timescale-drizzle": minor
---

The runtime query surface is TimescaleDB-only, and every runtime value binds as a parameter.

- `timeBucket(timescaleInterval({ minutes: 5 }), column, { origin })`, `first(value, time)` and `last(value, time)` remain. `timeBucket` accepts only `timestamptz`, `timestamp` and `date` columns and returns the bucket as `Date` (nullable for a nullable column); with `origin` PostgreSQL selects the timestamptz overload, which the `Date` result already reflects. `first` and `last` return the column's value type and require both columns to come from the same table.
- `timescaleInterval({ years, months, weeks, days, hours, minutes, seconds })` builds the branded interval input TimescaleDB builders take (bucket width today; chunk interval and policy offsets when those builders migrate to it). It is not a PostgreSQL interval value.
- Intervals and bucket origins bind as parameters (`$n::interval`, `$n::timestamptz`) instead of being inlined as literals. SQL serialization lives in one internal emitter module that is not exported.
- The general-purpose expression surface is removed from the public API: `greatest`, `least`, `coalesce`, `concat`, `concatWs`, `jsonbBuildObject`, `jsonbGet`, `jsonbText`, `jsonbArrayElements`, `jsonbArrayElementsText`, `interval`, `now`, `addInterval`, `subInterval`, `makeInterval`, `isDistinctFrom`, `epochSeconds`, `epochMs`, `rowNumber`, `rowKey`, `excluded`, `onConflictUpdateChanged`, `filterWhere`, `generateTimestampSeries`, `trueCondition`, `SqlInput`, `SqlData`, `InferSqlType`, `timeInterval`, `TimeInterval`, `TimeIntervalUnit` and `IntervalLiteralUnit`.
