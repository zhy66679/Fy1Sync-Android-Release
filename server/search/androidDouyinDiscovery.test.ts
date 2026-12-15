import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createDouyinDiscovery, parseDouyinDirectory } from '../../android-port/douyin-discovery'
import { androidMediaContext } from '../androidMediaRouting'
import { SearchImageStore } from './imageStore'

const card = (id: string) => `<li><a class="LiveLinkA" href="https://live.douyin.com/${id}">
  <div><span data-e2e="livecard-usercount">3.2万</span></div><p data-e2e="livecard-title">排位 &amp; 教学</p>
  <div><object><a href="//www.douyin.com/user/example" data-e2e="livecard-metatext">主播乙</a></object></div>
</a></li>`
const list = (cards: string) => '<ul class="list" data-e2e="scroll-list">' + cards + '</ul>'
const serve = (html: string, status = 200) => new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } })
const network = () => androidMediaContext('douyin', { foreignProxyUrl: 'http://127.0.0.1:7890' })
function fixture(html: string, status = 200) {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => serve(html, status))
  const images = new SearchImageStore()
  const search = createDouyinDiscovery(network, { fetchImpl, resolve: async () => ['1.1.1.1'], images: () => images })
  return { search, fetchImpl }
}

const cover = 'https://p11-webcast-sign.douyinpic.com/webcast-cover/abc~thumb:640:0.webp?sign=private'
const avatar = 'https://p26.douyinpic.com/aweme/100x100/aweme-avatar/abc.jpeg'
const meta = (data: unknown) => '<script nonce="example">self.__pace_f.push('
  + JSON.stringify([1, 'f:' + JSON.stringify(['$', '$L14', null, { roomsData: { data } }]) + '\n']) + ')</script>'
const localImage = /^\/search-image\/[0-9a-f]{32}$/

