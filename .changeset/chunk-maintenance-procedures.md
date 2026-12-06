---
"@systemfsoftware/timescale-drizzle": minor
---

The chunk maintenance builders can now run the TimescaleDB procedures a maintenance job calls, so merging, compressing, recompressing, cleaning up and pausing a policy need no hand-written TimescaleDB SQL.

- `chunkRef({ schema, name })` brands a chunk's quoted, qualified name. A bare string does not compile, and every procedure binds the reference as one text parameter cast to `regclass`.
- `mergeChunksConcurrently([...])` takes a tuple of two or more chunk references and renders `CALL merge_chunks_concurrently($1::regclass[])` with one array parameter, so the text is the same for any list length. TimescaleDB runs it in its own transactions: call it outside a transaction block.
- `compressChunk(chunk)` and `recompressChunk(chunk)` render `convert_to_columnstore` with its `if_not_columnstore` and `recompress` arguments, the 2.18+ columnstore API; deprecated procedure names are not rendered.
- `chunkRewriteCleanup()` clears state from an interrupted chunk rewrite through TimescaleDB's internal `_timescaledb_functions` schema.
- `alterJobScheduled(jobId, scheduled)` renders `SELECT alter_job($1::integer, scheduled => $2::boolean)` to pause and resume a policy job.
