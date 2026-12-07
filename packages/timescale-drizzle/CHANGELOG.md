# Changelog

## 0.14.0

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

`timescale-drizzle check` fails when a hypertable keeps too many chunks.

- The chunk count is `(ceil(span / chunkTimeInterval) + 1 + compressed) × numberPartitions`. The `+ 1` is the live chunk. `compressed` repeats the chunks older than the columnstore `after` interval, or all of them when a columnstore has no `after`, because each compressed chunk is a second relation. A month counts as 31 days and a year as 366 in the span, and as 30 and 365 in the chunk interval, so the estimate never undercounts. The limit is 500, set with `--max-chunks`.
- A hypertable with no `retention` fails unless it declares `retention: 'unbounded'`.
- A continuous aggregate is checked the same way, with its `chunkInterval` and `retention`. A continuous aggregate with no `retention` is reported as a note, not a failure, since permanent rollups are normal. It has no `'unbounded'` option.
- `expectedHistory` on an unbounded hypertable lets `check` count its chunks over that span.

devDependency-only bump: `dprint` 0.65.0 → 0.66.1 and `tsdown` (formatter and bundler dev tooling). No published package change.

devDependency-only bump: `@effect/tsgo`, `oxlint`, `@effect/platform-node` and `effect` (dev tooling). No published package change.

## 0.13.0

The chunk maintenance builders can read the TimescaleDB catalogue they act on, so a job lists, sizes and inspects a hypertable's chunks without hand-written TimescaleDB SQL.

- `informationChunks`, `informationJobs` and `informationDimensions` declare `timescaledb_information.chunks`, `.jobs` and `.dimensions` as existing Drizzle views (drizzle-kit generates no DDL for them), typed for TimescaleDB 2.32. A hypertable's chunks are read with their schema, name, range bounds and columnstore flag, its columnstore policy with its job id and config, and its time dimension distinguished from an integer one.
- `chunksDetailedSize({ schema, name })` and `chunkColumnstoreStats({ schema, name })` read the set-returning `chunks_detailed_size(hypertable)` and `chunk_columnstore_stats(hypertable)` functions. Each returns `from`, an aliased SQL relation Drizzle accepts in `from` and joins, plus one typed column per function output, so every chunk's size (compressed data included) and columnstore state arrive in one query. The columnstore byte counts are `null` for an uncompressed chunk.
- `columnstorePolicyAfter()` reads the columnstore policy's `compress_after` offset as text: an interval such as `7 days` on a time dimension, or an integer on an integer dimension. It reads the `informationJobs` config column itself, so select it from `informationJobs` and filter the jobs on `procName = 'policy_compression'`, since other jobs carry no `compress_after`.
- The hypertable argument binds as one quoted `regclass` parameter in both functions. TimescaleDB 2.32 exposes no public column showing a partially compressed chunk, so recompression is always safe to request.

The chunk maintenance builders can now run the TimescaleDB procedures a maintenance job calls, so merging, compressing, recompressing, cleaning up and pausing a policy need no hand-written TimescaleDB SQL.

- `chunkRef({ schema, name })` brands a chunk's quoted, qualified name. A bare string does not compile, and every procedure binds the reference as one text parameter cast to `regclass`.
- `mergeChunksConcurrently([...])` takes a tuple of two or more chunk references and renders `CALL merge_chunks_concurrently($1::regclass[])` with one array parameter, so the text is the same for any list length. TimescaleDB runs it in its own transactions: call it outside a transaction block.
- `compressChunk(chunk)` and `recompressChunk(chunk)` render `convert_to_columnstore` with its `if_not_columnstore` and `recompress` arguments, the 2.18+ columnstore API; deprecated procedure names are not rendered.
- `chunkRewriteCleanup()` clears state from an interrupted chunk rewrite through TimescaleDB's internal `_timescaledb_functions` schema.
- `alterJobScheduled(jobId, scheduled)` renders `SELECT alter_job($1::integer, scheduled => $2::boolean)` to pause and resume a policy job.

`engines.node` is now `^22.12.0 || ^24.0.0 || >=26.0.0`. Node.js 20, 21, 23 and 25, and Node.js 22.0 through 22.11, are no longer listed as supported.

The runtime query surface is TimescaleDB-only, and every runtime value binds as a parameter.

