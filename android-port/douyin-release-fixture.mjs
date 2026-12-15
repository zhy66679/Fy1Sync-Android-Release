/**
 * Test-only upstream for the Android renderer + local host, never packaged.
 * Replace DNS and transport, not the resolver, IPC or media pipeline.
 */
import './playback-network-fixture.mjs'
import { readFile, appendFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'

const events = path.join(process.env.FY1_LOCAL_DATA, 'fixture-events.txt')
const record = event => appendFile(events, event + '\n')
const media = globalThis.fetch
const hosts = new Set(['v.douyin.com', 'webcast.amemv.com', 'live.douyin.com', 'media.douyincdn.com'])
dns.lookup = async (name, options) => {
  if (options?.all && hosts.has(name)) return [{ address: '93.184.216.34', family: 4 }]
  throw Error('External DNS not allowed in Douyin smoke')
}
syncBuiltinESMExports()
const room = JSON.parse(await readFile(new URL('../server/platforms/fixtures/douyin-room.json', import.meta.url), 'utf8'))
if (process.env.FY1_TEST_DOUYIN_NICK === '1') room.owner = { nickname: '验收小站' }
const pull = room.stream_url.live_core_sdk_data.pull_data
const streams = JSON.parse(pull.stream_data)
for (const q of pull.options.qualities) {
  const hi = q.sdk_key === 'origin'
  q.resolution = hi ? '512x288' : '256x144'
  streams.data[q.sdk_key].main = {
    hls: 'https://media.douyincdn.com/' + (hi ? 'hi' : 'lo') + '/index.m3u8?sign=FIXTUREONLY',
    sdk_params: JSON.stringify({ VCodec:'h264', fps:30 }),
  }
}
pull.stream_data = JSON.stringify(streams)
const page = (prefix, value) => {
  const packet = JSON.stringify([1, '0:' + JSON.stringify(['$', 'div', null, value]) + '\n'])
  return new Response('<html><script>self.__' + prefix + '_f.push(' + packet + ')</script></html>',
    { headers: { 'content-type': 'text/html; charset=utf-8' } })
}
let transient = true
globalThis.fetch = async (target, options) => {
  const url = new URL(target instanceof Request ? target.url : String(target))
  const headers = new Headers(options?.headers)
  if (headers.has('Authorization') || headers.has('Cookie')) throw Error('Fixture must be anonymous')
  if (url.protocol !== 'https:' || !hosts.has(url.hostname)) return new Response(null, { status: 503 })
  options?.signal?.throwIfAborted()
  if (url.hostname === 'v.douyin.com' && url.pathname === '/FyQATest/') {
    await record('share')
    return Response.redirect('https://webcast.amemv.com/webcast/reflow/' + room.id_str, 302)
  }
  if (url.hostname === 'webcast.amemv.com' && url.pathname === '/webcast/reflow/' + room.id_str) {
    await record('reflow')
    return page('rsc', { room: { idStr:room.id_str, status:4, owner:{ webRid:'100' },
      streamUrl:{ flvPullUrl:{ FULL_HD1:'https://media.douyincdn.com/expired.flv' } } } })
  }
  if (url.hostname === 'live.douyin.com' && /^\/(100|101|102|103)$/.test(url.pathname)) {
    const id = url.pathname.slice(1)
    const nowOffline = id === '101'
    if (id === '103' && transient) {
      transient = false
      await record('room 103 failed')
      return new Response(null,{ status:503 })
    }
    await record('room ' + id + (nowOffline ? ' offline' : ''))
    if (id === '102') await sleep(11000, undefined, { signal: options?.signal })
    if (id === '103') await sleep(450, undefined, { signal: options?.signal })
    const roomInfo = { web_rid:id, roomId:room.id_str, room:nowOffline ? { ...room, status:4 } : room }
    return page('pace', { state:{ roomStore:{ roomInfo } } })
  }
  if (url.hostname === 'media.douyincdn.com') {
    await record('cdn ' + url.pathname)
    return media('https://playback.example.org' + url.pathname, options)
  }
  return new Response(null, { status: 404 })
}
