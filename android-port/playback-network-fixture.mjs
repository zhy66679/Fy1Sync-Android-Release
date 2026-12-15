/** Test-only injection for the Android host: fixture bytes still traverse the real media gateway. */
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
const root = process.env.FY1_TEST_NETWORK_FIXTURES
if (!root || !path.isAbsolute(root)) throw Error('Set fixture folder')
const hostname = 'playback.example.org'
const { lookup } = dns
dns.lookup = (name, ...args) => name === hostname && args[0]?.all
  ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : lookup(name, ...args)
syncBuiltinESMExports()
// Optional A/B mode: start the live clock on the first media playlist so both
// hosts see the exact same initial segments. One shared link for ALL requests,
// not one independent bandwidth allowance per speculative/concurrent transfer.
const chunkMs = Number(process.env.FY1_TEST_SHARED_CHUNK_MS || 0)
let start = chunkMs ? undefined : performance.now()
let nextChunk = 0
const originalMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1300000,AVERAGE-BANDWIDTH=1000000,RESOLUTION=512x288,CODECS="avc1.42c01e"\nhi/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=500000,AVERAGE-BANDWIDTH=320000,RESOLUTION=256x144,CODECS="avc1.42c01e"\nlo/index.m3u8\n'
const MASTER = process.env.FY1_MISLABEL_QUALITY === '1'
  ? originalMaster.replace('512x288','1920x1080').replace('256x144','1280x720')
  : originalMaster
globalThis.fetch = async (target, options) => {
  const u = new URL(target instanceof Request ? target.url : String(target))
  if (u.protocol !== 'https:' || u.hostname !== hostname) return new Response(null, { status: 503 })
  options?.signal?.throwIfAborted()
  if (u.pathname === '/master.m3u8') return new Response(MASTER, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } })
  const m = /^\/(hi|lo)\/(index\.m3u8|seg-[0-9]{3}\.ts)$/.exec(u.pathname)
  if (!m) return new Response(null, { status: 404 })
  let data = await readFile(path.join(root, m[1], m[2])).catch(() => null)
  if (!data) return new Response(null, { status: 404 })
  const playlist = m[2].endsWith('.m3u8')
  if (playlist && process.env.FY1_CHECK_STATS === '1') {
    // Initially offer 8 segments. The fixture adds one every two seconds,
    // so a live producer remains active when the fullscreen check runs.
    start ??= performance.now()
    const available = 8 + Math.floor((performance.now() - start) / 2000)
    let next = 0
    const lines = data.toString('utf8').split(/\r?\n/).filter(line => {
      if (/^#EXT-X-(?:ENDLIST|PLAYLIST-TYPE)/.test(line)) return false
      if (line.startsWith('#EXTINF:')) return next < available
      if (/^seg-[0-9]{3}\.ts$/.test(line)) return next++ < available
      return true
    })
    data = Buffer.from(lines.join('\n'))
  }
  const headers = { 'content-type': playlist ? 'application/vnd.apple.mpegurl' : 'video/mp2t', 'content-length': String(data.length) }
  if (options?.method === 'HEAD') return new Response(null, { headers })
  if (playlist) return new Response(data, { headers })
  if (chunkMs && /^seg-00[5-7]\.ts$/.test(m[2])) console.error('fixture-read', m[2])
  let offset = 0
  let cancelled = false
  return new Response(new ReadableStream({
    async pull(controller) {
      if (chunkMs) nextChunk = Math.max(performance.now(), nextChunk) + chunkMs
      await new Promise(resolve => setTimeout(resolve, chunkMs ? nextChunk - performance.now() : 22))
      if (cancelled) return
      if (options?.signal?.aborted) { controller.error(options.signal.reason); return }
      const end = Math.min(offset + 16384, data.length)
      controller.enqueue(data.subarray(offset, end))
      offset = end
      if (offset >= data.length) controller.close()
    },
    cancel() { cancelled = true },
  }), { headers })
}
