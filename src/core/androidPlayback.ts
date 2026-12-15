import type { MediaDescriptor } from './types'

/** Seconds of already-produced media, not a fixed delay and not the disk DVR limit. */
export const ANDROID_HLS_RESERVE = 6

/** Adaptive YouTube is also rendered as local HLS. Only accept a known non-DASH selection. */
export function isAndroidBufferedForeignHls(android: boolean, descriptor?: MediaDescriptor | null): boolean {
  if (!android || !descriptor || descriptor.kind !== 'hls' || descriptor.lowLatency) return false
  if (!descriptor.url.startsWith('/buffer/') && !descriptor.url.startsWith('app://app/buffer/')) return false
  if (descriptor.platform === 'twitch') return true
  if (descriptor.platform !== 'youtube' || !descriptor.sourceQuality) return false
  const selected = descriptor.sourceQualities?.find(option => option.id === descriptor.sourceQuality)
  return Boolean(selected && !selected.adaptive)
}

/** Internal initial-quality selector. User-selected quality IDs remain unmodified. */
export const ANDROID_COMMENTARY_AUTO_QUALITY = 'android-commentary-auto'

export function androidEcoYouTubeQuality(eco: boolean): { quality: string; preferAdaptive: false } | null {
  return eco ? { quality: ANDROID_COMMENTARY_AUTO_QUALITY, preferAdaptive: false } : null
}

export function androidDanmakuInterval(enabled: boolean, hidden: boolean, android: boolean): number {
  return enabled && !hidden ? 16 : android ? 100 : 33
}

export function androidInitialPlaybackArgs(value: unknown, swapped = false): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const args = value as Record<string, unknown>
  // A normal Android load explicitly opts into the same highest-tier policy for both roles.
  // The renderer already supplies the compact selector when power saver is enabled.
  if (args.preferHighestQuality === true || args.platform !== 'youtube' || args.role !== (swapped ? 'official' : 'commentary') ||
    (args.quality !== undefined && args.quality !== 'auto')) return value
  return { ...args, quality: ANDROID_COMMENTARY_AUTO_QUALITY, preferAdaptive: false, preferHighestQuality: false }
}
