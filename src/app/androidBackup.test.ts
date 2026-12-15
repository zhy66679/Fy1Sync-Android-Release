import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, mergeSettings } from './settings'
import {
  BACKUP_MAX_BYTES, createAndroidBackup, mergeAndroidBackupSettings, parseAndroidBackup, portableAndroidRoom,
} from './androidBackup'

const room = { role: 'official' as const, platform: 'douyu' as const, input: '6657', label: '赛事直播', notify: true }
const envelope = {
  format: 'fy1sync-android-backup', version: 1, createdAt: '2026-12-14T01:00:00.000Z', settings: {},
  rooms: [room], skippedRooms: 0,
}
const read = (patch: object) => parseAndroidBackup(JSON.stringify({ ...envelope, ...patch }))

describe('Android portable backup', () => {
  it('round-trips preferences, order, media roles and notices without account or device snapshots', () => {
    const settings = mergeSettings({
      androidAccent: '#fab456', volume: { official: .45, commentary: .7 }, autoHighestQuality: false,
      autoSyncEnabled: true, performanceMode: true, sidebarVisible: false,
      danmaku: { enabled: false, fontSize: 32, filter: { blockedPatterns: ['secret'], blockedUsers: ['secret'], maxLength: 40 } },
    })
    const backup = createAndroidBackup(Object.assign(settings, {
      credentials: 'secret', password: 'secret', proxy: 'secret', history: ['secret'], extra: 'secret',
      basicClockMemory: [{ roomId: 'secret' }], shortcuts: { togglePlayback: ['secret'] },
    }), [
      { ...room, metadata: { title: 'secret' }, savedAt: 999, id: 'secret', refreshError: 'secret' },
      { ...room, role: 'commentary', platform: 'twitch', input: 'eslcs', label: '解说' },
      { ...room, platform: 'direct', input: 'https://live.example.org/master.m3u8?auth=secret' },
    ])
    const text = JSON.stringify(backup)
    expect(text).not.toMatch(/secret|history|proxy|credentials|metadata|savedAt|basicClockMemory|shortcuts|password|roomId|refreshError/)
    expect(backup.rooms).toEqual([room, { ...room, role: 'commentary', platform: 'twitch', input: 'eslcs', label: '解说' }])
    expect(backup.skippedRooms).toBe(1)
    expect(backup.settings).toMatchObject({
      androidAccent: '#FAB456', volume: { official: .45, commentary: .7 }, autoHighestQuality: false,
      autoSyncEnabled: true, performanceMode: true, danmaku: { enabled: false, fontSize: 32 },
    })
    expect(parseAndroidBackup('\uFEFF' + text)).toEqual(backup)
    const current = mergeSettings({
      danmaku: { filter: { blockedPatterns: ['local pattern'], blockedUsers: ['local id'], maxLength: 5 } },
      sidebarVisible: false, shortcutsEnabled: false,
    })
    const merged = mergeAndroidBackupSettings(current, backup.settings)
    expect(merged).toMatchObject({
      sidebarVisible: false, shortcutsEnabled: false, autoHighestQuality: false, preferAdaptive: false,
      youtubeDefaultQuality: '1080p', danmaku: { enabled: false, fontSize: 32,
        filter: { blockedPatterns: ['local pattern'], blockedUsers: ['local id'], maxLength: 40 } },
    })
    expect(current.danmaku.enabled).toBe(true)
    expect(current.danmaku.filter.maxLength).toBe(5)
  })

  it('migrates normalized global matching regions and camera preferences, not source-keyed history', () => {
    const rect = { x: 0.1, y: 0.2, w: 0.5, h: 0.6 }
    const region = { ...rect, roomId: 'secret' }
    const imported = read({ settings: {
      frameHashRegions: { official: region }, frameHashMasks: [region, { x: -1 }, ...Array(10).fill(region)],
      recognitionMode: 'secret', cameraUpscale: 'quality', basicClockRoi: region, sidebarVisible: false,
      basicClockMemory: [{ sourceKey: 'secret' }],
    } })
    expect(imported.settings).toMatchObject({
      frameHashRegions: { official: rect }, recognitionMode: 'frame-hash', cameraUpscale: 'quality',
      basicClockRoi: rect, sidebarVisible: false,
    })
    expect(imported.settings.frameHashMasks).toHaveLength(7)
    expect(JSON.stringify(imported)).not.toMatch(/secret|roomId|sourceKey|basicClockMemory/)
  })

  it('only applies selected fields, normalizes values, and rejects unknown data even after preview', () => {
    const imported = read({
      auth: 'secret', network: { proxy: 'secret' },
      settings: { volume: { official: 9, commentary: -10, extra: 'secret' }, bufferRetentionSeconds: -1, androidAccent: 'secret',
        proxy: 'secret', searchHistory: ['secret'], shortcutsEnabled: false, basicClockMemory: [{ key: 'secret' }] },
    })
    expect(imported.settings).toEqual({
      volume: { official: 1, commentary: 0 }, bufferRetentionSeconds: 30, androidAccent: DEFAULT_SETTINGS.androidAccent,
    })
    const current = mergeSettings({ performanceMode: true, autoSyncEnabled: true })
    expect(mergeAndroidBackupSettings(current, { ...imported.settings, shortcutsEnabled: false })).toMatchObject({
      shortcutsEnabled: true, performanceMode: true, autoSyncEnabled: true,
    })
    expect(JSON.stringify(imported)).not.toContain('secret')
  })

  it.each([
    ['douyu', 'https://www.douyu.com/topic/x?rid=6657&token=secret', 'https://www.douyu.com/6657'],
    ['bilibili', 'https://live.bilibili.com/123456?cookie=secret#secret', 'https://live.bilibili.com/123456'],
    ['huya', 'https://m.huya.com/Fy1?share=secret', 'https://www.huya.com/Fy1'],
    ['douyin', '抖音：https://v.douyin.com/X1abc/?sec_user_id=secret', 'https://v.douyin.com/X1abc/'],
    ['douyin', 'https://live.douyin.com/123456?from=secret', 'https://live.douyin.com/123456'],
    ['twitch', 'https://m.twitch.tv/ESLCS?session=secret', 'https://www.twitch.tv/ESLCS'],
    ['youtube', 'https://www.youtube.com/watch?v=StageA12345&si=secret#secret', 'https://www.youtube.com/watch?v=StageA12345'],
    ['youtube', 'https://youtu.be/StageB67890?si=secret', 'https://www.youtube.com/watch?v=StageB67890'],
    ['youtube', 'https://www.youtube.com/@PGL/live?si=secret', 'https://www.youtube.com/@PGL/live'],
    ['direct', 'http://livestream.example.org/live/index.m3u8', 'http://livestream.example.org/live/index.m3u8'],
    ['direct', 'https://media.example.net/live.mp4', 'https://media.example.net/live.mp4'],
  ])('projects only the reusable %s identity in %s', (platform, input, expected) => {
    const clean = portableAndroidRoom({ ...room, platform, input, label: 'Authorization: Bearer secret' })
    expect(clean?.input).toBe(expected)
    expect(clean?.notify).toBe(platform === 'direct' ? undefined : true)
    expect(JSON.stringify(clean)).not.toContain('secret')
    expect(portableAndroidRoom(clean)).toEqual(clean)
  })

  it.each([
    'rtmps://media.example.com/app/stream-key', 'file:///sdcard/movie.mp4', '/test-sources/index.m3u8',
    'https://user:pass@media.example.com/master.m3u8', 'https://media.example.com/master.m3u8?sig=123',
    'https://media.example.com/master.m3u8#xyz', 'https://media.example.com/token/123/master.m3u8',
    'https://media.example.com/%54oken/123/master.m3u8', 'https://media.example.com/id=123/master.m3u8',
    'http://localhost/master.m3u8', 'http://sub.localhost./master.m3u8', 'http://127.1/live.m3u8',
    'http://2130706433/live.m3u8', 'http://10.0.2.2/live.m3u8', 'https://nas.home.arpa/video.mkv',
    'http://172.16.0.1/live.flv', 'http://192.168.1.25/live.flv', 'http://169.254.169.254/live.m3u8',
    'http://[::1]/live.m3u8', 'http://[::ffff:127.0.0.1]/video.mp4', 'http://127.0.0.1.nip.io/stream.ts',
    'https://media.example.com/admin', 'https://www.youtube.com/watch?v=StageA12345',
  ])('skips non-portable direct input: %s', input => {
    expect(portableAndroidRoom({ ...room, platform: 'direct', input })).toBeNull()
  })

  it('strips unsafe records from incoming files and counts each skip exactly once', () => {
    const bad = [
      { input: 'https://douyu.com.evil.example/123' }, { platform: 'twitch', input: 'https://twitch.tv/videos/123' },
      { platform: 'youtube', input: 'https://www.youtube.com/redirect?q=secret' },
      { platform: 'bilibili', input: 'https://a:b@live.bilibili.com/123' },
      { platform: 'huya', input: 'https://m.huya.com/abc/secret' }, { platform: 'file' },
      { role: 'admin' }, { input: '123\n' }, { label: 'a'.repeat(101) }, { notify: 1 },
      { headers: { Cookie: 'secret' } }, { platform: 'direct', input: 'https://example.com/live.ts', headers: { Referer: 'secret' } },
    ].map(data => ({ ...room, ...data }))
    const parsed = read({ rooms: [...bad, room], skippedRooms: 2 })
    expect(parsed.rooms).toEqual([room])
    expect(parsed.skippedRooms).toBe(bad.length + 2)
    expect(parseAndroidBackup(JSON.stringify(parsed))).toEqual(parsed)
    expect(JSON.stringify(parsed)).not.toContain('secret')
  })

  it('never invokes a room getter or uses inherited properties', () => {
    let readInput = false
    expect(portableAndroidRoom({ ...room, get input() { readInput = true; return '6657' } })).toBeNull()
    expect(readInput).toBe(false)
    expect(portableAndroidRoom(Object.create(room))).toBeNull()
  })

  it('rejects invalid envelopes and unsupported versions with a safe error, without prototype mutation', () => {
    for (const bad of [
      { format: 'unknown' }, { createdAt: 'secret' }, { skippedRooms: -1 }, { skippedRooms: 1.1 },
      { settings: [] }, { settings: null }, { rooms: {} }, { settings: { prototype: { extra: 'secret' } } },
      { settings: { constructor: { prototype: { extra: 'secret' } } } },
    ]) expect(() => read(bad)).toThrow(/备份格式/)
    expect(() => read({ version: 2 })).toThrow(/备份版本/)
    expect(() => parseAndroidBackup('{"cookie":"secret"')).toThrow(/备份格式/)
    expect(() => parseAndroidBackup(JSON.stringify(envelope).replace('"settings":{}', '"settings":{"__proto__":{"extra":"secret"}}'))).toThrow(/备份格式/)
    expect({}).not.toHaveProperty('extra')
  })

  it('bounds counts and UTF-8 bytes independently of JavaScript string length', () => {
    expect(BACKUP_MAX_BYTES).toBe(524288)
    const many = Array.from({ length: 100 }, (_, i) => ({ ...room, input: String(1000 + i) }))
    expect(read({ rooms: many }).rooms).toHaveLength(100)
    expect(() => read({ rooms: [...many, room] })).toThrow(/100/)
    expect(() => read({ rooms: many, skippedRooms: 1 })).toThrow(/100/)
    expect(() => createAndroidBackup(DEFAULT_SETTINGS, [...many, room])).toThrow(/100/)
    expect(() => read({ extra: '中'.repeat(180_000) })).toThrow(/512/)
  })
})
