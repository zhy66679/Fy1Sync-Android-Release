/**
 * Real Android host + renderer, cold Chromium contexts with a synthetic
 * returning-user profile. FY1_OLD_RUNTIME optionally enables alternating pairs.
 * Measures navigation -> painted, touch-ready intake, NOT APK launch time/FPS.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect } from '@playwright/test'

const current = process.env.FY1_TEST_RUNTIME
const previous = process.env.FY1_OLD_RUNTIME
const screenshots = process.env.FY1_TEST_SCREENSHOTS
const rounds = Number(process.env.FY1_STARTUP_PAIRS ?? 7)
const probes = ['getWindowState', 'getStreamSessions', 'getEnhancedPip', 'getEmbeddedLogin',
  'getDanmakuFeatures', 'getDouyuLiveNotifications', 'listDouyuAccounts', 'getDouyuTasks']
const errors = []
const browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'] })
const phone = [390, 844]

async function test(runtime, [width, height], run) {
  const folder = await mkdtemp(path.join(tmpdir(), 'fy1-open-'))
  const store = path.join(folder, 'android-settings')
  await mkdir(store, { mode: 0o700 })
  await writeFile(path.join(store, 'onboarding.v1.json'), '{"version":1,"status":"completed"}')
  await writeFile(path.join(store, 'player.v1.json'), '{"androidAccent":"#91CBFF"}')
  const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
  const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
  const child = spawn(process.execPath, [host], {
    env: { ...process.env, FY1_LOCAL_WEB: web, FY1_LOCAL_DATA: folder },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let page
  try {
    const [entry] = await Promise.race([once(createInterface(child.stdout), 'line'),
      once(child, 'exit').then(() => { throw Error('Android local service failed to start') })])
    const viewport = { width, height }
    page = await browser.newPage({ viewport, screen: viewport, hasTouch: true, isMobile: true })
    page.setDefaultTimeout(10000)
    page.on('pageerror', e => errors.push(e.message))
    return await run(page, entry)
  } finally {
    await page?.close()
    if (child.exitCode === null && !child.signalCode) {
      const done = once(child, 'exit')
      const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
      child.kill()
      try { await done } finally { clearTimeout(deadline) }
    }
    await rm(folder, { recursive: true, force: true })
  }
}

function watchIntake() {
  const hittable = el => {
    if (!el || el.disabled || el.readOnly) return false
    const r = el.getBoundingClientRect()
    return r.height > 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  }
  let last = false
  function next() {
    const ready = hittable(document.querySelector('.intake input[aria-label="直播间链接"]'))
      && hittable(document.querySelector('[data-config-dock="intake"] button'))
    if (ready && last) { window.intakeAt = performance.now(); return }
    last = ready
    requestAnimationFrame(next)
  }
  requestAnimationFrame(next)
}
const input = page => page.locator('.intake input[aria-label="直播间链接"]')
async function hydration(page, entry) {
  // Hold individual responses after the real host has sent them. No simulated
  // latency here: success depends on the ordering, not the test machine speed.
  await page.addInitScript(() => {
    const releases = window.releases = {}
    const methods = window.methods = []
    const request = window.fetch
    window.fetch = async (url, options) => {
      if (url !== '/mobile/invoke') return request(url, options)
      const { method } = JSON.parse(options.body)
      methods.push(method)
      if (method === 'resolve' || method === 'switchQuality') return Response.json({ ok: false, code: 'test-only' })
      const response = await request(url, options)
      if (!['getAndroidSettings', 'setAndroidDecoderSupport', 'setAndroidFavoritesForeground'].includes(method))
        return response
      const data = await response.json()
      await new Promise(resolve => { releases[method] = resolve })
      return Response.json(data)
    }
  })
  await page.goto(entry, { waitUntil: 'commit' })
  await page.waitForFunction(() => Object.keys(window.releases).length === 3
    && performance.getEntriesByType('resource').some(r => r.name.includes('/assets/render-') && r.name.endsWith('.js')))
  await expect(page.locator('[data-android-opening]')).toBeVisible()
  await expect(page.locator('.studio')).toHaveCount(0)
  await page.evaluate(() => window.releases.getAndroidSettings())
  await expect(input(page)).toBeVisible()
  await expect(page.locator('[data-android-opening]')).toHaveCount(0)
  assert.equal(await page.evaluate(() => location.hash), '')
  assert.equal(await page.locator('.studio').evaluate(el => getComputedStyle(el).getPropertyValue('--android-accent').trim()), '#91CBFF')
  await page.evaluate(() => {
    window.choices = Promise.all(['resolve', 'switchQuality'].map(m => window.streamSyncer.invoke(m, {})))
  })
  assert.deepEqual(await page.evaluate(() => window.methods.filter(m => ['resolve', 'switchQuality'].includes(m))), [])
  await page.evaluate(() => { window.releases.setAndroidDecoderSupport(); return window.choices })
  assert.deepEqual(await page.evaluate(() => window.methods.filter(m => ['resolve', 'switchQuality'].includes(m))), ['resolve', 'switchQuality'])
  await page.evaluate(() => window.releases.setAndroidFavoritesForeground())

  // A newly implemented host capability must not be masked by the fast path.
  const url = new URL(entry)
  for (const method of probes) {
    const host = await fetch(url.origin + '/mobile/invoke', {
      method: 'POST', body: JSON.stringify({ method }),
      headers: { 'content-type': 'application/json', 'x-fy1-capability': new URLSearchParams(url.hash.slice(1)).get('fy1-cap') },
    }).then(r => r.json())
    assert.equal(host.code, 'not-available', method)
    assert.deepEqual(await page.evaluate(m => window.streamSyncer.invoke(m), method), host, method)
  }
  assert.deepEqual(await page.evaluate(list => window.methods.filter(m => list.includes(m)), probes), [])
  console.log('Bootstrap, private state, decoder ordering, foreground independence and Android probe parity passed.')
}

const sample = async (page, entry) => {
  await page.addInitScript(watchIntake)
  await page.goto(entry, { waitUntil: 'commit' })
  await page.waitForFunction(() => !!window.intakeAt)
  await input(page).tap()
  await expect(input(page)).toBeFocused()
  return page.evaluate(async () => {
    await document.fonts.ready
    const resources = performance.getEntriesByType('resource')
    const assets = resources.filter(r => new URL(r.name).pathname.startsWith('/assets/'))
    return {
      intakeMs: Math.round(window.intakeAt),
      assets: assets.length, bytes: assets.reduce((sum, r) => sum + r.decodedBodySize, 0),
      fonts: assets.filter(r => r.name.endsWith('.woff2')).length,
      calls: resources.filter(r => r.name.endsWith('/mobile/invoke')).length,
    }
  })
}

async function alternate() {
  const results = { before: [], after: [] }
  const runs = previous ? ['before', 'after'] : ['after']
  for (let i = 0; i <= (previous ? rounds : 1); i++) {
    for (const version of i % 2 ? runs.slice().reverse() : runs) {
      const row = await test(version === 'after' ? current : previous, phone, sample)
      if (version === 'after') assert.ok(row.fonts <= 2)
      if (i) results[version].push(row) // one unreported warm-up pair
    }
  }
  for (const version of runs) {
    const rows = results[version]
    const times = rows.map(r => r.intakeMs)
    const sorted = times.slice().sort((a, b) => a - b)
    console.log(version, { ...rows[0], medianMs: sorted[Math.floor(times.length / 2)], samplesMs: times })
  }
}

async function viewports() {
  if (!screenshots) return
  await mkdir(screenshots, { recursive: true })
  for (const [version, runtime] of [['before', previous], ['after', current]]) {
    if (!runtime && version === 'before') continue
    for (const size of [[320, 680], phone, [1280, 854]]) {
      await test(runtime, size, async (page, entry) => {
        await page.goto(entry)
        await expect(input(page)).toBeVisible()
        await page.evaluate(() => document.fonts.ready)
        assert.deepEqual(await page.evaluate(() => {
          const issues = []
          for (const item of document.querySelectorAll('.intake-title,.intake-find,.intake-brand,[data-config-dock="intake"] button')) {
            const rect = item.getBoundingClientRect()
            if (rect.x < -1 || rect.right > innerWidth + 1 || item.scrollWidth > item.clientWidth + 1)
              issues.push(item.innerText)
          }
          return issues
        }), [])
        await page.screenshot({ path: path.join(screenshots, version + '-' + size[0] + '.png') })
      })
    }
  }
}
try {
  await test(current, phone, hydration)
  await alternate()
  await viewports()
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
