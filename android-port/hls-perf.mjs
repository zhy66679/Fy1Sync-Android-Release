/**
 * Synthetic 1080p60 HLS regression on the JS from trusted, signed APKs only.
 * bash android-port/make-hls-perf-fixture.sh /tmp/fy-fixture
 * node android-port/hls-perf.mjs /tmp/fy-fixture baseline.apk [candidate.apk ...]
 * FY1_CHROME, FY1_APKSIGNER and FY1_TEST_FFMPEG can override tool paths.
 * FY1_PERF_SECONDS=45 also exercises MSE played-tail eviction. Buffered seconds
 * describe HTMLMediaElement ranges, not allocated bytes or total DVR history.
 * This is desktop Chromium and desktop FFmpeg, not Android execution. JS heap =
 * sampled page V8 usedSize only; excludes workers, native buffers, host, GPU,
 * decoder and Android PSS. No claim about phone RAM, energy or thermal limits.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const [fixtures, ...apks] = process.argv.slice(2)
assert.ok(apks.length, 'Pass the fixture directory and at least one trusted signed APK')
const probe = JSON.parse(execFileSync('ffprobe', ['-loglevel', 'error', '-select_streams', 'v:0',
  '-show_entries', 'stream=codec_name,width,height,r_frame_rate', '-of', 'json',
  path.join(fixtures, 'hi/seg-006.ts')])).streams[0]
assert.deepEqual(probe, { codec_name: 'h264', width: 1920, height: 1080, r_frame_rate: '60/1' })
const seconds = Number(process.env.FY1_PERF_SECONDS ?? 8)
assert.ok(Number.isInteger(seconds) && seconds >= 8 && seconds <= 50, 'measure 8–50 seconds')
const round = n => Math.round(n * 100) / 100
const preload = fileURLToPath(new URL('./hls-perf-fixture.mjs', import.meta.url))
let firstCertificate
for (const file of apks) {
  const apk = path.resolve(file)
  const identity = execFileSync(process.env.FY1_APKSIGNER ?? 'apksigner', ['verify', '--print-certs', apk], { encoding: 'utf8' })
  const certificate = /certificate SHA-256 digest: ([\da-f]{64})/i.exec(identity)?.[1]
  assert.ok(certificate)
  firstCertificate ??= certificate
  assert.equal(certificate, firstCertificate, 'test APKs must have the same signer')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(apk)) hash.update(chunk)
  const dir = await mkdtemp(path.join(tmpdir(), 'fy1-hls-perf-'))
  try {
    execFileSync('unzip', ['-q', apk, 'assets/runtime/host/*', 'assets/runtime/web/*', '-d', dir])
    const result = await measure(dir)
    console.log(JSON.stringify({ apk: path.basename(apk), sha256: hash.digest('hex'), certificate,
      fixture: probe, scope: 'desktop Chromium, sampled page JS heap only, no phone energy/RAM', ...result }))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function measure(dir) {
  const runtime = path.join(dir, 'assets/runtime')
  const host = spawn(process.execPath, ['--import', preload, path.join(runtime, 'host/host.js')], {
    env: { ...process.env, FY1_LOCAL_DATA: dir, FY1_LOCAL_WEB: path.join(runtime, 'web'),
      FY1_TEST_NETWORK_FIXTURES: path.resolve(fixtures), FY1_CHECK_STATS: '1',
      FY1_LOCAL_FFMPEG: process.env.FY1_TEST_FFMPEG ?? '/usr/bin/ffmpeg' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let browser
  try {
    const [url] = await Promise.race([
      once(createInterface(host.stdout), 'line', { signal: AbortSignal.timeout(15000) }),
      once(host, 'exit').then(() => { throw Error('host exited before ready') }),
    ])
    browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
      headless: true, args: ['--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] })
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    const cdp = await page.context().newCDPSession(page)
    await page.goto(url)
    const skip = page.getByRole('button', { name: '跳过引导', exact: true })
    if (await skip.isVisible()) await skip.tap()
    const intake = page.getByRole('dialog', { name: '添加直播间' })
    await intake.getByRole('radio', { name: /^画面/ }).tap()
    await intake.getByRole('textbox', { name: '直播间链接' }).fill('https://playback.example.org/master.m3u8')
    await intake.getByRole('button', { name: '添加', exact: true }).tap()
    const video = page.locator('video.media-element[data-role=official]')
    await expect.poll(() => video.evaluate(v => v.videoHeight), { timeout: 25000 }).toBe(1080)
    if (await intake.isVisible()) await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
    await expect.poll(() => video.evaluate(v => !v.paused && v.readyState >= 3 && v.currentTime > 0.5)).toBe(true)
    await video.evaluate(v => {
      v.bench = { waits: 0, seeks: 0 }
      v.addEventListener('waiting', () => v.bench.waits++)
      v.addEventListener('seeking', () => v.bench.seeks++)
    })
    const samples = []
    for (let i = 0; i <= seconds; i++) {
      if (i) await page.waitForTimeout(1000)
      const info = await video.evaluate(v => {
        const quality = v.getVideoPlaybackQuality()
        let behind = null
        for (let j = 0; j < v.buffered.length; j++) {
          if (v.buffered.start(j) <= v.currentTime && v.currentTime <= v.buffered.end(j)) {
            behind = v.currentTime - v.buffered.start(j)
          }
        }
        return { behind, width: v.videoWidth, height: v.videoHeight, time: v.currentTime, wall: performance.now(),
          total: quality.totalVideoFrames, dropped: quality.droppedVideoFrames,
          active: !v.paused && !v.error && !v.ended, ...v.bench }
      })
      assert.deepEqual([info.width, info.height, info.active], [1920, 1080, true], 'real playing video, not the label')
      const heap = await cdp.send('Runtime.getHeapUsage')
      samples.push({ ...info, pageHeapMiB: round(heap.usedSize / 1048576) })
    }
    const last = samples.at(-1)
    const delta = key => last[key] - samples[0][key]
    const total = delta('total'), dropped = delta('dropped')
    const segments = (await readFile(path.join(dir, 'requested.txt'), 'utf8')).trim().split('\n')
    assert.ok(segments.every(s => s.startsWith('/hi/')), 'no low-tier fallback')
    assert.ok(new Set(segments).size >= 4, 'multiple stream segments requested')
    assert.ok(samples.slice(1).every((s, i) => s.time > samples[i].time), 'media clock advances every sample')
    assert.ok(delta('time') >= 0.85 * delta('wall') / 1000 && total > dropped && !last.seeks, 'continuous decoded playback')
    return { chromium: browser.version(), decoded: [last.width, last.height], hiSegments: new Set(segments).size,
      elapsedSec: round(delta('wall') / 1000), playedSec: round(delta('time')), waits: last.waits, seeks: last.seeks,
      total, dropped, lastBufferedBehindSec: last.behind === null ? null : round(last.behind),
      peakSampledPageHeapMiB: Math.max(...samples.map(s => s.pageHeapMiB)),
      lastPageHeapMiB: last.pageHeapMiB }
  } finally {
    await browser?.close()
    if (host.exitCode === null && host.signalCode === null) {
      const ended = once(host, 'exit')
      const timer = setTimeout(() => host.kill('SIGKILL'), 2500)
      host.kill()
      try { await ended } finally { clearTimeout(timer) }
    }
  }
}
