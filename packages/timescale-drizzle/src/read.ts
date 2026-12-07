import { and, Column, desc, gte, is, lt, type SQL, sql, Subquery, Table } from 'drizzle-orm'
import { type PgColumn, QueryBuilder, type SubqueryWithSelection } from 'drizzle-orm/pg-core'
import { PgExtrasError } from './errors.js'

export type TimeBounds<TTime extends PgColumn> = {
  readonly gte: TTime['_']['data'] | BoundExpression
  readonly lt: TTime['_']['data'] | BoundExpression
}

export type Latest<TRow> =
  | { readonly found: true; readonly row: TRow }
  | { readonly found: false; readonly searchedFrom: Date }

export type LatestOptions<TWindow> = {
  readonly where?: (window: TWindow) => SQL | undefined
  readonly maxLookbackChunks?: number
  readonly until?: Date
}

export type BoundExpression = SQL

export type AnyPgDatabase = { readonly select: (...args: never[]) => unknown }

export type BoundedSource = Parameters<ReturnType<QueryBuilder['select']>['from']>[0]

const DEFAULT_CHUNK_INTERVAL = '7 days'
const DEFAULT_MAX_LOOKBACK_CHUNKS = 64
const MAX_LOOKBACK_CHUNKS = 100_000
const MIN_CHUNK_INTERVAL_MS = 1
const WIDENING_FACTOR = 4
const CLOCK_SKEW_MS = 60_000
const FIRST_PROBE_INTERVALS = 2

const UNIT_MS: Record<string, number> = {
  microsecond: 0.001,
  millisecond: 1,
  second: 1000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
  month: 30 * 86_400_000,
  year: 365 * 86_400_000,
}

const UPPER_UNIT_MS: Record<string, number> = { ...UNIT_MS, month: 31 * 86_400_000, year: 366 * 86_400_000 }
const INTERVAL_PART = /(\d+(?:\.\d+)?)\s+([a-z]+)/gi
const INTERVAL_FORM = /^\s*(?:\d+(?:\.\d+)?\s+[a-z]+\s*)+$/i

export function intervalMilliseconds(interval: string, bound: 'average' | 'upper' = 'average'): number {
  if (!INTERVAL_FORM.test(interval)) throw new PgExtrasError(`Cannot read interval "${interval}"`)
  let total = 0
  for (const part of interval.matchAll(INTERVAL_PART)) {
    const word = part[2]!.toLowerCase()
    const unitName = Object.hasOwn(UNIT_MS, word) ? word : word.replace(/s$/, '')
    if (!Object.hasOwn(UNIT_MS, unitName)) throw new PgExtrasError(`Cannot read interval "${interval}"`)
    total += Number(part[1]) * (bound === 'upper' ? UPPER_UNIT_MS : UNIT_MS)[unitName]!
  }
  if (!Number.isFinite(total) || !(total > 0)) throw new PgExtrasError(`Cannot read interval "${interval}"`)
  return total
}

function dateLiteral(date: Date, columnSqlType: string): SQL {
  const type = columnSqlType.trim().toLowerCase()
  const iso = date.toISOString()
  if (type === 'date') return sql.raw(`'${iso.slice(0, 10)}'::date`)
  if (type.startsWith('timestamp') && !type.includes('with time zone')) {
    return sql.raw(`'${iso.slice(0, -1).replace('T', ' ')}'::timestamp`)
  }
  return sql.raw(`'${iso}'::timestamptz`)
}

function boundValue(bound: unknown, label: string, columnSqlType: string): unknown {
  if (bound === undefined || bound === null) {
    throw new PgExtrasError(`within(): ${label} must be a value, not ${bound === null ? 'null' : 'undefined'}`)
  }
  if (is(bound, Column) || is(bound, Table) || is(bound, Subquery)) {
    throw new PgExtrasError(`within(): ${label} must be a value or a sql expression, not a column or table`)
  }
  if (bound instanceof Date) {
    if (!Number.isFinite(bound.getTime())) throw new PgExtrasError(`within(): ${label} is an invalid date`)
    return dateLiteral(bound, columnSqlType)
  }
  if (typeof bound === 'number' && !Number.isFinite(bound)) {
    throw new PgExtrasError(`within(): ${label} is not a finite number`)
  }
  return bound
}

