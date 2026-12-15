import type { SavedRoom, SaveRoomInput } from '../electron/featureContracts'
import { SavedRoomImages } from '../electron/savedRoomImages'
import { MAX_SAVED_ROOMS, SavedRoomsError, SavedRoomsStore } from '../electron/savedRooms'
import { SavedRoomsMonitor, type RoomMetadataCollector } from '../electron/savedRoomsMonitor'
import { FeatureApi, FeatureApiError } from '../server/featureApi'
import type { ProxyConfig } from '../server/config'
import { sensitiveHeader } from '../server/mediaCredentials'
import type { NetworkContext } from '../server/networkPolicy'
import type { ResolveDouyuRoom } from '../server/platforms/douyuRoom'
import { createRoomMetadataCollector } from '../server/platforms/roomMetadata'
import type { PlatformKind } from '../server/platforms/types'
import { isRtmpScheme } from '../src/core/rtmpUrl'
import { portableAndroidRoom, type AndroidPortableRoom } from '../src/app/androidBackup'

const backupFields = new Set(['role', 'platform', 'input', 'label', 'notify'])

interface AndroidFavoritesOptions {
  dataDir: string
  proxy: ProxyConfig
  resolveRoom: ResolveDouyuRoom
  mediaNetwork: (platform: PlatformKind) => NetworkContext
  /** Local tests can supply deterministic, network-free provider responses. */
  collect?: RoomMetadataCollector
}

function invalid(): never { throw new FeatureApiError('invalid-arguments') }
function singleField(value: unknown, name: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Reflect.ownKeys(value).length !== 1) invalid()
  const field = Object.getOwnPropertyDescriptor(value, name)
  if (!field || !('value' in field)) invalid()
  return field.value
}
function booleanField(value: unknown, name: string): boolean {
  const flag = singleField(value, name)
  return typeof flag === 'boolean' ? flag : invalid()
}

function checkPersistentInput(args: SaveRoomInput): void {
  // Unlike the temporary player, Android favorites survive process restarts.
  // Do not retain login headers, URL credentials or RTMP stream keys.
  if (!args || typeof args.input !== 'string' || isRtmpScheme(args.input) ||
      (args.headers && Object.keys(args.headers).some(name => sensitiveHeader(name.trim())))) invalid()
  const raw = args.input.trim()
  if (raw.includes('@')) {
    const address = URL.parse(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw)
    if (address?.username || address?.password) invalid()
  }
}

