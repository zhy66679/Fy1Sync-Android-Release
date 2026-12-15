import { DEFAULT_MEDIA_NETWORK, proxyUrlHasCredentials, validMediaProxyUrl } from './mediaNetworkOptions'
import { StreamFailureError } from './networkFailure'
import { NetworkPolicy, type NetworkContext } from './networkPolicy'
import type { PlatformKind } from './platforms/types'

export type AndroidMediaRouting = { foreignProxyUrl: string }

export function parseAndroidMediaRouting(input: unknown): AndroidMediaRouting | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (Object.keys(input).length !== 1 || !Object.hasOwn(input, 'foreignProxyUrl')) return null
  const raw = (input as Record<string, unknown>).foreignProxyUrl
  if (typeof raw !== 'string' || raw.length > 2048) return null
  const value = raw.trim()
  if (!value) return { foreignProxyUrl: '' }
  if (!validMediaProxyUrl(value) || proxyUrlHasCredentials(value)) return null
  return { foreignProxyUrl: new URL(value).href }
}

export function androidForeignPlatform(platform?: PlatformKind | null): boolean {
  return platform === 'youtube' || platform === 'twitch'
}

/** This is a per-playback policy; it never changes Android's system VPN/routes. */
export function androidMediaContext(platform: PlatformKind | null | undefined, settings: AndroidMediaRouting | null): NetworkContext {
  const foreign = androidForeignPlatform(platform)
  const proxy = foreign ? settings?.foreignProxyUrl : undefined
  const media = {
    ...DEFAULT_MEDIA_NETWORK,
    routing: proxy ? 'platform' as const : 'direct' as const,
    ...(proxy ? { youtubeProxyUrl: proxy, twitchProxyUrl: proxy } : {}),
    verifyTls: true, verifyProxyTls: true, allowPrivate: false, fallbackDirect: false,
    twitchDirectSegments: false, maxRedirects: 4, requestTimeoutMs: 15_000,
    startupTimeoutMs: foreign ? 90_000 : 60_000, stallTimeoutMs: 25_000, reconnectAttempts: 5,
  }
  if (foreign && settings === null) return {
    media,
    route: async () => { throw new StreamFailureError({
      stage: 'proxy', code: 'proxy-resolution-failed', message: '安卓取流代理设置无法读取，请在网络设置中重新保存', nonRetryable: true,
    }) },
  }
  return new NetworkPolicy(async () => 'DIRECT', () => 'direct', Date.now, 15000, undefined, () => media)
    .mediaContext(platform)
}
