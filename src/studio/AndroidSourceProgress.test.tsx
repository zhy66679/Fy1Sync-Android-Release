import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '../app/apiClient'
import { Session } from '../app/session'
import { SessionProvider } from '../app/SessionContext'
import { Intake } from './Intake'
import { androidLoadError, SourceLoaderProvider, type RoleLoad, type SlotMediaView } from './sources'
import { loadStage } from './AndroidSourceProgress'
import type { BufferState } from '../../electron/bufferManager'

const empty: SlotMediaView = { status: 'empty', descriptor: null, firstFrame: false }
const idle: RoleLoad = {
  busy: false, problem: null, staleBuffer: null, notes: [], login: null, signedIn: false,
  loggingIn: false, updatingTool: false,
}
const loading: RoleLoad = { ...idle, busy: true, progress: { phase: 'resolve', startedAt: 0, platform: 'douyin' } }

describe('Android load progress follows actual media and buffer events', () => {
  it('ignores stale errors and old frames during replacement; never advances on a timer', () => {
    const stale: BufferState = { role: 'official', state: 'failed', seconds: 0 }
    const load = { ...loading, staleBuffer: stale }
    expect(loadStage(load, { ...empty, status: 'error' }, stale, true)?.stage).toBe('resolve')
    expect(loadStage(load, { ...empty, status: 'ready', firstFrame: true }, stale, true)?.stage).toBe('resolve')
    expect(loadStage(load, empty, { ...stale }, true)).toBeNull()
    expect(loadStage({ ...load, problem: { message: '未开播' } }, empty, null, false)).toBeNull()
  })

  it('separates connect, buffer, stalls and retries; first frame is not metadata', () => {
    const b: BufferState = { role: 'official', state: 'starting', seconds: 0 }
    expect(loadStage(loading, empty, b, true)?.stage).toBe('connect')
    expect(loadStage(loading, empty, { ...b, state: 'buffering' }, true)?.stage).toBe('buffer')
    expect(loadStage(loading, empty, { ...b, state: 'stalled' }, true)?.stage).toBe('stall')
    expect(loadStage(loading, empty, { ...b, state: 'reconnecting', attempt: 3 }, true)?.text).toContain('第 3 次')
    const ready: SlotMediaView = { ...empty, status: 'ready' }
    const buffer: BufferState = { ...b, state: 'ready', hasVideo: true }
    expect(loadStage(idle, ready, buffer, true)?.stage).toBe('frame')
    expect(loadStage(idle, { ...ready, firstFrame: true }, buffer, true)).toBeNull()
    expect(loadStage(idle, ready, { ...buffer, audioOnly: true }, true)).toBeNull()
    expect(loadStage(idle, ready, buffer, false)).toBeNull()
    expect(loadStage(idle, { ...ready, status: 'error' }, buffer, true)).toBeNull()
  })

  it('uses Android network navigation without desktop tool instructions or fake sign-in', () => {
    expect(androidLoadError({ code: 'proxy-unreachable', message: '代理未连接', hint: 'Windows' })).toContain('首页底部「网络」')
    expect(androidLoadError({ platform: 'youtube', code: 'upstream-error', message: '服务不可用', hint: '更新 yt-dlp 后登录' })).not.toMatch(/yt-dlp|登录/)
    expect(androidLoadError({ platform: 'douyin', code: 'login-required', message: '登录' })).toContain('安卓版仅支持公开直播')
  })
})

