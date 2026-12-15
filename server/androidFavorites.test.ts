import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createAndroidFavorites } from '../android-port/android-favorites'
import type { RoomMetadataCollector } from '../electron/savedRoomsMonitor'
import { androidMediaContext } from './androidMediaRouting'
import { resolveConfig } from './config'
import { safeFetch } from './safeFetch'

vi.mock('./safeFetch', async importOriginal => ({
  ...await importOriginal<typeof import('./safeFetch')>(),
  safeFetch: vi.fn(),
}))
const cleanup: Array<() => void> = []
const sample = { role: 'official', input: '6657', platform: 'douyu', label: '主播' }
function setup(collect?: RoomMetadataCollector) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'fy1-android-favorites-'))
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }))
  const restart = () => {
    const app = createAndroidFavorites({ dataDir, proxy: resolveConfig({}).proxy,
      mediaNetwork: platform => androidMediaContext(platform, { foreignProxyUrl: 'http://127.0.0.1:33332' }),
      resolveRoom: async () => ({ ok: true, identity: { room: sample.input, inputRoom: sample.input } }),
      collect,
    })
    cleanup.push(app.dispose)
    return app
  }
  return { app: restart(), dataDir, restart }
}
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
  vi.resetAllMocks()
})

describe('Android favorites authenticated feature dispatch', () => {
  it('saves offline, deduplicates aliases, restores custom order and notifications, and removes durably', async () => {
    const { app, dataDir, restart } = setup()
    const api = app.api
    expect(api.has('login')).toBe(false)
    expect(await api.invoke('listSavedRooms', undefined)).toEqual({ ok: true, value: [] })
    const first = await api.invoke('saveRoom', sample)
    expect(first).toMatchObject({ ok: true, value: { input: sample.input } })
    if (!first.ok) throw Error()
    const id = (first.value as { id: string }).id
    expect(await api.invoke('saveRoom', { ...sample, input: 'https://www.douyu.com/6657' })).toMatchObject({ ok: true, value: { id } })
    const second = await api.invoke('saveRoom', { ...sample, role: 'commentary', platform: 'huya', input: '10188' })
    if (!second.ok) throw Error()
    const nextId = (second.value as { id: string }).id
    expect(await api.invoke('setSavedRoomNotify', { id, notify: true })).toMatchObject({ ok: true, value: { notify: true } })
    expect(await api.invoke('setSavedRoomSystemNotice', { enabled: true })).toEqual({ ok: true, value: { enabled: false } })
    expect(await api.invoke('reorderSavedRooms', { ids: [id, nextId] })).toMatchObject({ ok: true, value: [{ id }, { id: nextId }] })
    expect(statSync(path.join(dataDir, 'rooms/saved.json')).mode & 0o077).toBe(0)
    app.dispose()
    const again = restart()
    expect(await again.api.invoke('listSavedRooms', undefined)).toMatchObject({ ok: true, value: [{ id, notify: true }, { id: nextId }] })
    expect(await again.api.invoke('removeSavedRoom', { id })).toEqual({ ok: true, value: { removed: true } })
    again.dispose()
    expect(await restart().api.invoke('listSavedRooms', undefined)).toMatchObject({ ok: true, value: [{ id: nextId }] })
    expect(safeFetch).not.toHaveBeenCalled()
  })

  it('does not retain local paths, RTMP keys, login headers, or credential-bearing URLs', async () => {
    const { app } = setup()
    const direct = { ...sample, platform: 'direct', input: 'https://example.org/a.m3u8' }
    for (const args of [
      { ...direct, input: '/private/a.m3u8' }, { ...direct, input: 'rtmps://media.example.org/live/test' },
      { ...direct, input: 'https://login:secret@example.org/a.m3u8' },
      { ...direct, headers: { Authorization: 'test' } }, { ...direct, headers: { cookie: 'test' } },
      { ...sample, unexpected: 1 }, { ...sample, role: 'extra' },
    ]) expect(await app.api.invoke('saveRoom', args)).toMatchObject({ ok: false, code: 'invalid-arguments' })
    for (const method of ['listSavedRooms', 'setSavedRoomNotify', 'setSavedRoomsPanelOpen', 'setSavedRoomSystemNotice', 'refreshSavedRooms', 'removeSavedRoom', 'reorderSavedRooms'])
      expect(await app.api.invoke(method, { open: true, bad: true })).toMatchObject({ ok: false, code: 'invalid-arguments' })
    expect(app.setForeground('false')).toMatchObject({ ok: false })
    expect(await app.api.invoke('listSavedRooms', undefined)).toEqual({ ok: true, value: [] })
    expect(await app.api.invoke('saveRoom', { ...direct, headers: { Referer: 'https://example.org/' } })).toMatchObject({ ok: true })
  })

  it('publishes real collector results, follows the configured route, preserves offline entries on failure', async () => {
    const { app, restart } = setup()
    const events: string[] = []
    app.api.subscribe(event => events.push(event.topic))
    app.setForeground(true)
    vi.mocked(safeFetch).mockImplementationOnce(async url => ({
      response: Response.json({ data: { user: { login: 'fy1test', displayName: '回放测试', id: '42', stream: null } } }), finalUrl: new URL(url),
    }))
    await app.api.invoke('saveRoom', { ...sample, platform: 'twitch', input: 'fy1test' })
    const snapshot = await app.api.invoke('refreshSavedRooms', undefined)
    expect(snapshot).toMatchObject({ ok: true, value: [{ metadata: { status: 'offline', nickname: '回放测试' } }] })
    const [url, , options] = vi.mocked(safeFetch).mock.calls[0]!
    expect(url).toBe('https://gql.twitch.tv/gql')
    expect(await options?.network?.route(url)).toMatchObject({ kind: 'http', proxyUrl: 'http://127.0.0.1:33332/' })
    expect(events).toEqual(['saved-rooms', 'saved-rooms'])
    app.dispose()

    const second = restart()
    second.setForeground(true)
    vi.mocked(safeFetch).mockRejectedValueOnce(new Error('offline'))
    const saved = await second.api.invoke('saveRoom', sample)
    if (!saved.ok) throw Error()
    const id = (saved.value as { id: string }).id
    const retry = await second.api.invoke('refreshSavedRooms', { id })
    expect(retry).toMatchObject({ ok: true, value: [{ id, refreshError: expect.any(String) }, { metadata: { nickname: '回放测试' } }] })
    const [domestic, , call] = vi.mocked(safeFetch).mock.calls.at(-1)!
    expect(await call?.network?.route(domestic)).toMatchObject({ kind: 'direct' })
  })

  it('stops in-flight polling when hidden; save and load still work without an active monitor', async () => {
    let signal: AbortSignal | undefined
    const collect = vi.fn<RoomMetadataCollector>((_, s) => new Promise((_, reject) => {
      signal = s
      s.addEventListener('abort', () => reject(new Error('hidden')), { once: true })
    }))
    const { app } = setup(collect)
    app.setForeground(true)
    await app.api.invoke('setSavedRoomsPanelOpen', { open: true })
    expect(await app.api.invoke('saveRoom', sample)).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(collect).toHaveBeenCalledOnce())
    app.setForeground(false)
    expect(signal?.aborted).toBe(true)
    expect(await app.api.invoke('listSavedRooms', undefined)).toMatchObject({ ok: true, value: [{ input: sample.input }] })
    expect(await app.api.invoke('refreshSavedRooms', undefined)).toMatchObject({ ok: false, code: 'not-available' })
    expect(collect).toHaveBeenCalledOnce()
  })
})
