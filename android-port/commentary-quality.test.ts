import { describe, expect, it } from 'vitest'
import { ANDROID_COMMENTARY_AUTO_QUALITY, androidDanmakuInterval, androidEcoYouTubeQuality, androidInitialPlaybackArgs } from '../src/core/androidPlayback'
import { selectYouTubeFormat, youtubeFormats } from '../server/platforms/youtube'
const format = (id: string, height: number, fps: number, tbr = 1000) => ({
  format_id: id, protocol: 'm3u8_native', height, fps, tbr, vcodec: 'avc1', acodec: 'mp4a',
  url: 'https://media.example.test/live.m3u8',
})
describe('default Android commentary quality', () => {
  it('changes only initial automatic YouTube commentary, preserving exact user-selected formats', () => {
    const source = { input: 'https://youtu.be/abcdefghijk', role: 'commentary', platform: 'youtube', preferAdaptive: true }
    expect(androidInitialPlaybackArgs(source)).toEqual({ ...source, quality: ANDROID_COMMENTARY_AUTO_QUALITY, preferAdaptive: false, preferHighestQuality: false })
    for (const overridden of [{ role: 'official' }, { platform: 'huya' }, { quality: '301' }, { quality: '1080p' }, { preferHighestQuality: true }, { preferHighestQuality: true, quality: 'auto' }]) {
      const original = { ...source, ...overridden }
      expect(androidInitialPlaybackArgs(original)).toBe(original)
    }
    expect(androidInitialPlaybackArgs([])).toEqual([])
  })
  it('picks a muxed 720p30 or lower if it exists; never removes high-quality manual options', () => {
    const formats = youtubeFormats({ formats: [format('301',1080,60),format('300',720,60),format('96',720,30),format('94',480,30)] })
    expect(selectYouTubeFormat(formats, ANDROID_COMMENTARY_AUTO_QUALITY)?.format_id).toBe('96')
    expect(selectYouTubeFormat(formats, '301')?.format_id).toBe('301')
    expect(selectYouTubeFormat(formats.filter(f=>f.fps===60), ANDROID_COMMENTARY_AUTO_QUALITY)?.format_id).toBe('300')
    expect(selectYouTubeFormat(formats.filter(f=>f.height!==720), ANDROID_COMMENTARY_AUTO_QUALITY)?.format_id).toBe('94')
  })
  it('only caps automatic primary YouTube quality when Android power saver is enabled', () => {
    expect(androidEcoYouTubeQuality(false)).toBeNull()
    expect(androidEcoYouTubeQuality(true)).toEqual({ quality: ANDROID_COMMENTARY_AUTO_QUALITY, preferAdaptive: false })
  })
  it('drains hidden or disabled Android scrolling chat less often without changing the visible cadence', () => {
    expect(androidDanmakuInterval(true, false, true)).toBe(16)
    expect(androidDanmakuInterval(false, false, true)).toBe(100)
    expect(androidDanmakuInterval(true, true, true)).toBe(100)
    expect(androidDanmakuInterval(false, false, false)).toBe(33)
  })
})
