/**
 * Passive media counters only. Never sample loopback reads or initiate a speed test.
 * 24 x 250 ms slots bound memory even on very high bitrate streams. The wall-clock
 * denominator includes gaps between bursts (unlike an adaptive throughput estimate).
 */
const SLOT_MS = 250
const SLOTS = 24
const WINDOW_MS = SLOT_MS * SLOTS

export class UpstreamSpeed {
  private readonly slots = new Float64Array(SLOTS)
  private readonly ticks = new Float64Array(SLOTS).fill(-1)
  private readonly started: number
  private observed = false

  constructor(private readonly now = () => performance.now()) { this.started = now() }

  received(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes <= 0) return
    const elapsed = this.now() - this.started
    if (!Number.isFinite(elapsed) || elapsed < 0) return
    const tick = Math.floor(elapsed / SLOT_MS)
    const i = tick % SLOTS
    this.slots[i] = this.ticks[i] === tick ? this.slots[i]! + bytes : bytes
    this.ticks[i] = tick
    this.observed = true
  }

  bytesPerSecond(): number | null {
    const elapsed = this.now() - this.started
    if (!this.observed || !Number.isFinite(elapsed) || elapsed < 1000) return null
    const tick = Math.floor(elapsed / SLOT_MS)
    let bytes = 0
    for (let i = 0; i < SLOTS; i++) {
      const age = tick - this.ticks[i]!
      if (age >= 0 && age < SLOTS) bytes += this.slots[i]!
    }
    return Number.isSafeInteger(bytes) ? Math.round(bytes * 1000 / Math.min(WINDOW_MS, elapsed)) : null
  }
}

/** No partial total when one of the selected audio/video inputs is unobservable. */
export function sumRates(values: readonly (number | null | undefined)[]): number | null {
  let sum = 0
  if (values.length === 0) return null
  for (const value of values) {
    if (value == null || value < 0 || !Number.isSafeInteger(value)) return null
    sum += value
  }
  return Number.isSafeInteger(sum) ? sum : null
}

/** Duration-weighted *media* bitrate, not download rate. Only use completed
 * segments accepted by the current producer, excluding open parts and init.
 * The local mux's container overhead can differ from that of the source. */
export function sealedMediaRate(segments: readonly { duration: number; mediaBytes?: number; discontinuity?: boolean }[]): number | null {
  let bytes = 0
  let seconds = 0
  const start = Math.max(0, segments.length - 24)
  for (let i = segments.length - 1; i >= start && seconds < 12; i--) {
    const { duration, mediaBytes, discontinuity } = segments[i]!
    if (!Number.isFinite(duration) || duration <= 0 || mediaBytes == null || !Number.isSafeInteger(mediaBytes) || mediaBytes <= 0) return null
    bytes += mediaBytes
    seconds += duration
    if (discontinuity) break
  }
  const rate = Math.round(bytes * 8 / seconds)
  return seconds >= 1 && rate > 0 && Number.isSafeInteger(rate) ? rate : null
}
