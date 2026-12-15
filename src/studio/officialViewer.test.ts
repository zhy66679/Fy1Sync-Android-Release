import { describe, expect, it } from 'vitest'
import { officialViewerUrl } from './officialViewer'
import type { MediaDescriptor, PlatformId } from '../core/types'

function media(platform: PlatformId, fields: Partial<MediaDescriptor> = {}): MediaDescriptor {
  return { platform, kind: 'hls', input: '', url: '/buffer/private-token/playlist.m3u8',
    label: 'live', loop: false, viaProxy: true, ...fields }
}
describe('Android official room links', () => {
  it.each([
    [media('bilibili', { sourceRoom: '12345', input: 'https://live.bilibili.com/12345?x=private' }), 'https://live.bilibili.com/12345'],
    [media('douyu', { sourceRoom: '9263298', directHeaders: { Cookie: 'sensitive' } }), 'https://www.douyu.com/9263298'],
    [media('huya', { sourceChannel: 'cool_room' }), 'https://www.huya.com/cool_room'],
    [media('douyin', { sourceRoom: '99900011', displayRoom: '1122' }), 'https://live.douyin.com/1122'],
    [media('twitch', { input: 'https://www.twitch.tv/streamer?token=private' }), 'https://www.twitch.tv/streamer'],
    [media('youtube', { input: 'https://youtu.be/abcdefghijk?si=private' }), 'https://www.youtube.com/watch?v=abcdefghijk'],
    [media('youtube', { sourceRoom: 'UCabcdefghijklmnopqrstuv' }), 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/live'],
  ])('builds a clean link from confirmed room identity or official URL', (descriptor, url) => {
    expect(officialViewerUrl(descriptor)).toEqual(url)
    expect(officialViewerUrl(descriptor)).not.toMatch(/private|sensitive|cookie|token/i)
  })
  it('does not open unknown inputs, direct media, internal IDs without public Douyin room, or lookalike hosts', () => {
    for (const item of [null, media('direct', { input: 'https://www.twitch.tv/streamer' }),
      media('twitch', { input: 'https://www.twitch.tv.not.example/streamer' }),
      media('twitch', { input: 'https://fake@www.twitch.tv/streamer' }),
      media('youtube', { input: 'https://www.youtube.com:8443/watch?v=abcdefghijk' }),
      media('douyin', { sourceRoom: '99900011' }),
      media('bilibili', { sourceRoom: '../api', url: 'https://live.bilibili.com/6' })]) {
      expect(officialViewerUrl(item)).toBeUndefined()
    }
  })
})
