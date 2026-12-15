/**
 * The Android shell and WebView don't necessarily support the same sets of codecs.
 * Only a CPU-free hint for selecting an existing rendition, never a reason to
 * claim anything about the decoder currently in use, or to start transcoding.
 */
export const androidVideoNames = { avc: 'H.264', hevc: 'H.265', vp9: 'VP9', av1: 'AV1' } as const
export type AndroidVideoCodec = keyof typeof androidVideoNames
export const androidVideoCodecs = Object.keys(androidVideoNames) as AndroidVideoCodec[]
const mseSamples: Record<AndroidVideoCodec, string> = {
  avc: 'avc1.4d4028', hevc: 'hvc1.1.6.L120.90', vp9: 'vp09.00.41.08', av1: 'av01.0.08M.08',
}

export function supportedAndroidVideoCodecs(
  supports = (mime: string) => !!globalThis.MediaSource?.isTypeSupported?.(mime),
): AndroidVideoCodec[] {
  return androidVideoCodecs.filter(codec => {
    try { return supports('video/mp4; codecs="' + mseSamples[codec] + '"') } catch { return false }
  })
}

/** 8-bit, SDR format probes do not establish Main10, HDR or Dolby Vision playback. */
export function requiresExtendedVideo(codecs: string, range?: string): boolean {
  return /^(?:PQ|HLG)$/i.test(range ?? '') ||
    /(?:^|,)\s*(?:dvh1|dvhe|(?:hvc1|hev1)\.2\.|av01\.\d+\.\d+[MH]\.(?:10|12)|vp09\.\d+\.\d+\.(?:10|12)|avc[13]\.6e)/i.test(codecs)
}

let supportedHardware: AndroidVideoCodec[] = []
export function setAndroidHardwareReport(value: unknown) {
  supportedHardware = androidVideoCodecs.filter(codec => Array.isArray(value) && value.includes(codec))
}
export function androidHardwareLabel(): string {
  return supportedHardware.map(codec => androidVideoNames[codec]).join('、')
}

export type AndroidVideoOption = {
  codec?: AndroidVideoCodec
  width?: number
  height?: number
  fps?: number
  hdr?: boolean
  otherAudio?: boolean
  qualityRank?: number
}
export type AndroidVideoPolicy = (option: AndroidVideoOption) => number

/** Rank only known playable candidates above explicitly unsupported codecs.
 * In highest mode resolution/verified tier and FPS precede the hardware tie-break.
 * Otherwise favour hardware first; preserve upstream order for identical candidates.
 */
export function preferredAndroidVideo<T>(ordered: readonly T[], policy: AndroidVideoPolicy | undefined,
  describe: (item: T) => AndroidVideoOption, prioritizeQuality = false): T | undefined {
  if (!policy || ordered.length < 2) return ordered[0]
  let best = ordered[0]!
  let described = describe(best)
  let score = policy(described)
  const height = (option: AndroidVideoOption) => option.height || (option.width ? option.width * 9 / 16 : 0)
  for (let i = 1; i < ordered.length; ++i) {
    const item = ordered[i]!
    const next = describe(item)
    const current = policy(next)
    let better = current > score
    if (prioritizeQuality && current >= 0 && score >= 0) {
      const byTier = next.qualityRank !== undefined && described.qualityRank !== undefined
        ? next.qualityRank - described.qualityRank : 0
      const byResolution = height(next) - height(described)
      const byRate = (next.fps || 0) - (described.fps || 0)
      const order = byTier || byResolution || byRate
      if (order) better = order > 0
    }
    if (better) { best = item; score = current; described = next }
  }
  return best
}
