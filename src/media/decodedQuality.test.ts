import { describe, expect, it } from 'vitest'
import { decodedQualityLabel, differsFromNominal, nominalSourceHeight, readDecodedResolution } from './decodedQuality'

describe('observed Android playback dimensions', () => {
  it('uses intrinsic video dimensions only with decoded data, not a CSS box or platform label', () => {
    const sample = { videoWidth: 1280, videoHeight: 720, readyState: 2 }
    expect(readDecodedResolution(sample)).toEqual({ width: 1280, height: 720 })
    expect(readDecodedResolution({ ...sample, readyState: 1 })).toBeNull()
    expect(readDecodedResolution({ ...sample, videoHeight: 0 })).toBeNull()
    expect(readDecodedResolution({ ...sample, videoWidth: Infinity })).toBeNull()
  })
  it('uses full dimensions for comparisons and a short-edge label for portrait sources', () => {
    expect(decodedQualityLabel({ width: 1080, height: 1920 })).toBe('1080p')
    expect(differsFromNominal(1080, { width: 1920, height: 1088 })).toBe(false)
    expect(differsFromNominal(1080, { width: 1280, height: 720 })).toBe(true)
    expect(differsFromNominal(720, { width: 720, height: 1280 })).toBe(false)
  })
  it('never invents a resolution from platform marketing names or bitrate', () => {
    expect(nominalSourceHeight('原画')).toBeUndefined()
    expect(nominalSourceHeight('蓝光4M')).toBeUndefined()
    expect(nominalSourceHeight('平台 6000 kbps')).toBeUndefined()
    expect(nominalSourceHeight('高清', 720)).toBe(720)
    expect(nominalSourceHeight('1080p60 原画')).toBe(1080)
    expect(nominalSourceHeight('4K HDR')).toBe(2160)
  })
})
