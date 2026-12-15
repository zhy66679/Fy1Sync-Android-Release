import { describe, expect, it } from 'vitest'
import { sealedMediaRate, sumRates, UpstreamSpeed } from './playbackNetwork'

describe('passive playback metrics', () => {
  it('measures network payload by elapsed time, includes idle time, and forgets old bursts', () => {
    let now = 0
    const speed = new UpstreamSpeed(() => now)
    expect(speed.bytesPerSecond()).toBeNull()
    speed.received(600_000)
    now = 999
    expect(speed.bytesPerSecond()).toBeNull()
    now = 1000
    expect(speed.bytesPerSecond()).toBe(600_000)
    speed.received(1_200_000)
    now = 3000
    expect(speed.bytesPerSecond()).toBe(600_000)
    now = 6000
    expect(speed.bytesPerSecond()).toBe(200_000)
    now = 7000
    expect(speed.bytesPerSecond()).toBe(0)
    now = 3_600_000
    speed.received(900_000)
    expect(speed.bytesPerSecond()).toBe(150_000)
  })

  it('does not invent missing, partial, non-finite or negative totals', () => {
    let now = 0
    const speed = new UpstreamSpeed(() => now)
    for (const bad of [NaN, Infinity, 0, -50, 1.5]) speed.received(bad)
    now = 2000
    expect(speed.bytesPerSecond()).toBeNull()
    expect(sumRates([])).toBeNull()
    for (const bad of [null, undefined, NaN, Infinity, -1, 1.5]) expect(sumRates([20, bad])).toBeNull()
    expect(sumRates([20, 0, 300])).toBe(320)
  })

  it('weighs sealed media by duration, bounds history and resets at stream changes', () => {
    const old = { mediaBytes: 8_000_000, duration: 1 }
    const a = { mediaBytes: 600_000, duration: 2 }
    const b = { mediaBytes: 1_000_000, duration: 6 }
    expect(sealedMediaRate([a, b])).toBe(1_600_000)
    expect(sealedMediaRate([old, { ...a, discontinuity: true }, b])).toBe(1_600_000)
    expect(sealedMediaRate([old, b, b])).toBe(1_333_333)
    expect(sealedMediaRate([])).toBeNull()
    expect(sealedMediaRate([{ duration: 0.01, mediaBytes: 123 }])).toBeNull()
    expect(sealedMediaRate([a, { duration: 2 }])).toBeNull()
    expect(sealedMediaRate([a, { ...b, duration: NaN }])).toBeNull()
  })
})
