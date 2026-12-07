---
title: Chunk Maintenance Builders - Plan
type: feat
date: 2026-12-06
topic: chunk-maintenance-builders
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
requirements_review_ask: done (recorded outside this public repository)
---

# Chunk Maintenance Builders - Plan

## Goal Capsule

- **Objective:** An application that maintains its hypertables' chunks at run time builds every TimescaleDB statement that maintenance needs through this library's exported, typed builders, and holds no hand-written TimescaleDB SQL for it. The maintenance covers inspecting chunks, merging adjacent chunks, compressing and recompressing chunks, cleaning up after an interrupted rewrite, and pausing a policy job.
- **Means:** Typed Drizzle declarations of the TimescaleDB information views and set-returning size and stats functions the maintenance reads, plus statement builders for the TimescaleDB procedures it calls. Each builder returns a Drizzle `SQL` value with bound parameters, as `timeBucket`, `first` and `last` do today.
- **Product authority:** TimescaleDB 2.32 documentation and its SQL definitions; this repository's README, CONTRIBUTING and release configuration; the package's scope as narrowed by #66, under which the package exports TimescaleDB builders only and no PostgreSQL primitives.
- **Open blockers:** None.
- **Stop conditions:** The repository is public: no private name, id, path, host or person enters any file, commit or PR text. Nothing PostgreSQL-only is exported (Scope Boundaries). No deprecated TimescaleDB procedure name is rendered.
- **Execution profile:** Three PRs, in order. PR1 adds the catalogue declarations; PR2 adds the procedure builders and stacks on PR1's branch. PR3 merges the version PR that the Release workflow opens. PR1 and PR2 each carry a changeset intent and keep `checks / check` green on the pinned TimescaleDB 2.32 image.
- **Who ships:** `ce-work` builds PR1 and PR2. The merge queue merges them, and the Release workflow publishes to npm through trusted publishing.

## Product Contract

### Summary

The library declares TimescaleDB objects for migrations and offers TimescaleDB query helpers. It cannot express the run-time statements a chunk-maintenance job issues, so consumers hand-write them. This adds those TimescaleDB statements as typed builders. A job that merges a hypertable's small historical chunks into interval-sized runs then needs no TimescaleDB SQL text of its own.

### Problem Frame

A hypertable that keeps all of its history, created with a short chunk interval or one changed later, ends up holding hundreds of small historical chunks. `set_chunk_time_interval` changes only new chunks, so the existing ones must be merged with `merge_chunks_concurrently`, recompressed, and checked. Each step reads TimescaleDB's catalogue or calls a TimescaleDB procedure, and none of them has a builder here today.

### Requirements

**Catalogue reads**

- R1. A consumer reads a hypertable's chunks (chunk schema and name, hypertable, range start and end, whether it is in the columnstore) through a typed Drizzle declaration of `timescaledb_information.chunks`. It filters, joins and orders that declaration with Drizzle's query builder.
- R2. A consumer reads every chunk's total on-disk size for one hypertable, compressed data included, in one query. This is a typed declaration of the set-returning `chunks_detailed_size(hypertable)` that joins to R1 on chunk schema and name. There is no per-chunk round trip.
- R3. A consumer reads every chunk's columnstore state for one hypertable in one query, through a typed declaration of the set-returning `chunk_columnstore_stats(hypertable)` that joins to R1. The plan records which 2.32 public column, if any, shows that a compressed chunk holds uncompressed rows and needs recompression. It also records what the builder offers when no public column shows it.
- R4. A consumer reads a hypertable's columnstore policy through a typed declaration of `timescaledb_information.jobs`. The config field that policy uses (its `after` offset) is typed for that policy's `proc_name` only. A consumer reads the time dimension (column and interval) through a typed declaration of `timescaledb_information.dimensions`, distinguishing time intervals from integer intervals.

**Chunk references**

- R5. A chunk is named to the procedure builders by a typed chunk reference built from its schema and name, which R1 rows provide. The reference is passed as one bound text parameter that already carries identifier quoting and is cast to `regclass` in the statement. A consumer never formats a chunk name into SQL text.

