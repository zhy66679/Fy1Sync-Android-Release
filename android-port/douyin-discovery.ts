import { parseFragment, type DefaultTreeAdapterTypes as Html } from 'parse5'
import { sanitizeStreamerName } from '../src/core/streamerName'
import type { DouyinDiscovery, DouyinOnlineRoom } from '../server/search/androidDouyinTypes'
import type { SearchImageStore } from '../server/search/imageStore'
import { asRecord } from '../server/platforms/douyinPage'
import type { NetworkContext } from '../server/networkPolicy'
import { readDouyinDirectoryHtml } from '../server/platformResponse'
import { parseLiveSearchRequest } from '../server/search/request'
import { safeFetch, type Resolver } from '../server/safeFetch'

// The public navigation on live.douyin.com/categorynew/4_103 exposes these
// stable categories. Only category paths are known in advance, never rooms.
// A search never transmits arbitrary text, user links, or private history.
const categories = [
  ['三角洲行动', '4_103_1_1011032', '三角洲'],
  ['王者荣耀', '4_103_1_1010045', '王者'],
  ['和平精英', '4_103_1_1010032'],
  ['无畏契约', '4_103_1_1010017', '瓦罗兰特', 'valorant'],
  ['英雄联盟', '4_103_1_1010014', 'lol'],
  ['QQ飞车端游', '4_103_1_1010146', 'qq飞车'],
  ['火影忍者手游', '4_103_1_1010042', '火影'],
  ['金铲铲之战', '4_103_1_1010055', '金铲铲', '铲铲'],
  ['聊天', '4_101'], ['音乐', '4_102'], ['游戏', '4_103'],
  ['二次元', '4_104'], ['舞蹈', '4_105'], ['文化', '4_106'],
  ['生活', '4_107'], ['运动', '4_108'],
] as const
const key = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
const origin = 'https://live.douyin.com'

function matches(item: DouyinOnlineRoom, term: string) {
  return key(item.nickname).includes(term) || key(item.title).includes(term)
}

type DirectoryPage = { at: number; items: DouyinOnlineRoom[] }

function categoryFor(term: string, pages: Map<string, DirectoryPage>) {
  for (const [name, path, ...aliases] of categories) {
    for (const label of [name, ...aliases]) {
      const word = key(label)
      if (term === word || (term.length >= 2 && word.includes(term)))
        return { name, path, filter: '' }
      if (term.includes(word)) return { name, path, filter: term.replace(word, '') }
    }
  }
  // If a name or title was seen in a public category, refresh that category
  // instead of depending on an unrelated request to the generic gaming list.
  // Its old cards are never served once expired.
  for (const [path, page] of [...pages].sort((a, b) => b[1].at - a[1].at)) {
    if (!page.items.some(item => matches(item, term))) continue
    const category = categories.find(([, id]) => id === path)
    if (category) return { name: category[0], path, filter: term }
  }
  return { name: '游戏', path: '4_103', filter: term }
}

function attr(el: Html.Element, name: string): string {
  return el.attrs.find(a => a.name === name)?.value ?? ''
}

function elements(node: Html.ParentNode, text?: string[]): Html.Element[] {
  const list: Html.Element[] = []
  const pending = [...node.childNodes].reverse()
  while (pending.length) {
    const current = pending.pop()!
    if (text && 'value' in current) text.push(current.value)
    if (!('tagName' in current) || ['script', 'style', 'template', 'svg'].includes(current.tagName)) continue
    list.push(current)
    for (let i = current.childNodes.length - 1; i >= 0; --i) pending.push(current.childNodes[i]!)
  }
  return list
}

function label(el?: Html.Element) {
  if (!el) return ''
  const parts: string[] = []
  elements(el, parts)
  return sanitizeStreamerName((parts.join('').trim() || attr(el, 'title')).replace(/[\u202a-\u202e\u2066-\u2069]/g, '')) ?? ''
}

type RegisterImage = (raw: unknown) => string | null

// The public list uses lazy image placeholders. Its matching JSON row contains
// the cover and avatar for each visible web_rid. Ignore every other field,
// including streams, private IDs and recommendations. Never run page code.
function attachPreviews(html: string, rooms: Map<string, DouyinOnlineRoom>, register: RegisterImage) {
  const opening = /<script\b[^>]{0,512}>\s*self\.__pace_f\.push\(/ig
  while (opening.exec(html)) {
    const start = opening.lastIndex
    const end = html.indexOf('</script>', start)
    if (end < 0) break
    opening.lastIndex = end + 9
    if (end - start > 1024 * 1024) continue
    const payload = html.slice(start, end).trim()
    if (!payload.includes('roomsData') || !/\);?$/.test(payload)) continue
    try {
      const frame: unknown = JSON.parse(payload.replace(/\);?$/, ''))
      if (!Array.isArray(frame) || frame.length !== 2 || frame[0] !== 1
        || typeof frame[1] !== 'string' || !/^[a-f0-9]{1,8}:\[/i.test(frame[1])) continue
      const row: unknown = JSON.parse(frame[1].slice(frame[1].indexOf(':') + 1))
      if (!Array.isArray(row) || row[0] !== '$') continue
      const data = asRecord(asRecord(row[3]).roomsData).data
      if (!Array.isArray(data) || data.length > 100) continue
      for (const entry of data) {
        const card = asRecord(entry)
        if (typeof card.web_rid !== 'string') continue
        const room = rooms.get(card.web_rid)
        if (!room || room.coverUrl !== undefined) continue
        room.coverUrl = register(card.cover)
        room.avatarUrl = register(card.avatar)
      }
    } catch { /* A missing preview must never hide a valid public room. */ }
  }
}