function assertOrdered(from: unknown, to: unknown): void {
  const first = from instanceof Date ? from.getTime() : typeof from === 'string' ? Date.parse(from) : Number.NaN
  const second = to instanceof Date ? to.getTime() : typeof to === 'string' ? Date.parse(to) : Number.NaN
  if (Number.isFinite(first) && Number.isFinite(second) && first >= second) {
    throw new PgExtrasError('within(): gte must be before lt')
  }
}

export function boundedSubquery<TAlias extends string>(
  source: BoundedSource,
  timeColumn: PgColumn,
  bounds: { gte: unknown; lt: unknown },
  alias: TAlias,
): SubqueryWithSelection<Record<string, PgColumn>, TAlias> {
  assertOrdered(bounds.gte, bounds.lt)
  const columnSqlType = timeColumn.getSQLType()
  const from = boundValue(bounds.gte, 'gte', columnSqlType)
  const to = boundValue(bounds.lt, 'lt', columnSqlType)
  return new QueryBuilder()
    .select()
    .from(source)
    .where(and(gte(timeColumn, from), lt(timeColumn, to)))
    .as(alias) as SubqueryWithSelection<Record<string, PgColumn>, TAlias>
}

type ProbeDatabase = {
  select(): {
    from(source: unknown): {
      where(filter: SQL | undefined): {
        orderBy(order: SQL): { limit(count: number): PromiseLike<unknown[]> }
      }
    }
  }
}

type AnyWindow = Record<string, PgColumn>

export function probeWindows(
  until: Date,
  chunkIntervalMs: number,
  maxLookbackChunks: number,
): { from: Date; to: Date }[] {
  const reach = chunkIntervalMs * maxLookbackChunks
  const origin = Math.trunc(until.getTime() - reach)
  const windows: { from: Date; to: Date }[] = []
  let to = Math.trunc(until.getTime())
  let width = chunkIntervalMs * FIRST_PROBE_INTERVALS
  while (to > origin) {
    const from = Math.max(Math.trunc(to - width), origin)
    if (from >= to) break
    windows.push({ from: new Date(from), to: new Date(to) })
    to = from
    width *= WIDENING_FACTOR
  }
  return windows
}

export async function latestRow<TRow>(
  db: AnyPgDatabase,
  read: {
    readonly source: BoundedSource
    readonly timeColumn: PgColumn
    readonly timeKey: string
    readonly alias: string
    readonly chunkInterval: string | null
  },
  options: LatestOptions<AnyWindow> | undefined,
): Promise<Latest<TRow>> {
  const maxLookbackChunks = options?.maxLookbackChunks ?? DEFAULT_MAX_LOOKBACK_CHUNKS
  if (!Number.isInteger(maxLookbackChunks) || maxLookbackChunks < 1 || maxLookbackChunks > MAX_LOOKBACK_CHUNKS) {
    throw new PgExtrasError(`latest(): maxLookbackChunks must be a whole number from 1 to ${MAX_LOOKBACK_CHUNKS}`)
  }
  const chunkIntervalMs = intervalMilliseconds(read.chunkInterval ?? DEFAULT_CHUNK_INTERVAL)
  if (chunkIntervalMs < MIN_CHUNK_INTERVAL_MS) {
    throw new PgExtrasError(`latest(): the chunk interval must be at least ${MIN_CHUNK_INTERVAL_MS} millisecond`)
  }
  const until = options?.until ?? new Date(Date.now() + CLOCK_SKEW_MS)
  if (!Number.isFinite(until.getTime()) || !Number.isFinite(until.getTime() - chunkIntervalMs * maxLookbackChunks)) {
    throw new PgExtrasError('latest(): until and maxLookbackChunks must give a finite time range')
  }
  const windows = options?.where === undefined
    ? [{ from: new Date(Math.trunc(until.getTime() - chunkIntervalMs * maxLookbackChunks)), to: until }]
    : probeWindows(until, chunkIntervalMs, maxLookbackChunks)
  for (const window of windows) {
    const probe = boundedSubquery(read.source, read.timeColumn, { gte: window.from, lt: window.to }, read.alias)
    const columns = probe
    const filter = options?.where?.(columns)
    const rows = await (db as ProbeDatabase)
      .select()
      .from(probe)
      .where(filter)
      .orderBy(desc(columns[read.timeKey]!))
      .limit(1)
    const row = rows[0] as TRow | undefined
    if (row !== undefined) return { found: true, row }
  }
  const searchedFrom = windows.at(-1)?.from ?? until
  return { found: false, searchedFrom }
}
