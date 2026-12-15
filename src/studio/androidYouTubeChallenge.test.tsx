import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '../app/apiClient'
import { Session } from '../app/session'
import { SessionProvider } from '../app/SessionContext'
import { SourceIssue, SourceLoaderProvider, useSourceLoader } from './sources'

const watch = 'https://www.youtube.com/watch?v=abcdefghijk'
const bot: Awaited<ReturnType<typeof apiClient.resolve>> = { ok: true, value: { ok: false, failure: {
  code: 'restricted', reason: 'bot-check', message: 'YouTube 要求验证不是机器人，当前网络暂时不能观看',
} } }
let session: Session
let loader: ReturnType<typeof useSourceLoader>
function Probe() { loader = useSourceLoader(); return <SourceIssue role="official" /> }
function link() { return screen.queryByRole('link', { name: '在 YouTube 打开' }) }
async function load(input: string) {
  await act(async () => { await loader.loadInput('official', input) })
}
beforeEach(() => {
  document.documentElement.dataset.fy1Android = 'true'
  vi.stubGlobal('streamSyncer', { invoke: vi.fn(async () => ({ ok: true, value: {} })), tryPublicYouTube: true })
  vi.spyOn(apiClient, 'resolve').mockResolvedValue(bot)
  session = new Session({ createSampler: () => null })
  render(<SessionProvider session={session}><SourceLoaderProvider><Probe /></SourceLoaderProvider></SessionProvider>)
})
afterEach(() => {
  cleanup()
  session.dispose()
  delete document.documentElement.dataset.fy1Android
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Android YouTube challenge handoff', () => {
  it.each([
    [watch, watch],
    [watch + '&si=private', watch],
    ['https://youtu.be/abcdefghijk?si=private', watch],
    ['https://www.youtube.com/live/abcdefghijk?si=private', watch],
    ['https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/live', 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/live'],
  ])('only offers a deliberate official click for %s', async (input, expected) => {
    const open = vi.spyOn(window, 'open')
    await load(input)
    expect(open).not.toHaveBeenCalled()
    expect(link()).toHaveAttribute('href', expected)
    expect(link()).toHaveAttribute('rel', 'noreferrer')
    expect(screen.getByRole('alert')).toHaveTextContent('登录和验证状态不会同步')
    expect(screen.getByRole('alert')).not.toHaveTextContent(/当前网络|更换节点|登录后将自动|private/)
    expect(loader.state.official.problem).not.toHaveProperty('youtubeViewer')
    act(() => { loader.unloadRole?.('official') })
    expect(link()).toBeNull()
  })
  it.each([
    'http://www.youtube.com/watch?v=abcdefghijk', 'https://u:p@www.youtube.com/watch?v=abcdefghijk',
    'https://www.youtube.com:443/watch?v=abcdefghijk', 'https://www.youtube.com:8443/watch?v=abcdefghijk',
    'https://www.youtube.com.evil.invalid/watch?v=abcdefghijk', 'https://www.youtube.com/redirect?v=abcdefghijk',
    'https://www.youtube.com/live/abcdefghijk?token=secret', watch + '&v=abcdefghij1', watch + '#private',
    'https://www.youtube.com/x/../watch?v=abcdefghijk', 'https://www.youtube.com/watch?v=abcdefghij',
  ])('does not reuse an old room for ambiguous or unsafe input %s', async input => {
    await load(watch)
    expect(link()).not.toBeNull()
    await load(input)
    expect(link()).toBeNull()
  })
  it('never shows a link for an abandoned resolve or another slot', async () => {
    let reply!: (value: typeof bot) => void
    vi.mocked(apiClient.resolve).mockImplementationOnce(() => new Promise(done => { reply = done }))
    let pending!: Promise<boolean>
    act(() => { pending = loader.loadInput('official', watch) })
    act(() => { loader.cancelLoad('official') })
    await act(async () => { reply(bot); await pending })
    expect(link()).toBeNull()
    await act(async () => { await loader.loadInput('commentary', watch) })
    expect(link()).toBeNull()
    expect(loader.state.commentary.youtubeViewer).toBe(watch)
  })
  it('keeps sign-in separate from network, region and unrelated errors', async () => {
    vi.mocked(apiClient.resolve).mockResolvedValueOnce({ ok: false, code: 'login-required', message: '登录' })
    await load(watch)
    expect(link()).toHaveAttribute('href', watch)
    expect(screen.getByRole('alert')).toHaveTextContent('YouTube 要求登录后观看')
    vi.mocked(apiClient.resolve).mockResolvedValueOnce({ ok: false, code: 'proxy-unreachable', message: '代理不可用' })
    await load(watch)
    expect(link()).toBeNull()
    expect(screen.getByRole('button', { name: '网络设置' })).toBeInTheDocument()
    vi.mocked(apiClient.resolve).mockResolvedValueOnce({ ok: true, value: { ok: false, failure: {
      code: 'restricted', reason: 'geo-restricted', message: '地区限制',
    } } })
    await load(watch)
    expect(link()).toBeNull()
    await load('https://www.twitch.tv/streamer')
    expect(link()).toBeNull()
  })
})

