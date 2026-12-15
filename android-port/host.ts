/**
 * Android-port development host. Reuses the actual Fy1Sync renderer and service core.
 * This server binds loopback only and does not connect to desktop schedule or friend services.
 */
import { connect as tlsConnect } from 'node:tls'
import { androidInitialPlaybackArgs } from '../src/core/androidPlayback'
import { createAndroidRoomQuality } from './remember-room-quality'
import { PYTHON_TLS_PROBE, TLS_SAMPLE_HOSTS, tlsCategory } from './fixture-tls'
import { createServer, type ServerResponse, type IncomingMessage } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { realpathSync } from 'node:fs'
import { existsSync, mkdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createDesktopService } from '../server/api'
import { createAndroidDecoderPolicy } from './android-decoder-policy'
import { createDouyinDiscovery } from './douyin-discovery'
import { createAndroidLiveSearch } from './android-live-search'
import { createAndroidFavorites } from './android-favorites'
import { createAndroidStorage } from './android-storage'
import { createAndroidErrorLog } from './android-error-log'
import { createAndroidWatchHistory, WATCH_HISTORY_FILE } from './android-watch-history'
import { androidRelayReply } from './android-schedule'
import { resolveConfig } from '../server/config'
import { MediaRegistry } from '../server/mediaProxy'
import { serveStatic } from '../server/static'
import { androidMediaContext, parseAndroidMediaRouting, type AndroidMediaRouting } from '../server/androidMediaRouting'
import type { PlatformKind, ResolveResult } from '../server/platforms/types'
import { Acquisition } from '../electron/acquisition'
import { AcquisitionDiagnostics } from '../electron/acquisitionDiagnostics'
import type { ToolsService } from '../electron/toolsService'
import { BufferManager } from '../electron/bufferManager'
import { MediaGateway } from '../electron/mediaGateway'
import { YtDlpRunner } from '../electron/ytdlp'
import { runAndroidExtractor } from './youtube-extraction'
import { PrivateJsonStore } from '../electron/privateJsonStore'
import type { OnboardingRecord } from '../src/app/onboarding'
import { loadLastSources, LAST_SOURCES_STORAGE_KEY, type LastSources } from '../src/app/lastSources'
import { mergeSettings, type AppSettings } from '../src/app/settings'
import { BACKUP_MAX_BYTES } from '../src/app/androidBackup'
import { normalizeRecentSearch } from '../src/app/searchHistory'
import { type LoginStatus, type PlatformLoginStatus } from '../electron/cookies'

const dataDir = process.env.FY1_LOCAL_DATA ?? ''
const staticDir = process.env.FY1_LOCAL_WEB
const ffmpegPath = process.env.FY1_LOCAL_FFMPEG
const ffprobePath = process.env.FY1_LOCAL_FFPROBE
const ytdlpPath = process.env.FY1_LOCAL_YTDLP
const pythonPath = process.env.FY1_LOCAL_PYTHON ? realpathSync(process.env.FY1_LOCAL_PYTHON) : undefined
const pythonHome = process.env.FY1_LOCAL_PYHOME
const networkRuntimePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'network-runtime.cjs')
if (!dataDir || !staticDir || !path.isAbsolute(dataDir) || !path.isAbsolute(staticDir))
  throw new Error('Set private absolute FY1_LOCAL_DATA and FY1_LOCAL_WEB paths')
const resolvedStaticDir = staticDir
mkdirSync(dataDir, { recursive: true, mode: 0o700 })
const lastSources = new PrivateJsonStore<{ version: 1; sources: LastSources }>(dataDir, 'android-settings/last-sources.v1.json')
const history = createAndroidWatchHistory(dataDir)
const errorLog = createAndroidErrorLog(dataDir)
const recentSearch = new PrivateJsonStore<string[]>(dataDir, 'android-settings/recent-search.v1.json')
const settingsStore = new PrivateJsonStore<AppSettings>(dataDir, 'android-settings/player.v1.json')
const roomQuality = createAndroidRoomQuality(dataDir)
const latestAndroidResolve = { official: 0, commentary: 0 }

