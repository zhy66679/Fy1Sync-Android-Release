import { describe, expect, it } from 'vitest'
import { douyinEntryUrl } from './douyinEntry'
import { parseSourceInput } from './mediaSources'

describe('explicit Android 抖音直播 entry', () => {
  it.each([
    ['123', 'https://live.douyin.com/123'],
    ['抖音：12345678901234567890', 'https://live.douyin.com/12345678901234567890'],
    ['douyin:123', 'https://live.douyin.com/123'],
    ['抖音:\t123', 'https://live.douyin.com/123'],
    ['分享\thttps://v.douyin.com/Abc123/\r\n3.14 打开抖音', 'https://v.douyin.com/Abc123/'],
    ['live.douyin.com/123?from=app', 'https://live.douyin.com/123'],
    ['正在直播，打开抖音观看\r\nhttps://v.douyin.com/q_A-b/?from=copy&share_id=1\n复制链接', 'https://v.douyin.com/q_A-b/?share_id=1'],
    ['直播间 https://webcast.amemv.com/douyin/webcast/reflow/789?app_id=1&from=share', 'https://webcast.amemv.com/douyin/webcast/reflow/789?app_id=1'],
  ])('normalizes %s before the standard resolver', (text, url) => {
    expect(douyinEntryUrl(text)).toBe(url)
    expect(parseSourceInput(url)).toMatchObject({ ok: true, needsResolve: true, platform: 'douyin', url })
  })

  it('does not reinterpret other platforms in regular intake', () => {
    expect(parseSourceInput('123')).toMatchObject({ ok: true, platform: 'douyu' })
    expect(parseSourceInput('https://live.bilibili.com/123')).toMatchObject({ ok: true, platform: 'bilibili' })
  })

  it.each([
    'douyu:123', 'dy:123', '抖音号 123', '0123', '123456789012345678901', 'abc123', '抖音:\v123',
    'https://www.douyin.com/user/123', 'https://www.douyin.com/video/123', 'https://live.bilibili.com/123',
    'https://v.douyin.com.evil.example/abc/', 'https://live.douyin.com/12\n3',
    'https://v.douyin.com/a/\nhttps://v.douyin.com/b/', 'https://v.douyin.com/a/ 与 https://example.com',
    'https://example.com/a.m3u8', 'rtmp://example.com/a', ' '.repeat(8192) + '1',
  ])('rejects unsupported or ambiguous input: %#', text => {
    expect(douyinEntryUrl(text)).toBeNull()
  })
})
