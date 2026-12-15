import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BufferState } from '../../electron/bufferManager'
import { androidInitialPlaybackArgs, ANDROID_COMMENTARY_AUTO_QUALITY } from '../core/androidPlayback'
import { androidSourceRoles, AndroidSourceRoles } from '../core/androidSourceRoles'
import { SOURCE_ROLES, type MediaDescriptor, type SourceRole } from '../core/types'
import * as hls from '../media/hlsController'
import { primeMediaElement } from '../test/setup'
import { apiClient } from './apiClient'
import { Session } from './session'

let session: Session
let push: (state: BufferState) => void
const callbacks = new Map<HTMLVideoElement, hls.AttachHandlers>()
const destroy = vi.fn()
const descriptor = (role: SourceRole): MediaDescriptor => ({
  kind: 'hls', input: role === 'official' ? 'https://www.huya.com/123' : 'https://www.twitch.tv/other',
  url: '/buffer/session/' + role + '/unchanged/index.m3u8', label: role, loop: false,
  platform: role === 'official' ? 'huya' : 'twitch', viaProxy: role !== 'official',
  sourceQuality: role === 'official' ? '1080' : '720',
})
const event = (role: SourceRole): BufferState => ({
  role, state: 'ready', seconds: role === 'official' ? 30 : 40, hasVideo: true, url: descriptor(role).url,
})

beforeEach(() => {
  document.documentElement.dataset.fy1Android = 'true'
  vi.spyOn(apiClient, 'subscribeBuffer').mockImplementation(listener => {
    push = state => listener(androidSourceRoles.event(state))
    return () => {}
  })
  vi.spyOn(hls, 'attachMedia').mockImplementation(async (video, _, hooks = {}) => {
    callbacks.set(video, hooks)
    hooks.onLiveHint?.(true)
    return { mode: 'hlsjs', livePosition: () => 100, destroy, setLevel: vi.fn() }
  })
  session = new Session({ storage: { getItem: () => null, setItem() {} }, createSampler: () => null })
})
afterEach(() => {
  session.dispose()
  if (androidSourceRoles.event(event('official')).role !== 'official') androidSourceRoles.swap()
  callbacks.clear()
  destroy.mockClear()
  delete document.documentElement.dataset.fy1Android
  vi.restoreAllMocks()
})
async function loadPair() {
  for (const role of SOURCE_ROLES) {
    await session.loadSource(role, descriptor(role))
    const video = session.engine.element(role)
    Object.defineProperties(video, { videoWidth: { configurable: true, value: 640 }, videoHeight: { configurable: true, value: 360 } })
    primeMediaElement(video, { duration: Infinity, seekableEnd: 100, currentTime: role === 'official' ? 91 : 94 })
    video.dispatchEvent(new Event('loadeddata'))
    push(event(role))
  }
  await session.setPlaying(true)
  session.flush()
  return { a: session.engine.element('official'), b: session.engine.element('commentary') }
}

