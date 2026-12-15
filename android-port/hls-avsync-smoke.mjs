/**
 * Offline Android HLS / FLV / captured RTMP clock regression, not a network/device test.
 * FY1_TEST_FFMPEG=/absolute/path/to/host/ffmpeg-9.1 node android-port/hls-avsync-smoke.mjs
 * Requires a full fixture FFmpeg with lavfi/libx264/AAC/blackdetect/silencedetect
 * (STREAM_SYNC_FIXTURE_FFMPEG, default ffmpeg); optionally set FY1_CHROME to
 * an H.264-capable Chromium to sample rendered video + Web Audio via hls.js.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const fixture = process.env.STREAM_SYNC_FIXTURE_FFMPEG || 'ffmpeg'
const muxer = process.env.FY1_TEST_FFMPEG || 'ffmpeg'
const work = mkdtempSync(path.join(tmpdir(), 'fy1-avsync-'))
const videoUrl = 'http://127.0.0.1:12345/media/11111111-1111-4111-8111-111111111111'
const audioUrl = 'http://127.0.0.1:12345/media/22222222-2222-4222-8222-222222222222'

function run(tool, args, input) {
  const result = spawnSync(tool, args, { cwd: work, input, encoding: 'utf8', timeout: 30_000, windowsHide: true })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  return result
}

function makeFixture() {
  // Keep B-frames so the test distinguishes presentation from decode time.
  // All three simultaneous pulses survive removing either first 2s segment.
  run(fixture, ['-v', 'error',
    '-f', 'lavfi', '-i', "color=black:s=320x180:r=30:d=14,drawbox=color=white:t=fill:enable='between(mod(t,4),3,3.19)'",
    '-f', 'lavfi', '-i', "aevalsrc='if(between(mod(t,4),3,3.19),0.5*sin(2*PI*880*t),0)':s=48000:d=14",
    '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '60', '-bf', '2',
    '-x264-params', 'scenecut=0', '-threads', '1', '-c:a', 'aac', '-b:a', '96k', 'input.mp4'])
  const hls = ['-v', 'error', '-i', 'input.mp4', '-map', '0:v', '-map', '0:a', '-c', 'copy',
    '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4']
  run(fixture, [...hls, '-var_stream_map', 'v:0 a:0', 'feed_%v.m3u8'])
  run(fixture, [...hls, '-hls_fmp4_init_filename', 'mux-init.mp4', 'mux.m3u8'])
  for (const track of [0, 1]) {
    const full = readFileSync(path.join(work, 'feed_' + track + '.m3u8'), 'utf8')
    const shifted = full.replace('#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-MEDIA-SEQUENCE:1')
      .replace(/#EXTINF:[^\n]+\n[^#\n]+\.m4s\r?\n/, '')
    assert.equal(shifted.split('#EXTINF:').length, full.split('#EXTINF:').length - 1)
    writeFileSync(path.join(work, 'late_' + track + '.m3u8'), shifted)
  }
}

// The minimal host muxer has no network protocols. Substitute only transport
// with the generated local media. Preserve real input timing, demuxer,
// mapping, bitstream filters, output options, segment names and contents.
function fileTransport(args, video, audio) {
  const local = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '-http_proxy' || arg === '-rw_timeout') { i++; continue }
    if (arg === '-protocol_whitelist') { local.push(arg, 'file,crypto'); i++; continue }
    if (arg === '-i') {
      const url = args[++i]
      assert.ok(url === videoUrl || (url === audioUrl && audio))
      local.push(arg, url === videoUrl ? video : audio)
    } else local.push(arg)
  }
  return local
}

function markers(playlist, firstAudioDelta) {
  // Never rebase each track to zero when measuring! FFmpeg closes the
  // trailing silence/black region at EOF; it is not a fourth signal.
  const { stderr } = run(fixture, ['-hide_banner', '-nostats', '-nostdin', '-copyts', '-i', playlist,
    '-vf', 'blackdetect=d=0.1', '-af', 'silencedetect=d=0.2:n=-35dB', '-f', 'null', '-'])
  if (firstAudioDelta !== undefined) {
    const firstVideo = Number(stderr.match(/black_start:\s*([-\d.]+)/)?.[1])
    const firstAudio = Number(stderr.match(/silence_start:\s*([-\d.]+)/)?.[1])
    assert.ok(Math.abs(firstAudio - firstVideo - firstAudioDelta) < 0.10,
      JSON.stringify({ playlist, firstAudio, firstVideo, firstAudioDelta }))
  }
  const onsets = pattern => {
    const times = [...stderr.matchAll(pattern)].map(m => Number(m[1])).slice(0, 3)
    assert.equal(times.length, 3, stderr)
    for (let i = 1; i < times.length; i++) assert.ok(Math.abs(times[i] - times[i - 1] - 4) < 0.05, String(times))
    return times
  }
  const video = onsets(/black_end:\s*([-\d.]+)/g)
  const audio = onsets(/silence_end:\s*([-\d.]+)/g)
  return video.map((pts, i) => Math.round((audio[i] - pts) * 1e6) / 1000)
}

async function render(browser, directory, pulses = 1) {
  const page = await browser.newPage()
  try {
    await page.route('**/*', route => {
      const name = new URL(route.request().url()).pathname.slice(1)
      if (!name) return route.fulfill({ contentType: 'text/html', body: '<video width="320" height="180" playsinline></video>' })
      if (!/^(raw_1\.m3u8|init_[12]\.mp4|segment_[12]_\d+\.(m4s|ts))$/.test(name)) return route.abort()
      const type = name.endsWith('m3u8') ? 'application/vnd.apple.mpegurl' : name.endsWith('.ts') ? 'video/mp2t' : 'video/mp4'
      return route.fulfill({ contentType: type, body: readFileSync(path.join(directory, name)) })
    })
    await page.goto('http://127.0.0.1/')
    await page.addScriptTag({ path: path.join(root, 'node_modules/hls.js/dist/hls.min.js') })
    return await page.evaluate(async pulses => {
      const video = document.querySelector('video')
      const player = new Hls({ enableWorker: false })
      const context = new AudioContext()
      await context.resume()
      const meter = context.createAnalyser()
      meter.fftSize = 1024
      context.createMediaElementSource(video).connect(meter).connect(context.destination)
      const samples = new Float32Array(meter.fftSize)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 8
      const paint = canvas.getContext('2d', { willReadFrequently: true })
      const fatal = []
      player.on(Hls.Events.ERROR, (_, error) => { if (error.fatal) fatal.push(error.details) })
      player.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(error => fatal.push(error.name)))
      player.loadSource('/raw_1.m3u8')
      player.attachMedia(video)
      const flash = [], beep = []
      const deadline = performance.now() + 10000 * pulses
      while (video.currentTime < 4 * pulses && !fatal.length && performance.now() < deadline) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        if (video.readyState < 2 || video.seeking) continue
        paint.drawImage(video, 0, 0, 8, 8)
        meter.getFloatTimeDomainData(samples)
        if (paint.getImageData(2, 2, 1, 1).data[0] > 128 && video.currentTime - (flash.at(-1) ?? -2) > 1) flash.push(video.currentTime)
        if (samples.some(value => Math.abs(value) > 0.12) && video.currentTime - (beep.at(-1) ?? -2) > 1) beep.push(video.currentTime)
      }
      player.destroy()
      await context.close()
      if (fatal.length || flash.length !== pulses || beep.length !== pulses) throw Error(JSON.stringify({ fatal, flash, beep }))
      return flash.map((pts, i) => Math.round((beep[i] - pts) * 1000))
    }, pulses)
  } finally { await page.close() }
}

