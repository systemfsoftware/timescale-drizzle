import { type ColumnOf, filterWhere, first, interval, last, timeBucket } from '@systemfsoftware/timescale-drizzle'
import type { SQL } from 'drizzle-orm'
import { boolean, date, integer, pgTable, timestamp } from 'drizzle-orm/pg-core'

const metrics = pgTable('metrics', {
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  value: integer('value').notNull(),
  active: boolean('active').notNull(),
})

const otherMetrics = pgTable('other_metrics', {
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  value: integer('value').notNull(),
})

const dated = pgTable('dated', {
  day: date('day').notNull(),
})

export const bucket: SQL<Date> = timeBucket(interval({ minutes: 5 }), metrics.recordedAt)
export const dayBucket: SQL<string> = timeBucket(interval({ days: 1 }), dated.day)
export const firstValue: SQL<number | null> = first(metrics.value, metrics.recordedAt)
export const lastValue: SQL<number | null> = last(metrics.value, metrics.recordedAt)
export const filtered: SQL<number | null> = filterWhere(first(metrics.value, metrics.recordedAt), metrics.active)

export const metricColumn: ColumnOf<typeof metrics> = metrics.value

// @ts-expect-error a column of another table is not a ColumnOf<typeof metrics>
export const foreignColumn: ColumnOf<typeof metrics> = otherMetrics.value

// @ts-expect-error a string is not a PgInterval
timeBucket('5 minutes', metrics.recordedAt)

// @ts-expect-error only interval() produces a PgInterval
timeBucket({ months: 0, days: 1, microseconds: 0 }, metrics.recordedAt)

// @ts-expect-error interval parts are numbers
interval({ days: '7' })

// @ts-expect-error a string is not a column
timeBucket(interval({ days: 1 }), 'recorded_at')

// @ts-expect-error a column of another table cannot order a first aggregate
first(metrics.value, otherMetrics.recordedAt)

// @ts-expect-error a column of another table cannot be the aggregated value
last(otherMetrics.value, metrics.recordedAt)

// @ts-expect-error a string is not a column
first('value', metrics.recordedAt)

// @ts-expect-error a string is not a boolean expression
filterWhere(first(metrics.value, metrics.recordedAt), 'value > 2')