describe('Android live room exchange', () => {
  it('preserves both decoders, clocks, route, quality, main view and slot gains; reverses alignment', async () => {
    const { a, b } = await loadPair()
    session.setMainRole('commentary')
    session.setVolume('commentary', 0.66)
    // A physical rewind stays with its stream, so the signed offset must reverse.
    Object.assign(session, { applied: { official: 3, commentary: 0 } })
    const before = session.flush()
    const revision = session.sourceRevision('official')
    const stop = vi.spyOn(apiClient, 'stopBuffer')
    expect(session.swapSources()).toBe(true)
    const swapped = session.flush()
    expect(swapped.mainRole).toBe('commentary')
    expect(swapped.appliedRewind).toEqual({ official: 0, commentary: 3 })
    expect(swapped.offsetSeconds).toBe(-before.offsetSeconds)
    expect(swapped.requestedOffsetSeconds).toBe(swapped.offsetSeconds)
    expect(swapped.media.official.descriptor).toEqual(descriptor('commentary'))
    expect(swapped.media.commentary.descriptor).toEqual(descriptor('official'))
    expect(swapped.buffers.official).toEqual({ ...event('commentary'), role: 'official' })
    expect(session.sourceRevision('official')).toBe(revision + 1)
    expect(session.engine.element('official')).toBe(b)
    expect(session.engine.element('commentary')).toBe(a)
    expect([a.dataset.role, b.dataset.role]).toEqual(['commentary', 'official'])
    expect([a.currentTime, b.currentTime, a.volume, a.muted, b.muted]).toEqual([91, 94, 0.66, false, true])
    expect(session.swapSources()).toBe(true)
    expect(session.flush().media.official.descriptor).toEqual(descriptor('official'))
    expect([a.dataset.role, b.dataset.role, a.muted, b.muted]).toEqual(['official', 'commentary', true, false])
    expect(destroy).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  })

  it('routes late HLS, element, reset and recovery notifications to the new owner', async () => {
    const { a, b } = await loadPair()
    const seal = vi.fn(), reset = vi.fn(), recovered = vi.fn(), drop = vi.fn()
    session.engine.onLiveSeal(seal)
    session.engine.onMediaReset(reset)
    session.engine.onRecovered(recovered)
    session.engine.onReadinessDrop(drop)
    expect(session.swapSources()).toBe(true)
    const hooks = callbacks.get(a)!
    a.currentTime = 87
    hooks.onLevelSwitch?.(2, 3)
    hooks.onPlaylist?.(0, 120, 4)
    expect(seal).toHaveBeenCalledWith('commentary', 120)
    expect(session.flush().media.commentary).toMatchObject({ currentTime: 87, level: 2, autoLevel: 3, segmentDuration: 4 })
    expect(session.snapshot.media.official.currentTime).toBe(94)
    hooks.onError?.({ message: 'test', fatal: false, recovering: true })
    expect(session.flush().media.commentary.error?.message).toBe('test')
    expect(session.snapshot.media.official.error).toBeNull()
    expect(session.canSwapSources()).toBe(false)
    hooks.onMediaReset?.()
    expect(reset).toHaveBeenCalledWith('commentary')
    expect(session.flush().media.commentary.firstFrame).toBe(false)
    a.dispatchEvent(new Event('loadeddata'))
    expect(session.flush().media.commentary.firstFrame).toBe(true)
    hooks.onRecovered?.()
    expect(recovered).toHaveBeenCalledWith('commentary')
    b.pause()
    expect(drop).toHaveBeenCalledWith('official')
    push({ ...event('official'), seconds: 57 })
    expect(session.flush().buffers.commentary?.seconds).toBe(57)
    session.unloadSource('official')
    expect(session.flush().media.official.status).toBe('empty')
    expect(session.snapshot.media.commentary.descriptor?.platform).toBe('huya')
  })

  it('rejects unsafe exchanges without tearing down or partially switching', async () => {
    expect(session.swapSources()).toBe(false)
    const { a, b } = await loadPair()
    const op = session.beginSourceChange('official')
    expect(session.swapSources()).toBe(false)
    session.endSourceChange('official', op)
    Object.defineProperty(a, 'seeking', { configurable: true, value: true })
    expect(session.swapSources()).toBe(false)
    Object.defineProperty(a, 'seeking', { configurable: true, value: false })
    push({ ...event('commentary'), audioOnly: true })
    expect(session.swapSources()).toBe(false)
    push({ ...event('commentary'), state: 'reconnecting' })
    expect(session.swapSources()).toBe(false)
    push(event('commentary'))
    Object.defineProperty(b, 'videoWidth', { configurable: true, value: 0 })
    expect(session.swapSources()).toBe(false)
    expect(a.dataset.role).toBe('official')
    expect(b.dataset.role).toBe('commentary')
    expect(destroy).not.toHaveBeenCalled()
    expect(androidSourceRoles.event(event('official')).role).toBe('official')
  })

  it('remaps only producer commands and incoming buffer roles, never tokens or preferences', () => {
    const roles = new AndroidSourceRoles()
    const original = { role: 'official', expectedProducerId: 4, expectedUrl: '/buffer/secret/official/unchanged', expectedBufferGeneration: 7 }
    roles.swap()
    expect(roles.request('stopBuffer', original).args).toEqual({ ...original, role: 'commentary' })
    expect(roles.request('switchQuality', { role: 'commentary', quality: '301', line: { id: 'x' } }).args)
      .toEqual({ role: 'official', quality: '301', line: { id: 'x' } })
    expect(roles.request('recordAndroidError', original).args).toBe(original)
    expect(roles.request('resolve', { role: 'official', platform: 'youtube' })).toEqual({
      method: 'resolve', args: { role: 'commentary', platform: 'youtube' }, swapped: true,
    })
    expect(androidInitialPlaybackArgs({ role: 'commentary', platform: 'youtube' }, true)).not.toHaveProperty('quality')
    expect(androidInitialPlaybackArgs({ role: 'official', platform: 'youtube' }, true)).toHaveProperty('quality', ANDROID_COMMENTARY_AUTO_QUALITY)
    roles.swap()
    expect(roles.request('stopBuffer', original).args).toBe(original)
  })
})
