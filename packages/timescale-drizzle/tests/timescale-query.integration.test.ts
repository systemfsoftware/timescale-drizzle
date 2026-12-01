import { Gherkin, Given, it, makeFeature, Then, When } from '@systemfsoftware/effect-gherkin-spec'
import {
  filterWhere,
  first,
  generateTimestampSeries,
  interval,
  last,
  PgExtrasError,
  type PgInterval,
  timeBucket,
} from '@systemfsoftware/timescale-drizzle'
import { gt, type SQL, sql } from 'drizzle-orm'
import { boolean, integer, PgDialect, pgTable, timestamp } from 'drizzle-orm/pg-core'
import { Effect } from 'effect'
import { freshDatabase, query, timescaleServer } from './__fixtures__/database.fixture.js'

const Feature = makeFeature({ it })

const dialect = new PgDialect()

const metrics = pgTable('metrics', {
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  value: integer('value').notNull(),
  active: boolean('active').notNull(),
})

const metricsTable = `CREATE TABLE public.metrics (
  recorded_at timestamptz NOT NULL,
  value integer NOT NULL,
  active boolean NOT NULL
);`

const readings = `INSERT INTO public.metrics VALUES
  ('2024-01-01T00:02:00Z', 1, true),
  ('2024-01-01T00:07:00Z', 3, false),
  ('2024-01-01T00:52:00Z', 10, true);`

const setUp = Effect.andThen(
  query('CREATE EXTENSION IF NOT EXISTS timescaledb'),
  Effect.andThen(query(metricsTable), query(readings)),
)

const origin = new Date('2024-01-01T00:30:00.000Z')
const seriesStart = new Date('2024-01-01T00:00:00.000Z')
const seriesStop = new Date('2024-01-01T01:00:00.000Z')
const invalidDate = new Date('not a date')

