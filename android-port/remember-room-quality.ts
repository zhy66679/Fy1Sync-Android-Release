import { createHash } from 'node:crypto'
import { PrivateJsonStore } from '../electron/privateJsonStore'
import { androidWatchRoom } from '../src/app/androidWatchHistory'
import { ANDROID_COMMENTARY_AUTO_QUALITY } from '../src/core/androidPlayback'
import { savedRoomKey } from '../src/core/savedRoomIdentity'

export const ROOM_QUALITY_FILE = 'android-settings/room-quality.v1.json'
const LIMIT = 60
type Entry = { key: string; quality: string }
type File = { version: 1; entries: Entry[] }
type Selection = { args: unknown; preferred?: string }
const done = { ok: true, value: null } as const
const invalid = { ok: false, code: 'invalid-arguments', message: '直播间或画质无效' } as const
const failure = { ok: false, code: 'quality-storage', message: '无法保存本机画质偏好' } as const

// Use the same public identity as history, never a buffer URL, signed URL,
// translated label, CDN, or a role. A short link is not a stable Douyin room.
function keyOf(platform: unknown, input: unknown): string | undefined {
  const room = androidWatchRoom({ platform, input, role: 'official' })
  if (!room || (room.platform !== 'youtube' && !room.displayRoom)) return
  const key = savedRoomKey(room.platform, room.input)
  return room.platform + ':' + createHash('sha256').update(key).digest('hex')
}

// Keep exact resolver IDs, including numeric "0", case and Twitch codec suffixes.
function validTier(platform: unknown, id: unknown): id is string {
  if (typeof id !== 'string' || id === 'auto' || id === ANDROID_COMMENTARY_AUTO_QUALITY) return false
  switch (platform) {
    case 'douyu': return /^\d{1,4}$/.test(id)
    case 'huya': return /^\d{1,7}$/.test(id) && Number(id) <= 1_000_000
    case 'bilibili': return /^[1-9]\d{0,5}$/.test(id)
    case 'douyin': return /^[A-Za-z0-9_-]{1,64}$/.test(id)
    case 'youtube': return /^[A-Za-z0-9_.-]{1,100}$/.test(id)
    case 'twitch': return /^[A-Za-z0-9_.-]{1,64}(?::(?:avc|hevc|av1|alt)?\d{1,3}|:(?:avc|hevc|av1|alt))?$/.test(id)
    default: return false
  }
}

function readRows(raw: unknown): Entry[] {
  const file = raw as Partial<File>
  if (file?.version !== 1 || !Array.isArray(file.entries)) return []
  const rows: Entry[] = []
  for (const entry of file.entries.slice(0, LIMIT)) {
    const key = entry?.key
    if (typeof key !== 'string' || !/^[a-z]+:[a-f0-9]{64}$/.test(key) ||
      !validTier(key.split(':')[0], entry.quality) || rows.some(item => item.key === key)) continue
    rows.push({ key, quality: entry.quality })
  }
  return rows
}

/** Device-private preference; never part of portable backups or automatic failover writes. */
export function createAndroidRoomQuality(dataDir: string) {
  const store = new PrivateJsonStore<File>(dataDir, ROOM_QUALITY_FILE)
  let entries: Entry[] | undefined
  function current(): Entry[] {
    if (!entries) {
      try { entries = readRows(store.load()) } catch { entries = [] }
    }
    return entries
  }

  // Serialize the entire read-modify-write, including erasure. Storage failures
  // must never block playback or replace the last successfully saved preference.
  let queue = Promise.resolve()
  function update(entry?: Entry) {
    const result = queue.then(async () => {
      const next = entry
        ? [entry, ...current().filter(item => item.key !== entry.key).slice(0, LIMIT - 1)]
        : []
      await store.saveAsync({ version: 1, entries: next })
      entries = next
      return done
    }).catch(() => failure)
    queue = result.then(() => {})
    return result
  }

  return {
    async remember(args: unknown) {
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(name => !['platform', 'input', 'quality'].includes(name))) return invalid
      const { platform, input, quality } = args as Record<string, unknown>
      if (!validTier(platform, quality)) return invalid
      const key = keyOf(platform, input)
      return key ? update({ key, quality }) : invalid
    },
    clear: () => update(),
    apply(args: unknown, enabled: boolean, eco: boolean): Selection {
      if (!enabled || eco || !args || typeof args !== 'object' || Array.isArray(args)) return { args }
      const request = args as Record<string, unknown>
      if (request.direct !== undefined || request.headers !== undefined || request.line !== undefined) return { args }
      // The renderer sends this cap for automatic YouTube loads with “highest”
      // off. Never override an explicit format, a recovery or an eco selector.
      const capped = request.platform === 'youtube' && request.quality === '1080p'
        && request.preferAdaptive === false && request.preferHighestQuality === false
      if (request.quality !== undefined && request.quality !== 'auto' && !capped) return { args }
      const key = keyOf(request.platform, request.input)
      const preferred = key && current().find(item => item.key === key)?.quality
      if (!preferred) return { args }
      return { args: { ...request, quality: preferred, preferAdaptive: false, preferHighestQuality: false }, preferred }
    },
  }
}
