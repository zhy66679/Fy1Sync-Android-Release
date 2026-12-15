/** Test-only platform exchange. Reuse the network fixture for real TS bytes; no external requests. */
import './playback-network-fixture.mjs'
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
const recorded = path.join(process.env.FY1_LOCAL_DATA, 'requested-fixture-segments.txt')
const { lookup } = dns
const media = ['primary.bilivideo.com', 'secondary.bilivideo.com']
const platform = 'api.live.bilibili.com'
dns.lookup = (name, ...args) => [platform, ...media].includes(name) && args[0]?.all
  ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : lookup(name, ...args)
syncBuiltinESMExports()
const fetchFixture = globalThis.fetch
let revision = 0
globalThis.fetch = async (target, options) => {
  const u = new URL(target instanceof Request ? target.url : String(target))
  if (u.hostname === platform && u.pathname.endsWith('/getRoomPlayInfo')) {
    revision++
    return Response.json({ code: 0, data: { live_status: 1, playurl_info: { playurl: {
      g_qn_desc: [{ qn: 250, desc: '超清' }, { qn: 400, desc: '蓝光' }],
      stream: [{ protocol_name: 'http_hls', format: [{ format_name: 'ts', codec: [{
        codec_name: 'avc', current_qn: 250, accept_qn: [250, 400], base_url: '/hi/index.m3u8',
        url_info: media.map(name => ({ host: 'https://' + name, extra: '?token=TESTONLY' + revision })),
      }] }] }],
    } } } })
  }
  if (media.includes(u.hostname)) {
    if (u.pathname.endsWith('.ts')) appendFileSync(recorded, u.hostname + '\n')
    u.hostname = 'playback.example.org'
    return fetchFixture(u, options)
  }
  return new Response(null, { status: 503 })
}