function androidRoomQualitySettings(): Pick<AppSettings, 'androidRememberRoomQuality' | 'performanceMode'> {
  try { return mergeSettings(settingsStore.load()) }
  catch { return { androidRememberRoomQuality: false, performanceMode: false } }
}
const routingStore = new PrivateJsonStore<AndroidMediaRouting>(dataDir, 'android-settings/media-routing.v1.json')
const onboardingStore = new PrivateJsonStore<OnboardingRecord>(dataDir, 'android-settings/onboarding.v1.json')
// Snapshot before renderer startup can persist default settings. Chromium storage
// is scoped to a newly assigned loopback port on every process launch.
const firstLaunchEligible = ![
  'android-settings/onboarding.v1.json', 'android-settings/player.v1.json', 'android-settings/media-routing.v1.json',
  'android-settings/recent-search.v1.json', 'android-settings/last-sources.v1.json', 'rooms/saved.json', WATCH_HISTORY_FILE,
].some(file => existsSync(path.join(dataDir, file)))
function validOnboarding(raw: unknown): raw is OnboardingRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const record = raw as Record<string, unknown>
  return Object.keys(record).every(key => ['version', 'status', 'completedAt'].includes(key))
    && record.version === 1 && typeof record.status === 'string'
    && ['pending-player', 'completed', 'skipped', 'existing-user'].includes(record.status)
    && (record.completedAt === undefined || (typeof record.completedAt === 'number'
      && Number.isSafeInteger(record.completedAt) && record.completedAt >= 0))
}
let routing: AndroidMediaRouting | null
try {
  const saved = routingStore.load()
  routing = saved === undefined ? { foreignProxyUrl: '' } : parseAndroidMediaRouting(saved)
} catch { routing = null }
const mediaNetwork = (platform?: PlatformKind | null) => androidMediaContext(platform, routing)
function validatedLastSources(text: string): LastSources {
  return loadLastSources({
    getItem: name => name === LAST_SOURCES_STORAGE_KEY ? text : null,
    setItem: () => {},
  })
}
const cap = randomBytes(32).toString('hex')
const { proxy } = resolveConfig({})
let origin = '', authority = ''
const sameOrigin = (r: IncomingMessage) => r.headers.host === authority &&
  (!r.headers.origin || r.headers.origin === origin) &&
  (!r.headers['sec-fetch-site'] || ['none', 'same-origin'].includes(String(r.headers['sec-fetch-site'])))
const hasCap = (r: IncomingMessage) => {
  const h = r.headers['x-fy1-capability']
  return typeof h === 'string' && /^[a-f0-9]{64}$/.test(h) &&
    timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(cap, 'hex'))
}

// Android FFmpeg requests segments with Range: bytes=0-. It cannot consume the
// gateway's whole-response prefetch cache; keep bandwidth for its real reads.
const gateway = new MediaGateway(proxy, { prefetchLiveSegments: false })
const buffer = ffmpegPath ? new BufferManager({ userDataDir: dataDir, ffmpegPath, lowLatencyByDefault: true, diskBackedMedia: true, probeReconnectAudioGap: true }) : undefined
const storage = createAndroidStorage(dataDir, () => buffer?.storageActivity())
// A restricted device must still be able to play even if scavenging is unavailable.
await storage.markOwner().catch(() => {})
function envForPython(base: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  if (!pythonHome) throw new Error('Private Python runtime not staged')
  const env: NodeJS.ProcessEnv = { ...base, PYTHONHOME: pythonHome, PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1', SSL_CERT_FILE: process.env.FY1_LOCAL_CA_BUNDLE || path.join(pythonHome,'etc/tls/cert.pem'),
    LD_LIBRARY_PATH: path.join(pythonHome,'lib') }
  delete env.PYTHONPATH
  delete env.PYTHONSTARTUP
  return env
}
const runNative = promisify(execFile)
const fixtureDiag = process.env.FY1_FIXTURE_TLS_DIAG === '1'
  && existsSync(path.join(resolvedStaticDir,'test-sources/motion/index.m3u8'))
