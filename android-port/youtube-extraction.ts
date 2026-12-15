import { classifyYtDlpTarget, type YtDlpRunner } from '../electron/ytdlp'
import { StreamFailureError } from '../server/networkFailure'

/**
 * Android retries whole playback runs in BufferManager. Reusing its 5 retries
 * for each metadata step could exhaust the 90 s extraction window on just
 * one endpoint (6 × 15 s). Bound all probes in this extraction together.
 * Never mutate the frozen playback route, its cancellation or its retry budget.
 */
export async function runAndroidExtractor(
  runner: Pick<YtDlpRunner, 'resolve'>, ...args: Parameters<YtDlpRunner['resolve']>
): Promise<unknown> {
  const [url, adaptive, network, diagnostic] = args
  if (!network?.media || classifyYtDlpTarget(url) !== 'youtube') return runner.resolve(...args)
  const deadline = new AbortController()
  const signal = network.signal ? AbortSignal.any([network.signal, deadline.signal]) : deadline.signal
  const timer = setTimeout(() => deadline.abort(), network.media.startupTimeoutMs || 90_000)
  const expired = () => deadline.signal.aborted && !network.signal?.aborted
  const timeout = () => new StreamFailureError({
    stage: 'resolve', source: 'page', code: 'connection-timeout', message: '获取 YouTube 直播地址超时，请检查网络后重试',
  })
  try {
    const info = await runner.resolve(url, adaptive, {
      route: (target, options) => network.route(target, options),
      media: { ...network.media, reconnectAttempts: 1 }, signal,
    }, diagnostic && (event => diagnostic(expired() && event.status === 'cancelled'
      ? { ...event, status: 'failed', code: 'timeout', stopReason: 'timeout' } : event)))
    if (expired()) throw timeout()
    return info
  } catch (error) {
    // A real refusal, TLS failure or user cancellation must keep its own cause.
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (!network.signal?.aborted && (code === 'timeout' || (expired() && code === 'cancelled'))) throw timeout()
    throw error
  } finally {
    clearTimeout(timer)
  }
}
