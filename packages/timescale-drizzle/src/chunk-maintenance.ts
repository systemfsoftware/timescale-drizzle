import { type SQL, sql, type SQLWrapper } from 'drizzle-orm'
import { bigint, boolean, integer, interval, jsonb, pgSchema, text, timestamp } from 'drizzle-orm/pg-core'
import { assertIdentifier, bindRegclass, bindRegclassArray, qualify, quoteIdent } from './emitter.js'

export type HypertableName = {
  readonly schema: string
  readonly name: string
}

declare const chunkRefBrand: unique symbol

export type ChunkRef = string & { readonly [chunkRefBrand]: true }

const informationSchema = pgSchema('timescaledb_information')

export const informationChunks = informationSchema.view('chunks', {
  hypertableSchema: text('hypertable_schema'),
  hypertableName: text('hypertable_name'),
  chunkSchema: text('chunk_schema'),
  chunkName: text('chunk_name'),
  rangeStart: timestamp('range_start', { withTimezone: true }),
  rangeEnd: timestamp('range_end', { withTimezone: true }),
  isCompressed: boolean('is_compressed'),
}).existing()

export const informationJobs = informationSchema.view('jobs', {
  jobId: integer('job_id'),
  procName: text('proc_name'),
  scheduled: boolean('scheduled'),
  config: jsonb('config'),
  hypertableSchema: text('hypertable_schema'),
  hypertableName: text('hypertable_name'),
}).existing()

export const informationDimensions = informationSchema.view('dimensions', {
  hypertableSchema: text('hypertable_schema'),
  hypertableName: text('hypertable_name'),
  columnName: text('column_name'),
  timeInterval: interval('time_interval'),
  integerInterval: bigint('integer_interval', { mode: 'number' }),
}).existing()

const qualifiedColumn = <T>(alias: string, name: string): SQL<T> =>
  sql<T>`${sql.raw(`${quoteIdent(alias)}.${quoteIdent(name)}`)}`

const aliasedRelation = (relation: string, hypertable: HypertableName): SQL =>
  sql`${sql.raw(relation)}(${bindRegclass(hypertable.schema, hypertable.name)}) AS ${sql.raw(quoteIdent(relation))}`

export function chunksDetailedSize(hypertable: HypertableName): {
  readonly from: SQL
  readonly chunkSchema: SQL<string>
  readonly chunkName: SQL<string>
  readonly tableBytes: SQL<string>
  readonly indexBytes: SQL<string>
  readonly toastBytes: SQL<string>
  readonly totalBytes: SQL<string>
  readonly nodeName: SQL<string | null>
} {
  const relation = 'chunks_detailed_size'
  return {
    from: aliasedRelation(relation, hypertable),
    chunkSchema: qualifiedColumn(relation, 'chunk_schema'),
    chunkName: qualifiedColumn(relation, 'chunk_name'),
    tableBytes: qualifiedColumn(relation, 'table_bytes'),
    indexBytes: qualifiedColumn(relation, 'index_bytes'),
    toastBytes: qualifiedColumn(relation, 'toast_bytes'),
    totalBytes: qualifiedColumn(relation, 'total_bytes'),
    nodeName: qualifiedColumn<string | null>(relation, 'node_name'),
  }
}

export function chunkColumnstoreStats(hypertable: HypertableName): {
  readonly from: SQL
  readonly chunkSchema: SQL<string>
  readonly chunkName: SQL<string>
  readonly compressionStatus: SQL<string>
  readonly beforeCompressionTableBytes: SQL<string>
  readonly beforeCompressionIndexBytes: SQL<string>
  readonly beforeCompressionToastBytes: SQL<string>
  readonly beforeCompressionTotalBytes: SQL<string>
  readonly afterCompressionTableBytes: SQL<string>
  readonly afterCompressionIndexBytes: SQL<string>
  readonly afterCompressionToastBytes: SQL<string>
  readonly afterCompressionTotalBytes: SQL<string>
  readonly nodeName: SQL<string | null>
} {
  const relation = 'chunk_columnstore_stats'
  return {
    from: aliasedRelation(relation, hypertable),
    chunkSchema: qualifiedColumn(relation, 'chunk_schema'),
    chunkName: qualifiedColumn(relation, 'chunk_name'),
    compressionStatus: qualifiedColumn(relation, 'compression_status'),
    beforeCompressionTableBytes: qualifiedColumn(relation, 'before_compression_table_bytes'),
    beforeCompressionIndexBytes: qualifiedColumn(relation, 'before_compression_index_bytes'),
    beforeCompressionToastBytes: qualifiedColumn(relation, 'before_compression_toast_bytes'),
    beforeCompressionTotalBytes: qualifiedColumn(relation, 'before_compression_total_bytes'),
    afterCompressionTableBytes: qualifiedColumn(relation, 'after_compression_table_bytes'),
    afterCompressionIndexBytes: qualifiedColumn(relation, 'after_compression_index_bytes'),
    afterCompressionToastBytes: qualifiedColumn(relation, 'after_compression_toast_bytes'),
    afterCompressionTotalBytes: qualifiedColumn(relation, 'after_compression_total_bytes'),
    nodeName: qualifiedColumn<string | null>(relation, 'node_name'),
  }
}

export function columnstorePolicyAfter(config: SQLWrapper): SQL<string | null> {
  return sql<string | null>`(${config} ->> 'compress_after')::interval`
}

export function chunkRef(chunk: { readonly schema: string; readonly name: string }): ChunkRef {
  assertIdentifier('chunk schema', chunk.schema)
  assertIdentifier('chunk', chunk.name)
  return qualify(chunk.schema, chunk.name) as ChunkRef
}

const chunkRegclass = (chunk: ChunkRef): SQL => sql`${chunk}::regclass`

export function mergeChunksConcurrently<const TChunks extends readonly [ChunkRef, ...ChunkRef[]]>(
  chunks: TChunks,
): SQL {
  return sql`CALL merge_chunks_concurrently(${bindRegclassArray(chunks)})`
}

export function compressChunk(chunk: ChunkRef): SQL {
  return sql`CALL convert_to_columnstore(${chunkRegclass(chunk)}, if_not_columnstore => true)`
}

export function recompressChunk(chunk: ChunkRef): SQL {
  return sql`CALL convert_to_columnstore(${chunkRegclass(chunk)}, if_not_columnstore => false, recompress => true)`
}

export function chunkRewriteCleanup(): SQL {
  return sql`CALL _timescaledb_functions.chunk_rewrite_cleanup()`
}

export function alterJobScheduled(jobId: number, scheduled: boolean): SQL {
  return sql`SELECT alter_job(${jobId}::integer, scheduled => ${scheduled}::boolean)`
}