// One input, one clock. Drop only leading packets, never the flash/tone.
// A delayed first packet must NOT shift the rest of the track to t=0.
function makeMuxedFixture(mode, firstAudioDelta) {
  const tracks = mode === 'audio-late' ? ['-c:v', 'copy', '-af', 'atrim=start=2', '-c:a', 'aac', '-b:a', '96k']
    : mode === 'video-late' ? ['-vf', 'trim=start=2', '-fps_mode', 'passthrough', '-c:v', 'libx264',
      '-g', '60', '-bf', '2', '-x264-params', 'scenecut=0', '-threads', '1', '-c:a', 'copy']
    : ['-c', 'copy']
  const source = ['-v', 'error', '-copyts', '-i', 'input.mp4', '-map', '0:v', '-map', '0:a', ...tracks]
  run(fixture, [...source, '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', mode + '.m3u8'])
  run(fixture, [...source, '-f', 'flv', mode + '.flv'])
  for (const ext of ['.m3u8', '.flv']) {
    assert.ok(markers(mode + ext, firstAudioDelta).every(ms => Math.abs(ms) < 50), mode + ext)
  }
}

function remuxSingle(buildFfmpegArgs, input, source, directory, runId = 1) {
  const args = buildFfmpegArgs(input, directory, runId)
  assert.ok(!args.includes('-isync'))
  assert.equal(args.includes('movflags=+frag_discont'), Boolean(input.preserveMuxedClock && (input.fmp4 || input.rtmp)))
  assert.equal(args[args.indexOf('-c') + 1], 'copy')
  // RTMP transport ends at the captured FLV input pipe; never dial a server.
  if (input.rtmp) {
    assert.equal(args[args.indexOf('-i') + 1], 'pipe:0')
    run(muxer, args, readFileSync(path.join(work, source)))
  } else run(muxer, fileTransport(args, source))
  const playlist = path.join(directory, 'raw_' + runId + '.m3u8')
  appendFileSync(playlist, '\n#EXT-X-ENDLIST\n')
  return playlist
}

