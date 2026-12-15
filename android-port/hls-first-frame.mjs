/**
 * Host-only comparison. Unzip each APK's assets/runtime/{web,host} and run:
 *   bash android-port/make-playback-network-fixture.sh /tmp/hls
 *   FY1_CHROME=/path/to/chromium node android-port/hls-first-frame.mjs \
 *     /tmp/hls /path/to/baseline/assets/runtime /path/to/candidate/assets/runtime 35
 * Arguments after the paths: ms per shared 16 KiB chunk, number of pairs
 * (default 3), additional playback seconds (default 0). E.g. 4 3 or 45 1 11.
 * Synthetic shared transfer budget, NOT a device, real network or CDN test.
 */
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const [fixtures, baseline, candidate, ms = '35', pairs = '3', seconds = '0'] = process.argv.slice(2)
assert(fixtures && baseline && candidate, 'Specify fixture, baseline and candidate runtime directories')
for (const [v, low, high] of [[ms, 1, 100], [pairs, 1, 10], [seconds, 0, 20]]) {
  assert(Number.isInteger(+v) && +v >= low && +v <= high)
}
const preload = fileURLToPath(new URL('./playback-network-fixture.mjs', import.meta.url))
const browser = await chromium.launch({ executablePath: process.env.FY1_CHROME || '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] })
async function measure(label) {
  const data = await mkdtemp(path.join(tmpdir(), 'fy-hls-'))
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const host = path.resolve(label === 'A' ? baseline : candidate, 'host/host.js')
  let child
  try {
    await mkdir(path.join(data, 'android-settings'))
    await writeFile(path.join(data, 'android-settings/onboarding.v1.json'), '{"version":1,"status":"completed"}')
    child = spawn(process.execPath, ['--import', preload, host], { env: { ...process.env,
      FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: path.resolve(baseline, 'web'), // hold the renderer constant
      FY1_LOCAL_FFMPEG: process.env.FY1_TEST_FFMPEG || '/usr/bin/ffmpeg', FY1_CHECK_STATS: '1',
      FY1_TEST_NETWORK_FIXTURES: path.resolve(fixtures), FY1_TEST_SHARED_CHUNK_MS: ms,
    }, stdio: ['ignore', 'pipe', 'pipe'] })
    const reads = [0, 0, 0]
    createInterface(child.stderr).on('line', line => {
      const match = /^fixture-read seg-00([5-7])\.ts$/.exec(line)
      if (match) reads[+match[1] - 5]++
    })
    const [url] = await Promise.race([
      once(createInterface(child.stdout), 'line'),
      once(child, 'exit').then(() => { throw Error('Host exited before startup') }),
    ])
    await page.addInitScript(() => {
      const times = window.timing = {}
      const original = window.fetch
      window.fetch = async function (...args) {
        let resolve = false
        try { resolve = JSON.parse(args[1]?.body)?.method === 'resolve' } catch {}
        if (resolve) times.start ??= performance.now()
        const response = await original(...args)
        if (resolve) times.response ??= performance.now()
        return response
      }
      addEventListener('loadedmetadata', event => {
        if (event.target.matches?.('video[data-role=official]')) {
          event.target.requestVideoFrameCallback(() => { times.frame ??= performance.now() })
        }
      }, true)
    })
    await page.goto(url)
    const dialog = page.getByRole('dialog', { name: '添加直播间' })
    await dialog.getByRole('textbox', { name: '直播间链接' }).fill('https://playback.example.org/master.m3u8')
    await dialog.getByRole('button', { name: '添加', exact: true }).tap()
    await page.waitForFunction(() => window.timing.frame, null, { timeout: 20000 })
    const video = page.locator('video.media-element[data-role=official]')
    const t0 = await video.evaluate(v => v.currentTime)
    if (+seconds) await page.waitForTimeout(+seconds * 1000)
    const [width, height, t1, error] = await video.evaluate(v => [v.videoWidth, v.videoHeight, v.currentTime, v.error?.code ?? 0])
    assert.deepEqual([width, height, error], [512, 288, 0])
    const { start, response, frame } = await page.evaluate(() => window.timing)
    assert(frame >= response && response >= start && reads.every(n => n > 0))
    const result = { label, reads, resolveMs: Math.round(response - start), firstFrameMs: Math.round(frame - start),
      advancedSeconds: +(t1 - t0).toFixed(2) }
    console.log(result)
    return result.firstFrameMs
  } finally {
    await page.close().catch(() => {})
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close')
      child.kill()
      await closed
    }
    await rm(data, { recursive: true, force: true })
  }
}
try {
  const results = { A: [], B: [] }
  for (let i = 0; i < +pairs; i++) {
    for (const label of i % 2 ? 'BA' : 'AB') results[label].push(await measure(label))
  }
  for (const [label, samples] of Object.entries(results)) {
    samples.sort((a, b) => a - b)
    const mid = (samples.length - 1) / 2
    console.log(label, 'median first frame (ms)', (samples[Math.floor(mid)] + samples[Math.ceil(mid)]) / 2)
  }
} finally { await browser.close() }
