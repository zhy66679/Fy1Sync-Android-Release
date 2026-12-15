/** Test-only subprocess preload: emulate one platform response, never shipped in the APK. */
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'

const { lookup } = dns
dns.lookup = (hostname, ...args) => hostname === 'www.douyu.com' && args[0]?.all
  ? Promise.resolve([{ address: '93.184.216.34', family: 4 }])
  : lookup(hostname, ...args)
syncBuiltinESMExports()

globalThis.fetch = async (target, options) => {
  const url = new URL(target instanceof Request ? target.url : String(target))
  options?.signal?.throwIfAborted()
  const match = url.hostname === 'www.douyu.com' && /^\/japi\/search\/api\/(searchUser|searchShow)$/.exec(url.pathname)
  if (!match) return new Response(null, { status: 503 })
  const keyword = url.searchParams.get('kw')
  if (keyword === '不可用测试') return new Response(null, { status: 503 })
  const room = { rid: 63136, roomName: 'CS2 直播夹具', nickName: '离线验收主播', isLive: 1, roomType: 0 }
  return Response.json({ error: 0, data: match[1] === 'searchUser'
    ? { relateUser: keyword === '验收主播' ? [{ anchorInfo: room }] : [] }
    : { relateShow: keyword === '验收主播' ? [room] : [] } })
}
