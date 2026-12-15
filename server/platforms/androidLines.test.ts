import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { activeLine } from './androidLines'
import { resolveBilibili } from './bilibili'
import { resolveDouyin } from './douyin'
import { resolveDouyu } from './douyu'
import { resolveHuya } from './huya'
import { syntheticDouyinPage } from './fixtures/douyinFixture'
import type { ResolveResult, ResolverDeps } from './types'

const base = (): ResolverDeps => ({
  fetchText: vi.fn(), fetchJson: vi.fn(), proxify: url => url, androidVideo: () => 0,
})
function checked(result: ResolveResult) {
  if (!result.ok) throw new Error(result.failure.message)
  const lines = activeLine(result.stream)!
  expect(lines.options).toHaveLength(2)
  expect(lines.options.map(item => item.id)).toContain(lines.selected)
  expect(JSON.stringify(lines)).not.toMatch(/https:|SECRET|SYNTHETIC|huya|cdn|ws-h5|flv\./)
  expect(result.stream.qualities?.filter(option => option.lines)).toHaveLength(1)
  return { lines, stream: result.stream, target: lines.options.find(item => item.id !== lines.selected)!.id }
}

describe('Android provider-backed source lines', () => {
  it('keeps Bilibili actual QN and line across signed URL refresh, reorder and duplicate entries', async () => {
    const cdns = ['one', 'two', 'one']
    const load = (selectedLineId?: string) => resolveBilibili('12345', {
      ...base(), quality: '400', selectedLineId,
      fetchJson: async () => ({ code: 0, data: { live_status: 1, room_id: 12345, playurl_info: { playurl: {
        g_qn_desc: [{ qn: 250, desc: '超清' }, { qn: 400, desc: '蓝光' }],
        stream: [{ protocol_name: 'http_hls', format: [{ format_name: 'ts', codec: [{
          codec_name: 'avc', current_qn: 250, accept_qn: [250, 400], base_url: '/live.m3u8',
          url_info: cdns.map((name, n) => ({ host: 'https://' + name + '.bilivideo.com', extra: '?sig=SECRET' + n })),
        }] }] }],
      } } } }),
    })
    const first = checked(await load())
    expect(first.stream.quality).toBe('250')
    cdns.unshift('two')
    const next = checked(await load(first.target))
    expect(next.lines.selected).toBe(first.target)
    expect(new URL(next.stream.url).hostname).toBe('two.bilivideo.com')
    cdns.splice(0, cdns.length, 'one', 'one')
    const single = await load(first.target)
    expect(single.ok && activeLine(single.stream)).toBeUndefined()
  })
  it('uses confirmed Douyu CDN identity, not the requested identity when reassigned', async () => {
    let reassign = false
    const load = (selectedLineId?: string) => resolveDouyu('9999', {
      ...base(), selectedLineId, douyuRoomIdentity: { room: '9999', inputRoom: '9999' },
      fetchJson: async (url, init) => {
        if (url.includes('getEncryption')) return { error: 0, data:
          { rand_str: 'seed', key: 'key', enc_time: 3, is_special: 0, enc_data: 'opaque-encryption-data' } }
        const cdn = (!reassign && new URLSearchParams(String(init?.body)).get('cdn')) || 'ws-h5'
        return { error: 0, data: { rtmp_url: 'https://' + cdn + '.douyucdn.invalid/live', rtmp_live: '9999.flv?signature=SECRET',
          rate: 0, multirates: [{ name: '原画', rate: 0 }], rtmp_cdn: cdn, cdnsWithName: [{ cdn: 'ws-h5' }, { cdn: 'tct-h5' }] } }
      },
    })
    const first = checked(await load())
    const next = checked(await load(first.target))
    expect(next.lines.selected).toBe(first.target)
    expect(next.stream.douyuWatchCdn).toBe('tct-h5')
    reassign = true
    expect(checked(await load(first.target)).lines.selected).toBe(first.lines.selected)
  })
  it('selects a distinct Huya endpoint and signs only in the resolver', async () => {
    const load = (selectedLineId?: string) => resolveHuya('123456', {
      ...base(), selectedLineId, now: () => 1_792_257_600_000,
      fetchText: async () => readFileSync(new URL('./fixtures/huya-live.html', import.meta.url), 'utf8'),
    })
    const first = checked(await load())
    const next = checked(await load(first.target))
    expect(next.lines.selected).toBe(first.target)
    expect(new URL(next.stream.url).host).not.toBe(new URL(first.stream.url).host)
    expect((await load('f'.repeat(24))).ok).toBe(false)
  })
  it('exposes only actual FLV/HLS variants for Douyin, and does not affect desktops', async () => {
    const deps = { ...base(), fetchText: async () => syntheticDouyinPage() }
    const first = checked(await resolveDouyin('100', deps))
    expect(first.lines.options.map(item => item.label)).toEqual(['FLV', 'HLS'])
    const next = checked(await resolveDouyin('100', { ...deps, selectedLineId: first.target }))
    expect(next.stream.kind).toBe('hls')
    expect(next.lines.selected).toBe(first.target)
    const desktop = await resolveDouyin('100', { ...deps, androidVideo: undefined })
    expect(desktop.ok && activeLine(desktop.stream)).toBeUndefined()
  })
})
