import { parseSourceInput, PLATFORM_LABEL } from '../core/mediaSources'
import { savedRoomInput } from '../core/savedRoomIdentity'
import type { PlatformId, SourceRole } from '../core/types'
import { mergeSettings, type AppSettings } from './settings'

export const BACKUP_MAX_BYTES = 512 * 1024
const MAX_ROOMS = 100 // Same ceiling as SavedRoomsStore; no Node imports in the WebView.
const FORMAT = 'fy1sync-android-backup'
type PublicPlatform = Exclude<PlatformId, 'file' | 'test'>
export interface AndroidPortableRoom {
  role: SourceRole
  platform: PublicPlatform
  input: string
  label: string
  notify?: boolean
}
export interface AndroidBackup {
  format: typeof FORMAT
  version: 1
  createdAt: string
  settings: Partial<AppSettings>
  rooms: AndroidPortableRoom[]
  skippedRooms: number
}

const preferences = [
  'androidAccent', 'audioRole', 'volume', 'muted', 'smallStepSeconds', 'largeStepSeconds',
  'autoSyncEnabled', 'autoSyncIntervalSeconds', 'autoSwitchCommentary', 'autoSwitchBackToOfficial',
  'autoSwitchSensitivity', 'liveAutoDriftCatchup', 'showManualAdjustControls', 'detectWindowSeconds',
  'seekThresholdSeconds', 'bufferRetentionSeconds', 'autoHighestQuality', 'performanceMode', 'danmaku',
  'recognitionMode', 'frameHashRegions', 'frameHashMasks', 'basicClockRoi', 'sidebarVisible', 'cameraUpscale',
] as const satisfies readonly (keyof AppSettings)[]

function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return (proto === Object.prototype || proto === null) &&
    !['__proto__', 'prototype', 'constructor'].some(key => Object.hasOwn(value, key))
}

// Project both ways. No room history, platform accounts, local routes, per-room crop history,
// keyboard bindings or user-entered filter strings are part of this wire format.
function portableSettings(source: Record<string, unknown>): Partial<AppSettings> {
  const keys = preferences.filter(key => Object.hasOwn(source, key))
  const normalized = mergeSettings(Object.fromEntries(keys.map(key => [key, source[key]])))
  const result: Partial<AppSettings> = {}
  for (const key of keys) {
    if (key === 'danmaku') {
      const d = normalized.danmaku
      result.danmaku = {
        enabled: d.enabled, fontSize: d.fontSize, speed: d.speed, opacity: d.opacity, area: d.area,
        maxLines: d.maxLines, density: d.density, showGifts: d.showGifts, danmakuOverCamera: d.danmakuOverCamera,
        hoverPause: d.hoverPause, filter: { maxLength: d.filter.maxLength, blockedPatterns: [], blockedUsers: [] },
      }
    } else {
      Object.assign(result, { [key]: normalized[key] })
    }
  }
  return result
}

/** Import changes preferences only. Keep this device's private filters and other local state. */
export function mergeAndroidBackupSettings(current: AppSettings, portable: Partial<AppSettings>): AppSettings {
  const patch = portableSettings({ ...portable })
  if (patch.danmaku) {
    patch.danmaku.filter = { ...current.danmaku.filter, maxLength: patch.danmaku.filter.maxLength }
  }
  if (patch.autoHighestQuality !== undefined) {
    patch.preferAdaptive = patch.autoHighestQuality
    patch.youtubeDefaultQuality = patch.autoHighestQuality ? 'highest' : '1080p'
  }
  return { ...current, ...patch }
}

const invalidText = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const sensitive = /(?:token|cookie|password|passwd|secret|bearer|authorization|sessionid|sessdata|stream[_-]?key|api[_-]?key|签名|密钥|密码|令牌|凭证)|(?:^|[^a-z])(?:auth|key|sig|signature|signed|session|jwt|expires|pwd)(?:$|[^a-z])|[a-f0-9]{24,}|[a-z0-9_-]{36,}/i
const publicId = /^[1-9][0-9]{0,11}$/

function publicMedia(url: URL): boolean {
  // Use named hosts only; WHATWG also normalizes nonstandard numeric IP spellings.
  // No userinfo, private names, local files, signed query/path, RTMP keys or fragments.
  if (!/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/i.test(url.hostname)
    || /(?:^|\.)(?:localhost|local|localdomain|lan|internal|home|arpa|onion|intranet|nip\.io|sslip\.io|lvh\.me)$/i.test(url.hostname)
    || url.href.includes('?') || url.href.includes('#') || sensitive.test(url.hostname + url.pathname)) return false
  return /^\/[a-z0-9_./~-]+\.(?:m3u8?|mp4|m4v|m4s|webm|ogv|mov|mkv|flv|xs|ts|m2ts|aac)$/i.test(url.pathname)
}

function publicYouTube(url: URL): string | null {
  const path = url.pathname.replace(/\/+$/, '')
  const short = /^(?:www\.)?youtu\.be$/.test(url.hostname)
  if (!short && !/^(?:(?:www|m)\.)?youtube\.com$/.test(url.hostname)) return null
  const id = short ? path.slice(1) : path === '/watch' ? url.searchParams.get('v')
    : /^\/(?:live|embed)\/([a-z0-9_-]+)$/i.exec(path)?.[1]
  if (id && /^[a-z0-9_-]{11}$/i.test(id)) return 'https://www.youtube.com/watch?v=' + id
  if (short) return null
  const channel = decodeURIComponent(path).replace(/\/(?:live|streams|featured)$/, '')
  if (sensitive.test(channel) || !/^\/(?:@[\p{L}\p{N}\p{M}._-]{1,100}|(?:channel|user|c)\/[a-z0-9_-]{1,100})$/iu.test(channel)) return null
  return new URL('https://www.youtube.com' + channel + '/live').href
}

