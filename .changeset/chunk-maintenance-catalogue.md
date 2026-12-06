---
"@systemfsoftware/timescale-drizzle": minor
---

The chunk maintenance builders can read the TimescaleDB catalogue they act on, so a job lists, sizes and inspects a hypertable's chunks without hand-written TimescaleDB SQL.

- `informationChunks`, `informationJobs` and `informationDimensions` declare `timescaledb_information.chunks`, `.jobs` and `.dimensions` as existing Drizzle views (drizzle-kit generates no DDL for them), typed for TimescaleDB 2.32. A hypertable's chunks are read with their schema, name, range bounds and columnstore flag, its columnstore policy with its job id and config, and its time dimension distinguished from an integer one.
- `chunksDetailedSize({ schema, name })` and `chunkColumnstoreStats({ schema, name })` read the set-returning `chunks_detailed_size(hypertable)` and `chunk_columnstore_stats(hypertable)` functions. Each returns `from`, an aliased SQL relation Drizzle accepts in `from` and joins, plus one typed column per function output, so every chunk's size (compressed data included) and columnstore state arrive in one query.
- `columnstorePolicyAfter(job.config)` reads the columnstore policy's `after` offset from an `informationJobs` row. It is typed for the `policy_compression` job only.
- The hypertable argument binds as one quoted `regclass` parameter in both functions. TimescaleDB 2.32 exposes no public column showing a partially compressed chunk, so recompression is always safe to request.
