import { Gherkin, Given, it, makeFeature, Then, When } from '@systemfsoftware/effect-gherkin-spec'
import {
  alterJobScheduled,
  chunkColumnstoreStats,
  type ChunkRef,
  chunkRef,
  chunkRewriteCleanup,
  chunksDetailedSize,
  columnstorePolicyAfter,
  compressChunk,
  defineExtras,
  hypertable,
  informationChunks,
  informationDimensions,
  informationJobs,
  mergeChunksConcurrently,
  pgExtension,
  recompressChunk,
} from '@systemfsoftware/timescale-drizzle'
import { and, eq, type SQL, sql } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { integer, PgDialect, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'
import { Effect } from 'effect'
import {
  Database,
  DatabaseFailed,
  freshDatabase,
  generated,
  migrated,
  query,
  timescaleServer,
} from './__fixtures__/database.fixture.js'

const Feature = makeFeature({ it })

const dialect = new PgDialect()

const timescale = pgExtension('timescaledb')

const metrics = pgTable('metrics', {
  time: timestamp('time', { withTimezone: true }).notNull(),
  deviceId: text('device_id').notNull(),
  value: integer('value').notNull(),
}, (t) => [primaryKey({ columns: [t.time, t.deviceId] })])

const metricsHypertable = hypertable(metrics, {
  timeColumn: metrics.time,
  chunkTimeInterval: '1 day',
  columnstore: {},
  columnstorePolicy: { after: '7 days' },
})

const readings = `INSERT INTO public.metrics VALUES
  (now(), 'a', 1),
  (now() - interval '1 day', 'a', 2),
  (now() - interval '2 days', 'a', 3);`

const metricsTable = `CREATE TABLE public.metrics (
  time timestamptz NOT NULL,
  device_id text NOT NULL,
  value integer NOT NULL,
  PRIMARY KEY (time, device_id)
);`

const migrate = Effect.andThen(
  generated(
    defineExtras({ extensions: [timescale], tables: [metrics], hypertables: [metricsHypertable] }),
    'chunk_maintenance',
  ),
  migrated,
)

const compressAllChunks = Effect.flatMap(
  query(`SELECT show_chunks('public.metrics', older_than => now() + interval '2 days')::text AS chunk`),
  (chunks) => Effect.forEach(chunks, ({ chunk }) => query('CALL convert_to_columnstore($1::regclass)', [chunk])),
)

const seed = Effect.andThen(query(metricsTable), Effect.andThen(migrate, query(readings)))

const setUp = Effect.andThen(seed, compressAllChunks)

const withDb = <A>(run: (db: NodePgDatabase) => Promise<A>) =>
  Effect.flatMap(
    Database,
    ({ pool }) =>
      Effect.tryPromise({
        try: () => run(drizzle({ client: pool })),
        catch: (cause) => new DatabaseFailed({ step: 'drizzle query', cause }),
      }),
  )

const hypertableName = { schema: 'public', name: 'metrics' }

const sampleA = chunkRef({ schema: 'public', name: 'chunk_a' })
const sampleB = chunkRef({ schema: 'public', name: 'chunk_b' })
const sampleC = chunkRef({ schema: 'public', name: 'chunk_c' })
const quotedChunk = chunkRef({ schema: 'pub"lic', name: 'ch"unk' })

const statement = (value: SQL) => dialect.sqlToQuery(value)

const sizes = chunksDetailedSize(hypertableName)
const stats = chunkColumnstoreStats(hypertableName)

const chunkRows = (db: NodePgDatabase) =>
  db.select({
    chunkSchema: informationChunks.chunkSchema,
    chunkName: informationChunks.chunkName,
    rangeStart: informationChunks.rangeStart,
    rangeEnd: informationChunks.rangeEnd,
    isCompressed: informationChunks.isCompressed,
  })
    .from(informationChunks)
    .where(and(eq(informationChunks.hypertableSchema, 'public'), eq(informationChunks.hypertableName, 'metrics')))
    .orderBy(informationChunks.rangeStart)

const chunkReferences = (rows: readonly { chunkSchema: string | null; chunkName: string | null }[]): ChunkRef[] =>
  rows.map((row) => chunkRef({ schema: row.chunkSchema!, name: row.chunkName! }))

const nonEmptyMergeList = (references: readonly ChunkRef[]): readonly [ChunkRef, ChunkRef, ...ChunkRef[]] => {
  const first = references[0] as ChunkRef | undefined
  const second = references[1] as ChunkRef | undefined
  if (first === undefined || second === undefined) throw new Error('a merge needs two chunks')
  return [first, second, ...references.slice(2)]
}

const columnstoreJob = (db: NodePgDatabase) =>
  db.select({ jobId: informationJobs.jobId, scheduled: informationJobs.scheduled })
    .from(informationJobs)
    .where(eq(informationJobs.procName, 'policy_compression'))

const metricCount = async (db: NodePgDatabase): Promise<number> => {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(metrics)
  return row?.count ?? 0
}

const chunkSelection = (db: NodePgDatabase) =>
  db.select({
    chunkSchema: informationChunks.chunkSchema,
    chunkName: informationChunks.chunkName,
    rangeStart: informationChunks.rangeStart,
    rangeEnd: informationChunks.rangeEnd,
    isCompressed: informationChunks.isCompressed,
    totalBytes: sizes.totalBytes,
    compressionStatus: stats.compressionStatus,
  })
    .from(informationChunks)
    .innerJoin(
      sizes.from,
      and(eq(sizes.chunkSchema, informationChunks.chunkSchema), eq(sizes.chunkName, informationChunks.chunkName)),
    )
    .innerJoin(
      stats.from,
      and(eq(stats.chunkSchema, informationChunks.chunkSchema), eq(stats.chunkName, informationChunks.chunkName)),
    )
    .orderBy(informationChunks.rangeStart)

const ascendingDates = (rows: readonly { readonly rangeStart: Date | null }[]) =>
  rows.every((row, index) =>
    index === 0 || (rows[index - 1]?.rangeStart?.getTime() ?? 0) < (row.rangeStart?.getTime() ?? 0)
  )

const policySelection = (db: NodePgDatabase) =>
  db.select({
    jobId: informationJobs.jobId,
    scheduled: informationJobs.scheduled,
    after: columnstorePolicyAfter(),
  })
    .from(informationJobs)
    .where(eq(informationJobs.procName, 'policy_compression'))

const dimensionSelection = (db: NodePgDatabase) =>
  db.select({
    columnName: informationDimensions.columnName,
    timeInterval: informationDimensions.timeInterval,
    integerInterval: informationDimensions.integerInterval,
  })
    .from(informationDimensions)
    .where(
      and(eq(informationDimensions.hypertableSchema, 'public'), eq(informationDimensions.hypertableName, 'metrics')),
    )

const rendering = {
  size: dialect.sqlToQuery(sizes.from),
  stats: dialect.sqlToQuery(stats.from),
}

const joinedRelationSql = (renderedSql: string) => [
  renderedSql.includes(`chunks_detailed_size($1::regclass) AS "chunks_detailed_size"`),
  renderedSql.includes(`chunk_columnstore_stats($2::regclass) AS "chunk_columnstore_stats"`),
]

Feature('Chunk maintenance catalogue declarations execute against a real server', { timeout: 240_000 })
  .live('a real TimescaleDB booted in a microVM')
  .withLayer(timescaleServer)
  .withScenarioLayer(freshDatabase)
  .body(({ scenario }) => {
    scenario(
      'A hypertable lists its chunks with sizes and columnstore stats in one query',
      Gherkin.Do.pipe(
        Given('a hypertable whose three day chunks sit in the columnstore')('setup', () => setUp),
        When('the chunks view joins to both set-returning size and stats functions')(
          'seen',
          () =>
            withDb(async (db) => {
              const selection = chunkSelection(db)
              return { rendered: selection.toSQL(), rows: await selection }
            }),
        ),
        Then('each chunk appears once in range order with a size and the columnstore state')(
          (scope, expect) =>
            expect({
              count: scope.seen.rows.length,
              inRangeOrder: ascendingDates(scope.seen.rows),
              boundsAreDates: scope.seen.rows.every((row) =>
                row.rangeStart instanceof Date && row.rangeEnd instanceof Date
              ),
              sized: scope.seen.rows.every((row) => Number(row.totalBytes) > 0),
              states: scope.seen.rows.map((row) => row.isCompressed && row.compressionStatus === 'Compressed'),
              fragments: [rendering.size.sql, rendering.size.params, rendering.stats.sql, rendering.stats.params],
              relationSql: joinedRelationSql(scope.seen.rendered.sql),
              relationParams: scope.seen.rendered.params,
            }).toEqual({
              count: 3,
              inRangeOrder: true,
              boundsAreDates: true,
              sized: true,
              states: [true, true, true],
              fragments: [
                'chunks_detailed_size($1::regclass) AS "chunks_detailed_size"',
                ['"public"."metrics"'],
                'chunk_columnstore_stats($1::regclass) AS "chunk_columnstore_stats"',
                ['"public"."metrics"'],
              ],
              relationSql: [true, true],
              relationParams: ['"public"."metrics"', '"public"."metrics"'],
            }),
        ),
      ),
    )

    scenario(
      'The columnstore policy and the time dimension read through the jobs and dimensions views',
      Gherkin.Do.pipe(
        Given('a hypertable whose three day chunks sit in the columnstore')('setup', () => setUp),
        When('the columnstore policy job and the time dimension are read')(
          'seen',
          () => withDb(async (db) => ({ policy: await policySelection(db), dimension: await dimensionSelection(db) })),
        ),
        Then('the policy exposes its job id and interval offset, and the dimension is the time column')(
          (scope, expect) =>
            expect({
              policies: scope.seen.policy.length,
              jobIds: scope.seen.policy.map((job) => typeof job.jobId),
              scheduled: scope.seen.policy.map((job) => job.scheduled),
              offsets: scope.seen.policy.map((job) => job.after),
              dimensions: scope.seen.dimension.length,
              columns: scope.seen.dimension.map((dimension) => dimension.columnName),
              timeIntervals: scope.seen.dimension.map((dimension) => dimension.timeInterval),
              integerIntervals: scope.seen.dimension.map((dimension) => dimension.integerInterval),
            }).toEqual({
              policies: 1,
              jobIds: ['number'],
              scheduled: [true],
              offsets: ['7 days'],
              dimensions: 1,
              columns: ['time'],
              timeIntervals: ['1 day'],
              integerIntervals: [null],
            }),
        ),
      ),
    )

    scenario(
      'Procedures merge compressed chunks and pause and resume the columnstore policy job',
      Gherkin.Do.pipe(
        Given('a hypertable whose three one-day chunks are still in the rowstore')('setup', () => seed),
        When('the job pauses, the chunks compress, merge, recompress, clean up and the job resumes')(
          'seen',
          () =>
            withDb(async (db) => {
              const jobs = await columnstoreJob(db)
              const policy = jobs[0] as (typeof jobs)[number] | undefined
              if (policy === undefined || policy.jobId === null) throw new Error('no columnstore policy job')
              const jobId = policy.jobId

              const before = await chunkRows(db)
              const references = chunkReferences(before)
              const rendered = {
                mergeTwo: statement(mergeChunksConcurrently([sampleA, sampleB])),
                mergeThree: statement(mergeChunksConcurrently([sampleA, sampleB, sampleC])),
                compress: statement(compressChunk(sampleA)),
                recompress: statement(recompressChunk(sampleA)),
                cleanup: statement(chunkRewriteCleanup()),
                pause: statement(alterJobScheduled(7, false)),
                resume: statement(alterJobScheduled(7, true)),
                quoted: statement(compressChunk(quotedChunk)),
              }

              await db.execute(alterJobScheduled(jobId, false))
              const paused = (await columnstoreJob(db))[0]?.scheduled

              for (const reference of references) await db.execute(compressChunk(reference))
              const compressed = await chunkRows(db)
              const countBeforeMerge = await metricCount(db)

              await db.execute(mergeChunksConcurrently(nonEmptyMergeList(references)))
              const merged = await chunkRows(db)
              const countAfterMerge = await metricCount(db)
              if (merged.length !== 1) throw new Error('merge left more than one chunk')
              const single = merged[0] as (typeof merged)[number]
              if (single.chunkSchema === null || single.chunkName === null) throw new Error('merged chunk is unnamed')
              await db.execute(recompressChunk(chunkRef({ schema: single.chunkSchema, name: single.chunkName })))
              await db.execute(chunkRewriteCleanup())

              const compression = await db.select({ status: stats.compressionStatus })
                .from(stats.from)
                .where(eq(stats.chunkName, single.chunkName))

              await db.execute(alterJobScheduled(jobId, true))
              const resumed = (await columnstoreJob(db))[0]?.scheduled

              return {
                paused,
                resumed,
                before,
                compressed,
                merged,
                countBeforeMerge,
                countAfterMerge,
                compression: compression.map((row) => row.status),
                rendered,
              }
            }),
        ),
        Then('the three compressed chunks become one spanning chunk, rows survive and the job resumes')(
          (scope, expect) => {
            const beforeStart = scope.seen.before[0]?.rangeStart?.getTime() ?? 0
            const beforeEnd = scope.seen.before[scope.seen.before.length - 1]?.rangeEnd?.getTime() ?? 0
            const mergedStart = scope.seen.merged[0]?.rangeStart?.getTime() ?? -1
            const mergedEnd = scope.seen.merged[0]?.rangeEnd?.getTime() ?? -1
            return expect({
              paused: scope.seen.paused,
              resumed: scope.seen.resumed,
              chunkCounts: [scope.seen.before.length, scope.seen.compressed.length, scope.seen.merged.length],
              compressedAll: scope.seen.compressed.every((row) => row.isCompressed),
              spansTheThreeDays: mergedStart === beforeStart && mergedEnd === beforeEnd && mergedEnd > mergedStart,
              rows: [scope.seen.countBeforeMerge, scope.seen.countAfterMerge],
              compression: scope.seen.compression,
              rendered: scope.seen.rendered,
            }).toEqual({
              paused: false,
              resumed: true,
              chunkCounts: [3, 3, 1],
              compressedAll: true,
              spansTheThreeDays: true,
              rows: [3, 3],
              compression: ['Compressed'],
              rendered: {
                mergeTwo: {
                  sql: 'CALL merge_chunks_concurrently($1::regclass[])',
                  params: [['"public"."chunk_a"', '"public"."chunk_b"']],
                },
                mergeThree: {
                  sql: 'CALL merge_chunks_concurrently($1::regclass[])',
                  params: [['"public"."chunk_a"', '"public"."chunk_b"', '"public"."chunk_c"']],
                },
                compress: {
                  sql: 'CALL convert_to_columnstore($1::regclass, if_not_columnstore => true)',
                  params: ['"public"."chunk_a"'],
                },
                recompress: {
                  sql: 'CALL convert_to_columnstore($1::regclass, if_not_columnstore => false, recompress => true)',
                  params: ['"public"."chunk_a"'],
                },
                cleanup: { sql: 'CALL _timescaledb_functions.chunk_rewrite_cleanup()', params: [] },
                pause: { sql: 'SELECT alter_job($1::integer, scheduled => $2::boolean)', params: [7, false] },
                resume: { sql: 'SELECT alter_job($1::integer, scheduled => $2::boolean)', params: [7, true] },
                quoted: {
                  sql: 'CALL convert_to_columnstore($1::regclass, if_not_columnstore => true)',
                  params: ['"pub""lic"."ch""unk"'],
                },
              },
            })
          },
        ),
      ),
    )
  })
