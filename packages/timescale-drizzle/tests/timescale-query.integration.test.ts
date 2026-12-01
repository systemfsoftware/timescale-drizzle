import { Gherkin, Given, it, makeFeature, Then, When } from '@systemfsoftware/effect-gherkin-spec'
import {
  first,
  last,
  PgExtrasError,
  timeBucket,
  type TimescaleInterval,
  timescaleInterval,
} from '@systemfsoftware/timescale-drizzle'
import { type SQL, sql } from 'drizzle-orm'
import { date, integer, PgDialect, pgTable, timestamp } from 'drizzle-orm/pg-core'
import { Effect } from 'effect'
import { Database, DatabaseFailed, freshDatabase, query, timescaleServer } from './__fixtures__/database.fixture.js'

const Feature = makeFeature({ it })

const dialect = new PgDialect()

const metrics = pgTable('metrics', {
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  value: integer('value').notNull(),
})

const days = pgTable('days', {
  day: date('day').notNull(),
})

const stamps = pgTable('stamps', {
  stamp: timestamp('stamp').notNull(),
})

const schema = `CREATE TABLE public.metrics (
  recorded_at timestamptz NOT NULL,
  value integer NOT NULL
);
CREATE TABLE public.days (day date NOT NULL);
CREATE TABLE public.stamps (stamp timestamp NOT NULL);`

const readings = `INSERT INTO public.metrics VALUES
  ('2024-01-01T00:07:00Z', 10),
  ('2024-01-01T00:02:00Z', 3),
  ('2024-01-01T00:52:00Z', 1);
INSERT INTO public.days VALUES ('2024-01-02'), ('2024-01-01');
INSERT INTO public.stamps VALUES ('2024-01-01T02:00:00'), ('2024-01-01T00:02:00');`

const setUp = Effect.andThen(
  query('CREATE EXTENSION IF NOT EXISTS timescaledb'),
  Effect.andThen(query(schema), query(readings)),
)

const origin = new Date('2024-01-01T00:30:00.000Z')
const dayOrigin = new Date('2024-01-01T12:00:00.000Z')

const execute = <Row extends Record<string, unknown> = Record<string, unknown>>(statement: SQL) => {
  const rendered = dialect.sqlToQuery(statement)
  return query<Row>(rendered.sql, rendered.params)
}

const executeInUtc = <Row extends Record<string, unknown> = Record<string, unknown>>(statement: SQL) => {
  const rendered = dialect.sqlToQuery(statement)
  return Effect.flatMap(Database, ({ pool }) =>
    Effect.tryPromise({
      try: async () => {
        const client = await pool.connect()
        try {
          await client.query('BEGIN')
          await client.query(`SET LOCAL TIME ZONE 'UTC'`)
          return (await client.query<Row>(rendered.sql, rendered.params)).rows
        } finally {
          await client.query('ROLLBACK')
          client.release()
        }
      },
      catch: (cause) => new DatabaseFailed({ step: 'query in UTC', cause }),
    }))
}

const rendered = (statement: SQL) => {
  const query = dialect.sqlToQuery(statement)
  return { sql: query.sql, params: query.params }
}

const caughtRefusal = (run: () => unknown): Effect.Effect<Error, never, never> =>
  Effect.suspend(() => {
    try {
      run()
      return Effect.die(new Error('expected the call to be refused, but it was accepted'))
    } catch (cause) {
      return Effect.succeed(cause instanceof Error ? cause : new Error(String(cause)))
    }
  })

const refusal = (error: Error) => ({ message: error.message, isPgExtrasError: error instanceof PgExtrasError })

