---
title: "A fixture timed relative to now() split one day chunk after 23:00 UTC"
category: test-failures
module: timescale-drizzle
date: "2026-11-29"
problem_type: test_failure
component: testing_framework
severity: medium
symptoms:
  - "three hypertable integration scenarios expected 2 chunks and found 3"
  - "the failures came only from CI runs that started between 23:00 and 24:00 UTC"
root_cause: time_dependent_fixture
resolution_type: test_fix
tags:
  - timescaledb
  - chunks
  - fixtures
  - timezone
---

# A fixture timed relative to now() split one day chunk after 23:00 UTC

## Problem

The hypertable integration scenarios insert a recent-rows fixture: one row at `now()` and two older rows that must
share one 1-day chunk. The scenarios count chunks and expect two.

The two older rows were `now() - 3 days` and that instant plus one hour. When a run started after 23:00 UTC, the second
row crossed midnight UTC and landed in the next day's chunk, so the scenarios found three chunks. Four CI runs on
2026-11-22, all started between 23:26 and 23:37 UTC, failed this way; the same commits passed at other hours.

## Cause

TimescaleDB aligns the chunks of a `timestamptz` time column on UTC day boundaries. A fixture that places rows at an
offset from `now()` only shares a chunk when the offset does not cross a UTC midnight, which depends on the hour the
test runs.

Anchoring with `date_trunc('day', ...)` alone is not enough: on a `timestamptz` value it truncates in the session
`TimeZone`, so on a connection that is not UTC the truncated midnight is not a chunk boundary and the rows can still
split.

## Fix

The two older rows are placed at 01:00 and 02:00 UTC on the day three days before now, using
`date_trunc('day', now() - INTERVAL '3 days', 'UTC')`. They share one UTC day chunk at any run hour and in any session
time zone. No assertion changed.

## Prevention

A fixture that must land in a particular chunk is anchored to a UTC chunk boundary with `date_trunc(..., 'UTC')`, never
placed at an offset from `now()`.
