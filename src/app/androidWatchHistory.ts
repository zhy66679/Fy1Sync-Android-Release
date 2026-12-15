import { parseSourceInput, PLATFORM_LABEL } from '../core/mediaSources'
import { savedRoomInput } from '../core/savedRoomIdentity'
import { sanitizeStreamerName } from '../core/streamerName'
import type { SourceRole } from '../core/types'
import { portableAndroidRoom } from './androidBackup'
import type { LastSource } from './lastSources'

export const ANDROID_HISTORY_LIMIT = 200

export interface AndroidWatchEntry extends LastSource {
  id: string
  role: SourceRole
  watchedAt: number
}

// Restrict both sides of the bridge. The playback parser also accepts direct
// media, local paths and arbitrary platform subdomains; history must not.
const publicHosts = {
  bilibili: /^(?:m\.)?live\.bilibili\.com$/,
  douyu: /^(?:(?:www|m)\.)?douyu\.com$/,
  huya: /^(?:(?:www|m)\.)?huya\.com$/,
  douyin: /^(?:(?:live|v)\.douyin\.com|webcast\.amemv\.com)$/,
  youtube: /^(?:(?:www|m)\.)?(?:youtube\.com|youtu\.be)$/,
  twitch: /^(?:(?:www|m)\.)?twitch\.tv$/,
}

function publicName(raw: unknown) {
  const name = sanitizeStreamerName(raw)
  return name && !/(?:^|\s)(?:basic|bearer)\s|(?:https?|rtmps?|file|data|blob):|[\u202a-\u202e\u2066-\u2069]/i.test(name)
    ? name : undefined
}

/** Only a reusable public room identity, never a transport URL or session. */
export function androidWatchRoom(raw: unknown): (LastSource & { role: SourceRole }) | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.hasOwn(raw, 'headers')) return null
  const { platform, input, role, label, streamerName } = raw as Partial<AndroidWatchEntry>
  if (!platform || typeof platform !== 'string' || !Object.hasOwn(publicHosts, platform)
    || platform === 'direct' || platform === 'test' || platform === 'file'
    || typeof input !== 'string' || input.length > 8192 || /[\\\x00-\x1f\x7f]/.test(input)) return null
  try {
    const source = platform === 'youtube' && input.startsWith('@')
      ? 'https://www.youtube.com/' + input : savedRoomInput(platform, input)
    const url = new URL(/^https?:\/\//i.test(source) ? source : 'https://' + source)
    if (!publicHosts[platform].test(url.hostname) || url.username || url.password || url.port) return null
    if ((platform === 'douyu' || platform === 'bilibili')
      && !/^\/[1-9]\d{0,11}\/?$/.test(url.pathname)
      && !(platform === 'douyu' && /^\/(?:topic\/[\w-]+\/?)?$/.test(url.pathname)
        && url.searchParams.has('rid'))) return null
    // Trim even long tracking parameters before applying the tighter portable
    // room size limit. Preserve only the public ID where it is a query field.
    const key = platform === 'youtube' ? 'v' : platform === 'douyu' ? 'rid' : null
    const id = key && url.searchParams.get(key)
    url.search = url.hash = ''
    if (key && id !== null) url.searchParams.set(key, id)
    const name = publicName(streamerName)
    const room = portableAndroidRoom({ role, platform, input: url.href,
      label: name ?? publicName(label) ?? PLATFORM_LABEL[platform] })
    if (!room) return null
    const parsed = parseSourceInput(room.input)
    if (!parsed.ok || parsed.platform !== platform) return null
    const displayRoom = parsed.channel
    return {
      role: room.role, platform, input: room.input, label: room.label,
      ...(name && room.label === name ? { streamerName: name } : {}),
      ...(displayRoom ? { displayRoom } : {}),
    }
  } catch { return null }
}

type HistoryBridge = {
  invoke(method: string, args?: unknown): Promise<{ ok: boolean; value?: unknown; message?: string }>
}

// Keep back-to-back first frames, list and clear in gesture order, even if
// Chromium gives their fetches different loopback connections.
let queue = Promise.resolve()
function request(method: string, args?: unknown): Promise<unknown> {
  const result = queue.then(async () => {
    const host = (window as Window & { streamSyncer?: HistoryBridge }).streamSyncer
    const reply = await host?.invoke(method, args)
    if (!reply?.ok) throw new Error(reply?.message ?? '无法访问本机历史记录')
    return reply.value
  })
  queue = result.then(() => {}, () => {})
  return result
}

export async function getAndroidWatchHistory(): Promise<AndroidWatchEntry[]> {
  const list = await request('getAndroidWatchHistory')
  if (!Array.isArray(list)) throw new Error('无法读取本机历史记录')
  return list as AndroidWatchEntry[]
}

export async function recordAndroidWatch(source: LastSource, role: SourceRole): Promise<void> {
  const room = androidWatchRoom({ ...source, role })
  if (room) await request('recordAndroidWatch', { ...room, timezoneOffset: new Date().getTimezoneOffset() })
}

export async function removeAndroidWatch(id: string): Promise<void> {
  await request('removeAndroidWatch', id)
}

export async function clearAndroidWatchHistory(): Promise<void> {
  await request('clearAndroidWatchHistory')
}
