import { first, last, timeBucket, timescaleInterval } from '@systemfsoftware/timescale-drizzle'
import type { SQL } from 'drizzle-orm'
import { date, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

const metrics = pgTable('metrics', {
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  value: integer('value').notNull(),
  label: text('label').notNull(),
})

const otherMetrics = pgTable('other_metrics', {
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  value: integer('value').notNull(),
})

const dated = pgTable('dated', {
  day: date('day').notNull(),
})

const origin = new Date('2024-01-01T00:00:00.000Z')

export const bucket: SQL<Date> = timeBucket(timescaleInterval({ minutes: 5 }), metrics.recordedAt)
export const dayBucket: SQL<Date> = timeBucket(timescaleInterval({ days: 1 }), dated.day)
export const originBucket: SQL<Date> = timeBucket(timescaleInterval({ hours: 1 }), metrics.recordedAt, { origin })
export const dayOriginBucket: SQL<Date> = timeBucket(timescaleInterval({ days: 1 }), dated.day, { origin })
export const firstValue: SQL<number | null> = first(metrics.value, metrics.recordedAt)
export const lastValue: SQL<number | null> = last(metrics.value, metrics.recordedAt)

// @ts-expect-error a string is not a Timescale interval
timeBucket('5 minutes', metrics.recordedAt)

// @ts-expect-error only timescaleInterval() produces a TimescaleInterval
timeBucket({ months: 0, days: 1, microseconds: 0 }, metrics.recordedAt)

// @ts-expect-error interval parts are numbers
timescaleInterval({ days: '7' })

// @ts-expect-error a string is not a column
timeBucket(timescaleInterval({ days: 1 }), 'recorded_at')

// @ts-expect-error a text column is not a time_bucket subject
timeBucket(timescaleInterval({ minutes: 5 }), metrics.label)

// @ts-expect-error an integer column takes an integer bucket width, not an interval
timeBucket(timescaleInterval({ minutes: 5 }), metrics.value)

// @ts-expect-error a column of another table cannot order a first aggregate
first(metrics.value, otherMetrics.recordedAt)

// @ts-expect-error a column of another table cannot be the aggregated value
last(otherMetrics.value, metrics.recordedAt)

// @ts-expect-error a string is not a column
first('value', metrics.recordedAt)