**Procedures**

- R6. `merge_chunks_concurrently` over an ordered, non-empty list of chunk references is one builder call. The list is one bound array parameter cast to `regclass[]`, so the rendered text is the same for any list length. An empty list does not type-check.
- R7. Compressing a chunk and recompressing a chunk are builder calls on the 2.32 columnstore API, `convert_to_columnstore` with its `if_not_columnstore` and `recompress` arguments. Deprecated names are not rendered.
- R8. The cleanup TimescaleDB provides for an interrupted chunk rewrite (`_timescaledb_functions.chunk_rewrite_cleanup()`, the only form 2.32 exposes) is one builder call. It is documented as calling TimescaleDB's internal schema.
- R9. Pausing and resuming a policy job is one builder call that takes a job id from an R4 row and a `scheduled` boolean, rendering `alter_job(job_id, scheduled => ...)`.
- R10. `merge_chunks_concurrently` manages its own transactions. Its builder is documented as not runnable inside a transaction block, and the integration suite shows it running outside one.

**Contract for every builder**

- R11. Every builder returns a Drizzle `SQL` value or a Drizzle declaration. Every value it is given is a bound parameter, and identifiers it renders are quoted. The rendered text depends only on the input's shape.
- R12. Every builder has a test that states its exact text and parameters. Each procedure and catalogue declaration is also exercised against a real TimescaleDB 2.32 server in the integration suite:
  - chunks are listed with their sizes and states;
  - three compressed chunks are merged and the result recompressed;
  - the cleanup procedure is called;
  - a policy job is paused and resumed.
- R13. Every builder and declaration is exported from the package entry point and documented in the README next to the existing TimescaleDB query helpers.

### Key Flows

- F1. Merge historical chunks.
  1. A job lists a hypertable's chunks with their ranges, sizes and columnstore state in one query (R1, R2, R3).
  2. It reads the columnstore policy's offset (R4) to keep recent chunks out of the merge.
  3. Outside a transaction block, it merges a run of adjacent chunks (R5, R6, R10).
  4. It recompresses the result when R3 shows it needs it (R7).
  5. It calls the cleanup after a failed rewrite (R8).
- F2. Test a maintenance job.
  1. A test applies the library's existing hypertable and policy declarations through its generated migration statements.
  2. It compresses the chunks (R7), pauses the policy job (R9), runs F1, and asserts on R1 to R3 results.

### Acceptance Examples

- AE1. `mergeChunksConcurrently([a, b, c])` and `mergeChunksConcurrently([a, b])` render the same text with one bound array parameter holding the quoted chunk names in order.
- AE2. On TimescaleDB 2.32, three one-day chunks that R7 has put in the columnstore, once merged through R6 and recompressed through R7, leave one chunk. That chunk's R1 range spans the three, and the hypertable's row count over that range is unchanged.
- AE3. A select joining R1 and R2 for one hypertable returns each chunk once, ordered by range start, with typed `Date` range bounds and a numeric total size.
- AE4. An R4 select returns the columnstore policy's `after` offset typed as an interval, and the job id that R9 accepts.

### Scope Boundaries

- Not in scope: PostgreSQL primitives that are not TimescaleDB objects. Session settings (`lock_timeout`), the database clock (`now()`), epoch extraction and the consumer's per-segment parity aggregate stay with the consumer or another library, under the package's TimescaleDB-only scope.
- Not in scope: deciding which chunks to merge, scheduling the job, retry policy and lock-wait bounds.
- Not in scope: migration-time snapshot and diff support for these statements. They are run-time operations, not declared schema.
- Deferred: `split_chunk`, `move_chunk`, `drop_chunks` and `merge_chunks` with two chunks.

### Outstanding Questions

- Deferred to Planning: R3's recompression signal. The plan checks 2.32's `chunk_columnstore_stats` columns and `timescaledb_information.chunks` against the SQL definitions, and the integration test pins the chosen signal.

## Planning Contract

### Key Technical Decisions