const nativeTlsEvidence: { endpoint: string; failure: string }[] = []
function attachTlsEvidence(child: ReturnType<typeof spawn>): void {
  if (!fixtureDiag) return
  let carry = ''
  function summarize(line: string): void {
    const failure = tlsCategory(line)
    if (!failure || !/error|warning|failed/i.test(line)) return
    const endpoint = /googlevideo\.com|m3u8|manifest/i.test(line) ? 'manifest'
      : /youtubei\.(?:googleapis|youtube)\.com|player API/i.test(line) ? 'player-api'
      : /youtube\.com|webpage/i.test(line) ? 'watch-page' : 'unspecified'
    if (nativeTlsEvidence.at(-1)?.endpoint === endpoint && nativeTlsEvidence.at(-1)?.failure === failure) return
    nativeTlsEvidence.push({ endpoint, failure })
    if (nativeTlsEvidence.length > 20) nativeTlsEvidence.shift()
  }
  child.stderr?.on('data', (chunk: Buffer) => {
    const lines = (carry + chunk.toString('utf8')).split(/\r?\n/)
    carry = (lines.pop() ?? '').slice(-2048)
    for (const line of lines) summarize(line.slice(0,3072))
  })
  child.once('close', () => { if (carry) summarize(carry) })
}
let fixtureProbe: Promise<unknown> | undefined
function runFixtureProbe(): Promise<unknown> {
  if (fixtureProbe) return fixtureProbe
  fixtureProbe = (async () => {
    if (!pythonPath) return null
    const python = runNative(pythonPath, ['-B','-c',PYTHON_TLS_PROBE,JSON.stringify(TLS_SAMPLE_HOSTS)],
      { timeout: 11000, maxBuffer: 16384, shell: false, env: envForPython(process.env) })
      .then(result => JSON.parse(result.stdout)).catch(() => ({ unavailable: true }))
    const probes = Object.entries(TLS_SAMPLE_HOSTS).map(([name, host]) => new Promise(resolve => {
      const started = Date.now()
      const s = tlsConnect({ host, servername: host, port: 443, ALPNProtocols: ['http/1.1'], rejectUnauthorized: true })
      let finished = false
      function finish(outcome: string) {
        if (finished) return
        finished = true
        const negotiated = outcome === 'ok' ? s.getProtocol() : null
        s.destroy(); clearTimeout(timer)
        resolve({ name, stack: 'node', outcome, negotiated, ms: Date.now() - started })
      }
      const timer = setTimeout(() => finish('timeout'), 5000)
      s.once('secureConnect', () => finish(s.authorized ? 'ok' : 'certificate'))
      s.once('error', (e: Error & {code?: string}) => finish(tlsCategory((e.code ?? '') + ' ' + e.message) ?? 'socket-other'))
    }))
    return { python: await python, node: await Promise.all(probes) }
  })()
  return fixtureProbe
}
if (pythonPath) {
  if (!pythonHome || !ytdlpPath || !ffmpegPath || !ffprobePath) throw new Error('Incomplete native playback toolchain')
  const opts = { timeout: 9000, maxBuffer: 1048576, shell: false as const }
  const results = await Promise.all([
    runNative(ffmpegPath, ['-version'], opts),
    runNative(ffprobePath, ['-version'], opts),
    runNative(pythonPath, ['-B','-c','import ssl,hashlib,zlib,bz2,lzma,sqlite3,subprocess;assert ssl.create_default_context().cert_store_stats()["x509_ca"]>0'], { ...opts, env: envForPython(process.env) }),
    runNative(pythonPath, ['-B',ytdlpPath,'--ignore-config','--version'], { ...opts, env: envForPython(process.env) }),
    runNative(process.execPath, ['-e', 'if (typeof fetch !== "function") process.exit(1)'], {
      ...opts, env: envForPython({ ...process.env, NODE_OPTIONS: '--require="' + networkRuntimePath + '"' }),
    }),
  ])
  if (!results[0].stdout.startsWith('ffmpeg version 9.1') || !results[1].stdout.startsWith('ffprobe version 9.1')
      || results[3].stdout.trim() !== '2026.12.06') throw new Error('Native toolchain version mismatch')
  console.log('FY1_RUNTIME_OK node=24 ffmpeg=9.1 ffprobe=9.1 yt-dlp=2026.12.06')
  const fixture=path.join(resolvedStaticDir,'test-sources/motion/index.m3u8')
  if (existsSync(fixture)) {
    // Exercise Python -> Node stdin the way yt-dlp does; '--version' alone cannot verify this.
    try {
      await runNative(pythonPath, ['-B', '-c',
        'import subprocess,sys;p=subprocess.run([sys.argv[1],"--permission","-"],input=b"process.stdout.write(String(typeof fetch))",capture_output=True,timeout=5);assert p.returncode==0 and p.stdout==b"function" and not p.stderr',
        process.execPath], { ...opts, env: envForPython({ ...process.env, NODE_OPTIONS: '--require="' + networkRuntimePath + '"' }) })
      console.log('FY1_PY_NODE_OK')
    } catch { console.log('FY1_PY_NODE_FAILED') }
    const dir=await mkdtemp(path.join(dataDir,'ffmpeg-smoke-'))
    try {
      const sample=path.join(dir,'sample.ts')
      await runNative(ffmpegPath,['-hide_banner','-v','error','-i',fixture,'-t','2','-c','copy','-f','mpegts',sample],opts)
      const measured=await runNative(ffprobePath,['-v','error','-show_streams','-of','json',sample],opts)
      if(!JSON.parse(measured.stdout).streams?.some((stream:{codec_name:string})=>stream.codec_name==='h264'))
        throw new Error('Native FFmpeg HLS remux smoke test failed')
      console.log('FY1_HLS_REMUX_OK')
    } finally { await rm(dir,{recursive:true,force:true}) }
  }
}
const ytdlp = ytdlpPath ? new YtDlpRunner({
  electronPath: process.execPath, networkRuntimePath,
  env: process.env,
  settings: { ytdlpPath: pythonPath ?? ytdlpPath },
  ...(pythonPath && pythonHome ? {
    spawn: ((file, args, options) => {
      // Upstream locator validates the packaged Python executable; only the entry point changes.
      if (file !== pythonPath) throw new Error('Unexpected native downloader executable')
      const env=envForPython(options?.env)
      const child = spawn(file, [ytdlpPath, ...((args ?? []) as string[])], { ...options, env, shell: false })
      attachTlsEvidence(child)
      return child
    }) as typeof spawn,
  } : {}),
  cookies: { withTemporaryCookies: async (_platform, call) => await call() },
}) : undefined
const signedOut = (): PlatformLoginStatus => ({ cookieCount: 0, authKeysPresent: [], loggedIn: false, expiresAt: null, hasSessionCookies: false })
const logins = {
  login: async () => ({ ok: false as const, cookieCount: 0, authKeysPresent: [], message: '安卓系统登录适配尚未接通' }),
  loginStatus: async (): Promise<LoginStatus> => ({youtube:signedOut(),twitch:signedOut(),douyu:signedOut(),bilibili:signedOut(),huya:signedOut(),douyin:signedOut()}),
  logout: async () => {},
  cookieHeader: async () => '',
}
const bundledTools: ToolsService = {
  async status() {
    return {
      tools: [
        { name: 'ffmpeg', source: 'bundled', version: pythonPath ? '9.1' : '', available: Boolean(pythonPath && ffmpegPath) },
        { name: 'ffprobe', source: 'bundled', version: pythonPath ? '9.1' : '', available: Boolean(pythonPath && ffprobePath) },
        { name: 'yt-dlp', source: 'bundled', version: pythonPath ? '2026.12.06' : '', available: Boolean(pythonPath && ytdlpPath) },
      ],
      provider: { available: false, source: 'none', version: '' },
      update: { phase: 'idle', downloadedBytes: 0, totalBytes: 0, message: '安卓内置工具随应用更新' },
      externalYtdlp: false, fixturesAvailable: existsSync(path.join(resolvedStaticDir, 'test-sources/motion/index.m3u8')),
      bundledAvailable: Boolean(pythonPath && ytdlpPath),
      ...(pythonPath && ytdlpPath ? { bundledYtdlpVersion: '2026.12.06' } : {}),
    }
  },
  async update() { throw new Error('安卓内置工具随应用更新') },
  async cancelUpdate() { throw new Error('没有正在运行的更新') },
  async restore() { throw new Error('安卓内置工具随应用更新') },
}
const diagnostics = new AcquisitionDiagnostics({
  app: { version: '0.9.2', electron: null, node: process.versions.node,
    platform: 'unknown', arch: process.arch === 'arm64' || process.arch === 'x64' ? process.arch : 'unknown',
    packaged: Boolean(pythonPath) },
  tools: bundledTools, loginStatus: logins.loginStatus,
})
const androidDecoder = createAndroidDecoderPolicy(process.env.FY1_ANDROID_HW_VIDEO)
const acquisition = buffer ? new Acquisition({
  androidVideo: androidDecoder.policy,
  buffer, logins, proxy, network: mediaNetwork, diagnostics,
  mediaInput: (url, headers, context, access) => gateway.register(url, headers, context, access),
  runYtDlp: async (...args) => {
    if (!ytdlp) throw new Error('Android yt-dlp media runner not bundled')
    return await runAndroidExtractor(ytdlp, ...args)
  },
}) : undefined
let registry: MediaRegistry
const liveSearch = createAndroidLiveSearch(mediaNetwork)
const douyinDiscovery = createDouyinDiscovery(() => mediaNetwork('douyin'), {
  images: () => liveSearch.images,
})
const favorites = createAndroidFavorites({ dataDir, proxy, mediaNetwork, resolveRoom: input => service.resolveDouyuRoom(input) })
favorites.api.register('searchLiveRooms', args => liveSearch.search(args))
const service: ReturnType<typeof createDesktopService> = createDesktopService({
  dataDir, proxy, acquisition, tools: bundledTools, diagnostics, features: favorites.api,
  registerMedia: (url, access, headers) => registry.register(url, headers, mediaNetwork('direct'), access),
})
const METHODS = new Set(['health','resolve','resolveDouyuRoom','switchQuality','stopBuffer','reconnectDanmaku',
  'getHardwareAccelerationState','getDecoderPreferences','getToolsStatus','getAcquisitionDiagnostics','loginStatus'])

