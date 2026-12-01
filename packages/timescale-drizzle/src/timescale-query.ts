import { type SQL, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { columnTable } from './compat.js'
import { bindInterval, bindTimestamp } from './emitter.js'
import { PgExtrasError } from './errors.js'
import { assertTimescaleInterval, type TimescaleInterval } from './timescale-interval.js'

type BucketValue<TColumn extends AnyPgColumn> = TColumn['_']['notNull'] extends true ? Date : Date | null

type TimeBucketColumn = AnyPgColumn & {
  readonly _: { readonly dataType: 'object date' | 'string timestamp' | 'string date' }
}

const sameTable = (value: AnyPgColumn, time: AnyPgColumn, where: string): void => {
  const valueTable = columnTable(value)
  const timeTable = columnTable(time)
  if (valueTable === undefined || timeTable === undefined || valueTable !== timeTable) {
    throw new PgExtrasError(`${where}: value and time columns must belong to the same table`)
  }
}

export function timeBucket<const TColumn extends TimeBucketColumn>(
  bucketWidth: TimescaleInterval,
  column: TColumn,
  options?: { readonly origin?: Date },
): SQL<BucketValue<TColumn>> {
  const width = bindInterval(assertTimescaleInterval(bucketWidth, 'timeBucket()'))
  if (options?.origin === undefined) {
    return sql<BucketValue<TColumn>>`time_bucket(${width}, ${column})`
  }
  const origin = bindTimestamp(options.origin, 'bucket origin')
  return sql<BucketValue<TColumn>>`time_bucket(${width}, ${column}, ${origin})`
}

export function first<
  const TValue extends AnyPgColumn,
  TTime extends AnyPgColumn & { readonly _: { readonly tableName: TValue['_']['tableName'] } },
>(value: TValue, time: TTime): SQL<TValue['_']['data'] | null> {
  sameTable(value, time, 'first()')
  return sql<TValue['_']['data'] | null>`first(${value}, ${time})`
}

export function last<
  const TValue extends AnyPgColumn,
  TTime extends AnyPgColumn & { readonly _: { readonly tableName: TValue['_']['tableName'] } },
>(value: TValue, time: TTime): SQL<TValue['_']['data'] | null> {
  sameTable(value, time, 'last()')
  return sql<TValue['_']['data'] | null>`last(${value}, ${time})`
}