/** Minimal Android-only subset of the desktop feature backend, never account/writing APIs. */
export function createAndroidFavorites(options: AndroidFavoritesOptions) {
  const api = new FeatureApi()
  const store = new SavedRoomsStore(options.dataDir)
  const images = new SavedRoomImages(options.dataDir)
  const collect = options.collect ?? createRoomMetadataCollector({
    userDataDir: options.dataDir, proxy: options.proxy, resolveRoom: options.resolveRoom,
    metadataNetwork: options.mediaNetwork,
  })
  let panelOpen = false
  let monitor: SavedRoomsMonitor | undefined
  let lastPruned = 0
  let disposed = false
  const publish = (rooms: SavedRoom[]) => {
    api.publish({ topic: 'saved-rooms', data: { rooms } })
    if (Date.now() - lastPruned < 60_000) return
    lastPruned = Date.now()
    try {
      const kept = rooms.flatMap(room => [room.metadata?.avatarUrl, room.metadata?.coverUrl])
      images.prune(new Set(kept.filter((url): url is string => !!url)))
    } catch { /* A busy cache file must never fail a confirmed save. */ }
  }
  const changed = () => monitor ? monitor.changed() : publish(store.list())

  function setForeground(visible: unknown) {
    if (disposed) return { ok: false, code: 'service-closed', message: '收藏服务已关闭' }
    if (typeof visible !== 'boolean') return { ok: false, code: 'invalid-arguments', message: '应用显示状态无效' }
    if (visible && !monitor) {
      // Hidden/background windows must not keep a polling timer or a long queue
      // of metadata calls. The store, including the last good snapshot, survives.
      monitor = new SavedRoomsMonitor({ store, collect, changed: publish,
        live: event => api.publish({ topic: 'saved-room-live', data: event }) })
      monitor.setPanelOpen(panelOpen)
      monitor.start()
    } else if (!visible) {
      monitor?.dispose()
      monitor = undefined
    }
    return { ok: true, value: visible }
  }

  function importAndroidBackupRooms(args: unknown) {
    if (disposed) return { ok: false, code: 'service-closed', message: '收藏服务已关闭' }
    if (!Array.isArray(args) || args.length > MAX_SAVED_ROOMS) {
      return { ok: false, code: 'invalid-arguments', message: '备份中的收藏列表无效' }
    }
    try {
      // The renderer preview is not a trust boundary. Never forward arbitrary
      // headers, metadata, local IDs or credentials to the private store.
      const rows: AndroidPortableRoom[] = []
      for (const row of args) {
        if (!row || typeof row !== 'object' || Object.keys(row).some(key => !backupFields.has(key))) continue
        const source = portableAndroidRoom(row)
        if (!source) continue
        checkPersistentInput(source)
        rows.push(source)
      }
      const result = store.appendMissing(rows)
      result.skipped += args.length - rows.length
      // No resolution or metadata requests during import. The next foreground
      // or favorites panel transition resumes the ordinary polling policy.
      if (result.added) publish(store.list())
      return { ok: true, value: result }
    } catch (error) {
      if ((error instanceof SavedRoomsError && error.code === 'invalid-arguments') || error instanceof FeatureApiError) {
        return { ok: false, code: 'invalid-arguments', message: '备份中的收藏信息无效' }
      }
      return { ok: false, code: 'storage-failed', message: '无法合并收藏，请检查本机收藏和可用空间' }
    }
  }

  api.register({
    listSavedRooms: args => { if (args !== undefined) invalid(); return store.list() },
    saveRoom: args => {
      checkPersistentInput(args)
      // Commit before scheduling work; offline and unbroadcast rooms remain reusable.
      const room = store.save(args)
      changed()
      return room
    },
    removeSavedRoom: args => { const result = store.remove(args); changed(); return result },
    reorderSavedRooms: args => { const rooms = store.reorder(args); publish(rooms); return rooms },
    setSavedRoomNotify: args => {
      if (store.peek().some(room => room.id === args?.id && room.platform === 'direct')) invalid()
      const room = store.setNotify(args)
      changed()
      return room
    },
    setSavedRoomSystemNotice: args => {
      booleanField(args, 'enabled')
      // The desktop renderer syncs this at startup. Android has in-app notices only.
      return { enabled: false }
    },
    setSavedRoomsPanelOpen: args => {
      panelOpen = booleanField(args, 'open')
      monitor?.setPanelOpen(panelOpen)
      return { open: panelOpen }
    },
    refreshSavedRooms: async args => {
      let id: string | undefined
      if (args !== undefined && !(args && typeof args === 'object' && !Array.isArray(args) && !Reflect.ownKeys(args).length)) {
        const field = singleField(args, 'id')
        if (typeof field !== 'string' || !field.trim() || field.length > 160) invalid()
        id = field
      }
      if (!monitor) throw new FeatureApiError('not-available')
      const refreshing = monitor.refresh(id ? { id } : undefined)
      if (id || store.peek().length < 2) return refreshing
      // The upstream monitor limits requests to two in flight. Never hold the
      // 40s Android bridge for all 100 rooms; later results arrive as events.
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([refreshing, new Promise<SavedRoom[]>(resolve => {
          timer = setTimeout(() => resolve(store.list()), 1500)
        })])
      } finally { if (timer) clearTimeout(timer) }
    },
  })
  return { api, images, setForeground, importAndroidBackupRooms, dispose: () => {
    disposed = true
    monitor?.dispose()
    monitor = undefined
    api.dispose()
  } }
}