- `timeBucket(timescaleInterval({ minutes: 5 }), column, { origin })`, `first(value, time)` and `last(value, time)` remain. `timeBucket` accepts only `timestamptz`, `timestamp` and `date` columns and returns the bucket as `Date` (nullable for a nullable column); with `origin` PostgreSQL selects the timestamptz overload, which the `Date` result already reflects. `first` and `last` return the column's value type and require both columns to come from the same table.
- `timescaleInterval({ years, months, weeks, days, hours, minutes, seconds })` builds the branded interval input TimescaleDB builders take (bucket width today; chunk interval and policy offsets when those builders migrate to it). It is not a PostgreSQL interval value.
- Intervals and bucket origins bind as parameters (`$n::interval`, `$n::timestamptz`) instead of being inlined as literals. SQL serialization lives in one internal emitter module that is not exported.
- The general-purpose expression surface is removed from the public API: `greatest`, `least`, `coalesce`, `concat`, `concatWs`, `jsonbBuildObject`, `jsonbGet`, `jsonbText`, `jsonbArrayElements`, `jsonbArrayElementsText`, `interval`, `now`, `addInterval`, `subInterval`, `makeInterval`, `isDistinctFrom`, `epochSeconds`, `epochMs`, `rowNumber`, `rowKey`, `excluded`, `onConflictUpdateChanged`, `filterWhere`, `generateTimestampSeries`, `trueCondition`, `SqlInput`, `SqlData`, `InferSqlType`, `timeInterval`, `TimeInterval`, `TimeIntervalUnit` and `IntervalLiteralUnit`.

## 0.12.0

Add a runtime query-expression surface, re-exported from the package root, so consumers compose typed SQL fragments instead of raw `sql` templates: `greatest`, `least`, `coalesce`, `concat`, `concatWs`, `jsonbBuildObject` / `jsonbGet` / `jsonbText` / `jsonbArrayElements(Text)`, `interval`, `now`, `addInterval` / `subInterval`, `makeInterval`, `isDistinctFrom` (scalar and row tuple), `epochSeconds` / `epochMs`, `rowNumber`, `rowKey`, `excluded`, and `onConflictUpdateChanged`. The module's only external imports are `drizzle-orm` and `drizzle-orm/pg-core`, with no Node built-ins and no DDL or migration modules.

## 0.11.1

Pin the structured query builders' rendered SQL and interval validation without changing the release.

Render the `timeBucket` origin as a typed `timestamptz` literal so the 3-argument call binds the `origin` parameter of `time_bucket(interval, timestamptz, timezone text, origin, offset)`. The untyped literal previously bound the `timezone text` parameter and failed with `time zone "..." not recognized`.

## 0.11.0

Typed query-side builders for TimescaleDB aggregates: `timeBucket` buckets a timestamp column with a structured `timeInterval` (a positive whole number and a closed unit union, never a raw interval string) and an optional origin; `first` and `last` pick a value by a typed ordering expression; `filterWhere` adds a typed `FILTER (WHERE ...)` clause to an aggregate; aggregate results retain SQL nullability for empty groups; `generateTimestampSeries` builds a `generate_series(start, stop, step)` time axis from `Date` bounds and a structured step, returning both the lateral-join table (`source`, carrying its own table and column aliases) and the qualified bucket column (`value`) for selection and ordering; and `trueCondition` supplies the typed boolean a lateral join against a set-returning function needs.

## 0.10.0

A schema can declare the server its TimescaleDB jobs run on with `timescaleServer`, which derives the worker settings (`max_worker_processes`, `timescaledb.max_background_workers`, parallel workers, `shared_preload_libraries`) as command-line arguments. `generate`, `check` and `renderIdempotent` refuse a schema whose declared policies could never start under its server, and `timescaleServerDrift` compares a running server's settings with the declaration. `PgExtras` gains a `servers` list.

Rewrite the npm README: current requirements and compatibility, usage examples, and a common errors section quoting the messages the library throws. No code changes.

## 0.9.0

Renamed from `@systemfsoftware/drizzle-pg-extras` to `@systemfsoftware/timescale-drizzle`, to match the repository. Install and import the new name; the old package gets no further releases.

- The command is `timescale-drizzle generate` and `timescale-drizzle check`.
- Generated migration files say `-- Generated by timescale-drizzle` in their header.
- Partition conversion errors start with `timescale-drizzle:`.

The API names (`defineExtras`, `PgExtras`, `PgExtrasError`) and the `_pg-extras.json` snapshot file are unchanged.

## 0.8.0

Declare views and grants, and move to drizzle 1.0.