const execute = <Row extends Record<string, unknown> = Record<string, unknown>>(statement: SQL) => {
  const rendered = dialect.sqlToQuery(statement)
  return query<Row>(rendered.sql, rendered.params)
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
        Given('a metrics table with three readings')('setup', () => setUp),
        When('a five-minute bucket query runs')('seen', () =>
          Effect.gen(function*() {
            const bucket = timeBucket(interval({ minutes: 5 }), metrics.recordedAt)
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
                { epoch: 1704067200, total: 1 },
                { epoch: 1704067500, total: 3 },
                { epoch: 1704070200, total: 10 },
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
        Given('a metrics table with three readings')('setup', () => setUp),
        When('a one-hour bucket query anchored half an hour into the day runs')('seen', () =>
          Effect.gen(function*() {
            const bucket = timeBucket(interval({ hours: 1 }), metrics.recordedAt, { origin })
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
      'First and last pick the value by the ordering column',
      Gherkin.Do.pipe(
        Given('a metrics table with three readings')('setup', () => setUp),
        When('first and last over the value ordered by recorded_at run')('seen', () =>
          Effect.gen(function*() {
            const statement = sql`SELECT (${first(metrics.value, metrics.recordedAt)})::int AS first_value, (${
              last(metrics.value, metrics.recordedAt)
            })::int AS last_value FROM public.metrics`
            return { rows: yield* execute(statement), query: rendered(statement) }
          })),
        Then('the earliest and latest readings win and the aggregates carry no parameters')((scope, expect) =>
          expect({ rows: scope.seen.rows, params: scope.seen.query.params }).toEqual({
            rows: [{ first_value: 1, last_value: 10 }],
            params: [],
          })
        ),
      ),
    )

    scenario(
      'A filtered first ignores the rows its condition rejects',
      Gherkin.Do.pipe(
        Given('a metrics table with three readings')('setup', () => setUp),
        When('first over the value is filtered to readings above two')('seen', () =>
          Effect.gen(function*() {
            const filtered = filterWhere(first(metrics.value, metrics.recordedAt), gt(metrics.value, 2))
            const statement = sql`SELECT (${filtered})::int AS first_value FROM public.metrics`
            return { rows: yield* execute(statement) }
          })),
        Then('the earliest reading above two wins')((scope, expect) =>
          expect(scope.seen.rows).toEqual([{ first_value: 3 }])
        ),
      ),
    )

    scenario(
      'A generated axis steps by the interval it was built with',
      Gherkin.Do.pipe(
        Given('a metrics table with three readings')('setup', () => setUp),
        When('a half-hour axis from midnight to one runs')('seen', () =>
          Effect.gen(function*() {
            const series = generateTimestampSeries(
              { start: seriesStart, stop: seriesStop, step: interval({ minutes: 30 }) },
              'bucket',
            )
            const statement =
              sql`SELECT EXTRACT(EPOCH FROM ${series.value})::float8 AS epoch FROM ${series.source} ORDER BY 1`
            return {
              epochs: (yield* execute<{ epoch: number }>(statement)).map(({ epoch }) => epoch),
              query: rendered(statement),
            }
          })),
        Then('the axis holds both endpoints and every step between them, all three values bound')(
          (scope, expect) =>
            expect({
              epochs: scope.seen.epochs,
              bindsBoundsAndStep: scope.seen.query.sql.includes(
                'generate_series($1::timestamptz, $2::timestamptz, $3::interval) as "bucket"("value")',
              ),
              params: scope.seen.query.params,
            }).toEqual({
              epochs: [1704067200, 1704069000, 1704070800],
              bindsBoundsAndStep: true,
              params: [
                '2024-01-01T00:00:00.000Z',
                '2024-01-01T01:00:00.000Z',
                '0 mons 0 days 1800000000 microseconds',
              ],
            }),
        ),
      ),
    )

    scenario(
      'An interval refuses a fractional whole field and a zero length',
      Gherkin.Do.pipe(
        Given('a fractional day is passed to interval')(
          'fractional',
          () => caughtRefusal(() => interval({ days: 2.5 })),
        ),
        Given('a zero-length hour is passed to interval')(
          'zero',
          () => caughtRefusal(() => interval({ hours: 0 })),
        ),
        Then('each refusal names the field it rejected')((scope, expect) =>
          expect({ fractional: refusal(scope.fractional), zero: refusal(scope.zero) }).toEqual({
            fractional: {
              message: 'interval(): days must be a non-negative whole number, got 2.5',
              isPgExtrasError: true,
            },
            zero: { message: 'interval(): interval must be greater than zero', isPgExtrasError: true },
          })
        ),
      ),
    )

    scenario(
      'An interval object that did not come from interval() is refused by the builders',
      Gherkin.Do.pipe(
        Given('an ad-hoc interval-shaped object is passed to timeBucket')(
          'error',
          () =>
            caughtRefusal(() =>
              timeBucket({ months: 0, days: 1, microseconds: 0 } as unknown as PgInterval, metrics.recordedAt)
            ),
        ),
        Then('the refusal names the call site and the builder to use')((scope, expect) =>
          expect(refusal(scope.error)).toEqual({
            message: 'timeBucket(): interval must be built with interval({ ... })',
            isPgExtrasError: true,
          })
        ),
      ),
    )

    scenario(
      'A generated axis refuses an invalid bound before any SQL is built',
      Gherkin.Do.pipe(
        Given('an invalid start date is passed to generateTimestampSeries')(
          'error',
          () =>
            caughtRefusal(() =>
              generateTimestampSeries(
                { start: invalidDate, stop: seriesStop, step: interval({ minutes: 30 }) },
                'bucket',
              )
            ),
        ),
        Then('the refusal names the series start')((scope, expect) =>
          expect(refusal(scope.error)).toEqual({
            message: 'series start must be a valid Date',
            isPgExtrasError: true,
          })
        ),
      ),
    )
  })
