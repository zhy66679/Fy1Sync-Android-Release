import { LiveSearchService, type LiveSearchServiceOptions } from '../server/search/service'
import type { LiveSearchResponse } from '../server/search/types'

/**
 * Mobile search shares the playback route, including for covers. The provider
 * layer still owns the endpoint allow-list, request validation and size limits.
 * Never pass a remote image URL to WebView or use the desktop system-proxy path.
 */
export function createAndroidLiveSearch(
  networkFor: NonNullable<LiveSearchServiceOptions['networkFor']>,
  io: Pick<LiveSearchServiceOptions, 'fetchImpl' | 'resolve'> = {},
) {
  const create = () => new LiveSearchService({ ...io, networkFor })
  let current = create()
  return {
    get images() { return current.images },
    async search(args: unknown): Promise<LiveSearchResponse> {
      const result = await current.search(args)
      for (const state of result.platforms) {
        if (state.ok) continue
        if (state.errorCode === 'proxy-required') {
          state.error = '连接失败，请检查当前网络或底栏「网络」中的代理'
        } else if (state.platform === 'bilibili' && state.errorCode === 'rate-limited') {
          state.error = '平台限制了本次搜索，请稍后重试'
        }
      }
      return result
    },
    routingChanged() {
      // Cancel work and invalidate results (including image tokens) from the old route.
      current.dispose()
      current = create()
    },
    dispose() { current.dispose() },
  }
}
