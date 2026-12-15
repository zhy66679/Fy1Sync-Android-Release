import { describe, expect, it, vi } from 'vitest'
import { holdAndroidVideosPaused, keepAndroidPlaybackScreenOn, watchAndroidPlaybackVisibility } from './androidPower'

function visibility() {
  const page = new EventTarget() as EventTarget & { hidden: boolean }
  page.hidden = false
  return { doc: page as unknown as Document, set(hidden: boolean) {
    page.hidden = hidden
    page.dispatchEvent(new Event('visibilitychange'))
  } }
}

describe('Android power lifecycle', () => {
  it('prevents a late seek from restarting hidden video and removes the guard on return', () => {
    const video = Object.assign(new EventTarget(), { pause: vi.fn() })
    const release = holdAndroidVideosPaused([video as unknown as HTMLMediaElement])
    expect(video.pause).toHaveBeenCalledOnce()
    video.dispatchEvent(new Event('play'))
    expect(video.pause).toHaveBeenCalledTimes(2)
    release()
    video.dispatchEvent(new Event('play'))
    expect(video.pause).toHaveBeenCalledTimes(2)
  })
  it('uses the narrow native screen flag in an Android WebView', () => {
    const state = visibility()
    const setVideoActive = vi.fn()
    const stop = keepAndroidPlaybackScreenOn(state.doc, undefined, { setVideoActive })
    state.set(true)
    state.set(false)
    stop()
    expect(setVideoActive.mock.calls).toEqual([[true], [false], [true], [false]])
  })
  it('releases screen wake lock in background and reacquires it on return', async () => {
    const state = visibility()
    const release = vi.fn(async () => {})
    const request = vi.fn(async () => ({ released: false, release }))
    const stop = keepAndroidPlaybackScreenOn(state.doc, { request } as unknown as WakeLock)
    expect(request).toHaveBeenCalledExactlyOnceWith('screen')
    await Promise.resolve()
    state.set(true)
    expect(release).toHaveBeenCalledTimes(1)
    state.set(false)
    expect(request).toHaveBeenCalledTimes(2)
    await Promise.resolve()
    stop()
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('releases a wake lock that arrives after playback has stopped', async () => {
    const state = visibility()
    const release = vi.fn(async () => {})
    let resolve!: (lock: unknown) => void
    const request = vi.fn(() => new Promise(r => { resolve = r }))
    const stop = keepAndroidPlaybackScreenOn(state.doc, { request } as unknown as WakeLock)
    stop()
    resolve({ release })
    await Promise.resolve()
    expect(release).toHaveBeenCalledOnce()
  })

  it('parks once only when power saver is on, and resumes only a parked session', () => {
    const state = visibility()
    let enabled = false
    const park = vi.fn()
    const resume = vi.fn()
    const stop = watchAndroidPlaybackVisibility(state.doc, () => enabled, park, resume)
    state.set(true)
    state.set(false)
    expect(park).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    enabled = true
    state.set(true)
    state.set(true)
    expect(park).toHaveBeenCalledOnce()
    state.set(false)
    state.set(false)
    expect(resume).toHaveBeenCalledOnce()
    stop()
    state.set(true)
    expect(park).toHaveBeenCalledOnce()
  })
})
