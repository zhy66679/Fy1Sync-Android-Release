import { describe, expect, it } from 'vitest'
import { androidMediaContext, parseAndroidMediaRouting } from './androidMediaRouting'
import { routeCandidates } from './networkPolicy'
import type { PlatformKind } from './platforms/types'

describe('Android playback routing', () => {
  const settings = { foreignProxyUrl: 'http://127.0.0.1:7890/' }
  const cdn = 'https://cdn.example.com/live/segment.ts'
  it.each<PlatformKind>(['douyu', 'bilibili', 'huya', 'douyin', 'direct'])('%s bypasses the in-app proxy', async platform => {
    const context = androidMediaContext(platform, settings)
    expect(routeCandidates(await context.route(cdn))).toEqual([{ kind: 'direct' }])
    expect(context.media).toMatchObject({ verifyTls: true, verifyProxyTls: true, allowPrivate: false })
  })
  it.each<PlatformKind>(['youtube', 'twitch'])('%s metadata and segments use only the selected proxy', async platform => {
    const context = androidMediaContext(platform, settings)
    const route = { kind: 'http', proxyUrl: settings.foreignProxyUrl }
    expect(routeCandidates(await context.route(cdn))).toEqual([route])
    expect(routeCandidates(await context.route(cdn, { resourceKind: 'segment' }))).toEqual([route])
    expect(context.media).toMatchObject({ verifyTls: true, verifyProxyTls: true, allowPrivate: false, fallbackDirect: false, reconnectAttempts: 5 })
    await expect(androidMediaContext(platform, null).route(cdn)).rejects.toMatchObject({ failure: { stage: 'proxy' } })
    expect(await androidMediaContext(platform, { foreignProxyUrl: '' }).route(cdn)).toEqual({ kind: 'direct' })
  })
  it('accepts a plain proxy endpoint but not credentials, paths or unknown fields', () => {
    expect(parseAndroidMediaRouting({ foreignProxyUrl: ' socks5://127.0.0.1:7890 ' })).toEqual({ foreignProxyUrl: 'socks5://127.0.0.1:7890' })
    expect(parseAndroidMediaRouting({ foreignProxyUrl: '' })).toEqual({ foreignProxyUrl: '' })
    for (const foreignProxyUrl of [
      'http://user:password@127.0.0.1:7890', 'http://127.0.0.1:7890/api', 'http://127.0.0.1:7890/#x',
      'http://127.0.0.1:7890/?x=1', 'file:///test', '127.0.0.1:7890',
    ]) expect(parseAndroidMediaRouting({ foreignProxyUrl })).toBeNull()
    expect(parseAndroidMediaRouting({ ...settings, allowPrivate: true })).toBeNull()
  })
})
