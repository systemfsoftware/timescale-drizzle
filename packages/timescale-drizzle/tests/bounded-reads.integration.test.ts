import { Gherkin, Given, it, makeFeature, Then, When } from '@systemfsoftware/effect-gherkin-spec'
import { defineExtras, hypertable, pgExtension } from '@systemfsoftware/timescale-drizzle'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'
import { Effect } from 'effect'
import type { Pool } from 'pg'
import {
  Database,
  freshDatabase,
  generated,
  migrated,
  query,
  timescaleServer,
} from './__fixtures__/database.fixture.js'

const Feature = makeFeature({ it })
const timescale = pgExtension('timescaledb')

const readings = pgTable('readings', {
  time: timestamp('time', { withTimezone: true }).notNull(),
  symbol: text('symbol').notNull(),
  v: integer('v').notNull(),
}, (t) => [primaryKey({ columns: [t.time, t.symbol] })])

const readingsTable = `CREATE TABLE public.readings (
  time timestamptz NOT NULL,
  symbol text NOT NULL,
  v integer NOT NULL,
  PRIMARY KEY (time, symbol)
);`

const readingsRows = `INSERT INTO public.readings VALUES
  ('2026-01-01 10:00:00+00', 'a', 1),
  ('2026-01-02 10:00:00+00', 'a', 2),
  ('2026-01-03 10:00:00+00', 'a', 3),
  ('2026-01-04 10:00:00+00', 'a', 4);`

const readingsHypertable = hypertable(readings, {
  timeColumn: readings.time,
  chunkTimeInterval: '1 day',
  retention: { dropAfter: '6 months' },
})

const readingsExtras = defineExtras({
  extensions: [timescale],
  tables: [readings],
  hypertables: [readingsHypertable],
})

const withDrizzle = <A>(run: (db: NodePgDatabase, pool: Pool) => Promise<A>) =>
  Effect.flatMap(Database, ({ pool }) => Effect.promise(() => run(drizzle({ client: pool }), pool)))

const planChunks = (plan: readonly string[]) =>
  [...new Set(plan.join('\n').match(/_hyper_\d+_\d+_chunk/g) ?? [])].sort()

Feature('Reading a hypertable through a time bound and latest', { timeout: 240_000 })
  .live('a real TimescaleDB booted in a microVM')
  .withLayer(timescaleServer)
  .withScenarioLayer(freshDatabase)
  .body(({ scenario }) => {
    scenario(
      'A bounded read plans only the chunks in its window, and latest finds the newest row or nothing',
      Gherkin.Do.pipe(
        Given('a readings hypertable with one day chunks and four days of rows')('setup', () =>
          Effect.andThen(
            query(readingsTable),
            Effect.andThen(generated(readingsExtras, 'readings'), Effect.andThen(migrated, query(readingsRows))),
          )),
        When('a window from the second day to the fourth day is planned and latest reads the table')(
          'seen',
          () =>
            withDrizzle(async (db, pool) => {
              const window = readingsHypertable.within({
                gte: new Date('2026-01-02T00:00:00Z'),
                lt: new Date('2026-01-04T00:00:00Z'),
              })
              const select = db.select().from(window).toSQL()
              const plan = await pool.query(`EXPLAIN (COSTS OFF) ${select.sql}`, [...select.params])
              const inWindow = await pool.query<{ c: string }>(
                `SELECT show_chunks('readings', newer_than => '2026-01-02T00:00:00Z'::timestamptz, older_than => '2026-01-04T00:00:00Z'::timestamptz)::text AS c`,
              )
              const all = await pool.query<{ c: string }>(`SELECT show_chunks('readings')::text AS c`)
              const newest = await readingsHypertable.latest(db, {
                until: new Date('2026-01-05T00:00:00Z'),
                maxLookbackChunks: 10,
              })
              const none = await readingsHypertable.latest(db, {
                until: new Date('2030-01-01T00:00:00Z'),
                maxLookbackChunks: 3,
              })
              return {
                planned: planChunks(plan.rows.map((row) => String(Object.values(row)[0]))),
                inWindow: planChunks(inWindow.rows.map((row) => row.c)),
                total: all.rows.length,
                newest: newest.found ? { found: true, v: newest.row.v } : { found: false },
                none: none.found ? { found: true } : { found: false, searchedFrom: none.searchedFrom.toISOString() },
              }
            }),
        ),
        Then('only the two chunks of the window are planned, and latest returns the fourth day or nothing')((
          s,
          expect,
        ) =>
          expect({
            planned: s.seen.planned,
            windowChunks: s.seen.inWindow.length,
            total: s.seen.total,
            newest: s.seen.newest,
            none: s.seen.none,
          }).toEqual({
            planned: s.seen.inWindow,
            windowChunks: 2,
            total: 4,
            newest: { found: true, v: 4 },
            none: { found: false, searchedFrom: '2029-12-29T00:00:00.000Z' },
          })
        ),
      ),
    )
  })
