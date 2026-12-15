import { PrivateJsonStore } from '../electron/privateJsonStore'

export const ERROR_LOG_FILE = 'android-settings/error-log.v1.json'
export const ERROR_LOG_LIMIT = 100
const methods = new Set(['getAndroidErrorLog', 'setAndroidErrorLogEnabled', 'clearAndroidErrorLog', 'recordAndroidError'])
const categories = ['network', 'resolve', 'playback', 'decode', 'search', 'storage', 'sync', 'runtime'] as const
const roles = ['official', 'commentary'] as const
const platforms = ['douyu', 'huya', 'bilibili', 'douyin', 'youtube', 'twitch', 'direct'] as const

export interface AndroidErrorEvent {
  category: typeof categories[number]
  role?: typeof roles[number]
  platform?: typeof platforms[number]
}
export type AndroidErrorEntry = AndroidErrorEvent & { at: number }
export interface AndroidErrorLog {
  enabled: boolean
  entries: AndroidErrorEntry[]
}

const invalid = { ok: false, code: 'invalid-arguments', message: '错误日志参数无效' } as const
const storageError = { ok: false, code: 'error-log-storage', message: '无法读写本机错误日志，请检查存储空间或清空日志后重试' } as const

function only(raw: unknown, keys: readonly string[]): raw is Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    && Object.keys(raw).every(key => keys.includes(key))
}

function member<T extends string>(values: readonly T[], raw: unknown): raw is T {
  return values.some(value => raw === value)
}

// Never accept free text, a caller's timestamp, or any arbitrary error payload.
// Reconstruct each entry, including on reads, instead of copying a request object.
function event(raw: Record<string, unknown>): AndroidErrorEvent | null {
  const { category, role, platform } = raw
  if (!member(categories, category) || (role !== undefined && !member(roles, role))
    || (platform !== undefined && !member(platforms, platform))) return null
  return { category, ...(role ? { role } : {}), ...(platform ? { platform } : {}) }
}

function read(raw: unknown): AndroidErrorLog {
  if (raw === undefined) return { enabled: false, entries: [] }
  if (!only(raw, ['version', 'enabled', 'entries']) || raw.version !== 1 || typeof raw.enabled !== 'boolean'
    || !Array.isArray(raw.entries) || raw.entries.length > ERROR_LOG_LIMIT) throw new Error()
  const entries = raw.entries.map(row => {
    if (!only(row, ['at', 'category', 'role', 'platform']) || typeof row.at !== 'number'
      || !Number.isSafeInteger(row.at) || row.at < 0 || row.at > 8_640_000_000_000_000) throw new Error()
    const item = event(row)
    if (!item) throw new Error()
    return { at: row.at, ...item }
  })
  return { enabled: raw.enabled, entries }
}

/** Separate from portable preferences and backups. Recording is opt-in only. */
export function createAndroidErrorLog(dataDir: string) {
  const store = new PrivateJsonStore<AndroidErrorLog & { version: 1 }>(dataDir, ERROR_LOG_FILE)
  let current: AndroidErrorLog | undefined
  let queue = Promise.resolve()
  const load = () => current ??= read(store.load())
  const enabled = () => {
    try { return load().enabled } catch { return false }
  }
  async function save(next: AndroidErrorLog) {
    await store.saveAsync({ version: 1, ...next })
    current = next
  }
  async function run(method: string, args: unknown) {
    if (method === 'clearAndroidErrorLog') {
      if (args !== undefined) return invalid
      // A damaged log can still be erased. Do not preserve copies as .bak files.
      await save({ enabled: enabled(), entries: [] })
    } else if (method === 'setAndroidErrorLogEnabled') {
      if (!only(args, ['enabled']) || typeof args.enabled !== 'boolean') return invalid
      const log = load()
      if (log.enabled !== args.enabled) await save({ enabled: args.enabled, entries: log.entries })
    } else if (method === 'recordAndroidError') {
      const item = only(args, ['category', 'role', 'platform']) && event(args)
      if (!item) return invalid
      const log = load()
      if (!log.enabled) return { ok: true, value: { recorded: false } }
      await save({ enabled: true, entries: [{ at: Date.now(), ...item }, ...log.entries.slice(0, ERROR_LOG_LIMIT - 1)] })
      return { ok: true, value: { recorded: true } }
    } else if (method !== 'getAndroidErrorLog' || args !== undefined) return invalid
    return { ok: true, value: load() }
  }

  return {
    handles: (method: string) => methods.has(method),
    enabled,
    invoke(method: string, args?: unknown) {
      // The opt-in check and the write must be one operation relative to disable and clear.
      const result = queue.then(() => run(method, args)).catch(() => storageError)
      queue = result.then(() => {})
      return result
    },
  }
}
