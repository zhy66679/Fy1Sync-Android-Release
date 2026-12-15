/**
 * Offline Android LL-CMAF clock test. Generates synthetic flashes + tones only.
 * FY1_TEST_FFMPEG=/path/to/ffmpeg-9.1 FY1_CHROME=/path/to/chrome node android-port/llhls-avsync-smoke.mjs
 * Set STREAM_SYNC_FIXTURE_FFMPEG to a full FFmpeg (lavfi, libx264, AAC, FLV).
 * FY1_LL_HEVC=1 adds HEVC timestamp checks (needs libx265 and enhanced FLV).
 * FY1_LL_RECONNECT=1 additionally checks a known discontinuity gap (fails on affected MSE playback).
 * Without FY1_CHROME this checks fragment clocks only, NOT browser playback.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const work = mkdtempSync(path.join(tmpdir(), 'fy1-ll-clock-'))
const fixture = process.env.STREAM_SYNC_FIXTURE_FFMPEG || 'ffmpeg'
const muxer = process.env.FY1_TEST_FFMPEG || 'ffmpeg'

function run(tool, args, input) {
  const result = spawnSync(tool, args, { cwd: work, input, timeout: 30000, maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr.toString())
  return result.stdout
}

function source(delay, hevc = false) {
  const target = path.join(work, (hevc ? 'hevc' : 'avc') + delay + '.flv')
  // Trim leading packets only. Both signals still occur at t=3 and t=7.
  run(fixture, ['-v', 'error', '-y', '-copyts',
    '-f', 'lavfi', '-i', "color=black:s=1920x1080:r=60:d=9,drawbox=color=white:t=fill:enable='between(mod(t,4),3,3.25)'",
    '-f', 'lavfi', '-i', "aevalsrc='if(between(mod(t,4),3,3.25),0.5*sin(2*PI*880*t),0)':s=48000:d=9",
    '-map', '0:v', '-map', '1:a', '-vf', 'trim=start=' + Math.max(0, -delay),
    '-af', 'atrim=start=' + Math.max(0, delay), '-fps_mode', 'passthrough',
    '-c:v', hevc ? 'libx265' : 'libx264', '-pix_fmt', 'yuv420p', '-g', '120', '-bf', '2',
    ...(hevc ? ['-x265-params', 'pools=none:frame-threads=1:scenecut=0'] : ['-x264-params', 'scenecut=0']),
    '-threads', '1', '-c:a', 'aac', '-b:a', '96k', '-f', 'flv', target])
  return target
}

// Measure tfdt directly: desktop decoders honor empty edit lists even when
// Chromium MSE ignores them. A decoded-MP4-only test misses this regression.
function boxes(data, type) {
  const out = []
  for (let offset = 0; offset < data.length;) {
    const size = data.readUInt32BE(offset)
    assert.ok(size >= 8 && size <= data.length - offset)
    if (data.toString('ascii', offset + 4, offset + 8) === type) out.push(data.subarray(offset + 8, offset + size))
    offset += size
  }
  return out
}

async function seal(backend, directory, file, { runId = 1, rtmp = false, marked = true, hevc = false } = {}) {
  const target = 'rtmp://example.invalid/live/test'
  const input = {
    ...(rtmp ? { url: target, rtmp: { url: target } } : { url: pathToFileURL(file).href, realtime: true, inputContainer: 'flv' }),
    ...(marked && { preserveMuxedClock: true }), ...(hevc && { videoCodec: 'hevc' }),
  }
  // Replace network transport with a local FLV or normalized RTMP pipe.
  // Skip wall-clock pacing only; keep actual LL output options unmodified.
  const args = backend.buildFfmpegArgs(input, directory, runId, undefined, true, true, true).filter(x => x !== '-re')
  assert.equal(args.filter(x => x === '-i').length, 1)
  assert.ok(!args.includes('-isync'))
  assert.equal(args.at(-1), 'pipe:1')
  assert.equal(args[args.indexOf('-c') + 1], 'copy')
  assert.equal(args[args.indexOf('-movflags') + 1].split('+').includes('frag_discont'), marked)
  const bytes = run(muxer, args, rtmp ? readFileSync(file) : undefined)
  const errors = [], segments = [], tracks = new Map(), first = {}, last = {}
  const segmenter = new backend.LlhlsSegmenter({ runId, directory, callbacks: {
    onInit: ({ meta }) => { for (const [id, track] of meta.tracks) tracks.set(id, track) },
    onError: error => errors.push(error),
    onPart: part => {
      for (const moof of boxes(Buffer.from(part.bytes), 'moof')) for (const traf of boxes(moof, 'traf')) {
        const track = tracks.get(boxes(traf, 'tfhd')[0].readUInt32BE(4))
        const tfdt = boxes(traf, 'tfdt')[0]
        const time = (tfdt[0] ? Number(tfdt.readBigUInt64BE(4)) : tfdt.readUInt32BE(4)) / track.timescale
        first[track.kind] ??= time
        assert.ok(time >= (last[track.kind] ?? 0), 'regressing tfdt')
        last[track.kind] = time
      }
    },
    onSegmentSealed: segment => { segments.push(segment) },
  } })
  for (let n = 0; n < bytes.length; n += 4096) segmenter.push(bytes.subarray(n, n + 4096))
  await segmenter.finish()
  assert.deepEqual(errors, [])
  assert.ok(segments.length >= 2 && last.audio > first.audio && last.video > first.video)
  return { segments, delta: first.audio - first.video }
}

function playlist(directory, ...runs) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS',
    '#EXT-X-TARGETDURATION:' + Math.ceil(Math.max(...runs.flat().map(s => s.duration))), '#EXT-X-MEDIA-SEQUENCE:1']
  for (const [index, segments] of runs.entries()) {
    if (index) lines.push('#EXT-X-DISCONTINUITY')
    lines.push('#EXT-X-MAP:URI="' + segments[0].init + '"')
    for (const s of segments) lines.push('#EXTINF:' + s.duration + ',', s.uri)
  }
  // Finite DVR snapshot, not a live blocking-reload or network test.
  writeFileSync(path.join(directory, 'index.m3u8'), [...lines, '#EXT-X-ENDLIST', ''].join('\n'))
}

async function render(browser, directory, count, reconnect = false) {
  const page = await browser.newPage()
  try {
    await page.route('**/*', route => {
      const name = new URL(route.request().url()).pathname.slice(1)
      if (!name) return route.fulfill({ contentType: 'text/html', body: '<video playsinline></video>' })
      if (!/^((?:index|resumed)\.m3u8|init_[12]\.mp4|segment_[12]_\d+\.m4s)$/.test(name)) return route.abort()
      return route.fulfill({ contentType: name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4',
        body: readFileSync(path.join(directory, name)) })
    })
    await page.goto('http://127.0.0.1/')
    await page.addScriptTag({ path: path.join(root, 'node_modules/hls.js/dist/hls.min.js') })
    const skew = await page.evaluate(async ({count,reconnect}) => {
      const video = document.querySelector('video')
      let player
      const ctx = new AudioContext()
      await ctx.resume()
      const meter = ctx.createAnalyser()
      meter.fftSize = 1024
      ctx.createMediaElementSource(video).connect(meter).connect(ctx.destination)
      const samples = new Float32Array(meter.fftSize)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 8
      const paint = canvas.getContext('2d', { willReadFrequently: true })
      const errors = [], flash = [], beep = []
      function attach(url) {
        player = new Hls({enableWorker:false, lowLatencyMode:true})
        player.on(Hls.Events.ERROR, (_, e) => { if (e.fatal) errors.push(e.details) })
        player.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(e => errors.push(e.name)))
        player.loadSource(url)
        player.attachMedia(video)
      }
      attach('/index.m3u8')
      let reset = false, resetAt, renderedAfterReset
      const end = performance.now() + 15000
      while ((flash.length < count || beep.length < count || (reconnect && !reset)) && !video.ended && !errors.length && performance.now() < end) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        if (reconnect && !reset && video.currentTime >= 3.6) {
          player.destroy()
          video.load()
          flash.length = beep.length = 0
          reset = true
          resetAt = performance.now()
          attach('/resumed.m3u8')
        }
        if (video.seeking || video.readyState < 2) continue
        paint.drawImage(video, 0, 0, 8, 8)
        meter.getFloatTimeDomainData(samples)
        const t = video.currentTime
        if (reset && t > 0.06) renderedAfterReset ??= Math.round(performance.now() - resetAt)
        if (paint.getImageData(2, 2, 1, 1).data[0] > 128 && t - (flash.at(-1) ?? -2) > 1) flash.push(t)
        if (samples.some(v => Math.abs(v) > 0.12) && t - (beep.at(-1) ?? -2) > 1) beep.push(t)
      }
      player.destroy()
      await ctx.close()
      if (errors.length || flash.length !== count || beep.length !== count) throw Error(JSON.stringify({ errors, flash, beep }))
      return {skew:flash.map((t, n) => Math.round(1000 * (beep[n] - t))),renderedAfterReset}
    }, {count,reconnect})
    console.log(JSON.stringify({ name: path.basename(directory), renderedMs: skew }))
    return skew.skew
  } finally { await page.close() }
}