Feature('Typed TimescaleDB builders execute against a real server', { timeout: 240_000 })
  .live('a real TimescaleDB booted in a microVM')
  .withLayer(timescaleServer)
  .withScenarioLayer(freshDatabase)
  .body(({ scenario }) => {
    scenario(
      'A five-minute bucket floors each reading to its window and binds the interval',
      Gherkin.Do.pipe(
        Given('a metrics table whose readings were inserted out of time order')('setup', () => setUp),
        When('a five-minute bucket query runs')('seen', () =>
          Effect.gen(function*() {
            const bucket = timeBucket(timescaleInterval({ minutes: 5 }), metrics.recordedAt)
            const statement =
              sql`SELECT EXTRACT(EPOCH FROM ${bucket})::float8 AS epoch, sum(value)::int AS total FROM public.metrics GROUP BY 1 ORDER BY 1`
            return {
              rows: yield* execute(statement),
              query: rendered(statement),
            }
          })),
        Then('each reading lands on the five-minute boundary and the interval binds as one parameter')(
          (scope, expect) =>
            expect({
              rows: scope.seen.rows,
              bindsInterval: scope.seen.query.sql.includes('time_bucket($1::interval'),
              inlinesInterval: scope.seen.query.sql.includes('mons'),
              params: scope.seen.query.params,
            }).toEqual({
              rows: [
                { epoch: 1704067200, total: 3 },
                { epoch: 1704067500, total: 10 },
                { epoch: 1704070200, total: 1 },
              ],
              bindsInterval: true,
              inlinesInterval: false,
              params: ['0 mons 0 days 300000000 microseconds'],
            }),
        ),
      ),
    )

    scenario(
      'An origin anchors the buckets on the declared grid',
      Gherkin.Do.pipe(
        Given('a metrics table whose readings were inserted out of time order')('setup', () => setUp),
        When('a one-hour bucket query anchored half an hour into the day runs')('seen', () =>
          Effect.gen(function*() {
            const bucket = timeBucket(timescaleInterval({ hours: 1 }), metrics.recordedAt, { origin })
            const statement = sql`SELECT EXTRACT(EPOCH FROM ${bucket})::float8 AS epoch FROM public.metrics ORDER BY 1`
            return {
              epochs: (yield* execute<{ epoch: number }>(statement)).map(({ epoch }) => epoch),
              query: rendered(statement),
            }
          })),
        Then('the readings sort into the 23:30 and 00:30 buckets, and the origin binds as timestamptz')(
          (scope, expect) =>
            expect({
              epochs: scope.seen.epochs,
              bindsOrigin: scope.seen.query.sql.includes('$2::timestamptz'),
              params: scope.seen.query.params,
            }).toEqual({
              epochs: [1704065400, 1704065400, 1704069000],
              bindsOrigin: true,
              params: ['0 mons 0 days 3600000000 microseconds', '2024-01-01T00:30:00.000Z'],
            }),
        ),
      ),
    )

    scenario(
      'A bucket with an origin on a date column returns timestamptz buckets',
      Gherkin.Do.pipe(
        Given('a days table with two dates')('setup', () => setUp),
        When('a one-day bucket query anchored at noon runs in UTC')('seen', () =>
          Effect.gen(function*() {
            const bucket = timeBucket(timescaleInterval({ days: 1 }), days.day, { origin: dayOrigin })
            const statement = sql`SELECT ${bucket} AS bucket FROM public.days ORDER BY 1`
            return {
              values: (yield* executeInUtc<{ bucket: Date }>(statement)).map(({ bucket }) => bucket.toISOString()),
              query: rendered(statement),
            }
          })),
        Then('each date lands in the timestamptz bucket its noon anchor defines')((scope, expect) =>
          expect({
            values: scope.seen.values,
            bindsOrigin: scope.seen.query.sql.includes('time_bucket($1::interval, "days"."day", $2::timestamptz)'),
          }).toEqual({
            values: ['2023-12-31T12:00:00.000Z', '2024-01-01T12:00:00.000Z'],
            bindsOrigin: true,
          })
        ),
      ),
    )

    scenario(
      'A bucket with an origin on a timestamp column returns timestamptz buckets',
      Gherkin.Do.pipe(
        Given('a stamps table with two timestamps')('setup', () => setUp),
        When('a one-hour bucket query anchored half an hour into the day runs in UTC')(
          'seen',
          () =>
            Effect.gen(function*() {
              const bucket = timeBucket(timescaleInterval({ hours: 1 }), stamps.stamp, { origin })
              const statement = sql`SELECT ${bucket} AS bucket FROM public.stamps ORDER BY 1`
              return {
                values: (yield* executeInUtc<{ bucket: Date }>(statement)).map(({ bucket }) => bucket.toISOString()),
                query: rendered(statement),
              }
            }),
        ),
        Then('the timestamps are bucketed in UTC and the origin binds as timestamptz')((scope, expect) =>
          expect({
            values: scope.seen.values,
            bindsOrigin: scope.seen.query.sql.includes('time_bucket($1::interval, "stamps"."stamp", $2::timestamptz)'),
          }).toEqual({
            values: ['2023-12-31T23:30:00.000Z', '2024-01-01T01:30:00.000Z'],
            bindsOrigin: true,
          })
        ),
      ),
    )

    scenario(
      'First and last pick the value by the ordering column',
      Gherkin.Do.pipe(
        Given('a metrics table whose readings were inserted out of time order')('setup', () => setUp),
        When('first and last over the value ordered by recorded_at run, and again over an empty group')(
          'seen',
          () =>
            Effect.gen(function*() {
              const statement = sql`SELECT (${first(metrics.value, metrics.recordedAt)})::int AS first_value, (${
                last(metrics.value, metrics.recordedAt)
              })::int AS last_value FROM public.metrics`
              const empty = sql`SELECT (${first(metrics.value, metrics.recordedAt)})::int AS first_value, (${
                last(metrics.value, metrics.recordedAt)
              })::int AS last_value FROM public.metrics WHERE recorded_at >= TIMESTAMPTZ '2025-01-01'`
              return {
                rows: yield* execute(statement),
                empty: yield* execute(empty),
                query: rendered(statement),
              }
            }),
        ),
        Then('the earliest and latest readings win, not the minimum and maximum, and an empty group is null')(
          (scope, expect) =>
            expect({
              rows: scope.seen.rows,
              empty: scope.seen.empty,
              params: scope.seen.query.params,
            }).toEqual({
              rows: [{ first_value: 3, last_value: 1 }],
              empty: [{ first_value: null, last_value: null }],
              params: [],
            }),
        ),
      ),
    )

    scenario(
      'A Timescale interval refuses a fractional whole field and a zero length',
      Gherkin.Do.pipe(
        Given('a fractional day is passed to timescaleInterval')(
          'fractional',
          () => caughtRefusal(() => timescaleInterval({ days: 2.5 })),
        ),
        Given('a zero-length hour is passed to timescaleInterval')(
          'zero',
          () => caughtRefusal(() => timescaleInterval({ hours: 0 })),
        ),
        Then('each refusal names the field it rejected')((scope, expect) =>
          expect({ fractional: refusal(scope.fractional), zero: refusal(scope.zero) }).toEqual({
            fractional: {
              message: 'timescaleInterval(): days must be a non-negative whole number, got 2.5',
              isPgExtrasError: true,
            },
            zero: { message: 'timescaleInterval(): interval must be greater than zero', isPgExtrasError: true },
          })
        ),
      ),
    )

    scenario(
      'An interval object that did not come from timescaleInterval() is refused by the builders',
      Gherkin.Do.pipe(
        Given('an ad-hoc interval-shaped object is passed to timeBucket')(
          'error',
          () =>
            caughtRefusal(() =>
              timeBucket(
                { months: 0, days: 1, microseconds: 0 } as unknown as TimescaleInterval,
                metrics.recordedAt,
              )
            ),
        ),
        Then('the refusal names the call site and the builder to use')((scope, expect) =>
          expect(refusal(scope.error)).toEqual({
            message: 'timeBucket(): interval must be built with timescaleInterval({ ... })',
            isPgExtrasError: true,
          })
        ),
      ),
    )
  })
