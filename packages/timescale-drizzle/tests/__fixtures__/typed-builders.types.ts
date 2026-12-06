import {
  alterJobScheduled,
  chunkColumnstoreStats,
  type ChunkRef,
  chunkRef,
  chunkRewriteCleanup,
  chunksDetailedSize,
  columnstorePolicyAfter,
  compressChunk,
  first,
  informationChunks,
  informationDimensions,
  informationJobs,
  last,
  mergeChunksConcurrently,
  recompressChunk,
  timeBucket,
  timescaleInterval,
} from '@systemfsoftware/timescale-drizzle'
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

const maintenanceHypertable = { schema: 'public', name: 'metrics' }
const detailedSize = chunksDetailedSize(maintenanceHypertable)
const columnstoreStats = chunkColumnstoreStats(maintenanceHypertable)

export const sizeRelation: SQL = detailedSize.from
export const statsRelation: SQL = columnstoreStats.from
export const chunkTotalBytes: SQL<string> = detailedSize.totalBytes
export const chunkNodeName: SQL<string | null> = detailedSize.nodeName
export const compressionStatus: SQL<string> = columnstoreStats.compressionStatus
export const afterCompressionBytes: SQL<string | null> = columnstoreStats.afterCompressionTotalBytes

export const policyAfter: SQL<string | null> = columnstorePolicyAfter()

type Equals<A, B> = (<S>() => S extends A ? 1 : 2) extends (<S>() => S extends B ? 1 : 2) ? true : false
type ColumnData<T extends { readonly _: { readonly data: unknown; readonly notNull: boolean } }> =
  T['_']['notNull'] extends true ? T['_']['data'] : T['_']['data'] | null

type ChunkRangeStart = (typeof informationChunks.rangeStart)['_']['data']
export const chunkRangeStartIsDate: Equals<ColumnData<typeof informationChunks.rangeStart>, Date | null> = true

type JobId = (typeof informationJobs.jobId)['_']['data']
export const jobIdIsNumber: Equals<JobId, number> = true

export const beforeCompressionBytesNullable: Equals<
  typeof columnstoreStats.beforeCompressionTotalBytes,
  SQL<string | null>
> = true

export const timeIntervalIsText: Equals<ColumnData<typeof informationDimensions.timeInterval>, string | null> = true

// @ts-expect-error chunk range bounds are Dates, not strings
export const chunkRangeStartText: string = null as unknown as NonNullable<ChunkRangeStart>

// @ts-expect-error the chunks view declares only the columns the maintenance reads
export const noChunkSizeColumn = informationChunks.totalBytes

// @ts-expect-error the jobs view declares no schedule interval column
export const noJobScheduleInterval = informationJobs.scheduleInterval

// @ts-expect-error the policy offset is an interval, read as text
export const policyAfterNumber: SQL<number> = columnstorePolicyAfter()

const chunkA = chunkRef({ schema: 'public', name: 'metrics_1' })
const chunkB = chunkRef({ schema: 'public', name: 'metrics_2' })
const chunkC = chunkRef({ schema: 'public', name: 'metrics_3' })

export const chunkReference: ChunkRef = chunkA
export const mergedChunks: SQL = mergeChunksConcurrently([chunkA, chunkB, chunkC])
export const compressedChunk: SQL = compressChunk(chunkA)
export const recompressedChunk: SQL = recompressChunk(chunkA)
export const cleanedUpRewrite: SQL = chunkRewriteCleanup()
export const pausedJob: SQL = alterJobScheduled(7, false)

// @ts-expect-error a merge takes at least two chunk references
mergeChunksConcurrently([])

// @ts-expect-error merging a single chunk is refused by TimescaleDB
mergeChunksConcurrently([chunkA])

// @ts-expect-error a bare string is not a chunk reference
mergeChunksConcurrently(['public.metrics_1'])

// @ts-expect-error procedures take chunk references, not table names
compressChunk('public.metrics')

// @ts-expect-error recompression takes a chunk reference
recompressChunk('public.metrics')

// @ts-expect-error a chunk reference comes from chunkRef()
chunkRef('public.metrics')

// @ts-expect-error a job id is a number
alterJobScheduled('7', false)
