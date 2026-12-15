import { androidSourceRoles } from '../src/core/androidSourceRoles'
import { supportedAndroidVideoCodecs, setAndroidHardwareReport } from '../src/core/androidVideo'
import { LAST_SOURCES_STORAGE_KEY, setLastSourcesStorage } from '../src/app/lastSources'
import { SETTINGS_KEY, setSettingsStorage } from '../src/app/settings'
import { RECENT_SEARCH_STORAGE_KEY, setRecentSearchStorage } from '../src/app/searchHistory'
import { ONBOARDING_STORAGE_KEY, setOnboardingStorage } from '../src/app/onboarding'
import { androidInvokeTimeout } from './invoke-timeout'
import { closeAndroidPlayerLayer, trackAndroidPlayerLayers } from './player-back'
import type { DesktopMethod, StreamSyncerBridge } from '../electron/contracts'
import type { AndroidErrorEvent } from './android-error-log'

// Read-only Electron probes issued by the shared renderer on startup. The
// Android host has none of these methods. Keep its precise negative response
// (not a fabricated empty account/window) without occupying WebView's limited
// loopback connections. The startup smoke test checks this against the host.
const desktopProbes: ReadonlySet<DesktopMethod> = new Set<DesktopMethod>([
  'getWindowState', 'getStreamSessions', 'getEnhancedPip', 'getEmbeddedLogin',
  'getDanmakuFeatures', 'getDouyuLiveNotifications', 'listDouyuAccounts', 'getDouyuTasks',
])

