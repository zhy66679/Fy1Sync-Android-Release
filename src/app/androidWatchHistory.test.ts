import { afterEach, describe, expect, it, vi } from 'vitest'
import { androidWatchRoom, clearAndroidWatchHistory, getAndroidWatchHistory, recordAndroidWatch } from './androidWatchHistory'
import type { LastSource } from './lastSources'
import { savedRoomKey } from '../core/savedRoomIdentity'

const source: LastSource = { platform: 'douyu', label: '赛事解说', input: '6657' }
afterEach(() => vi.unstubAllGlobals())

describe('Android room history boundary', () => {
  it.each([
    ['douyu', 'https://www.douyu.com/topic/x?rid=6657&token=secret', 'https://www.douyu.com/6657'],
    ['douyu', 'dy6657', 'https://www.douyu.com/6657'],
    ['bilibili', 'b站:100', 'https://live.bilibili.com/100'],
    ['huya', 'hy kpl', 'https://www.huya.com/kpl'],
    ['douyin', '抖音:12345678901234567890', 'https://live.douyin.com/12345678901234567890'],
    ['douyin', '直播中 https://v.douyin.com/x1_2/?sec_user_id=secret 看看吧', 'https://v.douyin.com/x1_2/'],
    ['douyin', 'https://webcast.amemv.com/webcast/reflow/123/?share_id=secret', 'https://webcast.amemv.com/webcast/reflow/123/'],
    ['youtube', 'https://youtube.com/watch?v=LuKwFajn37U&list=secret#abc', 'https://www.youtube.com/watch?v=LuKwFajn37U'],
    ['youtube', 'https://youtu.be/LuKwFajn37U?si=secret', 'https://www.youtube.com/watch?v=LuKwFajn37U'],
    ['youtube', 'https://www.youtube.com/channel/UC1234567890123456789012/live', 'https://www.youtube.com/channel/UC1234567890123456789012/live'],
    ['twitch', 'Caster', 'https://www.twitch.tv/caster'],
  ])('retains only an independently reloadable %s identity from %s', (platform, input, canonical) => {
    const clean = androidWatchRoom({ platform, input, role: 'commentary', label: '测试' })
    expect(clean).toMatchObject({ platform, input: canonical, role: 'commentary' })
    expect(androidWatchRoom(clean)).toEqual(clean)
    expect(savedRoomKey(platform, clean!.input)).toBe(savedRoomKey(platform, canonical))
  })

  it.each([
    ['direct', 'https://live.example.org/1/index.m3u8?token=private'],
    ['direct', 'rtmps://live.example.org/pub/key'], ['file', 'file:///tmp/foo.mp4'],
    ['test', '/test-sources/dummy.mp4'], ['douyin', 'https://live.douyin.com.evil.example/1'],
    ['twitch', 'https://media.twitch.tv/index'], ['youtube', 'https://www.youtube.com/oauth'],
    ['douyu', 'https://user:pass@www.douyu.com/6657'], ['bilibili', 'https://live.bilibili.com/123/abcd.m3u8'],
    ['huya', 'https://www.huya.com:123/1'], ['douyu', 'https://www.douyu.com/123/stream.flv?token=private'],
  ])('refuses %s private, unsupported or non-room input %s', (platform, input) => {
    expect(androidWatchRoom({ platform, input, role: 'official', label: '直播' })).toBeNull()
  })

  it('does not pass private URL, name, caption, headers or arbitrary metadata across the bridge', async () => {
    const invoke = vi.fn(async () => ({ ok: true, value: null }))
    vi.stubGlobal('streamSyncer', { invoke })
    const unsafe = { ...source, input: 'https://www.douyu.com/6657?token=' + 'private'.repeat(180),
      label: 'Basic private', streamerName: 'Cookie: private', displayRoom: 'private',
      url: 'https://private.invalid/index.m3u8?token=private', metadata: { token: 'private' } }
    await recordAndroidWatch(unsafe, 'official')
    await recordAndroidWatch({ ...unsafe, platform: 'direct' }, 'official')
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('recordAndroidWatch', {
      input: 'https://www.douyu.com/6657', platform: 'douyu', label: '斗鱼', role: 'official',
      displayRoom: '6657', timezoneOffset: new Date().getTimezoneOffset(),
    })
    expect(androidWatchRoom({ ...unsafe, headers: {}, role: 'official' })).toBeNull()
  })

  it('keeps gestures ordered and lets a user retry after an error', async () => {
    const started: string[] = []
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    vi.stubGlobal('streamSyncer', { invoke: async (method: string) => {
      started.push(method)
      if (method === 'recordAndroidWatch') {
        await blocked
        return { ok: false, message: '失败' }
      }
      return { ok: true, value: method === 'getAndroidWatchHistory' ? [] : null }
    } })
    const first = recordAndroidWatch(source, 'official')
    const second = clearAndroidWatchHistory()
    const third = getAndroidWatchHistory()
    await Promise.resolve()
    expect(started).toEqual(['recordAndroidWatch'])
    release()
    await expect(first).rejects.toThrow('失败')
    await second
    expect(await third).toEqual([])
    expect(started).toEqual(['recordAndroidWatch', 'clearAndroidWatchHistory', 'getAndroidWatchHistory'])
  })
})
