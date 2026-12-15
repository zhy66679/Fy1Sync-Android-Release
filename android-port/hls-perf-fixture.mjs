// Child-only fixture. Reuse the live playlist clock, rate limiting and real gateway.
import './playback-network-fixture.mjs'
import { appendFileSync } from 'node:fs'
import path from 'node:path'

const fixtureFetch = globalThis.fetch
const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=4800000,AVERAGE-BANDWIDTH=3900000,RESOLUTION=1920x1080,FRAME-RATE=60.000
hi/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=950000,AVERAGE-BANDWIDTH=740000,RESOLUTION=640x360,FRAME-RATE=30.000
lo/index.m3u8
`
globalThis.fetch = async (input, opts) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.origin === 'https://playback.example.org') {
    if (url.pathname === '/master.m3u8') {
      return new Response(master, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } })
    }
    if (/^\/(hi|lo)\/seg-\d{3}\.ts$/.test(url.pathname) && opts?.method !== 'HEAD') {
      appendFileSync(path.join(process.env.FY1_LOCAL_DATA, 'requested.txt'), url.pathname + '\n')
    }
  }
  return fixtureFetch(input, opts)
}