async function muxedRegression(buildFfmpegArgs, browser) {
  const hls = { url: videoUrl, gatewayHls: true, hlsInput: true, proxyUrl: '' }
  const flv = { url: videoUrl, inputContainer: 'flv', proxyUrl: '' }
  const rtmpUrl = 'rtmp://stream.example.invalid/live/test'
  const rtmp = { url: rtmpUrl, rtmp: { url: rtmpUrl } }
  for (const [mode, start] of [['equal', 0], ['audio-late', 2], ['video-late', -2]]) {
    makeMuxedFixture(mode, start)
    for (const [lane, ext, input] of [
      ['ts-ts', '.m3u8', hls], ['ts-fmp4', '.m3u8', { ...hls, fmp4: true }],
      ['flv-ts', '.flv', flv], ['flv-fmp4', '.flv', { ...flv, fmp4: true }],
      ['rtmp-fmp4', '.flv', rtmp],
    ]) {
      const name = lane + '-' + mode
      const directory = path.join(work, name)
      mkdirSync(directory)
      const playlist = remuxSingle(buildFfmpegArgs, { ...input, preserveMuxedClock: true }, mode + ext, directory)
      const decodedMs = markers(playlist, start)
      // A TS feed with no AAC in the entire first GOP can fail browser
      // startup independently of the timestamp bug. Only classify this
      // limitation when the pre-fix path fails with the same fatal error.
      const lateTs = mode === 'audio-late' && ext === '.m3u8'
      let renderedMs, unsupported
      if (browser && (lateTs || mode === (input.rtmp || lane === 'flv-fmp4' ? 'audio-late' : 'equal'))) {
        try {
          renderedMs = await render(browser, directory)
        } catch (error) {
          const fatal = input.fmp4 ? 'bufferAddCodecError' : 'bufferAppendError'
          if (!lateTs || !error.message.includes(fatal)) throw error
          const legacy = directory + '-legacy'
          mkdirSync(legacy)
          remuxSingle(buildFfmpegArgs, input, mode + ext, legacy)
          await assert.rejects(render(browser, legacy), new RegExp(fatal))
          unsupported = 'No AAC in first TS segment: both browser paths failed with ' + fatal
        }
      }
      console.log(JSON.stringify({ name, decodedMs, renderedMs, unsupported }))
      assert.ok(decodedMs.every(ms => Math.abs(ms) < 50), name + ': decoded A/V skew')
      if (renderedMs) assert.ok(renderedMs.every(ms => Math.abs(ms) < 150), name + ': browser A/V skew')
    }
  }

  // Keep the unmarked path as a sensitivity control for the FFmpeg 9.1
  // start-time loss. This path is deliberately not enabled on desktop.
  const directory = path.join(work, 'muxed-control')
  mkdirSync(directory)
  const unmarked = remuxSingle(buildFfmpegArgs, { ...hls, fmp4: true }, 'audio-late.m3u8', directory)
  const decodedMs = markers(unmarked)
  console.log(JSON.stringify({ name: 'muxed-control', decodedMs }))
  assert.ok(decodedMs.every(ms => Math.abs(ms + 2000) < 100), 'expected delayed audio to be rebased without preservation')

  if (!browser) return
  // Simulate an HLS reconnect with an independent second timestamp origin.
  // Splice 4s of normal content and a fresh fMP4 run with delayed AAC.
  // Remove synthetic wall-clock tags: both offline runs were made at once.
  const joined = path.join(work, 'discontinuity')
  mkdirSync(joined)
  const input = { ...flv, fmp4: true, preserveMuxedClock: true }
  const first = remuxSingle(buildFfmpegArgs, input, 'equal.flv', joined)
  const next = remuxSingle(buildFfmpegArgs, input, 'audio-late.flv', joined, 2)
  const text = file => readFileSync(file, 'utf8').replace(/^#EXT-X-PROGRAM-DATE-TIME:.*\r?\n/gm, '')
  const before = text(first).split('#EXTINF:').slice(0, 3).join('#EXTINF:')
  const after = text(next)
  assert.ok(after.includes('#EXT-X-MAP:'))
  writeFileSync(first, before + '#EXT-X-DISCONTINUITY\n' + after.slice(after.indexOf('#EXT-X-MAP:')))
  const renderedMs = await render(browser, joined, 2)
  console.log(JSON.stringify({ name: 'reconnect-pts-reset', renderedMs }))
  assert.ok(renderedMs.every(ms => Math.abs(ms) < 150), 'browser A/V skew after discontinuity')
}

let browser
try {
  const vite = await createServer({ root, configFile: false, logLevel: 'error',
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  const { buildFfmpegArgs } = await vite.ssrLoadModule('/electron/bufferManager.ts').finally(() => vite.close())
  console.log(run(muxer, ['-version']).stdout.split('\n')[0])
  makeFixture()
  if (process.env.FY1_CHROME) {
    const { chromium } = await import('@playwright/test')
    browser = await chromium.launch({ executablePath: process.env.FY1_CHROME, args: ['--autoplay-policy=no-user-gesture-required'] })
  }
  for (const [name, video, audio, shared] of [
    ['unmarked-control', 'feed_0.m3u8', 'late_1.m3u8', false],
    ['audio-late', 'feed_0.m3u8', 'late_1.m3u8', true],
    ['video-late', 'late_0.m3u8', 'feed_1.m3u8', true],
    ['equal', 'feed_0.m3u8', 'feed_1.m3u8', true],
    ['muxed', 'mux.m3u8', undefined, false],
  ]) {
    const directory = path.join(work, name)
    mkdirSync(directory)
    const args = buildFfmpegArgs({ url: videoUrl, gatewayHls: true, hlsInput: true, proxyUrl: '', youtubeCodecFallback: true,
      ...(audio && { audioUrl, fmp4: true }), ...(shared && { sharedHlsClock: true }) }, directory, 1)
    assert.equal(args.includes('-isync'), shared)
    assert.equal(args.includes('movflags=+frag_discont'), shared)
    assert.equal(args[args.indexOf('-c') + 1], 'copy')
    run(muxer, fileTransport(args, video, audio))
    const playlist = path.join(directory, 'raw_1.m3u8')
    appendFileSync(playlist, '\n#EXT-X-ENDLIST\n') // finite snapshot; don't wait for live refreshes
    const decodedMs = markers(playlist)
    const renderedMs = browser ? await render(browser, directory) : undefined
    console.log(JSON.stringify({ name, decodedMs, renderedMs }))
    // Unmarked streams have independent clock origins. This negative control
    // must expose the missing segment, not accidentally compare rebased PTS.
    const expected = name === 'unmarked-control' ? -2000 : 0
    assert.ok(decodedMs.every(delta => Math.abs(delta - expected) < 50), name + ': decoded A/V skew')
    if (browser) assert.ok(renderedMs.every(delta => Math.abs(delta - expected) < 150), name + ': browser A/V skew')
  }
  await muxedRegression(buildFfmpegArgs, browser)
} finally {
  await browser?.close()
  rmSync(work, { recursive: true, force: true })
}
