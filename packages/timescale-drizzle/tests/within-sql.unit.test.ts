import { hypertable } from '@systemfsoftware/timescale-drizzle'
import { it } from '@systemfsoftware/vitest'
import { date, integer, PgDialect, pgTable, QueryBuilder, timestamp } from 'drizzle-orm/pg-core'

const events = pgTable('m', {
  time: timestamp('time', { withTimezone: true }).notNull(),
  v: integer('v').notNull(),
})
const local = pgTable('l', {
  time: timestamp('time').notNull(),
  v: integer('v').notNull(),
})
const days = pgTable('d', {
  day: date('day', { mode: 'date' }).notNull(),
  v: integer('v').notNull(),
})

const dialect = new PgDialect()
const render = (source: unknown) => dialect.sqlToQuery(new QueryBuilder().select().from(source as never).getSQL())

const refusalOf = (run: () => unknown): string => {
  try {
    run()
    return 'no error'
  } catch (error) {
    return (error as Error).message
  }
}

const from = new Date('2026-01-01T00:00:00Z')
const to = new Date('2026-01-02T00:00:00Z')

it('renders a timestamptz bound as a timestamptz literal', function*({ expect }) {
  const window = hypertable(events, { timeColumn: events.time }).within({ gte: from, lt: to })
  yield* expect(render(window)).toEqual({
    sql:
      `select "time", "v" from (select "time", "v" from "m" where (("m"."time" >= '2026-01-01T00:00:00.000Z'::timestamptz) and ("m"."time" < '2026-01-02T00:00:00.000Z'::timestamptz))) "m"`,
    params: [],
  })
})

it('renders a timestamp bound as a naive timestamp literal', function*({ expect }) {
  const window = hypertable(local, { timeColumn: local.time }).within({ gte: from, lt: to })
  yield* expect(render(window).sql).toEqual(
    `select "time", "v" from (select "time", "v" from "l" where (("l"."time" >= '2026-01-01 00:00:00.000'::timestamp) and ("l"."time" < '2026-01-02 00:00:00.000'::timestamp))) "l"`,
  )
})

it('renders a date bound as a date literal', function*({ expect }) {
  const window = hypertable(days, { timeColumn: days.day }).within({ gte: from, lt: to })
  yield* expect(render(window).sql).toEqual(
    `select "day", "v" from (select "day", "v" from "d" where (("d"."day" >= '2026-01-01'::date) and ("d"."day" < '2026-01-02'::date))) "d"`,
  )
})

it('refuses a column bound', function*({ expect }) {
  const ht = hypertable(events, { timeColumn: events.time })
  yield* expect(refusalOf(() => ht.within({ gte: events.time as never, lt: to }))).toEqual(
    'within(): gte must be a value or a sql expression, not a column or table',
  )
})

it('refuses a table bound', function*({ expect }) {
  const ht = hypertable(events, { timeColumn: events.time })
  yield* expect(refusalOf(() => ht.within({ gte: from, lt: events as never }))).toEqual(
    'within(): lt must be a value or a sql expression, not a column or table',
  )
})

it('refuses a subquery bound', function*({ expect }) {
  const ht = hypertable(events, { timeColumn: events.time })
  const subquery = new QueryBuilder().select().from(events).as('s')
  yield* expect(refusalOf(() => ht.within({ gte: subquery as never, lt: to }))).toEqual(
    'within(): gte must be a value or a sql expression, not a column or table',
  )
})

it('refuses an undefined bound', function*({ expect }) {
  const ht = hypertable(events, { timeColumn: events.time })
  yield* expect(refusalOf(() => ht.within({ gte: undefined as never, lt: to }))).toEqual(
    'within(): gte must be a value, not undefined',
  )
})

it('refuses a null bound', function*({ expect }) {
  const ht = hypertable(events, { timeColumn: events.time })
  yield* expect(refusalOf(() => ht.within({ gte: from, lt: null as never }))).toEqual(
    'within(): lt must be a value, not null',
  )
})

it('refuses an invalid Date bound', function*({ expect }) {
  const ht = hypertable(events, { timeColumn: events.time })
  yield* expect(refusalOf(() => ht.within({ gte: new Date('not a date'), lt: to }))).toEqual(
    'within(): gte is an invalid date',
  )
})
