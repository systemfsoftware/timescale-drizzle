import { it } from '@systemfsoftware/vitest'
import { blocking, chunkCountFindings, type ChunkedTable } from '../src/chunk-count.js'

const table = (overrides: Partial<ChunkedTable> & Pick<ChunkedTable, 'retention'>): ChunkedTable => ({
  table: 'public.t',
  chunkTimeInterval: '1 day',
  numberPartitions: null,
  columnstore: false,
  compressAfter: null,
  ...overrides,
})

const verdict = (tables: ChunkedTable[]) => {
  const findings = chunkCountFindings(tables, 500)
  return { findings, blocking: findings.map(blocking) }
}

it('counts a retained span over a year as 366 days plus the live chunk', function*({ expect }) {
  yield* expect(verdict([table({ retention: { kind: 'retained', span: '10 years' } })])).toEqual({
    findings: [{ kind: 'tooManyChunks', table: 'public.t', chunks: 3661, max: 500 }],
    blocking: [true],
  })
})

it('passes a retained span whose chunks fit under the limit', function*({ expect }) {
  yield* expect(verdict([table({ chunkTimeInterval: '14 days', retention: { kind: 'retained', span: '90 days' } })]))
    .toEqual({ findings: [], blocking: [] })
})

it('counts a space partition on every chunk', function*({ expect }) {
  yield* expect(verdict([table({ numberPartitions: 2, retention: { kind: 'retained', span: '10 years' } })])).toEqual({
    findings: [{ kind: 'tooManyChunks', table: 'public.t', chunks: 7322, max: 500 }],
    blocking: [true],
  })
})

it('counts the whole span a second time for a columnstore without an after interval', function*({ expect }) {
  yield* expect(verdict([table({ columnstore: true, retention: { kind: 'retained', span: '300 days' } })])).toEqual({
    findings: [{ kind: 'tooManyChunks', table: 'public.t', chunks: 602, max: 500 }],
    blocking: [true],
  })
})

it('counts only the chunks older than the columnstore after interval a second time', function*({ expect }) {
  yield* expect(verdict([table({
    columnstore: true,
    compressAfter: '30 days',
    retention: { kind: 'retained', span: '300 days' },
  })])).toEqual({
    findings: [{ kind: 'tooManyChunks', table: 'public.t', chunks: 571, max: 500 }],
    blocking: [true],
  })
})

it('passes a columnstore span whose doubled count still fits under the limit', function*({ expect }) {
  yield* expect(verdict([table({
    chunkTimeInterval: '7 days',
    columnstore: true,
    compressAfter: '30 days',
    retention: { kind: 'retained', span: '1 year' },
  })])).toEqual({ findings: [], blocking: [] })
})

it('counts the expected history of an unbounded table over three years', function*({ expect }) {
  yield* expect(verdict([table({ retention: { kind: 'unbounded', expectedHistory: '3 years' } })])).toEqual({
    findings: [{ kind: 'unboundedTooLong', table: 'public.t', chunks: 1099, max: 500 }],
    blocking: [true],
  })
})

it('passes an unbounded table whose expected history fits under the limit', function*({ expect }) {
  yield* expect(verdict([table({
    chunkTimeInterval: '30 days',
    retention: { kind: 'unbounded', expectedHistory: '3 years' },
  })])).toEqual({ findings: [], blocking: [] })
})

it('notes an unbounded table with no expected history without blocking', function*({ expect }) {
  yield* expect(verdict([table({ retention: { kind: 'unbounded', expectedHistory: null } })])).toEqual({
    findings: [{ kind: 'unboundedUnknown', table: 'public.t' }],
    blocking: [false],
  })
})

it('blocks a hypertable with no retention that did not declare unbounded', function*({ expect }) {
  yield* expect(verdict([table({ retention: { kind: 'undeclared', blocking: true, unboundedDeclarable: true } })]))
    .toEqual({
      findings: [{ kind: 'noRetention', table: 'public.t', blocking: true, unboundedDeclarable: true }],
      blocking: [true],
    })
})

it('notes a continuous aggregate with no retention without blocking', function*({ expect }) {
  yield* expect(verdict([table({ retention: { kind: 'undeclared', blocking: false, unboundedDeclarable: false } })]))
    .toEqual({
      findings: [{ kind: 'noRetention', table: 'public.t', blocking: false, unboundedDeclarable: false }],
      blocking: [false],
    })
})
