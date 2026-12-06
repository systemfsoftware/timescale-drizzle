import { Gherkin, Given, it, makeFeature, Then, When } from '@systemfsoftware/effect-gherkin-spec'
import {
  chunkColumnstoreStats,
  chunksDetailedSize,
  columnstorePolicyAfter,
  defineExtras,
  hypertable,
  informationChunks,
  informationDimensions,
  informationJobs,
  pgExtension,
} from '@systemfsoftware/timescale-drizzle'
import { and, eq } from 'drizzle-orm'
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

const setUp = Effect.andThen(
  query(metricsTable),
  Effect.andThen(migrate, Effect.andThen(query(readings), compressAllChunks)),
)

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

const sizes = chunksDetailedSize(hypertableName)
const stats = chunkColumnstoreStats(hypertableName)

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
    after: columnstorePolicyAfter(informationJobs.config),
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
  })
