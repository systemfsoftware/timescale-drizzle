import { it } from '@systemfsoftware/vitest'
import { probeWindows } from '../src/read.js'

const bounds = (windows: { from: Date; to: Date }[]) => windows.map((w) => [w.from.getTime(), w.to.getTime()])

it('widens the probes 2, 8 and 32 chunk intervals back and clips the last at the origin', function*({ expect }) {
  const windows = probeWindows(new Date(1_000_000), 1_000, 50)
  yield* expect(bounds(windows)).toEqual([
    [998_000, 1_000_000],
    [990_000, 998_000],
    [958_000, 990_000],
    [950_000, 958_000],
  ])
})

it('keeps each probe starting where the newer one ends', function*({ expect }) {
  const windows = probeWindows(new Date(1_000_000), 1_000, 50)
  const joined = windows.slice(1).map((window, index) => windows[index]!.from.getTime() === window.to.getTime())
  yield* expect(joined).toEqual([true, true, true])
})

it('stops at the origin with one probe when the lookback is one chunk', function*({ expect }) {
  yield* expect(bounds(probeWindows(new Date(1_000_000), 1_000, 1))).toEqual([[999_000, 1_000_000]])
})

it('stops at the origin with one probe when the lookback is two chunks', function*({ expect }) {
  yield* expect(bounds(probeWindows(new Date(1_000_000), 1_000, 2))).toEqual([[998_000, 1_000_000]])
})

it('clips the second probe at the origin when the lookback is three chunks', function*({ expect }) {
  yield* expect(bounds(probeWindows(new Date(1_000_000), 1_000, 3))).toEqual([
    [998_000, 1_000_000],
    [997_000, 998_000],
  ])
})
