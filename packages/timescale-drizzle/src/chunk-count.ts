import type { ContinuousAggregateDeclaration, HypertableDeclaration } from './defs.js'
import { hypertableRelation, tableIdentity } from './defs.js'
import { PgExtrasError } from './errors.js'
import { intervalMilliseconds } from './read.js'

export const DEFAULT_MAX_CHUNKS = 500
const DEFAULT_CHUNK_INTERVAL = '7 days'

export type ChunkRetention =
  | { readonly kind: 'retained'; readonly span: string }
  | { readonly kind: 'unbounded'; readonly expectedHistory: string | null }
  | { readonly kind: 'undeclared'; readonly blocking: true; readonly unboundedDeclarable: true }
  | { readonly kind: 'undeclared'; readonly blocking: false; readonly unboundedDeclarable: false }

export type ChunkedTable = {
  readonly table: string
  readonly chunkTimeInterval: string | null
  readonly numberPartitions: number | null
  readonly retention: ChunkRetention
  readonly columnstore: boolean
  readonly compressAfter: string | null
}

export type ChunkCountFinding =
  | { readonly kind: 'tooManyChunks'; readonly table: string; readonly chunks: number; readonly max: number }
  | {
    readonly kind: 'noRetention'
    readonly table: string
    readonly blocking: boolean
    readonly unboundedDeclarable: boolean
  }
  | { readonly kind: 'unboundedTooLong'; readonly table: string; readonly chunks: number; readonly max: number }
  | { readonly kind: 'unboundedUnknown'; readonly table: string }

function hypertableRetention(hypertable: HypertableDeclaration): ChunkRetention {
  const span = hypertable.retention?.dropAfter ?? hypertable.retention?.dropCreatedBefore ?? null
  if (span !== null) return { kind: 'retained', span }
  if (hypertable.unboundedRetention) return { kind: 'unbounded', expectedHistory: hypertable.expectedHistory }
  return { kind: 'undeclared', blocking: true, unboundedDeclarable: true }
}

export function hypertableChunks(hypertable: HypertableDeclaration): ChunkedTable {
  const identity = tableIdentity(hypertableRelation(hypertable))
  return {
    table: `${identity.schema}.${identity.name}`,
    chunkTimeInterval: hypertable.chunkTimeInterval,
    numberPartitions: hypertable.numberPartitions,
    retention: hypertableRetention(hypertable),
    columnstore: hypertable.columnstore !== null,
    compressAfter: hypertable.columnstorePolicy?.after ?? null,
  }
}

export function continuousAggregateChunks(aggregate: ContinuousAggregateDeclaration): ChunkedTable {
  const span = aggregate.retention?.dropAfter ?? null
  return {
    table: `${aggregate.schema}.${aggregate.name}`,
    chunkTimeInterval: aggregate.chunkInterval,
    numberPartitions: null,
    columnstore: aggregate.columnstore !== null,
    compressAfter: aggregate.columnstorePolicy?.after ?? null,
    retention: span === null
      ? { kind: 'undeclared', blocking: false, unboundedDeclarable: false }
      : { kind: 'retained', span },
  }
}

function chunksOver(span: string, table: ChunkedTable): number {
  const interval = intervalMilliseconds(table.chunkTimeInterval ?? DEFAULT_CHUNK_INTERVAL)
  const slices = Math.ceil(intervalMilliseconds(span, 'upper') / interval) + 1
  const uncompressed = table.compressAfter === null
    ? 0
    : Math.ceil(intervalMilliseconds(table.compressAfter) / interval) + 1
  const compressed = table.columnstore ? slices - Math.min(slices, uncompressed) : 0
  return (slices + compressed) * (table.numberPartitions ?? 1)
}

export function chunkCountFindings(tables: readonly ChunkedTable[], maxChunks: number): ChunkCountFinding[] {
  if (!Number.isInteger(maxChunks) || maxChunks < 1) {
    throw new PgExtrasError('maxChunks must be a positive whole number')
  }
  const findings: ChunkCountFinding[] = []
  for (const table of tables) {
    const retention = table.retention
    switch (retention.kind) {
      case 'retained': {
        const chunks = chunksOver(retention.span, table)
        if (chunks > maxChunks) findings.push({ kind: 'tooManyChunks', table: table.table, chunks, max: maxChunks })
        break
      }
      case 'unbounded': {
        if (retention.expectedHistory === null) {
          findings.push({ kind: 'unboundedUnknown', table: table.table })
          break
        }
        const chunks = chunksOver(retention.expectedHistory, table)
        if (chunks > maxChunks) findings.push({ kind: 'unboundedTooLong', table: table.table, chunks, max: maxChunks })
        break
      }
      case 'undeclared':
        findings.push({
          kind: 'noRetention',
          table: table.table,
          blocking: retention.blocking,
          unboundedDeclarable: retention.unboundedDeclarable,
        })
        break
    }
  }
  return findings
}

export function describeFinding(finding: ChunkCountFinding): string {
  switch (finding.kind) {
    case 'tooManyChunks':
      return `${finding.table}: retention keeps about ${finding.chunks} chunks, over the limit of ${finding.max}. Raise chunkTimeInterval or shorten retention.`
    case 'noRetention':
      return finding.unboundedDeclarable
        ? `${finding.table}: no retention. Declare retention.dropAfter, or retention: 'unbounded' to choose unbounded growth.`
        : `${finding.table}: no retention. Declare retention.dropAfter to bound its chunks.`
    case 'unboundedTooLong':
      return `${finding.table}: unbounded retention over its expected history is about ${finding.chunks} chunks, over the limit of ${finding.max}. Raise chunkTimeInterval.`
    case 'unboundedUnknown':
      return `${finding.table}: unbounded retention grows without limit, so its chunk count is not checked. Declare expectedHistory to check it.`
  }
}

export function blocking(finding: ChunkCountFinding): boolean {
  switch (finding.kind) {
    case 'noRetention':
      return finding.blocking
    case 'unboundedUnknown':
      return false
    case 'tooManyChunks':
    case 'unboundedTooLong':
      return true
  }
}
