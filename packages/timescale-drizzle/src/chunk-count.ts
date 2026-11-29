import type { ContinuousAggregateDeclaration, HypertableDeclaration, HypertableRetention } from './defs.js'
import { hypertableRelation, tableIdentity } from './defs.js'
import { PgExtrasError } from './errors.js'
import { intervalMilliseconds } from './read.js'

export const DEFAULT_MAX_CHUNKS = 500
const DEFAULT_CHUNK_INTERVAL = '7 days'

export type ChunkedTable = {
  readonly table: string
  readonly chunkTimeInterval: string | null
  readonly numberPartitions: number | null
  readonly retention: HypertableRetention | null
  readonly unboundedRetention: boolean
  readonly expectedHistory: string | null
  readonly unboundedDeclarable: boolean
}

export type ChunkCountFinding =
  | { readonly kind: 'tooManyChunks'; readonly table: string; readonly chunks: number; readonly max: number }
  | { readonly kind: 'noRetention'; readonly table: string; readonly unboundedDeclarable: boolean }
  | { readonly kind: 'unboundedTooLong'; readonly table: string; readonly chunks: number; readonly max: number }
  | { readonly kind: 'unboundedUnknown'; readonly table: string }

export function hypertableChunks(hypertable: HypertableDeclaration): ChunkedTable {
  const identity = tableIdentity(hypertableRelation(hypertable))
  return {
    table: `${identity.schema}.${identity.name}`,
    chunkTimeInterval: hypertable.chunkTimeInterval,
    numberPartitions: hypertable.numberPartitions,
    retention: hypertable.retention,
    unboundedRetention: hypertable.unboundedRetention,
    expectedHistory: hypertable.expectedHistory,
    unboundedDeclarable: true,
  }
}

export function continuousAggregateChunks(aggregate: ContinuousAggregateDeclaration): ChunkedTable {
  return {
    table: `${aggregate.schema}.${aggregate.name}`,
    chunkTimeInterval: aggregate.chunkInterval,
    numberPartitions: null,
    retention: aggregate.retention,
    unboundedRetention: false,
    expectedHistory: null,
    unboundedDeclarable: false,
  }
}

function chunksOver(span: string, table: ChunkedTable): number {
  const slices = Math.ceil(
    intervalMilliseconds(span) / intervalMilliseconds(table.chunkTimeInterval ?? DEFAULT_CHUNK_INTERVAL),
  )
  return slices * (table.numberPartitions ?? 1)
}

export function chunkCountFindings(tables: readonly ChunkedTable[], maxChunks: number): ChunkCountFinding[] {
  if (!Number.isInteger(maxChunks) || maxChunks < 1) {
    throw new PgExtrasError('maxChunks must be a positive whole number')
  }
  const findings: ChunkCountFinding[] = []
  for (const table of tables) {
    const retained = table.retention?.dropAfter ?? table.retention?.dropCreatedBefore ?? null
    if (retained !== null) {
      const chunks = chunksOver(retained, table)
      if (chunks > maxChunks) findings.push({ kind: 'tooManyChunks', table: table.table, chunks, max: maxChunks })
    } else if (!table.unboundedRetention) {
      findings.push({ kind: 'noRetention', table: table.table, unboundedDeclarable: table.unboundedDeclarable })
    } else if (table.expectedHistory === null) {
      findings.push({ kind: 'unboundedUnknown', table: table.table })
    } else {
      const chunks = chunksOver(table.expectedHistory, table)
      if (chunks > maxChunks) findings.push({ kind: 'unboundedTooLong', table: table.table, chunks, max: maxChunks })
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
  return finding.kind !== 'unboundedUnknown'
}