function json(output: ServerResponse, value: unknown, status = 200) {
  output.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  output.end(JSON.stringify(value))
}
function rendererResponse(key: string, v: unknown): unknown {
  // A root-relative buffer keeps the Android WebView on its authenticated local
  // origin and preserves the upstream local HLS recovery and generation parsing.
  if (typeof v === 'string' && /^(url|sourceUrl|bufferUrl|playlistUrl)$/.test(key) && v.startsWith('app://app/buffer/'))
    return v.slice('app://app'.length)
  if (Array.isArray(v)) return v.map(x => rendererResponse(key, x))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rendererResponse(k, x)]))
  return v
}
const responseHeaders = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
}
function copyResponse(output: ServerResponse, data: Response) {
  const headers = Object.fromEntries([...data.headers].filter(([k]) => !/^access-control-|set-cookie|connection/i.test(k)))
  output.writeHead(data.status, { ...headers, ...responseHeaders })
  if (!data.body) { output.end(); return }
  const stream = Readable.fromWeb(data.body as never)
  stream.on('error', () => output.destroy())
  output.on('close', () => stream.destroy())
  stream.pipe(output)
}
let eventCount = 0
const androidDanmakuRoom = /^(?:douyin:[1-9]\d{0,19}|huya:[A-Za-z0-9_-]{1,64}|(?:bilibili:)?[1-9]\d{0,11})$/
async function handle(r: IncomingMessage, out: ServerResponse) {
  if (!sameOrigin(r)) { out.writeHead(403).end(); return }
  const uri = new URL(r.url ?? '/', origin)
  if (uri.origin !== origin) { out.writeHead(403).end(); return }
  const name = uri.pathname
  if (name.startsWith('/mobile/')) {
    if (!hasCap(r)) { out.writeHead(403).end(); return }
    if (name === '/mobile/invoke' && r.method === 'POST') {
      if (typeof r.headers['content-type'] !== 'string' || !r.headers['content-type'].startsWith('application/json')) { out.writeHead(415).end();return }
      const chunks: Buffer[] = []; let size = 0
      for await (const chunk of r) {
        size += chunk.length
        if (size > BACKUP_MAX_BYTES) { out.writeHead(413).end();return }
        chunks.push(chunk)
      }
      let request
      try { request = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
      catch { out.writeHead(size > 65536 ? 413 : 400).end();return }
      // Keep every other method at the original limit. A large backup still
      // requires same-origin, the private capability and a bounded room list.
      if (size > 65536 && request?.method !== 'importAndroidBackupRooms') { out.writeHead(413).end();return }
      if (!request || typeof request.method !== 'string') { out.writeHead(400).end();return }
      const relayReply = androidRelayReply(request.method)
      if (relayReply) return json(out, relayReply)
      if (request.method === 'getAndroidStorage' || request.method === 'clearAndroidStorage') {
        if (Object.keys(request).length !== 1) return json(out, { ok: false, code: 'invalid-arguments', message: '暂存操作参数无效。' })
        return json(out, await storage.invoke(request.method))
      }
      if (request.method === 'searchAndroidDouyin') return json(out, await douyinDiscovery.search(request.args))
      if (errorLog.handles(request.method)) {
        if (Object.keys(request).some(k => k !== 'method' && k !== 'args'))
          return json(out, { ok: false, code: 'invalid-arguments', message: '错误日志参数无效' })
        return json(out, await errorLog.invoke(request.method, request.args))
      }
      if (history.handles(request.method)) return json(out, await history.invoke(request.method, request.args))
      if (request.method === 'getOnboardingBootstrap' && request.args === undefined)
        return json(out, { ok: true, value: { firstLaunchEligible } })
      if (request.method === 'getAndroidOnboarding' && request.args === undefined) {
        let value: string | null = null
        try {
          const saved = onboardingStore.load()
          if (validOnboarding(saved)) value = JSON.stringify(saved)
          else if (saved !== undefined) onboardingStore.quarantineCorrupt()
        } catch { onboardingStore.quarantineCorrupt() }
        return json(out, { ok: true, value })
      }
      if (request.method === 'setAndroidOnboarding') {
        let value: unknown
        if (typeof request.args === 'string' && Buffer.byteLength(request.args) <= 512) {
          try { value = JSON.parse(request.args) } catch { /* Rejected below. */ }
        }
        if (!validOnboarding(value)) return json(out, { ok: false, code: 'invalid-arguments', message: '引导进度无效' })
        await onboardingStore.saveAsync(value)
        return json(out, { ok: true, value: null })
      }
      if (request.method === 'importAndroidBackupRooms') {
        if (Object.keys(request).length !== 2) return json(out, { ok: false, code: 'invalid-arguments', message: '备份参数无效' })
        return json(out, favorites.importAndroidBackupRooms(request.args))
      }
      if (request.method === 'getAndroidPlaybackNetwork' && request.args === undefined) {
        return json(out, { ok: true, value: buffer?.playbackNetwork()
          ?? { downloadBytesPerSecond: null, mediaBitsPerSecond: null, activeStreams: 0 } })
      }
      if (request.method === 'getAndroidBuildInfo' && request.args === undefined) {
        const versionName = process.env.FY1_ANDROID_VERSION?.trim() ?? ''
        return json(out, { ok: true, value: {
          versionName: /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(versionName) ? versionName : null
        } })
      }
      if (request.method === 'getAndroidMediaRouting' && request.args === undefined) {
        return json(out, routing === null
          ? { ok: false, code: 'network-settings-unavailable', message: '无法读取已保存的代理，请重新填写或清空后保存' }
          : { ok: true, value: routing })
      }
      if (request.method === 'setAndroidMediaRouting') {
        const parsed = parseAndroidMediaRouting(request.args)
        if (!parsed) return json(out, { ok: false, code: 'invalid-arguments', message: '请输入不含账号、密码和路径的 HTTP、HTTPS 或 SOCKS5 代理地址' })
        routingStore.save(parsed)
        routing = parsed
        liveSearch.routingChanged()
        douyinDiscovery.dispose()
        return json(out, { ok: true, value: routing })
      }
      if (fixtureDiag && request.args === undefined && request.method === 'getAndroidTlsEvidence')
        return json(out, { ok: true, value: nativeTlsEvidence })
      if (fixtureDiag && request.args === undefined && request.method === 'probeAndroidTls')
        return json(out, { ok: true, value: await runFixtureProbe() })
      if (request.method === 'getAndroidLastSources' && request.args === undefined) {
        let saved: unknown
        try { saved = lastSources.load() } catch { lastSources.quarantineCorrupt() }
        return json(out, { ok: true, value: saved === undefined ? null :
          JSON.stringify({ version: 1, sources: validatedLastSources(JSON.stringify(saved)) }) })
      }
      if (request.method === 'setAndroidLastSources') {
        if (typeof request.args !== 'string' || request.args.length > 32_768)
          return json(out, { ok: false, code: 'invalid-argument' })
        const parsed = JSON.parse(request.args)
        if (!parsed || parsed.version !== 1 || !parsed.sources ||
          typeof parsed.sources !== 'object' || Array.isArray(parsed.sources))
          return json(out, { ok: false, code: 'invalid-argument' })
        await lastSources.saveAsync({ version: 1, sources: validatedLastSources(request.args) })
        return json(out, { ok: true, value: null })
      }
      if (request.method === 'getAndroidRecentSearch' && request.args === undefined) {
        let value: string | null = null
        try { value = JSON.stringify(normalizeRecentSearch(recentSearch.load())) }
        catch { recentSearch.quarantineCorrupt() }
        return json(out, { ok: true, value })
      }
      if (request.method === 'setAndroidRecentSearch') {
        const raw: unknown = request.args
        if (typeof raw !== 'string' || Buffer.byteLength(raw) > 8192)
          return json(out, { ok: false, code: 'invalid-arguments' })
        let value: unknown
        try { value = JSON.parse(raw) } catch { return json(out, { ok: false, code: 'invalid-arguments' }) }
        if (!Array.isArray(value) || value.length > 6 || value.some(query => typeof query !== 'string'))
          return json(out, { ok: false, code: 'invalid-arguments' })
        await recentSearch.saveAsync(normalizeRecentSearch(value))
        return json(out, { ok: true, value: null })
      }
      if (request.method === 'getAndroidSettings' && request.args === undefined) {
        let value: string | null = null
        try {
          const saved = settingsStore.load()
          if (saved !== undefined) value = JSON.stringify(mergeSettings(saved))
        } catch { settingsStore.quarantineCorrupt() }
        return json(out, { ok: true, value, errorLogEnabled: errorLog.enabled() })
      }
      if (request.method === 'setAndroidSettings') {
        if (typeof request.args !== 'string' || Buffer.byteLength(request.args) > 32_768)
          return json(out, { ok: false, code: 'invalid-argument' })
        let parsed: unknown
        try { parsed = JSON.parse(request.args) } catch { return json(out, { ok: false, code: 'invalid-argument' }) }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
          return json(out, { ok: false, code: 'invalid-argument' })
        await settingsStore.saveAsync(mergeSettings(parsed))
        return json(out, { ok: true, value: null })
      }
      if (request.method === 'openEnhancedPip')
        return json(out, { ok: false, code: 'not-available', message: '增强画中画尚未适配安卓版' })
      if (request.method === 'openStreamSession')
        return json(out, { ok: false, code: 'not-available', message: '额外直播间同屏尚未适配安卓版；主画面和解说仍可使用' })
      if (request.method === 'reconnectDanmaku') {
        const args = request.args
        if (!args || Object.keys(args).length !== 1 || typeof args.room !== 'string' || !androidDanmakuRoom.test(args.room))
          return json(out, { ok: false, code: 'invalid-arguments', message: '重连房间参数无效' })
        return json(out, service.relay.reconnectRoom(args.room)
          ? { ok: true, value: { room: args.room } }
          : { ok: false, code: 'room-not-subscribed', message: '请先在当前窗口订阅该弹幕房间' })
      }
      if (request.method === 'setAndroidDecoderSupport') return json(out, androidDecoder.configure(request.args))
      if (request.method === 'setAndroidFavoritesForeground')
        return json(out, favorites.setForeground(request.args))
      if (request.method === 'rememberAndroidRoomQuality')
        return json(out, androidRoomQualitySettings().androidRememberRoomQuality
          ? await roomQuality.remember(request.args) : { ok: true, value: null })
      if (!METHODS.has(request.method) && !favorites.api.has(request.method))
        return json(out, { ok: false, code: 'not-available', message: '该安卓接口尚未接通' })
      if (request.method === 'resolve') {
        if (!acquisition) return json(out, { ok: false, code: 'not-available', message: '安卓取流服务没有启动' })
        const role = request.args?.role === 'commentary' ? 'commentary' : 'official'
        const revision = ++latestAndroidResolve[role]
        const initial = androidRoomQualitySettings()
        const { args, preferred } = roomQuality.apply(request.args, initial.androidRememberRoomQuality, initial.performanceMode)
        let response = await service.invoke('resolve', androidInitialPlaybackArgs(args, request.swapped === true))
        if (preferred && response.ok) {
          let result = response.value as ResolveResult
          if (!result.ok && result.failure.reason === 'quality-unavailable' && latestAndroidResolve[role] === revision
            && !out.destroyed && !out.writableEnded) {
            // Retry only for a confirmed missing tier, not a refusal, disconnected source or network error.
            response = await service.invoke('resolve', androidInitialPlaybackArgs(request.args, request.swapped === true))
            if (response.ok) result = response.value as ResolveResult
          }
          if (response.ok && result.ok && result.stream.quality !== preferred) {
            response = { ...response, value: { ...result, stream: { ...result.stream,
              notes: [...(result.stream.notes ?? []), '上次画质暂不可用，已使用实际可播放档位。'],
            } } }
          }
        }
        return json(out, rendererResponse('', response))
      }
      if (request.method === 'stopBuffer' && request.args?.role &&
        !Object.hasOwn(request.args, 'expectedProducerId') && !Object.hasOwn(request.args, 'expectedBufferGeneration') &&
        !Object.hasOwn(request.args, 'expectedUrl')) {
        const role = request.args.role === 'commentary' ? 'commentary' : 'official'
        ++latestAndroidResolve[role]
      }
      return json(out, rendererResponse('', await service.invoke(request.method, request.args)))
    }
    if (r.method === 'GET' && /^\/mobile\/events\/(danmaku|buffer|features)$/.test(name)) {
      if (eventCount >= 12) { out.writeHead(429).end(); return }
      const room = uri.searchParams.get('room') ?? ''
      const kind = name.split('/').at(-1)
      if (kind === 'danmaku' && !androidDanmakuRoom.test(room)) {
        out.writeHead(400).end(); return
      }
      eventCount++
      out.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', ...responseHeaders })
      out.flushHeaders()
      const send = (v: unknown) => { if (!out.destroyed && !out.writableEnded) {
        if (out.writableLength > 262144) out.destroy()
        else out.write(JSON.stringify(rendererResponse('', v)) + '\n')
      } }
      out.write('\n')
      const close = kind === 'buffer' ? service.subscribeBuffer?.(send) :
        kind === 'features' ? service.subscribeFeatures?.(send) :
          service.relay.subscribe(room, { write: (event, data) => { send({ event, data }) }, close: () => out.end() })
      const ping = setInterval(() => {if (!out.writableEnded) out.write('\n')}, 15000)
      out.once('close', () => { eventCount--; clearInterval(ping); close?.() })
      return
    }
    out.writeHead(404).end(); return
  }
  if (r.method !== 'GET' && r.method !== 'HEAD') { out.writeHead(405).end(); return }
  const ctl = new AbortController()
  out.once('close', () => ctl.abort())
  const req = new Request(uri.href, { method: r.method, signal: ctl.signal, headers: r.headers as HeadersInit })
  if (name.startsWith('/room-image/')) return copyResponse(out, await favorites.images.response(req))
  if (name.startsWith('/buffer/') || name.startsWith('/media/') || name.startsWith('/search-image/')) {
    // The existing guards still receive their expected app:// origin; only the transport changes.
    const upstreamHeaders = new Headers()
    for (const key of ['range','if-range']) {
      const v = req.headers.get(key); if (v) upstreamHeaders.set(key, v)
    }
    const internal = new Request('app://app' + name + uri.search, {
      method: r.method, headers: upstreamHeaders, signal: ctl.signal,
    })
    if (name.startsWith('/search-image/')) return copyResponse(out, await liveSearch.images.response(internal))
    if (name.startsWith('/media/')) return copyResponse(out, await registry.handle(internal))
    if (buffer) return copyResponse(out, await buffer.handle(internal))
    out.writeHead(404).end(); return
  }
  const isView = /^\/(?:|player|start|pip|secondary-popout|chat-popout)$/.test(name)
  const data = await serveStatic(req, { root: resolvedStaticDir, ...(isView ? { spaFallback: 'index.html' } : {}) })
  if (data) return copyResponse(out, data)
  out.writeHead(404).end()
}
const server = createServer((r, out) => {handle(r,out).catch(() => {
  if (out.headersSent) out.destroy()
  else json(out, { ok: false, code: 'mobile-host-error' }, 500)
})})
server.headersTimeout = 10000
server.listen(0, '127.0.0.1', () => {
  const a = server.address()
  if (!a || typeof a === 'string') throw new Error('Loopback bind failed')
  authority = '127.0.0.1:' + a.port
  origin = 'http://' + authority
  registry = new MediaRegistry({ config: proxy, publicOrigin: origin })
  console.log(origin + '/#fy1-cap=' + cap)
})
// One bounded idle pass on launch; no permanent timer or media polling.
const retireOrphans = setTimeout(() => void storage.maintenance(), 15_000)
retireOrphans.unref()
let closing = false
async function stop() {
  if (closing) return
  closing = true
  clearTimeout(retireOrphans)
  server.close()
  server.closeAllConnections()
  acquisition?.dispose()
  liveSearch.dispose()
  douyinDiscovery.dispose()
  favorites.dispose()
  service.dispose()
  await Promise.allSettled([registry?.dispose(), gateway.dispose(), ytdlp?.dispose(), buffer?.dispose()])
  process.exit(0)
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
