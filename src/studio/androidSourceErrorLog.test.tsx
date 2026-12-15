import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '../app/apiClient'
import { Session } from '../app/session'
import { SessionProvider } from '../app/SessionContext'
import { SourceLoaderProvider, useSourceLoader } from './sources'

const privateText = 'https://example.invalid/private?token=secret#private'
let session: Session
let loader: ReturnType<typeof useSourceLoader>
const record = vi.fn()
function Probe() { loader = useSourceLoader(); return null }
beforeEach(() => {
  document.documentElement.dataset.fy1Android = 'true'
  vi.stubGlobal('streamSyncer', {
    invoke: vi.fn(async () => ({ ok: true, value: {} })),
    subscribeDanmaku: () => () => {},
    recordAndroidError: record,
  })
  session = new Session({ createSampler: () => null })
  render(<SessionProvider session={session}><SourceLoaderProvider><Probe /></SourceLoaderProvider></SessionProvider>)
})
afterEach(() => {
  cleanup()
  session.dispose()
  delete document.documentElement.dataset.fy1Android
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  record.mockClear()
})

describe('Android local error recording', () => {
  it('only reports allowlisted fields, never the room, messages or diagnostic payload', async () => {
    vi.spyOn(apiClient, 'resolve')
      .mockResolvedValueOnce({ ok: false, code: 'dns-failed', message: privateText })
      .mockResolvedValueOnce({ ok: true, value: { ok: false, failure: {
        code: 'upstream-error', message: privateText, stage: 'resolve', detail: { stack: privateText },
      } } })
    await act(async () => { await loader.loadInput('official', '6657') })
    await act(async () => { await loader.loadInput('commentary', 'https://live.bilibili.com/6') })
    expect(record.mock.calls).toEqual([
      [{ role: 'official', platform: 'douyu', category: 'network' }],
      [{ role: 'commentary', platform: 'bilibili', category: 'resolve' }],
    ])
  })
  it('does not report a cancelled request even if it later fails', async () => {
    vi.spyOn(apiClient, 'resolve').mockResolvedValue({ ok: false, code: 'dns-failed', message: privateText })
    await act(async () => {
      const pending = loader.loadInput('official', '6657')
      loader.cancelLoad('official')
      await pending
    })
    expect(record).not.toHaveBeenCalled()
  })
  it('does not dispatch on desktop or when the opt-in recorder is unavailable', async () => {
    vi.spyOn(apiClient, 'resolve').mockResolvedValue({ ok: false, code: 'dns-failed', message: privateText })
    delete document.documentElement.dataset.fy1Android
    await act(async () => { await loader.loadInput('official', '6657') })
    document.documentElement.dataset.fy1Android = 'true'
    vi.stubGlobal('streamSyncer', { ...window.streamSyncer, recordAndroidError: undefined })
    await act(async () => { await loader.loadInput('official', '6657') })
    expect(record).not.toHaveBeenCalled()
  })
  it.each([[2, 'network'], [3, 'decode'], [4, 'decode']] as const)('records a single terminal native error %d, without private input', async (code, category) => {
    await act(async () => {
      await session.loadSource('official', { kind: 'progressive', url: '/clip.mp4', input: privateText,
        label: privateText, loop: false, viaProxy: false, platform: 'direct' })
      session.flush()
    })
    const video = session.engine.element('official')
    Object.defineProperty(video, 'error', { configurable: true, value: { code, message: privateText } })
    for (let i = 0; i < 2; i++) act(() => { video.dispatchEvent(new Event('error')); session.flush() })
    expect(record.mock.calls).toEqual([[{ role: 'official', platform: 'direct', category }]])
  })
})
