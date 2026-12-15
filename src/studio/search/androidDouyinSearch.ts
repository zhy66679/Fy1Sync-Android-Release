import type { DouyinDiscovery, DouyinOnlineRoom } from '../../../server/search/androidDouyinTypes'
import type { LiveSearchItem } from '../../../electron/featureContracts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getAndroidWatchHistory, type AndroidWatchEntry } from '../../app/androidWatchHistory'
import { douyinEntryUrl } from '../../core/douyinEntry'
import { parseDouyinInput } from '../../core/douyinInput'
import { sanitizeStreamerName } from '../../core/streamerName'
import type { SavedRoom } from '../savedRooms'

export interface DouyinMatch {
  id: string
  url: string
  title: string
  detail: string
}

// A bare number in "All" must retain the other providers' search semantics.
// A share caption or URL, however, must never become a public search query.
export function explicitDouyinInput(text: string): boolean {
  return /(?:douyin\.com|webcast\.amemv\.com)|^\s*(?:douyin|抖音)\s*[:：]?\s*\d+\s*$/i.test(text)
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
}

export function localDouyinMatches(
  query: string,
  rooms: readonly SavedRoom[],
  history: readonly AndroidWatchEntry[],
  explicit: boolean,
): DouyinMatch[] {
  const term = normalize(query)
  if (!term) return []
  const direct = explicit ? douyinEntryUrl(query) : null
  const matches = new Map<string, DouyinMatch>()
  function add(url: string | null, source: string, fields: (string | undefined)[]): void {
    if (!url) return
    const identity = parseDouyinInput(url)
    if (!identity) return
    const id = identity.kind === 'share' ? new URL(url).pathname : identity.kind + ':' + identity.room
    const room = identity.kind === 'room' ? identity.room : ''
    const names = fields.map(sanitizeStreamerName).filter((s): s is string => Boolean(s))
    if (source && direct !== url && ![...names, room].some(name => normalize(name).includes(term))) return
    if (matches.has(id)) return
    matches.set(id, {
      id: 'douyin:' + id,
      url,
      title: names[0] ?? (room ? '抖音直播间' : '抖音分享链接'),
      detail: [source || '待载入', room && '房号 ' + room].filter(Boolean).join(' · '),
    })
  }
  for (const room of rooms) {
    if (room.platform !== 'douyin') continue
    add(douyinEntryUrl(room.metadata?.url ?? '') ?? douyinEntryUrl(room.input),
      '收藏', [room.metadata?.nickname, room.label, room.metadata?.title])
  }
  for (const item of history) {
    if (item.platform === 'douyin') {
      add(douyinEntryUrl(item.input), '历史', [item.streamerName, item.label, item.displayRoom])
    }
  }
  if (direct) {
    add(direct, '', [])
    return Array.from(matches.values()).sort((a, b) => Number(b.url === direct) - Number(a.url === direct))
  }
  return Array.from(matches.values())
}

export function useDouyinMatches(enabled: boolean, query: string, rooms: readonly SavedRoom[] | null, explicit: boolean) {
  const [history, setHistory] = useState<AndroidWatchEntry[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let disposed = false
    setFailed(false)
    getAndroidWatchHistory().then(
      list => { if (!disposed) setHistory(list) },
      () => { if (!disposed) { setHistory([]); setFailed(true) } },
    )
    return () => { disposed = true }
  }, [enabled])
  const matches = useMemo(() => enabled
    ? localDouyinMatches(query, rooms ?? [], history ?? [], explicit) : [],
  [enabled, query, rooms, history, explicit])
  return { matches, failed, loading: !history || !rooms }
}

export function douyinKeyword(raw: string): string {
  const term = raw.trim()
  return !term || term.length > 100 || explicitDouyinInput(term) || /:\/\/|^\d+$/i.test(term) ? '' : term
}

type DouyinCard = Omit<LiveSearchItem, 'platform' | 'status'> & { platform: 'douyin'; status: 'live' }

// The directory returns live rooms only. Keep an unavailable preview null,
// letting SearchThumb fall back to an avatar/initial just like other sources.
function localPreview(path?: string | null): string | null {
  return path && /^\/search-image\/[0-9a-f]{32}$/i.test(path) ? path : null
}

export function toDouyinCard(item: DouyinOnlineRoom, relevanceRank: number): DouyinCard {
  return {
    ...item, status: 'live', relevanceRank, viewerCount: null,
    coverUrl: localPreview(item.coverUrl), avatarUrl: localPreview(item.avatarUrl),
  }
}

interface DiscoveryState extends DouyinDiscovery {
  query: string
  pending: boolean
  failed: boolean
}

type SearchBridge = {
  invoke(method: 'searchAndroidDouyin', args: { query: string; refresh: boolean }):
    Promise<{ ok: boolean; value?: DouyinDiscovery }>
}

export function useDouyinDiscovery() {
  const [result, setResult] = useState<DiscoveryState | null>(null)
  const gen = useRef(0)
  useEffect(() => () => { gen.current++ }, [])
  const clear = () => {
    gen.current++
    setResult(null)
  }
  const search = async (text: string, refresh = false) => {
    const query = douyinKeyword(text)
    if (!query) { clear(); return }
    const id = ++gen.current
    const empty = { query, items: [], scope: '', failed: false, pending: false }
    setResult({ ...empty, pending: true })
    try {
      const host = (window as Window & { streamSyncer?: SearchBridge }).streamSyncer
      const reply = await host?.invoke('searchAndroidDouyin', { query, refresh })
      if (gen.current !== id) return
      if (!reply?.ok || !Array.isArray(reply.value?.items)) throw Error('unavailable')
      setResult({ ...empty, scope: reply.value.scope, items: reply.value.items })
    } catch {
      if (gen.current === id) setResult({ ...empty, failed: true })
    }
  }
  return { result, clear, search }
}
