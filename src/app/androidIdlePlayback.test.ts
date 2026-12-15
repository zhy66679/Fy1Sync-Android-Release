import { afterEach, describe, expect, it, vi } from 'vitest'
import { Session } from './session'
import { MediaEngine } from '../media/mediaEngine'
import { primeMediaElement } from '../test/setup'
import type { SourceRole } from '../core/types'

let session: Session | undefined
afterEach(() => {
  session?.dispose()
  session = undefined
  delete document.documentElement.dataset.fy1Android
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Android idle observation lifecycle', () => {
  it('does no empty-slot work; observes either source, suspension, unload and reload without polling desktop PiP', async () => {
    vi.useFakeTimers()
    document.documentElement.dataset.fy1Android = 'true'
    const invoke = vi.fn(async (method: string) => ({ ok: false, code: 'not-available', message: method }))
    vi.stubGlobal('streamSyncer', {
      invoke, subscribeDanmaku: () => () => {}, subscribeFeatures: () => () => {},
    })
    const engine = new MediaEngine()
    const current = session = new Session({ engine, createSampler: () => null })
    const observe = vi.spyOn(current as unknown as { observePlayback(): void }, 'observePlayback')
    const load = async (role: SourceRole) => {
      const url = 'https://example.test/' + role + '.mp4'
      await current.loadSource(role, { kind: 'progressive', url, input: url, label: role, loop: false, viaProxy: false })
      primeMediaElement(engine.element(role), { duration: 600, currentTime: 90 })
    }
    const check = async (elapsed: number, expected: number) => {
      observe.mockClear()
      await vi.advanceTimersByTimeAsync(elapsed)
      expect(observe).toHaveBeenCalledTimes(expected)
      expect(invoke.mock.calls.some(([method]) => method === 'getEnhancedPip')).toBe(false)
      expect(current.pipAudioOwner).toBe('main')
    }
    await current.boot()
    await check(15_000, 0)
    await load('commentary')
    await check(6_000, 12)
    await load('official')
    await current.boot()
    await check(2_000, 4)
    current.unloadSource('commentary')
    await check(2_000, 4)
    current.suspend()
    engine.element('official').dispatchEvent(new Event('timeupdate'))
    await check(2_000, 0)
    await current.boot()
    await check(2_000, 4)
    current.unloadSource('official')
    await check(15_000, 0)
    await load('official')
    await check(2_000, 4)
  })
})
