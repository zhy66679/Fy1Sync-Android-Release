import { EventEmitter } from 'node:events'
import type { ChildProcess, spawn } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { YtDlpRunner, type YtDlpDiagnostic } from '../electron/ytdlp'
import { StreamFailureError } from '../server/networkFailure'
import { androidMediaContext } from '../server/androidMediaRouting'
import { resolveYouTube } from '../server/platforms/youtube'
import fixture from '../server/platforms/fixtures/youtube-live.json'
import { runAndroidExtractor } from './youtube-extraction'

vi.mock('../electron/toolLocator', () => ({
  locateTool: async () => '/app/libfy1python.so', locateYouTubePotProvider: async () => undefined,
}))
const watch = 'https://www.youtube.com/watch?v=abcdefghijk'
const proxy = 'http://127.0.0.1:7890/'
const settings = { foreignProxyUrl: proxy }
afterEach(() => vi.useRealTimers())

describe('Android YouTube metadata extraction', () => {
  it('bounds only the extractor retries, preserving the exact proxy and highest 1080p60 stream', async () => {
    const network = androidMediaContext('youtube', settings)
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() }) as unknown as ChildProcess
    const launch = vi.fn(() => child) as unknown as typeof spawn
    const runner = new YtDlpRunner({
      electronPath: '/app/libfy1node.so', networkRuntimePath: '/app/network-runtime.cjs',
      spawn: launch, cookies: { withTemporaryCookies: async (_platform, fn) => fn() },
    })
    try {
      const pending = resolveYouTube(watch, {
        fetchJson: vi.fn(), fetchText: vi.fn(), proxify: url => url, preferHighestQuality: true,
        runYtDlp: url => runAndroidExtractor(runner, url, true, network),
      })
      await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce())
      const argv = vi.mocked(launch).mock.calls[0]![1] as readonly string[]
      for (const [flag, expected] of [['--proxy', proxy], ['--socket-timeout', '15'], ['--retries', '1'], ['--extractor-retries', '1']] as const) {
        expect(argv.filter(arg => arg === flag)).toHaveLength(1)
        expect(argv[argv.indexOf(flag) + 1]).toBe(expected)
      }
      expect(argv).not.toContain('--no-check-certificates')
      const { formats, ...metadata } = fixture
      child.stdout!.emit('data', Buffer.from(JSON.stringify({ metadata, formats })))
      child.emit('close', 0)
      await expect(pending).resolves.toMatchObject({ ok: true, stream: { quality: '301' } })
      expect(network.media?.reconnectAttempts).toBe(5)
      expect(await network.route(formats[0]!.url)).toMatchObject({ kind: 'http', proxyUrl: proxy })
    } finally { await runner.dispose() }
  })
  it('terminates a stalled extraction at its shared deadline, then allows an independent retry', async () => {
    vi.useFakeTimers()
    const network = androidMediaContext('youtube', settings)
    const observer = vi.fn<(e: YtDlpDiagnostic) => void>()
    const runner: Pick<YtDlpRunner, 'resolve'> = {
      resolve: async (_url, _adaptive, scoped, log) => new Promise((_ok, reject) => {
        scoped!.signal!.addEventListener('abort', () => {
          log?.({ stage: 'resolve', status: 'cancelled', code: 'cancelled' })
          reject(Object.assign(new Error('cancelled'), { code: 'cancelled' }))
        })
      }),
    }
    const pending = runAndroidExtractor(runner, watch, false, network, observer)
    const rejected = expect(pending).rejects.toMatchObject({ failure: { code: 'connection-timeout', source: 'page' } })
    await vi.advanceTimersByTimeAsync(89_999)
    expect(observer).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(observer).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', code: 'timeout' }))
    const retry: Pick<YtDlpRunner, 'resolve'> = {
      resolve: async (_url, _adaptive, scoped) => { expect(scoped?.signal?.aborted).toBe(false); return fixture },
    }
    await expect(runAndroidExtractor(retry, watch, true, network)).resolves.toBe(fixture)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('does not collapse native timeout into an unknown source failure or leak stderr', async () => {
    const error = Object.assign(new Error('sensitive URL'), { code: 'timeout' })
    const pending = runAndroidExtractor({ resolve: async () => { throw error } }, watch, false, androidMediaContext('youtube', settings))
    await expect(pending).rejects.toMatchObject({ failure: { code: 'connection-timeout', stage: 'resolve' } })
    await expect(pending).rejects.not.toThrow('sensitive URL')
  })
  it('preserves a platform refusal, TLS error, and the caller’s cancellation', async () => {
    const network = androidMediaContext('youtube', settings)
    for (const error of [Object.assign(new Error('YouTube bot check'), { code: 'bot-check' }),
      new StreamFailureError({ code: 'tls-certificate', stage: 'connect', message: 'TLS' })]) {
      await expect(runAndroidExtractor({ resolve: async () => { throw error } }, watch, true, network)).rejects.toBe(error)
    }
    const ctl = new AbortController()
    const cancelled = Object.assign(new Error('cancelled'), { code: 'cancelled' })
    const pending = runAndroidExtractor({ resolve: async (_url, _adaptive, scope) => {
      ctl.abort()
      expect(scope?.signal?.aborted).toBe(true)
      throw cancelled
    } }, watch, true, { ...network, signal: ctl.signal })
    await expect(pending).rejects.toBe(cancelled)
  })
  it('does not wrap a Huya extraction or change the direct route', async () => {
    const network = androidMediaContext('huya', settings)
    const resolve = vi.fn(async () => ({}))
    const url = 'https://www.huya.com/123456'
    await runAndroidExtractor({ resolve }, url, false, network)
    expect(resolve.mock.calls[0]).toEqual([url, false, network])
    expect(await network.route(url)).toEqual({ kind: 'direct' })
  })
})