/** Rebuild public platform identities instead of copying tracking queries or share captions. */
function publicInput(platform: PublicPlatform, input: string): string | null {
  if (input.includes('\\') || (platform === 'direct' && !/^https?:\/\//i.test(input))) return null
  if (platform === 'youtube' && input.startsWith('@')) input = 'https://www.youtube.com/' + input
  const source = savedRoomInput(platform, input)
  const url = new URL(/^https?:\/\//i.test(source) ? source : 'https://' + source)
  if (url.username || url.password || (platform !== 'direct' && url.port)) return null
  const parsed = parseSourceInput(url.href)
  if (!parsed.ok || parsed.platform !== platform) return null
  const bare = /^[a-z0-9_-]+$/i.test(input)
  switch (platform) {
    case 'direct':
      return publicMedia(url) ? url.href : null
    case 'youtube':
      return bare && input.length === 11 ? input : publicYouTube(url)
    case 'douyin':
      return bare && /^[1-9]\d{0,19}$/.test(input) ? input
        : sensitive.test(url.pathname) ? null : url.origin + url.pathname
    case 'douyu':
    case 'bilibili': {
      const id = parsed.channel
      return id && publicId.test(id) ? (bare ? input : savedRoomInput(platform, id)) : null
    }
    case 'huya':
      return parsed.channel && !sensitive.test(parsed.channel) ? (bare ? input : parsed.url) : null
    case 'twitch':
      if (!/^\/[a-z0-9_]{3,25}(?:\/(?:about|schedule|videos|clips|collections|home))?\/?$/i.test(url.pathname)
        || /^\/(?:videos|directory|settings|downloads|store|subscriptions|popout|moderator)(?:\/|$)/i.test(url.pathname)
        || sensitive.test(url.pathname)) return null
      return bare ? input : parsed.url
  }
}

/** Safe for use again at the native host boundary, independently of the preview. */
export function portableAndroidRoom(value: unknown): AndroidPortableRoom | null {
  try {
    if (!record(value) || Object.hasOwn(value, 'headers')) return null
    for (const key of ['role', 'platform', 'input', 'label', 'notify']) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor && !('value' in descriptor)) return null
    }
    const { role, platform, input, label, notify } = value
    if ((role !== 'official' && role !== 'commentary') ||
      (platform !== 'douyu' && platform !== 'bilibili' && platform !== 'huya' && platform !== 'douyin'
      && platform !== 'twitch' && platform !== 'youtube' && platform !== 'direct') ||
      typeof input !== 'string' || input.length > (platform === 'direct' ? 4096 : 500) || invalidText.test(input)
      || typeof label !== 'string' || !label.trim() || label.length > 100 || invalidText.test(label)
      || (notify !== undefined && typeof notify !== 'boolean')) return null
    const normalized = publicInput(platform, input.trim())
    if (!normalized || normalized.length > (platform === 'direct' ? 4096 : 500)) return null
    const name = sensitive.test(label) || /[=?%<>\\]|\/\/|\S+@\S+/.test(label) ? PLATFORM_LABEL[platform] : label.trim()
    return { role, platform, input: normalized, label: name, ...(notify === true && platform !== 'direct' ? { notify } : {}) }
  } catch {
    return null
  }
}

function checkSize(text: string): void {
  if (text.length > BACKUP_MAX_BYTES || new TextEncoder().encode(text).byteLength > BACKUP_MAX_BYTES) {
    throw new Error('备份文件太大，请选择不超过 512 KB 的文件')
  }
}

function project(settings: Record<string, unknown>, raw: readonly unknown[], createdAt: string, skipped: number): AndroidBackup {
  if (raw.length + skipped > MAX_ROOMS) throw new Error('单份备份最多支持 100 个收藏')
  const rooms: AndroidPortableRoom[] = []
  for (const candidate of raw) {
    const room = portableAndroidRoom(candidate)
    if (room) rooms.push(room)
  }
  const backup: AndroidBackup = {
    format: FORMAT, version: 1, createdAt, settings: portableSettings(settings),
    rooms, skippedRooms: skipped + raw.length - rooms.length,
  }
  checkSize(JSON.stringify(backup))
  return backup
}

export function createAndroidBackup(settings: AppSettings, rooms: readonly unknown[]): AndroidBackup {
  return project({ ...settings }, rooms, new Date().toISOString(), 0)
}

export function parseAndroidBackup(text: string): AndroidBackup {
  const invalid = () => new Error('备份格式无效，请选择由 Fy1Sync 导出的 JSON 文件')
  if (typeof text !== 'string') throw invalid()
  checkSize(text)
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''), (key, value: unknown) => {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') throw invalid()
      return value
    })
  } catch { throw invalid() }
  if (!record(data) || data.format !== FORMAT) throw invalid()
  if (data.version !== 1) throw new Error('暂不支持此备份版本，请检查两台设备的应用版本')
  if (!record(data.settings) || !Array.isArray(data.rooms)
    || typeof data.createdAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(data.createdAt)
    || !Number.isFinite(Date.parse(data.createdAt))
    || typeof data.skippedRooms !== 'number' || !Number.isSafeInteger(data.skippedRooms) || data.skippedRooms < 0) throw invalid()
  try {
    return project(data.settings, data.rooms, data.createdAt, data.skippedRooms)
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) throw invalid()
    throw error
  }
}
