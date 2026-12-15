import { describe, expect, it } from 'vitest'
import { observeReconnectAudioGap, type ReconnectAudioGapProbe } from './reconnectAudioGap'

describe('new producer audio clock probe', () => {
  it('requires a delayed first AAC clock then a later sealed overlap', () => {
    const probe: ReconnectAudioGapProbe = {}
    observeReconnectAudioGap(probe, 19, { video: 0 })
    expect(probe.resumeSequence).toBeUndefined()
    observeReconnectAudioGap(probe, 20, { audio: 1.98, video: 2 })
    expect(probe.resumeSequence).toBe(20)
    observeReconnectAudioGap(probe, 21, { audio: 4, video: 4 })
    expect(probe.resumeSequence).toBe(20)
  })
  it('does not start inside the first split fragment even with both tracks', () => {
    const probe: ReconnectAudioGapProbe = {}
    observeReconnectAudioGap(probe, 19, { video: 0, audio: 1.1 })
    expect(probe.resumeSequence).toBeUndefined()
    observeReconnectAudioGap(probe, 20, { audio: 2.01, video: 2 })
    expect(probe.resumeSequence).toBe(20)
  })
  it.each([[0.04,0], [0,0.04], [5,0]])('ignores normal boundaries or ambiguous large gaps', (audio, video) => {
    const probe: ReconnectAudioGapProbe = {}
    observeReconnectAudioGap(probe, 19, { audio, video })
    observeReconnectAudioGap(probe, 20, { audio: 2, video: 2 })
    expect(probe.resumeSequence).toBeUndefined()
  })
  it('fails closed on prolonged missing audio', () => {
    const probe: ReconnectAudioGapProbe = {}
    for (let i = 0; i < 4; i++) observeReconnectAudioGap(probe, i, { video: i })
    observeReconnectAudioGap(probe, 4, { audio: 4, video: 4 })
    expect(probe.resumeSequence).toBeUndefined()
  })
})