- KTD1. The information views (`timescaledb_information.chunks`, `jobs` and `dimensions`) are Drizzle views declared under `pgSchema('timescaledb_information')` with `.existing()`. Only the columns the requirements name are declared, typed as 2.32 defines them. A consumer queries them with Drizzle's own `select`, `where` and `join`, so the library adds no query surface for them. `.existing()` keeps them out of drizzle-kit's generated DDL.
- KTD2. Each set-returning function (`chunks_detailed_size` and `chunk_columnstore_stats`) is one exported function. It takes a hypertable's schema and name and returns `{ from, ...columns }`:
  - `from` is an aliased `SQL` relation, `<fn>($1::regclass) AS "<alias>"`, which Drizzle rc.6 accepts in `from` and in every join.
  - Each column is a typed `SQL<T>` qualified by that alias.
  - The hypertable name is bound as one text parameter that already carries identifier quoting, and is cast to `regclass` in the text.
- KTD3. A chunk reference (R5) is a branded value made only by a `chunkRef({ schema, name })` constructor. It holds the quoted, qualified name. Procedure builders accept chunk references only, so a bare string does not type-check.
- KTD4. `mergeChunksConcurrently` takes a non-empty tuple of chunk references and binds them as one `text[]` parameter cast to `regclass[]` (R6, AE1).
- KTD5. Compression uses `convert_to_columnstore(chunk, if_not_columnstore => true)`. Recompression uses `convert_to_columnstore(chunk, if_not_columnstore => false, recompress => true)`. Both are rendered with `CALL`, because 2.32 defines the function as a procedure (R7).
- KTD6. `chunkRewriteCleanup()` renders `CALL _timescaledb_functions.chunk_rewrite_cleanup()`, and its doc comment says it calls TimescaleDB's internal schema (R8). `alterJobScheduled(jobId, scheduled)` binds both values and renders `SELECT alter_job($1::integer, scheduled => $2::boolean)` (R9).
- KTD7. All new builders live in a new `src/chunk-maintenance.ts` and are re-exported from `src/index.ts`. Rendering goes through `src/emitter.ts`, which gains one helper that binds a qualified relation as `regclass` and one that does the same for `regclass[]`, so quoting rules stay in one module.
- KTD8. The R3 recompression signal is decided in U1 against 2.32's SQL definition of `chunk_columnstore_stats` and `timescaledb_information.chunks`:
  - If a public column shows a partially compressed chunk, the declaration exposes it.
  - Otherwise the builder exposes the chunk's columnstore state only. The README then states that recompression is always safe to request, since `convert_to_columnstore` with `recompress => true` on a chunk that needs nothing does no work.
  - U1's integration scenario pins whichever holds.

### Assumptions

- The CI TimescaleDB image is 2.32 and `merge_chunks_concurrently` is available there; the signatures in this plan were read from a 2.32.1 server.
- `merge_chunks_concurrently` cannot run inside a transaction block (R10). The integration fixture's client runs it on an autocommit connection.

### Sequencing

PR1 (U1) stands alone. PR2 (U2, U3) uses U1's declarations in its integration scenario, so it is built on PR1's branch. PR3 (U4) follows both merges.

## Implementation Units

### PR1: catalogue declarations

Waits on: nothing.

#### U1. Information views and set-returning stats

- **Goal:** A consumer lists a hypertable's chunks with range, size and columnstore state in one Drizzle query, and reads its columnstore policy and time dimension.
- **Requirements:** R1, R2, R3, R4, R11, R12, R13; AE3, AE4.
- **Files:**
  - `packages/timescale-drizzle/src/chunk-maintenance.ts` (new)
  - `packages/timescale-drizzle/src/emitter.ts`
  - `packages/timescale-drizzle/src/index.ts`
  - `packages/timescale-drizzle/tests/chunk-maintenance.integration.test.ts` (new)
  - `packages/timescale-drizzle/tests/__fixtures__/typed-builders.types.ts`
  - `packages/timescale-drizzle/README.md`
  - `.changeset/<name>.md`
