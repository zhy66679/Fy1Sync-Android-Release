import { describe, expect, it, vi } from 'vitest'
import { createAndroidLiveSearch } from '../../android-port/android-live-search'
import { androidMediaContext } from '../androidMediaRouting'
import type { LiveSearchPlatform } from './types'

const resolve = async () => ['93.184.216.34']

describe('Android live search', () => {
  it('uses per-platform routing for results and opaque covers; invalidates the cache on network changes', async () => {
    const seen: string[] = []
    const network = (platform: LiveSearchPlatform) => {
      const context = androidMediaContext(platform, { foreignProxyUrl: 'http://127.0.0.1:3128/' })
      return { ...context, route: async (url: string) => {
        const route = await context.route(url)
        seen.push([platform, new URL(url).hostname, route.kind].join(':'))
        return route
      } }
    }
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input))
      if (url.hostname === 'gql.twitch.tv') {
        return Response.json({ data: { searchFor: { channels: { edges: [{
          item: { login: 'eslcs', displayName: 'ESLCS', stream: { type: 'live', previewImageURL: 'https://static-cdn.jtvnw.net/p1.jpg' } },
        }] } } } })
      }
      if (url.hostname === 'static-cdn.jtvnw.net') {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0, 1, 2, 3, 4, 5, 6, 7, 8]), { headers: { 'content-type': 'image/jpeg' } })
      }
      if (url.hostname === 'www.douyu.com') {
        return Response.json({ error: 0, data: { relateShow: [{ rid: 100, nickName: '测试主播', isLive: 1 }] } })
      }
      throw new Error('unexpected endpoint')
    })
    const search = createAndroidLiveSearch(network, { fetchImpl, resolve })
    try {
      const args = { query: 'CS2', platforms: ['douyu', 'twitch'] }
      const first = await search.search(args)
      expect(first.items.map(i => i.id).sort()).toEqual(['douyu:100', 'twitch:eslcs'])
      const cover = first.items.find(i => i.platform === 'twitch')?.coverUrl
      expect(cover).toMatch(/^\/search-image\/[0-9a-f]{32}$/)
      expect((await search.images.response(new Request('app://app' + cover))).status).toBe(200)
      expect(seen).toContain('twitch:static-cdn.jtvnw.net:http')
      expect(seen).toContain('twitch:gql.twitch.tv:http')
      expect(seen).toContain('douyu:www.douyu.com:direct')
      expect((await search.search(args)).platforms.every(p => p.fromCache)).toBe(true)
      search.routingChanged()
      expect((await search.images.response(new Request('app://app' + cover))).status).toBe(404)
      expect((await search.search(args)).platforms.some(p => p.fromCache)).toBe(false)
      await expect(search.search({ ...args, platforms: ['unsupported'] })).rejects.toMatchObject({ code: 'invalid-arguments' })
    } finally { search.dispose() }
  })

  it('reports upstream throttling rather than a cached empty result; invalid foreign route never goes direct', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ error: 9, msg: '搜索过于频繁，请稍后再试', data: {} }))
    const search = createAndroidLiveSearch(p => androidMediaContext(p, null), { fetchImpl, resolve })
    try {
      const result = await search.search({ query: '测试', platforms: ['douyu', 'youtube', 'twitch'] })
      expect(result.items).toEqual([])
      expect(result.platforms).toMatchObject([
        { platform: 'douyu', ok: false, errorCode: 'rate-limited' },
        { platform: 'youtube', ok: false, errorCode: 'proxy-required', error: expect.stringContaining('底栏「网络」') },
        { platform: 'twitch', ok: false, errorCode: 'proxy-required', error: expect.stringContaining('底栏「网络」') },
      ])
      expect(fetchImpl).toHaveBeenCalledTimes(2)
      expect(fetchImpl.mock.calls.every(([input]) => new URL(String(input)).hostname === 'www.douyu.com')).toBe(true)
      await search.search({ query: '测试', platforms: ['douyu'] })
      expect(fetchImpl).toHaveBeenCalledTimes(4)
      expect(fetchImpl.mock.calls.every(([input]) => new URL(String(input)).hostname === 'www.douyu.com')).toBe(true)
    } finally { search.dispose() }
  })
})
