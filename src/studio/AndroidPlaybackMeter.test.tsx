import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StreamSyncerBridge } from '../../electron/contracts'
import { AndroidPlaybackMeter } from './AndroidPlaybackMeter'

const playing = { status: 'ready', firstFrame: true, paused: false } as const
const empty = { status: 'empty', firstFrame: false, paused: true } as const
const single = { official: playing, commentary: empty }
const dual = { official: playing, commentary: playing }
const value = { downloadBytesPerSecond: 750_000, mediaBitsPerSecond: 4_000_000, activeStreams: 1 }
const read = vi.fn<NonNullable<StreamSyncerBridge['getAndroidPlaybackNetwork']>>()
const status = () => screen.queryByRole('status', { name: '播放网络' })
const tick = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('streamSyncer', { getAndroidPlaybackNetwork: read.mockReset().mockResolvedValue(value) })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'fullscreenElement')
  Reflect.deleteProperty(document, 'webkitFullscreenElement')
})

describe('Android playback meter', () => {
  it('waits for a playing first frame and stops immediately on pause', async () => {
    const { rerender } = render(<AndroidPlaybackMeter media={{ ...single, official: { ...playing, firstFrame: false } }} />)
    expect(status()).toBeNull()
    expect(read).not.toHaveBeenCalled()
    rerender(<AndroidPlaybackMeter media={single} />)
    await tick()
    expect(status()).toHaveTextContent('750 KB/s')
    expect(status()).toHaveTextContent('≈5.2 Mbps')
    expect(read).toHaveBeenCalledTimes(1)
    rerender(<AndroidPlaybackMeter media={{ ...single, official: { ...playing, paused: true } }} />)
    await tick(6000)
    expect(status()).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('never labels partial, invalid or stale samples as dual-stream totals', async () => {
    read.mockResolvedValueOnce(value)
      .mockResolvedValueOnce({ ...value, activeStreams: 2, downloadBytesPerSecond: 1_250_000, mediaBitsPerSecond: 8_000_000 })
      .mockResolvedValueOnce({ activeStreams: 2, downloadBytesPerSecond: 0, mediaBitsPerSecond: null })
      .mockResolvedValueOnce({ activeStreams: 2, downloadBytesPerSecond: NaN, mediaBitsPerSecond: -1 })
      .mockRejectedValueOnce(new Error('transport unavailable'))
    render(<AndroidPlaybackMeter media={dual} />)
    await tick()
    expect(status()).toHaveTextContent('双路合计')
    expect(screen.getAllByText('—')).toHaveLength(2)
    await tick(2000)
    expect(status()).toHaveTextContent('1.25 MB/s')
    expect(status()).toHaveTextContent('≈10.4 Mbps')
    await tick(2000)
    expect(status()).toHaveTextContent('0 B/s')
    expect(screen.getByText('—')).toBeInTheDocument()
    await tick(2000)
    expect(screen.getAllByText('—')).toHaveLength(2)
    await tick(2000)
    expect(screen.getAllByText('—')).toHaveLength(2)
  })

  it.each([['fullscreenElement', 'fullscreenchange'], ['webkitFullscreenElement', 'webkitfullscreenchange']])(
    'keeps sampling in %s until clean view unmounts the meter', async (property, event) => {
      let done!: (sample: typeof value) => void
      read.mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
      const mount = render(<AndroidPlaybackMeter media={single} />)
      const signal = read.mock.calls[0]![0]
      const previous = Object.getOwnPropertyDescriptor(document, property)
      try {
        act(() => {
          Object.defineProperty(document, property, { configurable: true, value: document.body })
          document.dispatchEvent(new Event(event))
        })
        expect(signal.aborted).toBe(false)
        await act(async () => { done(value) })
        expect(status()).toHaveTextContent('750 KB/s')
        await tick(2000)
        expect(read).toHaveBeenCalledTimes(2)
        mount.rerender(<></>)
        await tick(6000)
        expect(status()).toBeNull()
        expect(read).toHaveBeenCalledTimes(2)
      } finally {
        if (previous) Object.defineProperty(document, property, previous)
        else Reflect.deleteProperty(document, property)
      }
    },
  )

  it('stays idle in background and after pagehide; only one poll survives resume', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    render(<AndroidPlaybackMeter media={single} />)
    await tick(3000)
    expect(read).not.toHaveBeenCalled()
    hidden.mockReturnValue(false)
    act(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('pageshow')) })
    await tick(2000)
    expect(read).toHaveBeenCalledTimes(2)
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    act(() => { document.dispatchEvent(new Event('fullscreenchange')); document.dispatchEvent(new Event('visibilitychange')) })
    await tick(6000)
    expect(status()).toBeNull()
    expect(read).toHaveBeenCalledTimes(2)
    act(() => { window.dispatchEvent(new Event('pageshow')) })
    await tick(2000)
    expect(status()).toHaveTextContent('750 KB/s')
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('stops reads when CSS hides the meter, resumes once and ignores queued callbacks after cleanup', async () => {
    const observe = vi.fn()
    const disconnect = vi.fn()
    let report!: (...visible: boolean[]) => void
    vi.stubGlobal('IntersectionObserver', class {
      observe = observe
      disconnect = disconnect
      constructor(onChange: (entries: { isIntersecting: boolean }[]) => void) {
        report = (...visible) => act(() => onChange(visible.map(isIntersecting => ({ isIntersecting }))))
      }
    })
    let done!: (sample: typeof value) => void
    read.mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
    const { unmount } = render(<AndroidPlaybackMeter media={single} />)
    expect(observe).toHaveBeenCalledExactlyOnceWith(status())
    report(false)
    await tick(6000)
    expect(read).not.toHaveBeenCalled()
    report(true)
    expect(read).toHaveBeenCalledTimes(1)
    const firstSignal = read.mock.calls[0]![0]
    report(true, false)
    expect(firstSignal.aborted).toBe(true)
    await tick(6000)
    expect(read).toHaveBeenCalledTimes(1)
    report(false, true)
    report(true)
    await tick()
    done({ ...value, downloadBytesPerSecond: 1 })
    await tick()
    expect(status()).toHaveTextContent('750 KB/s')
    expect(read).toHaveBeenCalledTimes(2)
    await tick(2000)
    expect(read).toHaveBeenCalledTimes(3)
    report(false)
    expect(status()).not.toHaveTextContent('750 KB/s')
    unmount()
    expect(disconnect).toHaveBeenCalledOnce()
    report(true)
    await tick(6000)
    expect(read).toHaveBeenCalledTimes(3)
  })
})
