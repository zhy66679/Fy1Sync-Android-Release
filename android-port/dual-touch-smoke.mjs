/**
 * Exercise the signed UI via real touch events and two identical local HLS fixtures.
 * Set FY1_TEST_RUNTIME to an extracted assets/runtime with web/test-sources/motion.
 * Host Chromium only; visibility and screen-lock bridge are simulated, not Android power data.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect } from '@playwright/test'

const profile = await mkdtemp(path.join(tmpdir(), 'fy1-dual-touch-'))
const root = process.env.FY1_TEST_RUNTIME
const host = path.resolve(root ? path.join(root, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(root ? path.join(root, 'web') : 'dist/android-original-ui')
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web }, stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  const [entry] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') })])
  const endpoint = new URL(entry)
  const settings = await fetch(endpoint.origin + '/mobile/invoke', {
    method: 'POST', headers: { 'content-type': 'application/json',
      'x-fy1-capability': new URLSearchParams(endpoint.hash.slice(1)).get('fy1-cap') },
    body: JSON.stringify({ method: 'setAndroidSettings', args: '{"performanceMode":true,"showManualAdjustControls":true}' }),
  }).then(r => r.json())
  assert.equal(settings.ok, true)
  browser = await chromium.launch({ headless: true, executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const errors = []
  page.on('pageerror', e => errors.push(e.name))
  let pipQueries = 0
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/mobile/invoke')
      && r.postDataJSON()?.method === 'getEnhancedPip') pipQueries++
  })
  await page.addInitScript(() => {
    window.screenChanges = []
    window.Fy1AndroidScreen = { setVideoActive(active) { window.screenChanges.push(active) } }
    // Only count scheduling work. Do not suppress or accelerate any app timers.
    window.halfSeconds = 0
    const interval = window.setInterval.bind(window)
    window.setInterval = (fn, ms, ...args) => {
      if (ms !== 500 || typeof fn !== 'function') return interval(fn, ms, ...args)
      return interval(function (...data) { window.halfSeconds++; return fn.apply(this, data) }, ms, ...args)
    }
  })
  await page.goto(entry)
  const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  const role = name => intake.getByRole('radio', { name })
  await expect(skip.or(role(/^画面/)).first()).toBeVisible()
  if (await skip.isVisible()) await skip.tap()
  await expect(role(/^画面/)).toBeVisible()
  const beforeIdle = pipQueries
  await page.waitForTimeout(5600)
  assert.equal(pipQueries, beforeIdle, 'no Electron PiP retries at idle')
  assert.equal(await page.evaluate(() => window.halfSeconds), 0, 'no empty playback observation')
  console.log('Idle home: no half-second timers or repeated desktop PiP requests')
  const video = name => page.locator('video.media-element[data-role="' + name + '"]')
  const stats = () => page.evaluate(() => Object.fromEntries(
    [...document.querySelectorAll('video.media-element[data-role]')].map(v => [v.dataset.role,
      { ready: v.readyState >= 2 && v.videoHeight > 0, t: v.currentTime, paused: v.paused }])))
  const load = async (key, label) => {
    await role(label).tap()
    await intake.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion/index.m3u8')
    await intake.getByRole('button', { name: '添加', exact: true }).tap()
    await expect.poll(async () => (await stats())[key]?.ready, { timeout: 15000 }).toBe(true)
  }
  await load('official', /^画面/)
  await load('commentary', /^解说/)
  await expect(intake).toBeHidden({ timeout: 10000 })
  const original = await video('official').elementHandle()
  const bothPaused = expected => expect.poll(async () =>
    Object.values(await stats()).filter(v => v.paused === expected && v.ready).length).toBe(2)
  await bothPaused(false)
  const visible = async foreground => {
    await page.evaluate(show => {
      Object.defineProperty(document, 'hidden', { value: !show, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, foreground)
    await bothPaused(!foreground)
    await expect.poll(() => page.evaluate(() => window.screenChanges.at(-1))).toBe(foreground)
  }
  await visible(false)
  await visible(true)
  await page.evaluate(() => {
    for (const v of document.querySelectorAll('video.media-element[data-role]')) {
      v.currentTime = v.dataset.role === 'official' ? 10 : 7
    }
  })
  await expect.poll(async () => (await stats()).commentary.t, { timeout: 12000 }).toBeGreaterThan(11)
  const before = await stats()
  const skew = state => state.official.t - state.commentary.t
  assert.ok(Math.abs(skew(before) - 3) < .55, JSON.stringify(before))
  assert.ok(await page.evaluate(() => window.halfSeconds > 0), 'media work resumed')
  const theater = page.locator('main.theater')
  const showControls = async () => {
    if (await theater.getAttribute('data-chrome') === 'off') {
      const box = await theater.boundingBox()
      await page.touchscreen.tap(box.x + box.width * .4, box.y + box.height * .45)
    }
    await expect(theater).toHaveAttribute('data-chrome', 'on')
  }
  await showControls()
  await page.getByRole('button', { name: '自动对齐', exact: true }).tap()
  await expect(page.locator('.capsule-caption')).toHaveText('已对齐', { timeout: 36000 })
  const after = await stats()
  assert.ok(Math.abs(skew(after)) < .35, JSON.stringify(after))
  await showControls()
  await page.getByRole('button', { name: '回退 10 秒', exact: true }).tap()
  await expect.poll(async () => {
    const next = await stats()
    return after.official.t - next.official.t > 6 && after.commentary.t - next.commentary.t > 6
      && Math.abs(skew(next)) < .4
  }, { timeout: 9000 }).toBe(true)
  assert.ok(await video('official').evaluate((v, old) => v === old, original))
  assert.deepEqual(errors, [])
  console.log('Power saver paused and resumed both videos and screen lock; touch sync skew '
    + skew(before).toFixed(3) + ' s → ' + skew(after).toFixed(3) + ' s; aligned rewind passed')
} finally {
  await browser?.close()
  if (child.exitCode === null && child.signalCode === null) {
    const stopped = once(child, 'exit')
    child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
    try { await stopped } finally { clearTimeout(timer) }
  }
  await rm(profile, { recursive: true, force: true })
}