export let storageReady: Promise<unknown> = Promise.resolve()
const bootstrap = new URLSearchParams(location.hash.slice(1)).get('fy1-cap')
if (bootstrap && /^[0-9a-f]{64}$/.test(bootstrap)) {
  // App-private capability, kept out of URL history/referrers once consumed.
  const key = bootstrap
  history.replaceState(null, '', location.pathname + location.search)
  type Listener = (payload: unknown) => void
  type Channel = { controller: AbortController; handlers: Set<Listener> }
  const channels = new Map<string, Channel>()

  function subscribe(name: string, listener: Listener, room?: string) {
    const id = name + ':' + (room ?? '')
    let channel = channels.get(id)
    if (!channel) {
      const ctl = new AbortController()
      const newChannel: Channel = { controller: ctl, handlers: new Set() }
      channel = newChannel
      channels.set(id, channel)
      const emit = (value: unknown) => {
        if (!ctl.signal.aborted) for (const fn of newChannel.handlers) { try { fn(value) } catch {} }
      }
      void (async () => {
        const q = room ? '?room=' + encodeURIComponent(room) : ''
        const reply = await fetch('/mobile/events/' + name + q, {
          headers: { 'x-fy1-capability': key }, signal: ctl.signal, credentials: 'omit',
        })
        if (!reply.ok || !reply.body) throw new Error('subscription unavailable')
        const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader()
        let pending = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          pending += value
          if (pending.length > 1024 * 1024) throw new Error('event too large')
          for (let at = pending.indexOf('\n'); at >= 0; at = pending.indexOf('\n')) {
            const line = pending.slice(0, at)
            pending = pending.slice(at + 1)
            if (line) { try { emit(JSON.parse(line)) } catch {} }
          }
        }
      })().catch(() => {
        if (room) emit({ event: 'state', data: { room, state: 'closed', detail: '本地弹幕连接未就绪' } })
      }).finally(() => {
        ctl.abort()
        if (channels.get(id) === newChannel) channels.delete(id)
      })
    }
    const current = channel
    current.handlers.add(listener)
    return () => {
      current.handlers.delete(listener)
      if (current.handlers.size || channels.get(id) !== current) return
      channels.delete(id)
      current.controller.abort()
    }
  }
  addEventListener('pagehide', () => { for (const ch of channels.values()) ch.controller.abort() })
  // Fail closed. The existing settings read carries only the opt-in bit, not the log.
  // Invalidate in-flight reads as soon as a toggle begins, especially when disabling.
  let errorLogEnabled = false
  let errorLogRevision = 0
  async function invoke(method: string, args?: unknown, timeout: number | AbortSignal = androidInvokeTimeout(method), keepalive = false) {
    if (method === 'recordAndroidError' && !errorLogEnabled) return { ok: true, value: { recorded: false } }
    if (method === 'setAndroidErrorLogEnabled') {
      errorLogRevision++
      errorLogEnabled = false
    }
    const revision = errorLogRevision
    const signal = typeof timeout === 'number' ? AbortSignal.timeout(timeout) : timeout
    let reply: Response
    try {
      reply = await fetch('/mobile/invoke', {
        method: 'POST', credentials: 'omit', signal, keepalive,
        headers: { 'content-type': 'application/json', 'x-fy1-capability': key },
        body: JSON.stringify(androidSourceRoles.request(method, args)),
      })
    } catch (error) {
      if (signal.aborted && signal.reason?.name === 'TimeoutError')
        return { ok: false, code: 'request-timeout', message: '等待片源响应超时，请稍后重试' }
      throw error
    }
    if (!reply.ok) return { ok: false, code: 'ipc-error', message: '安卓本地服务未就绪' }
    const result = await reply.json()
    if (result?.ok && revision === errorLogRevision) {
      if (method === 'getAndroidSettings') errorLogEnabled = result.errorLogEnabled === true
      if (method === 'setAndroidErrorLogEnabled' || method === 'getAndroidErrorLog' || method === 'clearAndroidErrorLog')
        errorLogEnabled = result.value?.enabled === true
      if (method === 'recordAndroidError' && result.value?.recorded === true && errorLogEnabled)
        window.dispatchEvent(new Event('fy1-android-log-changed'))
    }
    return result
  }
  function recordAndroidError({ category, role, platform }: AndroidErrorEvent) {
    // Only local, structured, opt-in events. Never block a retry or recurse on a write failure.
    if (errorLogEnabled) void invoke('recordAndroidError', { category, role, platform }, 2500).catch(() => {})
  }
  // Stop favorite metadata polling (including queued work) while WebView is hidden.
  let foreground: boolean | undefined
  let pendingVisibility: Promise<void> = Promise.resolve()
  function updateFavoritesVisibility(visible: boolean) {
    if (foreground === visible) return pendingVisibility
    foreground = visible
    // Serialize quick background/resume transitions so an old "hidden" request
    // cannot arrive after a new "visible" request and strand the monitor.
    pendingVisibility = pendingVisibility.then(async () => {
      try {
        const reply = await invoke('setAndroidFavoritesForeground', visible, 2500, true)
        if (!reply.ok && foreground === visible) foreground = undefined
      } catch { if (foreground === visible) foreground = undefined }
    })
    return pendingVisibility
  }
  const favoritesVisible = () => updateFavoritesVisibility(!document.hidden)
  document.addEventListener('visibilitychange', favoritesVisible)
  addEventListener('pagehide', () => { void updateFavoritesVisibility(false) })
  addEventListener('pageshow', favoritesVisible)
  // Foreground polling is serialized above; it does not own any first-render
  // state. A slow acknowledgement must not delay the intake.
  void favoritesVisible()
  function privateStorage(storageKey: string, get: string, set: string) {
    let last: string | null = null
    let saved: string | null = null
    let hydrated = false
    let writing: Promise<boolean> | null = null
    async function writePending() {
      try {
        while (last !== null && last !== saved) {
          const snapshot: string = last
          const reply = await invoke(set, snapshot, 4000, true)
          if (!reply.ok) return false
          saved = snapshot
        }
        return true
      } catch { return false } // The running session still has its most recent state.
      finally { writing = null }
    }
    // An explicit restore must wait for the same serialized writer as normal edits.
    // Never issue a parallel setAndroidSettings which might race a later edit.
    function flush(): Promise<boolean> {
      // A timed-out read isn't proof the store was empty. Do not let a
      // migration or a default preference overwrite the user's saved data.
      if (!hydrated) return Promise.resolve(false)
      if (writing) return writing
      if (last === null || last === saved) return Promise.resolve(last !== null)
      return writing = writePending()
    }
    return {
      flush,
      getItem: (name: string) => name === storageKey ? last : null,
      setItem(name: string, value: string) {
        if (name !== storageKey) return
        last = value
        void flush()
      },
      ready: invoke(get, undefined, 2500).then(reply => {
        if (!reply.ok || (reply.value !== null && typeof reply.value !== 'string')) return
        hydrated = true
        saved = last = reply.value
      }).catch(() => {}),
    }
  }
  const lastSources = privateStorage(LAST_SOURCES_STORAGE_KEY, 'getAndroidLastSources', 'setAndroidLastSources')
  const settings = privateStorage(SETTINGS_KEY, 'getAndroidSettings', 'setAndroidSettings')
  const recentSearch = privateStorage(RECENT_SEARCH_STORAGE_KEY, 'getAndroidRecentSearch', 'setAndroidRecentSearch')
  const onboarding = privateStorage(ONBOARDING_STORAGE_KEY, 'getAndroidOnboarding', 'setAndroidOnboarding')
  // Resolve eligibility with the other startup reads, not after the user has
  // already begun typing. A failed read must never block first playback.
  const tourBootstrap = invoke('getOnboardingBootstrap', undefined, 2500).catch(() => ({ ok: false, code: 'not-available' }))
  setOnboardingStorage(onboarding)
  setRecentSearchStorage(recentSearch)
  setLastSourcesStorage(lastSources)
  setSettingsStorage(settings)
  const decoderReady = invoke('setAndroidDecoderSupport', supportedAndroidVideoCodecs(), 1500)
    .then(reply => { if (reply.ok) setAndroidHardwareReport(reply.value) }).catch(() => {})
  storageReady = Promise.all([lastSources.ready, settings.ready, recentSearch.ready, onboarding.ready, tourBootstrap])
  const bridge: StreamSyncerBridge & {
    flushAndroidSettings(): Promise<boolean>
    readonly recordAndroidError?: typeof recordAndroidError
  } = {
    get recordAndroidError() { return errorLogEnabled ? recordAndroidError : undefined },
    flushAndroidSettings: settings.flush,
    platform: 'unknown',
    tryPublicYouTube: true,
    async getAndroidPlaybackNetwork(signal) {
      const reply = await invoke('getAndroidPlaybackNetwork', undefined, signal)
      return reply.ok ? reply.value : null
    },
    invoke: async (method, args) => {
      if (method === 'getOnboardingBootstrap' && args === undefined) return tourBootstrap
      if (args === undefined && desktopProbes.has(method))
        return { ok: false, code: 'not-available', message: '该安卓接口尚未接通' }
      // The intake never chooses a rendition. Keep the same bounded decoder
      // check on the path that actually chooses one, even on an immediate tap.
      if (method === 'resolve' || method === 'switchQuality') await decoderReady
      return invoke(method, args)
    },
    subscribeDanmaku: (room, listener) => subscribe('danmaku', listener as Listener, room),
    subscribeBuffer: listener => subscribe('buffer', value => listener(androidSourceRoles.event(value as Parameters<typeof listener>[0]))),
    subscribeFeatures: listener => subscribe('features', listener as Listener),
  }
  Object.defineProperty(window, 'streamSyncer', { value: Object.freeze(bridge), configurable: false })
  trackAndroidPlayerLayers(document)
  Object.defineProperty(window, 'fy1ClosePlayerLayer', {
    value: (nativeFullscreen = false) => closeAndroidPlayerLayer(document, nativeFullscreen), configurable: false,
  })
  document.documentElement.dataset.fy1Android = 'true'
}
