import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ANDROID_COMMENTARY_AUTO_QUALITY, androidInitialPlaybackArgs } from '../src/core/androidPlayback'
import { createAndroidRoomQuality, ROOM_QUALITY_FILE } from './remember-room-quality'

let dir: string
let prefs: ReturnType<typeof createAndroidRoomQuality>
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fy1-room-quality-'))
  prefs = createAndroidRoomQuality(dir)
})
afterEach(() => rmSync(dir, { force: true, recursive: true }))
const room = { platform: 'douyu', input: '6657' }
const yt = { platform: 'youtube', input: 'https://youtu.be/LuKwFajn37U' }

describe('Android: last confirmed manual tier for the same room', () => {
  it.each([
    ['douyu', 'https://www.douyu.com/topic/x?rid=6657&token=secret', '6657', '0'],
    ['bilibili', 'b站:6657', 'https://live.bilibili.com/6657', '10000'],
    ['huya', 'hy kpl', 'https://www.huya.com/kpl', '2000'],
    ['douyin', '抖音:12345678901234567890', 'https://live.douyin.com/12345678901234567890', 'FULL_HD1'],
    ['youtube', 'https://www.youtube.com/watch?v=LuKwFajn37U&list=secret', yt.input, '616-1'],
    ['youtube', 'https://www.youtube.com/@Tester/live', 'https://www.youtube.com/@tester', '313'],
    ['twitch', 'Caster', 'https://www.twitch.tv/caster', 'chunked:hevc'],
  ])('retains exact %s ID across restarts and both roles, without persisting URLs', async (platform, input, canonical, quality) => {
    expect((await prefs.remember({ platform, input, quality })).ok).toBe(true)
    const text = readFileSync(join(dir, ROOM_QUALITY_FILE), 'utf8')
    expect(text).not.toMatch(/secret|https?:|LuKwFajn37U|www\.|watch\?|@tester|12345678901234567890/i)
    const restored = createAndroidRoomQuality(dir)
    for (const role of ['official', 'commentary']) {
      const args = { platform, input: canonical, role, preferAdaptive: true, preferHighestQuality: true, retainSeconds: 90 }
      const result = restored.apply(args, true, false)
      expect(result.preferred).toBe(quality)
      expect(androidInitialPlaybackArgs(result.args)).toEqual({ ...args, quality, preferAdaptive: false, preferHighestQuality: false })
      expect(args).not.toHaveProperty('quality')
    }
  })

  it('keeps the platform, room ID, video case, disabled, explicit choice and eco isolated', async () => {
    await prefs.remember({ ...room, quality: '2' })
    await prefs.remember({ ...yt, quality: '313' })
    expect(prefs.apply(room, false, false).args).toBe(room)
    expect(prefs.apply(room, true, true).args).toBe(room)
    for (const args of [
      { ...room, platform: 'bilibili' }, { ...room, input: '6658' },
      { ...room, quality: '3' }, { ...room, line: '2' }, { ...room, direct: {} },
      { ...yt, input: 'https://youtu.be/luKwFajn37U' }, { ...yt, input: '@LuKwFajn37U' },
      { ...yt, quality: ANDROID_COMMENTARY_AUTO_QUALITY }, { ...yt, quality: '1080p' },
      { ...yt, quality: '270' }, null, 'invalid',
    ]) expect(prefs.apply(args, true, false).args).toBe(args)
    const capped = { ...yt, quality: '1080p', preferAdaptive: false, preferHighestQuality: false }
    expect(prefs.apply(capped, true, false).preferred).toBe('313')
    expect(prefs.apply({ ...room, quality: 'auto' }, true, false).preferred).toBe('2')
  })

  it('rejects direct streams, share tokens, non-public hosts, headers and invalid tier IDs', async () => {
    for (const args of [
      { platform: 'direct', input: 'https://foo.test/video.m3u8?secret', quality: '2' },
      { platform: 'douyin', input: 'https://v.douyin.com/secret/', quality: 'hd' },
      { platform: 'douyin', input: 'https://webcast.amemv.com/webcast/reflow/123/', quality: 'hd' },
      { ...room, input: 'https://www.douyu.com.bad.example/6657', quality: '2' },
      { ...room, input: 'https://user:pass@www.douyu.com/6657', quality: '2' },
      { ...room, quality: '2', headers: {} }, { ...room, quality: '99999' },
      { ...room, quality: '1080p' }, { ...yt, quality: 'auto' },
      { ...yt, quality: ANDROID_COMMENTARY_AUTO_QUALITY }, { ...yt, quality: 'x'.repeat(101) },
      { ...yt, quality: 'https://cdn.test/video?secret' }, { ...yt, quality: '720p\n' },
      { platform: 'twitch', input: 'caster', quality: 'chunked:secret' }, null, {},
    ]) expect((await prefs.remember(args)).ok).toBe(false)
    expect(prefs.apply(room, true, false).preferred).toBeUndefined()
  })

  it('serializes edits, retains only 60 most recent choices and clears across restarts', async () => {
    const writes = Array.from({ length: 61 }, (_, i) => prefs.remember({
      platform: 'douyu', input: String(i + 1), quality: '1',
    }))
    writes.push(prefs.remember({ platform: 'douyu', input: '2', quality: '4' }))
    expect((await Promise.all(writes)).every(r => r.ok)).toBe(true)
    const restored = createAndroidRoomQuality(dir)
    const quality = (input: string) => restored.apply({ platform: 'douyu', input }, true, false).preferred
    expect(quality('1')).toBeUndefined()
    expect(quality('2')).toBe('4')
    expect(quality('61')).toBe('1')
    expect(JSON.parse(readFileSync(join(dir, ROOM_QUALITY_FILE), 'utf8')).entries).toHaveLength(60)
    await restored.clear()
    expect(createAndroidRoomQuality(dir).apply({ ...room, input: '2' }, true, false).preferred).toBeUndefined()
  })

  it('ignores corrupted storage and never forwards a malformed stored tier', async () => {
    await prefs.remember({ ...room, quality: '0' })
    const path = join(dir, ROOM_QUALITY_FILE)
    const file = JSON.parse(readFileSync(path, 'utf8'))
    file.entries[0].quality = 'https://cdn.test?secret'
    for (const text of [JSON.stringify(file), '{invalid']) {
      writeFileSync(path, text)
      const restored = createAndroidRoomQuality(dir)
      expect(restored.apply(room, true, false).args).toBe(room)
      expect((await restored.remember({ ...room, quality: '4' })).ok).toBe(true)
      expect(restored.apply(room, true, false).preferred).toBe('4')
    }
  })
})