describe('Android cancellation, slow load and retry', () => {
  let session: Session
  const replies: Array<(reply: Awaited<ReturnType<typeof apiClient.resolve>>) => void> = []
  const field = () => screen.getByRole('textbox', { name: '直播间链接' })
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const set = (value: string) => fireEvent.change(field(), { target: { value } })
  const failure = { ok: false as const, code: 'request-timeout', message: '超时' }
  const progress = () => document.querySelector('.android-source-progress[data-role="official"]')
  beforeEach(() => {
    vi.useFakeTimers()
    replies.length = 0
    document.documentElement.dataset.fy1Android = 'true'
    vi.stubGlobal('streamSyncer', { invoke: vi.fn(async () => ({ ok: true, value: {} })), tryPublicYouTube: true })
    vi.spyOn(apiClient, 'feature').mockResolvedValue({ ok: true, value: [] } as never)
    vi.spyOn(apiClient, 'resolve').mockImplementation(() => new Promise(done => replies.push(done)))
    session = new Session({ createSampler: () => null })
    render(<SessionProvider session={session}><SourceLoaderProvider>
      <Intake onClose={() => {}} onSchedule={() => {}} />
    </SourceLoaderProvider></SessionProvider>)
  })
  afterEach(() => {
    cleanup()
    session.dispose()
    delete document.documentElement.dataset.fy1Android
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('retains the exact Douyin draft on cancel, ignores late errors, and resets the slow hint', async () => {
    set('102')
    fireEvent.click(screen.getByRole('radio', { name: '抖音' }))
    click('添加')
    expect(progress()).toHaveAttribute('data-stage', 'resolve')
    expect(progress()).toHaveTextContent('抖音')
    expect(progress()).not.toHaveTextContent(/%|102/)
    await act(async () => { await vi.advanceTimersByTimeAsync(7_999) })
    expect(progress()).not.toHaveAttribute('data-slow')
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(progress()).toHaveAttribute('data-slow', 'true')
    expect(progress()).toHaveAttribute('data-stage', 'resolve')
    click('取消载入')
    expect(progress()).toBeNull()
    expect(field()).toHaveValue('102')
    expect(screen.getByRole('radio', { name: '抖音' })).toHaveAttribute('aria-checked', 'true')
    click('添加')
    await act(async () => { replies[0]!(failure) })
    expect(progress()).not.toHaveAttribute('data-slow')
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { replies[1]!(failure) })
    expect(progress()).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('载入超时')
    click('重试')
    expect(replies).toHaveLength(3)
    expect(progress()).toHaveAttribute('data-stage', 'resolve')
    await act(async () => { replies[2]!({ ok: false, code: 'login-required', message: '登录' }) })
    expect(screen.getByRole('alert')).toHaveTextContent('安卓版仅支持公开直播')
    expect(screen.queryByRole('button', { name: /登录|更新 yt-dlp/ })).toBeNull()
  })

  it('preserves the chosen room platform without replacing later edits', async () => {
    set('6657')
    fireEvent.click(screen.getByRole('radio', { name: '哔哩哔哩' }))
    click('添加')
    click('取消载入')
    expect(field()).toHaveValue('6657')
    expect(screen.getByRole('radio', { name: '哔哩哔哩' })).toBeChecked()
    click('添加')
    set('新的草稿')
    click('取消载入')
    await act(async () => { replies.forEach(done => done(failure)) })
    expect(field()).toHaveValue('新的草稿')
    expect(progress()).toBeNull()
  })

  it('does not restore into a different slot after switching roles', async () => {
    set('https://www.douyu.com/6657')
    click('添加')
    fireEvent.click(screen.getByRole('radio', { name: /解说/ }))
    set('12345')
    fireEvent.click(screen.getByRole('radio', { name: /^画面/ }))
    click('取消载入')
    await act(async () => { replies[0]!(failure) })
    expect(field()).toHaveValue('12345')
  })

  it('restores direct source options without exposing them in progress text', async () => {
    set('https://example.org/demo.m3u8')
    click('纯流选项')
    fireEvent.change(screen.getByLabelText('直链名称'), { target: { value: '演示片源' } })
    fireEvent.change(screen.getByLabelText('直链其他请求头'), { target: { value: 'X-Demo: test' } })
    click('添加')
    expect(progress()).not.toHaveTextContent(/demo|X-Demo|演示片源/)
    click('取消载入')
    await act(async () => { replies[0]!(failure) })
    expect(screen.getByLabelText('直链名称')).toHaveValue('演示片源')
    expect(screen.getByLabelText('直链其他请求头')).toHaveValue('X-Demo: test')
  })
})