- **Approach:**
  - Declare the three views (KTD1) and the two set-returning functions (KTD2).
  - Read 2.32's definitions for the exact column types and settle KTD8.
- **Test scenarios:**
  - Rendering: each function's `from` text and its single bound parameter.
  - Type-level: a non-existent column does not compile; `rangeStart` is `Date`; the config offset is typed.
  - Integration (effect-gherkin feature on the database fixture): create a hypertable through the existing declarations, insert three days, put the chunks in the columnstore, then select R1 joined to R2 and R3.
  - Expected: three rows in range order, positive sizes, columnstore state true; the policy's offset and job id are read (AE3, AE4).
- **Verification:** the commands in the Verification Contract exit 0 with `TIMESCALE_URL` set.

### PR2: procedure builders

Waits on: PR1 merged first, or built on PR1's branch.

#### U2. Chunk references and procedures

- **Goal:** Merging, compressing, recompressing, cleanup and job pausing are typed builder calls.
- **Requirements:** R5, R6, R7, R8, R9, R10, R11, R13; AE1.
- **Files:**
  - `packages/timescale-drizzle/src/chunk-maintenance.ts`
  - `packages/timescale-drizzle/src/emitter.ts`
  - `packages/timescale-drizzle/src/index.ts`
  - `packages/timescale-drizzle/tests/__fixtures__/typed-builders.types.ts`
  - `packages/timescale-drizzle/README.md`
  - `.changeset/<name>.md`
- **Approach:** KTD3 to KTD6. The README documents R10.
- **Test scenarios:**
  - Rendering: AE1, where two and three references give the same text and one array parameter. Each procedure's exact text and parameters. A name holding a double quote round-trips through the quoted reference.
  - Type-level: an empty tuple and a bare string are rejected.
- **Verification:** the commands in the Verification Contract exit 0.

#### U3. Procedures against TimescaleDB

- **Goal:** Every procedure builder works on a real 2.32 server.
- **Requirements:** R12; AE2.
- **Files:** `packages/timescale-drizzle/tests/chunk-maintenance.integration.test.ts`
- **Approach:** Extend U1's feature, using only the library's builders and Drizzle:
  1. Pause the columnstore job (R9).
  2. Put three one-day chunks in the columnstore (R7).
  3. Count the rows.
  4. Merge the chunks outside a transaction block (R6, R10).
  5. Recompress (R7) and call the cleanup (R8).
  6. Resume the job.
- **Test scenarios:** after the merge, R1 shows one chunk spanning the three days and the row count is unchanged (AE2). The job is unscheduled while paused and scheduled after resuming.
- **Verification:** the integration suite passes with `TIMESCALE_URL` set.

### PR3: release

Waits on: PR1 and PR2 merged.

#### U4. Version and publish

- **Goal:** The builders are published to npm as a new minor version.
- **Requirements:** R13.
- **Files:** none by hand. The Release workflow opens the version PR from the changeset intents.
- **Approach:**
  1. Confirm the Release workflow opened `changeset-release/main` with a minor bump and the CHANGELOG entries.
  2. Approve it and let the merge queue merge it.
  3. Confirm the tag `@systemfsoftware/timescale-drizzle@v<next>` and the npm version exist.
- **Test scenarios:** none; this is a release step.
- **Verification:** `npm view @systemfsoftware/timescale-drizzle version` prints the new version, and its published `dist/index.d.ts` exports `mergeChunksConcurrently`.

## Verification Contract

- From the repository root, inside `nix develop`: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`.
- `TIMESCALE_URL` must point at a TimescaleDB 2.32 server for the integration feature. CI's `checks / check` runs it on the pinned image.
- Each PR body records raw output of these commands.

## Definition of Done

- R1 to R13 hold, shown by the U1 to U3 scenarios.
- A consumer can write F1 and F2 with no TimescaleDB SQL text of its own.
- No export renders a PostgreSQL-only primitive or a deprecated TimescaleDB name.
- The new version is on npm (U4).
- No abandoned or experimental code is left in the diff.