async function renderProduction(browser, directory, sequence, port, lowLatency) {
  const page = await browser.newPage()
  const requested = []
  try {
    await page.route('**/qa.html', route => route.fulfill({contentType:'text/html',body:'<html data-fy1-android="true"><video playsinline></video></html>'}))
    await page.route('**/buffer/**', route => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1)
      if (!/^(index\.m3u8|init_\d+\.mp4|segment_\d+_\d+\.m4s)$/.test(name)) return route.abort()
      requested.push(name)
      const data=readFileSync(path.join(directory,name))
      return route.fulfill({contentType: name.endsWith('m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4',
        body:name.endsWith('m3u8') ? data.toString().replace(/^#EXT-X-ENDLIST[ \t]*$/m,'') : data})
    })
    await page.goto('http://127.0.0.1:'+port+'/qa.html')
    const result=await page.evaluate(async ({sequence,lowLatency}) => {
      const {attachMedia} = await import('/src/media/hlsController.ts')
      const video=document.querySelector('video')
      const ctx=new AudioContext()
      await ctx.resume()
      const meter=ctx.createAnalyser()
      meter.fftSize=1024
      ctx.createMediaElementSource(video).connect(meter).connect(ctx.destination)
      const samples=new Float32Array(meter.fftSize)
      const canvas=document.createElement('canvas')
      canvas.width=canvas.height=8
      const paint=canvas.getContext('2d',{willReadFrequently:true})
      const fatal=[]
      const media=await attachMedia(video, {kind:'hls',url:'/buffer/s/official/qa/index.m3u8',loop:false,lowLatency}, {
        onError(e) {if(e.fatal) fatal.push(e.message)}
      }, undefined, {reconnectFromSequence:sequence})
      void video.play().catch(e=>fatal.push(e.name))
      let flash, beep, firstFrame
      const end=performance.now()+16000
      while ((flash===undefined || beep===undefined) && !fatal.length && performance.now()<end) {
        await new Promise(resolve=>requestAnimationFrame(resolve))
        if (video.seeking || video.readyState<2 || video.currentTime<4.2) continue
        firstFrame??=video.currentTime
        paint.drawImage(video,0,0,8,8)
        meter.getFloatTimeDomainData(samples)
        if (flash===undefined && paint.getImageData(2,2,1,1).data[0]>128) flash=video.currentTime
        if (beep===undefined && samples.some(x=>Math.abs(x)>0.12)) beep=video.currentTime
      }
      const ranges=Array.from({length:video.seekable.length},(_,n)=>[video.seekable.start(n),video.seekable.end(n)])
      video.pause()
      video.currentTime=3
      const until=performance.now()+4000
      while ((video.seeking || video.readyState<2 || Math.abs(video.currentTime-3)>0.1) && performance.now()<until)
        await new Promise(resolve=>requestAnimationFrame(resolve))
      const dvr=video.readyState>=2 && !video.seeking && Math.abs(video.currentTime-3)<=0.1 && video.paused
      media.destroy()
      await ctx.close()
      return {flash,beep,firstFrame,fatal,ranges,dvr}
    },{sequence,lowLatency})
    console.log(JSON.stringify({production:{...result,lowLatency,sequence,requested}}))
    assert.deepEqual(result.fatal,[])
    assert.ok(result.firstFrame>5.5 && Math.abs((result.beep-result.flash)*1000)<150)
    assert.ok(result.dvr, 'full playlist previous timeline must remain accessible on rewind')
    assert.ok(requested.find(n=>n.startsWith('segment_'))?.startsWith('segment_2_'), 'old producer loaded during recovery startup')
  } finally {await page.close()}
}

let browser
try {
  const vite = await createServer({ root, configFile: false, cacheDir: path.join(work, 'vite'), logLevel: 'error',
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  const backend = {}
  let probeApi
  try {
    backend.buildFfmpegArgs = (await vite.ssrLoadModule('/electron/bufferManager.ts')).buildFfmpegArgs
    backend.LlhlsSegmenter = (await vite.ssrLoadModule('/electron/llhlsSegmenter.ts')).LlhlsSegmenter
    probeApi = await vite.ssrLoadModule('/electron/reconnectAudioGap.ts')
  } finally { await vite.close() }
  console.log(run(muxer, ['-version']).toString().split('\n')[0])
  console.log(process.env.FY1_LL_RECONNECT === '1' ? 'DVR discontinuity check' : 'Cold start only; set FY1_LL_RECONNECT=1 for discontinuity')
  if (process.env.FY1_CHROME) {
    const { chromium } = await import('@playwright/test')
    browser = await chromium.launch({ executablePath: process.env.FY1_CHROME, args: ['--autoplay-policy=no-user-gesture-required'] })
  }
  const equal = source(0)
  const late = source(2)
  if (process.env.FY1_LL_RECONNECT === '1') assert.ok(browser, 'FY1_LL_RECONNECT requires FY1_CHROME')
  for (const [name, delay, options] of [
    ['unmarked-control', 2, { marked: false }],
    ['flv-equal', 0, {}],
    ...(process.env.FY1_LL_HEVC === '1' ? [['hevc-audio', 2, { hevc: true }], ['hevc-video', -2, { hevc: true, rtmp: true }]] : []),
  ]) {
    const directory = path.join(work, name)
    mkdirSync(directory)
    const file = !options.hevc && delay === 2 ? late : (delay === 0 ? equal : source(delay, options.hevc))
    const { delta, segments } = await seal(backend, directory, file, options)
    console.log(JSON.stringify({ name, firstTfdtDelta: delta, segments: segments.length }))
    assert.ok(Math.abs(delta - (options.marked === false ? 0 : delay)) < 0.10, name + ': lost track timing')
    if (!browser || options.hevc || options.marked === false) continue
    if (delay === 0 && process.env.FY1_LL_RECONNECT === '1') {
      // Preserve a known failing scenario separately: Chromium may compress
      // a late AAC start when reusing an open MSE buffer across a restart.
      const next = await seal(backend, directory, late, { runId: 2 })
      assert.ok(Math.abs(segments[0].duration + segments[1].duration - 4) < 0.1)
      playlist(directory, segments.slice(0, 2), next.segments)
      const bad = await render(browser, directory, 2)
      const tracks=probeApi.reconnectTracks(readFileSync(path.join(directory,next.segments[0].init)))
      assert.ok(tracks,'real fMP4 init metadata')
      const probe={}
      let firstCandidate
      for (const [i,segment] of next.segments.entries()) {
        const starts=probeApi.reconnectFragmentStarts(readFileSync(path.join(directory,segment.uri)),tracks)
        console.log(JSON.stringify({i,starts}))
        probeApi.observeReconnectAudioGap(probe,3+i,starts)
        firstCandidate??=probe.resumeSequence
      }
      assert.equal(firstCandidate,4)
      const front=await createServer({root,configFile:false,cacheDir:path.join(work,'front'),logLevel:'error',server:{host:'127.0.0.1',port:0,ws:false}})
      try {
        await front.listen(0)
        const port=front.httpServer.address().port
        await renderProduction(browser,directory,firstCandidate,port,true)
        await renderProduction(browser,directory,firstCandidate,port,false)
      } finally {await front.close()}

      assert.ok(bad[1] < -1500)
      const joined = readFileSync(path.join(directory,'index.m3u8'))
      playlist(directory,next.segments)
      const good = await render(browser, directory, 1)
      assert.ok(Math.abs(good[0]) < 150)
      writeFileSync(path.join(directory,'resumed.m3u8'),readFileSync(path.join(directory,'index.m3u8')))
      writeFileSync(path.join(directory,'index.m3u8'),joined)
      const sameElement = await render(browser, directory, 1, true)
      assert.ok(Math.abs(sameElement[0]) < 150)
      console.log(JSON.stringify({lowLatency:true,bad,good,sameElement}))

    } else {
      playlist(directory, segments)
      assert.ok((await render(browser, directory, 1)).every(ms => Math.abs(ms) < 150))
    }
  }
} finally {
  await browser?.close()
  rmSync(work, { recursive: true, force: true })
}