- `viewDefinition(view, { query })` creates a Drizzle `pgView(...).existing()` from a raw query, in dependency order, and drops and creates it with its readers, comments, and grants when the query changes.
- `pgGrant({ to, on, privileges, onlyIfRoleExists })` grants on tables, views, functions, and schemas, optionally only where the role exists, and revokes what is removed.
- `pgFunction` takes a `schema`, `inout`, `variadic`, and `out` arguments, argument defaults, and `RETURNS TABLE` or `SETOF` results.
- A hypertable declared on a drizzle table accepts a column in a `uniqueIndex` as covering its partition key.
- A damaged `_pg-extras.json` is refused with its path in the message.
- Every statement in an up or down file ends with a semicolon, so the file also runs whole in `psql`.

Breaking: drizzle-orm and drizzle-kit `>=1.0.0-rc.6` and Node.js 20.19 are now required. The drizzle-kit 0.x journal layout and the `migrations.prefix` setting are no longer written; a folder kit 0.x wrote is refused before anything is written, with the advice to run `drizzle-kit up`.

Order continuous aggregates by the relation their query reads, so a child never renders before its parent even when `source` is omitted.

## 0.7.0

Continuous aggregates now accept `refreshPolicies`, `columnstore`, `columnstorePolicy`, and `retention`. Refresh policies render `add_continuous_aggregate_policy` with the declared windows, schedule, timezone, initial start, tiered data, batch limits, and newest-first option; a policy-set change removes the old policy and re-adds the declared set. Aggregate columnstore renders `ALTER MATERIALIZED VIEW ... SET (enable_columnstore, segmentby, orderby)`, its policy renders `CALL add_columnstore_policy`, and retention renders `add_retention_policy`. `createdBefore` and `dropCreatedBefore` are rejected on an aggregate.

The license is now Apache-2.0. `NOTICE` retains the MIT grant for code published under the earlier license.

Add `continuousAggregate()` for TimescaleDB continuous aggregates. Declare the materialized view with `pgMaterializedView(...).existing()`, pass its SELECT, and optionally its source hypertable or aggregate, real-time setting, chunk interval, and group-index setting. `generate` writes `CREATE MATERIALIZED VIEW ... WITH (timescaledb.continuous) ... WITH NO DATA`, rebuilds on a definition change, alters real-time and chunk interval in place, orders stacked aggregates parent-first and drops child-first, and keeps comments through rebuilds. A source table cannot be removed in the same change as its aggregate; a parent aggregate with a declared child cannot be rebuilt in one step.

The hypertable config now uses the current TimescaleDB columnstore vocabulary: `compression`, `compressionPolicy`, and `compressAfter` are replaced by `columnstore`, `columnstorePolicy`, and `after`. The emitted SQL uses `timescaledb.enable_columnstore`, `timescaledb.segmentby`, `timescaledb.orderby`, `add_columnstore_policy`, and `convert_to_rowstore`. Old snapshots still read. `create_hypertable` now uses `by_range` and a separate `add_dimension(..., by_hash(...))`, so `migrateData` cannot be combined with a space partition. Retention accepts `dropCreatedBefore`, and both policies accept `scheduleInterval`, `initialStart`, and `timezone`. `createDefaultIndexes: false` omits create_hypertable's default index.

Hypertables now accept `columnstore.sparseIndex` with `bloom` and `minmax` entries, validated against the documented restrictions and rendered into `timescaledb.sparse_index`. They also accept `reorder`, which names an index for `add_reorder_policy` and is removed or replaced when the declaration changes.

## Unreleased

- Turning off compression on a hypertable no longer fails once chunks are compressed. The generated SQL (in a down file, or when `compression` is removed from a declaration) now decompresses every compressed chunk before it switches compression off, because TimescaleDB refuses the switch while any chunk is compressed. On a large hypertable this rewrites the data, so allow for the time and disk space.

## 0.6.0

