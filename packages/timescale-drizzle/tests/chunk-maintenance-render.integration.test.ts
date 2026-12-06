import { Gherkin, Given, it, makeFeature, Then, When } from '@systemfsoftware/effect-gherkin-spec'
import {
  alterJobScheduled,
  chunkRef,
  chunkRewriteCleanup,
  compressChunk,
  mergeChunksConcurrently,
  recompressChunk,
} from '@systemfsoftware/timescale-drizzle'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Effect, Layer } from 'effect'

const Feature = makeFeature({ it })

const dialect = new PgDialect()

const rendered = (statement: SQL) => {
  const query = dialect.sqlToQuery(statement)
  return { sql: query.sql, params: query.params }
}

const a = chunkRef({ schema: 'public', name: 'metrics_1' })
const b = chunkRef({ schema: 'public', name: 'metrics_2' })
const c = chunkRef({ schema: 'public', name: 'metrics_3' })

Feature('Chunk maintenance procedure builders render typed statements').withLayer(Layer.empty).body(
  ({ scenario }) => {
    scenario(
      'A merge list renders one array parameter at any length',
      Gherkin.Do.pipe(
        Given('three quoted chunk references')('setup', () => Effect.succeed({ a, b, c })),
        When('a two-chunk and a three-chunk merge render')(
          'seen',
          (scope) =>
            Effect.sync(() => ({
              two: rendered(mergeChunksConcurrently([scope.setup.a, scope.setup.b])),
              three: rendered(mergeChunksConcurrently([scope.setup.a, scope.setup.b, scope.setup.c])),
            })),
        ),
        Then('the text is the same and each list binds as one array parameter')((scope, expect) =>
          expect({
            sqls: [scope.seen.two.sql, scope.seen.three.sql],
            two: scope.seen.two.params,
            three: scope.seen.three.params,
          }).toEqual({
            sqls: [
              'CALL merge_chunks_concurrently($1::regclass[])',
              'CALL merge_chunks_concurrently($1::regclass[])',
            ],
            two: [['"public"."metrics_1"', '"public"."metrics_2"']],
            three: [['"public"."metrics_1"', '"public"."metrics_2"', '"public"."metrics_3"']],
          })
        ),
      ),
    )

    scenario(
      'Compression and recompression render the columnstore procedure',
      Gherkin.Do.pipe(
        Given('a chunk in the columnstore')('setup', () => Effect.succeed(a)),
        When('the chunk is compressed and recompressed')(
          'seen',
          (scope) =>
            Effect.sync(() => ({
              compress: rendered(compressChunk(scope.setup)),
              recompress: rendered(recompressChunk(scope.setup)),
            })),
        ),
        Then('each call renders convert_to_columnstore with its arguments')((scope, expect) =>
          expect(scope.seen).toEqual({
            compress: {
              sql: 'CALL convert_to_columnstore($1::regclass, if_not_columnstore => true)',
              params: ['"public"."metrics_1"'],
            },
            recompress: {
              sql: 'CALL convert_to_columnstore($1::regclass, if_not_columnstore => false, recompress => true)',
              params: ['"public"."metrics_1"'],
            },
          })
        ),
      ),
    )

    scenario(
      'The rewrite cleanup and a paused job bind only the values they take',
      Gherkin.Do.pipe(
        Given('a columnstore policy job')('setup', () => Effect.succeed(7)),
        When('the rewrite cleanup and a pause of the job render')(
          'seen',
          (scope) =>
            Effect.sync(() => ({
              cleanup: rendered(chunkRewriteCleanup()),
              pause: rendered(alterJobScheduled(scope.setup, false)),
            })),
        ),
        Then('the cleanup takes no parameters and alter_job binds its id and flag')((scope, expect) =>
          expect(scope.seen).toEqual({
            cleanup: { sql: 'CALL _timescaledb_functions.chunk_rewrite_cleanup()', params: [] },
            pause: { sql: 'SELECT alter_job($1::integer, scheduled => $2::boolean)', params: [7, false] },
          })
        ),
      ),
    )

    scenario(
      'A chunk name holding a double quote stays quoted',
      Gherkin.Do.pipe(
        Given('a chunk schema and name that hold double quotes')(
          'setup',
          () => Effect.succeed(chunkRef({ schema: 'pub"lic', name: 'ch"unk' })),
        ),
        When('the chunk is compressed')(
          'seen',
          (scope) => Effect.sync(() => rendered(compressChunk(scope.setup))),
        ),
        Then('the reference doubles the quote it binds')((scope, expect) =>
          expect(scope.seen.params).toEqual(['"pub""lic"."ch""unk"'])
        ),
      ),
    )
  },
)