export function parseDouyinDirectory(html: string, register?: RegisterImage): DouyinOnlineRoom[] {
  // Only visible directory cards can create results or supply their labels.
  const opening = /<ul\b[^>]{0,1024}\bdata-e2e=["']scroll-list["'][^>]{0,512}>/i.exec(html)
  if (!opening) return []
  const end = html.indexOf('</ul>', opening.index + opening[0].length)
  if (end < 0 || end - opening.index > 384 * 1024) return []
  const entries = parseFragment(html.slice(opening.index, end + 5)).childNodes
  const list = entries.find((n): n is Html.Element => 'tagName' in n && n.tagName === 'ul' && attr(n, 'data-e2e') === 'scroll-list')
  if (!list) return []
  const rooms = new Map<string, DouyinOnlineRoom>()
  for (const li of list.childNodes) {
    if (!('tagName' in li) || li.tagName !== 'li') continue
    const fields = elements(li)
    const firstLink = fields.find(n => n.tagName === 'a')
    if (!firstLink) continue
    const roomId = /^(?:https:\/\/live\.douyin\.com)?\/([1-9]\d{0,19})\/?$/.exec(attr(firstLink, 'href'))?.[1]
    if (!roomId || rooms.has(roomId)) continue
    const field = (name: string) => label(fields.find(el => attr(el, 'data-e2e') === 'livecard-' + name))
    const nickname = field('metatext')
    const title = field('title')
    if (!nickname && !title) continue
    const viewerText = field('usercount')
    rooms.set(roomId, {
      id: 'douyin:online:' + roomId, platform: 'douyin', roomId,
      nickname: nickname || '抖音直播间', title, url: origin + '/' + roomId,
      viewerText: /^[\d,.]+[万亿]?$/u.test(viewerText) ? viewerText : '',
    })
    if (rooms.size >= 24) break
  }
  if (rooms.size && register) attachPreviews(html, rooms, register)
  return [...rooms.values()]
}

export function createDouyinDiscovery(network: () => NetworkContext, io: {
  fetchImpl?: typeof fetch
  resolve?: Resolver
  images?: () => Pick<SearchImageStore, 'registerDouyin'>
} = {}) {
  const pages = new Map<string, DirectoryPage>()
  let pending: { controller: AbortController; path: string; work: Promise<DouyinOnlineRoom[]> } | undefined

  async function download(path: string, caller: AbortSignal) {
    const signal = AbortSignal.any([caller, AbortSignal.timeout(15_000)])
    const { response } = await safeFetch(origin + '/categorynew/' + path, {
      hosts: ['live.douyin.com'], maxRedirects: 0, enabled: true, allowNonStandardPorts: false, requestTimeoutMs: 15_000,
    }, { fetchImpl: io.fetchImpl, resolve: io.resolve, signal, network: network(), headers: { Accept: 'text/html' } })
    if (response.status !== 200 || !/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) {
      void response.body?.cancel().catch(() => {})
      throw Error('unavailable')
    }
    const html = await readDouyinDirectoryHtml(response, signal)
    signal.throwIfAborted()
    const images = io.images?.()
    const items = parseDouyinDirectory(html, images && (raw => images.registerDouyin(raw, network)))
    signal.throwIfAborted()
    if (!items.length) throw Error('unavailable')
    pages.set(path, { at: Date.now(), items })
    return items
  }

  return {
    dispose() {
      pending?.controller.abort()
      pending = undefined
      pages.clear()
    },
    async search(args: unknown) {
      let request
      try { request = parseLiveSearchRequest(args) } catch { /* Refuse invalid IPC below. */ }
      if (!request || request.platforms || /:\/\/|douyin\.com|amemv\.com|^\d+$/i.test(request.query))
        return { ok: false, code: 'invalid-arguments', message: '请输入主播名、标题或分区名' }
      const term = key(request.query).replace(/^@(?=.)/, '')
      const { name, path, filter } = categoryFor(term, pages)
      try {
        const fresh = (at: number) => Date.now() - at >= 0 && Date.now() - at < 30_000
        let page = pages.get(path)
        if (request.refresh || !page || !fresh(page.at)) {
          if (!pending || pending.path !== path) {
            pending?.controller.abort()
            const controller = new AbortController()
            const work = download(path, controller.signal).finally(() => {
              if (pending?.controller === controller) pending = undefined
            })
            pending = { controller, path, work }
          }
          page = { at: Date.now(), items: await pending.work }
        }
        const found = new Map<string, DouyinOnlineRoom>()
        const add = (list: DouyinOnlineRoom[], match: string) => {
          for (const item of list) {
            if (!found.has(item.roomId) && (!match || matches(item, match))) found.set(item.roomId, item)
          }
        }
        add(page.items, filter)
        const currentCount = found.size
        // Public cards already fetched in the same foreground session can also
        // match an anchor by name, but never mix history or favorites into hits.
        if (filter && !request.refresh)
          for (const [p, cached] of pages) if (p !== path && fresh(cached.at)) add(cached.items, term)
        const value: DouyinDiscovery = { scope: found.size === currentCount ? name : '多个分区', items: [...found.values()].slice(0, 24) }
        return { ok: true, value }
      } catch {
        return { ok: false, code: 'unavailable', message: '暂时无法读取直播列表，请稍后重试。' }
      }
    },
  }
}
