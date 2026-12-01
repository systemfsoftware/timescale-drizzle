import { type AnyColumn, type SQL, sql } from 'drizzle-orm'
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core'
import { columnTable } from './compat.js'
import { assertIdentifier, bindInterval, bindTimestamp, quoteIdent } from './emitter.js'
import { PgExtrasError } from './errors.js'
import type { SqlInput } from './expressions.js'
import { assertPgInterval, type PgInterval } from './interval.js'

export type ColumnOf<TTable extends PgTable> = AnyPgColumn & {
  readonly _: { readonly tableName: TTable['_']['name'] }
}

type TableNamed<TName extends string> = PgTable & { readonly _: { readonly name: TName } }

export type ColumnValue<TColumn extends AnyColumn> = TColumn['_']['notNull'] extends true ? TColumn['_']['data']
  : TColumn['_']['data'] | null

const sameTable = (value: AnyPgColumn, time: AnyPgColumn, where: string): void => {
  const valueTable = columnTable(value)
  const timeTable = columnTable(time)
  if (valueTable !== undefined && timeTable !== undefined && valueTable !== timeTable) {
    throw new PgExtrasError(`${where}: value and time columns must belong to the same table`)
  }
}

export function timeBucket<
  TTable extends PgTable,
  const TColumn extends ColumnOf<TTable>,
>(
  bucket: PgInterval,
  column: TColumn,
  options?: { readonly origin?: Date },
): SQL<ColumnValue<TColumn>> {
  const width = bindInterval(assertPgInterval(bucket, 'timeBucket()'))
  const origin = options?.origin === undefined ? undefined : bindTimestamp(options.origin, 'bucket origin')
  return origin === undefined
    ? sql<ColumnValue<TColumn>>`time_bucket(${width}, ${column})`
    : sql<ColumnValue<TColumn>>`time_bucket(${width}, ${column}, ${origin})`
}

export function first<
  const TValue extends AnyPgColumn,
  TTime extends ColumnOf<TableNamed<TValue['_']['tableName']>>,
>(value: TValue, time: TTime): SQL<ColumnValue<TValue> | null> {
  sameTable(value, time, 'first()')
  return sql<ColumnValue<TValue> | null>`first(${value}, ${time})`
}

export function last<
  const TValue extends AnyPgColumn,
  TTime extends ColumnOf<TableNamed<TValue['_']['tableName']>>,
>(value: TValue, time: TTime): SQL<ColumnValue<TValue> | null> {
  sameTable(value, time, 'last()')
  return sql<ColumnValue<TValue> | null>`last(${value}, ${time})`
}

export function filterWhere<T>(expression: SQL<T>, condition: SQL | SqlInput<boolean>): SQL<T | null> {
  return sql<T | null>`${expression} FILTER (WHERE ${condition})`
}

export type TimestampSeriesConfig = {
  readonly start: Date
  readonly stop: Date
  readonly step: PgInterval
}

/**
 * A generated time axis. `source` is the set-returning table for a lateral
 * join, carrying both table and column aliases in its body because the pinned
 * Drizzle renderer drops an `SQL.Aliased` chunk's body in FROM or JOIN;
 * `value` is the qualified bucket column for selection and ordering. Join
 * `source` with {@link trueCondition} as the join condition.
 */
export type TimestampSeries = {
  readonly source: SQL
  readonly value: SQL<Date>
}

export function generateTimestampSeries(config: TimestampSeriesConfig, alias: string): TimestampSeries {
  assertIdentifier('series alias', alias)
  const start = bindTimestamp(config.start, 'series start')
  const stop = bindTimestamp(config.stop, 'series stop')
  const step = bindInterval(assertPgInterval(config.step, 'generateTimestampSeries()'))
  const quotedAlias = quoteIdent(alias)
  return {
    source: sql`generate_series(${start}, ${stop}, ${step}) as ${sql.raw(quotedAlias)}("value")`,
    value: sql<Date>`${sql.raw(quotedAlias)}."value"`,
  }
}

export function trueCondition(): SQL<boolean> {
  return sql<boolean>`TRUE`
}