describe('Android 抖音公开直播分区', () => {
  it('only accepts visible public directory cards and canonical numeric room IDs', () => {
    const first = card('98765432101234567890')
    const bad = ['', '0', '000123', '9'.repeat(21), '1?secret=foo', '1/2'].map(card).join('')
      + card('123').replace('live.douyin.com', 'live.douyin.com.example.com')
    expect(parseDouyinDirectory(list(first + first + bad))).toEqual([{
      id: 'douyin:online:98765432101234567890', platform: 'douyin', roomId: '98765432101234567890',
      url: 'https://live.douyin.com/98765432101234567890', nickname: '主播乙', title: '排位 & 教学', viewerText: '3.2万',
    }])
    expect(parseDouyinDirectory(card('123'))).toEqual([])
    expect(parseDouyinDirectory(list(card('123').replace('主播乙', 'https://example.org/?token=x')))[0]?.nickname).toBe('抖音直播间')
  })
  it('uses a real category path, caches only public cards and does not transmit the original query', async () => {
    const { search, fetchImpl } = fixture(list(card('222') + card('333').replace('主播乙', '主播甲')))
    expect(await search.search({ query: '金铲铲' })).toMatchObject({ ok: true, value: { scope: '金铲铲之战', items: [{ roomId: '222' }, { roomId: '333' }] } })
    expect(await search.search({ query: '金铲铲 主播甲' })).toMatchObject({ ok: true, value: { items: [{ roomId: '333' }] } })
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe('https://live.douyin.com/categorynew/4_103_1_1010055')
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers)
    expect(headers.has('cookie') || headers.has('authorization')).toBe(false)
    await search.search({ query: '铲铲', refresh: true })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    search.dispose()
    await search.search({ query: '铲铲' })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })
  it('matches the visible nickname or title; a valid empty match is distinct from unavailable', async () => {
    const { search, fetchImpl } = fixture(list(card('222')))
    expect(await search.search({ query: '主播乙' })).toMatchObject({ ok: true, value: { items: [{ roomId: '222' }] } })
    expect(await search.search({ query: '排位' })).toMatchObject({ ok: true, value: { items: [{ roomId: '222' }] } })
    expect(await search.search({ query: '没看过的人' })).toMatchObject({ ok: true, value: { items: [] } })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })
  it('finds public nicknames and titles using the same query and keeps their category on refresh', async () => {
    const { search, fetchImpl } = fixture(list(card('321').replace('主播乙', '主<em>播</em>乙')))
    await search.search({ query: '王者' })
    for (const query of ['主播乙', '＠主播乙', '排位', '教学']) {
      expect(await search.search({ query })).toMatchObject({ value: { scope: '王者荣耀', items: [{ roomId: '321', nickname: '主播乙' }] } })
    }
    expect(fetchImpl).toHaveBeenCalledOnce()
    await search.search({ query: '主播乙', refresh: true })
    expect(String(fetchImpl.mock.calls[1]![0])).toBe('https://live.douyin.com/categorynew/4_103_1_1010045')
  })
  it('pairs only visible room IDs with their own local cover tokens; relays on the domestic route', async () => {
    const urls: string[] = []
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      urls.push(String(input))
      return new Response(Uint8Array.from([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]), { headers: { 'Content-Type': 'image/webp' } })
    })
    const images = new SearchImageStore({ fetchImpl, resolve: async () => ['1.1.1.1'] })
    const source = list(card('222') + card('333')) + meta([
      { web_rid: '444', cover, avatar },
      { web_rid: '333', cover: 'https://localhost/x.webp', avatar: 'javascript:alert(1)' },
      { web_rid: '222', cover, avatar, stream: 'private-stream', nickname: 'forged' },
    ])
    const directory = createDouyinDiscovery(network, {
      images: () => images, fetchImpl: async () => serve(source), resolve: async () => ['1.1.1.1'],
    })
    const result = await directory.search({ query: '游戏' })
    expect(result.value?.items).toMatchObject([
      { roomId: '222', nickname: '主播乙', coverUrl: expect.stringMatching(localImage), avatarUrl: expect.stringMatching(localImage) },
      { roomId: '333', coverUrl: null, avatarUrl: null },
    ])
    expect(JSON.stringify(result)).not.toMatch(/douyinpic|private|forged/)
    expect(fetchImpl).not.toHaveBeenCalled()
    const local = 'app://app' + result.value!.items[0]!.coverUrl
    for (let i = 0; i < 2; i++) {
      const response = await images.response(new Request(local))
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('image/webp')
    }
    expect(urls).toEqual([cover])
    const headers = new Headers(fetchImpl.mock.calls[0]![1]?.headers)
    expect(headers.get('referer')).toBe('https://live.douyin.com/')
    expect(headers.has('cookie') || headers.has('authorization')).toBe(false)
    expect((await images.response(new Request(local + '?override=1'))).status).toBe(404)
    images.dispose()
    expect((await images.response(new Request(local))).status).toBe(404)
  })
  it('rejects malformed frames, non-CDN targets and responses that are not images', async () => {
    const images = new SearchImageStore({ fetchImpl: async () => serve('<script>alert(1)</script>'), resolve: async () => ['1.1.1.1'] })
    const register = (raw: unknown) => images.registerDouyin(raw, network)
    for (const invalid of [null, {}, 'data:image/png;base64,AAAA', cover.replace('https:', 'http:'),
      cover.replace('p11-', 'p999-'), cover.replace('douyinpic.com', 'douyinpic.com.example.net'),
      cover.replace('.com/', '.com:88/'), cover.replace('https://', 'https://u:p@'), cover + '#x',
      cover.replace('webcast-cover', 'other'), cover.replace('.webp', '.html'), cover + '\n']) {
      expect(register(invalid)).toBeNull()
    }
    const wrong = meta([{ web_rid: 222, cover }]) + meta({ web_rid: '222', cover })
      + '<script>self.__pace_f.push({"roomsData":</script>'
    expect(parseDouyinDirectory(wrong, register)).toEqual([])
    const room = parseDouyinDirectory(wrong + list(card('222')), register)[0]
    expect(room?.coverUrl).toBeUndefined()
    expect(room?.nickname).toBe('主播乙')
    expect((await images.response(new Request('app://app' + register(cover)))).status).toBe(502)
  })
  it('fails closed on redirects, verification pages, login walls or oversized bodies', async () => {
    for (const [html, status] of [[list(card('1')), 302], ['<html>请验证</html>', 200], [list(card('1')), 403], ['x'.repeat(4 * 1_048_576) + list(card('1')), 200]] as const) {
      const { search, fetchImpl } = fixture(html, status)
      expect(await search.search({ query: '游戏' })).toMatchObject({ ok: false, code: 'unavailable' })
      expect(fetchImpl).toHaveBeenCalledOnce()
    }
  })
  it('does not issue a request for IDs, links or invalid IPC', async () => {
    const { search, fetchImpl } = fixture(list(card('222')))
    for (const args of [undefined, { query: 'https://live.douyin.com/123' }, { query: '123' }, { query: '音乐', path: '/evil' }, { query: '游戏', platforms: ['douyu'] }])
      expect(await search.search(args)).toMatchObject({ ok: false, code: 'invalid-arguments' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it.runIf(process.env.FY1_DOUYIN_DIRECTORY_HTML)('parses an opt-in live response without logging its contents', async () => {
    const { search } = fixture(readFileSync(process.env.FY1_DOUYIN_DIRECTORY_HTML!, 'utf8'))
    const res = await search.search({ query: process.env.FY1_DOUYIN_DIRECTORY_QUERY || '金铲铲' })
    if (process.env.FY1_DOUYIN_DIRECTORY_NICKNAME) {
      const match = await search.search({ query: process.env.FY1_DOUYIN_DIRECTORY_NICKNAME })
      expect(match.value?.items.some(i => i.nickname.includes(process.env.FY1_DOUYIN_DIRECTORY_NICKNAME!))).toBe(true)
    }
    expect(res.ok).toBe(true)
    const items = res.value!.items
    expect(items.length).toBeGreaterThan(0)
    expect(items.every(item => /^https:\/\/live\.douyin\.com\/[1-9]\d{0,19}$/.test(item.url))).toBe(true)
    const covers = items.filter(i => i.coverUrl && localImage.test(i.coverUrl)).length
    const avatars = items.filter(i => i.avatarUrl && localImage.test(i.avatarUrl)).length
    expect(covers).toBeGreaterThan(0)
    expect(JSON.stringify(res)).not.toContain('douyinpic.com')
    console.info('Public page cards / covers / avatars:', items.length, covers, avatars)
  })
})
