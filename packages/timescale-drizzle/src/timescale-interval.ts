import { PgExtrasError } from './errors.js'

const BRAND: unique symbol = Symbol.for('timescale-drizzle.interval')

/**
 * The interval a TimescaleDB builder takes: a bucket width, a chunk interval,
 * or a policy offset. It is not a PostgreSQL interval value and cannot be used
 * as one; build it with {@link timescaleInterval}.
 *
 * A month and a day are not fixed durations, so the value keeps the three
 * independent fields TimescaleDB stores instead of a single count.
 */
export type TimescaleInterval = {
  readonly [BRAND]: true
  readonly months: number
  readonly days: number
  readonly microseconds: number
}

/** The structured parts {@link timescaleInterval} accepts; at least one is required. */
export type TimescaleIntervalParts = {
  readonly years?: number
  readonly months?: number
  readonly weeks?: number
  readonly days?: number
  readonly hours?: number
  readonly minutes?: number
  readonly seconds?: number
}

type RequireAtLeastOne<T> = { [K in keyof T]-?: Required<Pick<T, K>> & Partial<Omit<T, K>> }[keyof T]

const MICROSECONDS_PER_SECOND = 1_000_000
const MICROSECONDS_PER_MINUTE = 60 * MICROSECONDS_PER_SECOND
const MICROSECONDS_PER_HOUR = 60 * MICROSECONDS_PER_MINUTE

const whole = (field: string, value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new PgExtrasError(`timescaleInterval(): ${field} must be a non-negative whole number, got ${String(value)}`)
  }
  return value
}

const secondsInMicroseconds = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new PgExtrasError(
      `timescaleInterval(): seconds must be a non-negative number of whole microseconds, got ${String(value)}`,
    )
  }
  const scaled = value * MICROSECONDS_PER_SECOND
  const rounded = Math.round(scaled)
  if (!Number.isSafeInteger(rounded) || Math.abs(scaled - rounded) > 1e-6) {
    throw new PgExtrasError(
      `timescaleInterval(): seconds must be a non-negative number of whole microseconds, got ${String(value)}`,
    )
  }
  return rounded
}

const product = (left: number, right: number): number => {
  const value = left * right
  if (!Number.isSafeInteger(value)) throw new PgExtrasError('timescaleInterval(): interval is too large')
  return value
}

const sum = (left: number, right: number): number => {
  const value = left + right
  if (!Number.isSafeInteger(value)) throw new PgExtrasError('timescaleInterval(): interval is too large')
  return value
}

export function timescaleInterval(parts: RequireAtLeastOne<TimescaleIntervalParts>): TimescaleInterval {
  if (parts === null || typeof parts !== 'object') {
    throw new PgExtrasError('timescaleInterval(): parts must be an object such as { days: 7 }')
  }
  const months = sum(product(whole('years', parts.years ?? 0), 12), whole('months', parts.months ?? 0))
  const days = sum(product(whole('weeks', parts.weeks ?? 0), 7), whole('days', parts.days ?? 0))
  const microseconds = sum(
    sum(
      product(whole('hours', parts.hours ?? 0), MICROSECONDS_PER_HOUR),
      product(whole('minutes', parts.minutes ?? 0), MICROSECONDS_PER_MINUTE),
    ),
    secondsInMicroseconds(parts.seconds ?? 0),
  )
  if (months === 0 && days === 0 && microseconds === 0) {
    throw new PgExtrasError('timescaleInterval(): interval must be greater than zero')
  }
  return { [BRAND]: true, months, days, microseconds }
}

export function isTimescaleInterval(value: unknown): value is TimescaleInterval {
  return typeof value === 'object' && value !== null && (value as { readonly [BRAND]?: unknown })[BRAND] === true
}

/** Refuse a value that did not come from {@link timescaleInterval}, naming the call site. */
export function assertTimescaleInterval(value: unknown, where: string): TimescaleInterval {
  if (!isTimescaleInterval(value)) {
    throw new PgExtrasError(`${where}: interval must be built with timescaleInterval({ ... })`)
  }
  return value
}
