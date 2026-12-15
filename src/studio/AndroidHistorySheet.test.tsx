import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AndroidWatchEntry } from '../app/androidWatchHistory'
import type { MediaDescriptor } from '../core/types'
import { AndroidHistorySheet, useAndroidHistoryRecorder } from './AndroidHistorySheet'

const { loadInput } = vi.hoisted(() => ({ loadInput: vi.fn(async () => true) }))
vi.mock('./sources', async original => ({
  ...await original<object>(),
  useSourceLoader: () => ({ loadInput, state: { official: { busy: false }, commentary: { busy: false } } }),
}))

let rooms: AndroidWatchEntry[]
const invoke = vi.fn(async (method: string, args?: unknown) => {
  if (method === 'getAndroidWatchHistory') return { ok: true, value: structuredClone(rooms) }
  if (method === 'removeAndroidWatch') rooms = rooms.filter(room => room.id !== args)
  if (method === 'clearAndroidWatchHistory') rooms = []
  return { ok: true, value: null }
})
const before = new Date()
before.setDate(before.getDate() - 1)
const initial: AndroidWatchEntry = {
  id: 'a', platform: 'douyin', input: 'https://live.douyin.com/100', label: '示例主播',
  role: 'official', watchedAt: Date.now(),
}
beforeEach(() => {
  rooms = [initial, { ...initial, watchedAt: +before, id: 'b', label: '旧名字' }]
  invoke.mockClear()
  loadInput.mockClear()
  vi.stubGlobal('streamSyncer', { invoke })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const descriptor: MediaDescriptor = {
  platform: 'douyin', label: '示例主播', input: 'https://v.douyin.com/x123/?sec_user_id=PRIVATE',
  url: 'https://cdn.example/PRIVATE/index.m3u8?token=PRIVATE', sourceRoom: '77777',
  danmakuRoom: 'douyin:100', kind: 'hls', viaProxy: true, loop: false,
}
type Media = Parameters<typeof useAndroidHistoryRecorder>[2]
const ready: Media = {
  status: 'ready', firstFrame: true, descriptor, paused: false, buffering: false, seeking: false, currentTime: 1,
}
describe('Android playback history', () => {
  it('records on a playing frame, not on metadata, desktop, errors, URLs or a stale frame', async () => {
    const { rerender } = renderHook(({ media, android }: { media: Media; android: boolean }) =>
      useAndroidHistoryRecorder(android, 'official', media), { initialProps: { media: ready, android: false } })
    const update = (patch: Partial<Media>) => rerender({ media: { ...ready, ...patch }, android: true })
    update({ status: 'error' })
    update({ firstFrame: false })
    update({ paused: true })
    update({ descriptor: { ...descriptor, platform: 'direct' } })
    await act(async () => {})
    expect(invoke).not.toHaveBeenCalled()
    update({})
    update({ paused: true })
    update({ descriptor: { ...descriptor, sourceQuality: '1080p' } })
    await act(async () => {})
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('recordAndroidWatch', expect.objectContaining({
      platform: 'douyin', input: initial.input, role: 'official',
    }))
    expect(JSON.stringify(invoke.mock.calls)).not.toMatch(/PRIVATE|77777|m3u8/)
    update({ status: 'empty', descriptor: null })
    update({})
    await act(async () => {})
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('accepts commentary audio only when playback starts; a new day is distinct', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(before)
    const { rerender } = renderHook((media: Media) => useAndroidHistoryRecorder(true, 'commentary', media, true),
      { initialProps: { ...ready, firstFrame: false, currentTime: 0 } })
    rerender({ ...ready, firstFrame: false, seeking: true })
    await act(async () => {})
    expect(invoke).not.toHaveBeenCalled()
    rerender({ ...ready, firstFrame: false })
    await act(async () => {})
    expect(invoke).toHaveBeenCalledWith('recordAndroidWatch', expect.objectContaining({ role: 'commentary' }))
    vi.setSystemTime(initial.watchedAt)
    rerender({ ...ready, firstFrame: false, paused: true })
    rerender({ ...ready, firstFrame: false })
    await act(async () => {})
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('groups by local date and lets a previous picture load into either slot, with retry after failure', async () => {
    const close = vi.fn()
    render(<AndroidHistorySheet onClose={close} />)
    const select = await screen.findByRole('combobox', { name: '按日期筛选' })
    expect(document.querySelectorAll('.android-history-day')).toHaveLength(2)
    const yesterday = within(select).getByRole('option', { name: /昨天/ })
    fireEvent.change(select, { target: { value: yesterday.textContent } })
    expect(screen.queryByText('示例主播')).toBeNull()
    expect(screen.getByText('旧名字')).toBeVisible()
    loadInput.mockResolvedValueOnce(false)
    fireEvent.click(screen.getByRole('button', { name: '载入解说' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('载入失败')
    expect(loadInput).toHaveBeenCalledWith('commentary', initial.input, 'douyin')
    expect(close).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '载入画面' }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(loadInput).toHaveBeenLastCalledWith('official', initial.input, 'douyin')
  })

  it('confirms deletion and clearing; Android Back cancels the prompt before the sheet', async () => {
    const close = vi.fn()
    render(<AndroidHistorySheet onClose={close} />)
    const back = () => fireEvent(screen.getByRole('dialog'), new Event('fy1-android-back', { cancelable: true }))
    const row = await screen.findByRole('article', { name: '旧名字' })
    const remove = () => fireEvent.click(within(row).getByRole('button', { name: '删除记录' }))
    remove()
    back()
    expect(close).not.toHaveBeenCalled()
    expect(rooms).toHaveLength(2)
    remove()
    fireEvent.click(within(row).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(row).not.toBeInTheDocument())
    expect(rooms).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '清空历史' }))
    back()
    expect(rooms).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '清空历史' }))
    fireEvent.click(screen.getByRole('button', { name: '确认清空' }))
    expect(await screen.findByText('还没有观看记录')).toBeVisible()
    expect(rooms).toHaveLength(0)
    back()
    expect(close).toHaveBeenCalledOnce()
  })

  it('distinguishes a read error from an empty store and allows retry', async () => {
    invoke.mockRejectedValueOnce(new Error('disk read failed'))
    render(<AndroidHistorySheet onClose={() => {}} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('未能读取')
    expect(screen.queryByText('还没有观看记录')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('示例主播')).toBeVisible()
  })
})