Drizzle 1.0 support, for [#6](https://github.com/Robertpaschal/drizzle-pg-extras/issues/6).

- Works with `drizzle-orm` and `drizzle-kit` 1.0 (tested on `1.0.0-rc.5`) as well as 0.x. The peer ranges now admit 1.0 prereleases.
- Internals that moved in 1.0 go through a small compatibility layer: `Casing` and `CasingCache` (gone from `drizzle-orm` / `drizzle-orm/casing`), `PgDialect`'s `casing` option, `PgArray` (now `dimensions` on the column), and the untyped `column.table`. `withComment()` accepts 1.0 column builders, which no longer extend `ColumnBuilder` at runtime.
- drizzle-kit 1.0 folders: the new migration's `snapshot.json` is an empty `diff` chained through `prevIds`, the same thing `drizzle-kit generate --custom` writes, instead of a copy of the previous snapshot. The folder name always sorts after the last one, even within the same second, so kit never reports two base snapshots.
- An empty migrations folder follows the installed drizzle-kit: folder-per-migration for 1.0, the journal for 0.x.
- CI runs the suite against drizzle 0.x on Node 18 and 22, and against the 1.0 release candidate on Node 22.

## 0.5.0

TimescaleDB hypertables, for [drizzle-orm#2962](https://github.com/drizzle-team/drizzle-orm/issues/2962).

- `hypertable()` appends `create_hypertable(..., if_not_exists => TRUE)` for a table drizzle-kit already created. Optional `chunkTimeInterval`, `partitioningColumn` / `numberPartitions`, and `migrateData`.
- Optional compression settings, `add_retention_policy`, and `add_compression_policy`.
- `pgExtension("timescaledb")` is required. `generate` throws if it is not in the schema.
- Continuous aggregates are not generated. This is a community package, not an official Timescale or Drizzle release.
- `_pg-extras.json` from 0.4.0 still loads. Hypertable keys are added the next time a migration is written.

## 0.4.0

The rest of `CREATE TRIGGER`, for [drizzle-orm#843](https://github.com/drizzle-team/drizzle-orm/issues/843) and the deferrable trigger case in [drizzle-orm#1429](https://github.com/drizzle-team/drizzle-orm/issues/1429).

- `constraint: true`, or `{ deferrable, initially, from }`, emits `CREATE CONSTRAINT TRIGGER`. `initially: "deferred"` requires `deferrable: true`. `from` is the referenced table. Postgres has no `OR REPLACE` for these, so a new or changed constraint trigger is `DROP TRIGGER IF EXISTS` plus create. Its comment is written again when the trigger is replaced.
- `referencing: { oldTable, newTable }` emits `REFERENCING OLD TABLE AS ... NEW TABLE AS ...` on an `AFTER` trigger, for one event, at row or statement level.
- `WHEN` and `UPDATE OF` were already emitted. They are now rejected at declaration when Postgres would reject them: `INSTEAD OF`, a statement `WHEN` that reads `OLD` or `NEW`, an `INSERT` `WHEN` that reads `OLD`, and a `DELETE` `WHEN` that reads `NEW`.
- `INSTEAD OF` accepts a `pgView()`. `BEFORE` and `AFTER` on a view must be `forEach: "statement"`. Materialized views cannot have triggers.
- `enabled: false` appends `ALTER TABLE ... DISABLE TRIGGER`. Turning it back on emits `ENABLE TRIGGER` without recreating the trigger. `CREATE OR REPLACE` enables a trigger, so a definition change that stays disabled emits `DISABLE` again.
- `_pg-extras.json` from 0.3.0 still loads. A trigger comment stored there still clears with `COMMENT ON TRIGGER ... IS NULL`.

## 0.3.0

Comments for the rest of the objects in [drizzle-orm#886](https://github.com/drizzle-team/drizzle-orm/issues/886).

- `withComment` and `commentOn` now cover enums, views, materialized views, `pgFunction` functions, triggers, and extensions.
- `withComment` on an index, unique index, `unique`, `check`, `primaryKey`, or `foreignKey` builder emits `COMMENT ON INDEX` or `COMMENT ON CONSTRAINT`. Put it inside the table extra-config callback.
- Removing a comment emits `COMMENT … IS NULL`. If the object itself was dropped, that statement is omitted.
- The statements are idempotent. A later `drizzle-kit generate` still reports no schema changes.
- `_pg-extras.json` from 0.1.0 and 0.2.0 still loads.

## 0.2.0

Declarative Postgres partitioning, for [drizzle-orm#2854](https://github.com/drizzle-team/drizzle-orm/issues/2854).

- `partitionedTable()` declares a `RANGE`, `LIST`, or `HASH` parent. The table stays in the Drizzle schema. `generate` converts the empty table drizzle-kit created and refuses to run when the table has rows.
- `pgPartition()` creates a child: `FOR VALUES FROM/TO`, `IN`, `WITH (MODULUS, REMAINDER)`, or `DEFAULT`.
- `pgAttachPartition()` and `pgDetachPartition()` attach and detach an existing table.
- Postgres 14 or newer. `generate` and `drizzle-kit migrate` only. `drizzle-kit push` is not supported.
- `_pg-extras.json` from 0.1.0 still loads. Partition keys are added the next time a migration is written.

## 0.1.0

Initial release. Functions, triggers, table and column comments, and extensions, written as drizzle-kit migrations.
