import { randomUUID } from 'node:crypto'
import { PrivateJsonStore } from '../electron/privateJsonStore'
import { ANDROID_HISTORY_LIMIT, androidWatchRoom, type AndroidWatchEntry } from '../src/app/androidWatchHistory'
import { savedRoomKey } from '../src/core/savedRoomIdentity'

export const WATCH_HISTORY_FILE = 'android-settings/watch-history.v1.json'
type Stored = AndroidWatchEntry & { timezoneOffset: number }
type File = { version: 1; entries: Stored[] }
const methods = new Set(['getAndroidWatchHistory', 'recordAndroidWatch', 'removeAndroidWatch', 'clearAndroidWatchHistory'])
const validId = (id: unknown): id is string => typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
const offsetOK = (offset: unknown): offset is number => typeof offset === 'number' &&
  Number.isInteger(offset) && offset >= -840 && offset <= 840
const invalid = { ok: false, code: 'invalid-arguments', message: '历史记录参数无效' }
const done = { ok: true, value: null }

// Android's embedded Node process can use UTC while WebView uses local time.
// Keep the device offset at playback (including DST), not the host's midnight.
function identity(entry: Stored): string {
  const day = Math.floor((entry.watchedAt - entry.timezoneOffset * 60_000) / 86_400_000)
  return day + ':' + savedRoomKey(entry.platform, entry.input)
}

function readRows(data: unknown): Stored[] {
  if (data === undefined) return []
  const file = data as Partial<File>
  if (file?.version !== 1 || !Array.isArray(file.entries)) throw new Error()
  const rows: Stored[] = []
  for (const raw of file.entries.slice(0, ANDROID_HISTORY_LIMIT)) {
    if (!validId(raw?.id) || !Number.isSafeInteger(raw.watchedAt) || raw.watchedAt < 0 ||
      raw.watchedAt > 8_640_000_000_000_000 || !offsetOK(raw.timezoneOffset)) continue
    const room = androidWatchRoom(raw)
    if (room) rows.push({ ...room, id: raw.id, watchedAt: raw.watchedAt, timezoneOffset: raw.timezoneOffset })
  }
  const ids = new Set<string>(), rooms = new Set<string>()
  return rows.sort((a, b) => b.watchedAt - a.watchedAt).filter(row => {
    const key = identity(row)
    if (ids.has(row.id) || rooms.has(key)) return false
    ids.add(row.id)
    rooms.add(key)
    return true
  })
}

/** One private, atomic list per installation. Not part of portable backups. */
export function createAndroidWatchHistory(dataDir: string) {
  const store = new PrivateJsonStore<File>(dataDir, WATCH_HISTORY_FILE)
  let entries: Stored[] | undefined
  let queue = Promise.resolve()
  async function save(next: Stored[]) {
    await store.saveAsync({ version: 1, entries: next })
    entries = next
    return done
  }
  async function run(method: string, args: unknown) {
    // Explicit erasure also works on a damaged file; do not keep history in .bak files.
    if (method === 'clearAndroidWatchHistory') return args === undefined ? save([]) : invalid
    const rows = entries ??= readRows(store.load())
    if (method === 'getAndroidWatchHistory') {
      if (args !== undefined) return invalid
      return { ok: true, value: rows.map(({ timezoneOffset: _offset, ...entry }) => entry) }
    }
    if (method === 'removeAndroidWatch') {
      if (!validId(args)) return invalid
      const next = rows.filter(row => row.id !== args)
      return next.length === rows.length ? done : save(next)
    }
    if (method !== 'recordAndroidWatch' || !args || typeof args !== 'object'
      || Object.keys(args).some(k => !['role', 'platform', 'input', 'label', 'streamerName', 'displayRoom', 'timezoneOffset'].includes(k))) return invalid
    const room = androidWatchRoom(args)
    const timezoneOffset = (args as Partial<Stored>).timezoneOffset
    if (!room || !offsetOK(timezoneOffset)) return invalid
    const entry: Stored = { ...room, id: randomUUID(), watchedAt: Date.now(), timezoneOffset }
    const key = identity(entry)
    const rest = rows.filter(row => {
      if (identity(row) !== key) return true
      entry.id = row.id
      // A second line or an audio-only resolve may omit the broadcaster name.
      // Keep the last public name searchable rather than degrading to a room ID.
      if (!entry.streamerName && row.streamerName) {
        entry.streamerName = row.streamerName
        entry.label = row.label
      }
      return false
    })
    return save([entry, ...rest.slice(0, ANDROID_HISTORY_LIMIT - 1)])
  }
  return {
    handles: (method: string) => methods.has(method),
    invoke(method: string, args: unknown) {
      // Serialize the full read-modify-write, not just the final filesystem operation.
      const result = queue.then(() => run(method, args)).catch(() => ({
        ok: false, code: 'history-storage', message: '无法读写本机历史记录，请检查存储空间后重试',
      }))
      queue = result.then(() => {})
      return result
    },
  }
}
