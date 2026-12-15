/**
 * FY1_TEST_RUNTIME=<unpacked assets/runtime> FY1_CHROME=<chromium> node android-port/page-zoom-smoke.mjs
 * Place the usual motion-live HLS fixture under web/test-sources. This tests
 * Chromium touch emulation; it does not measure Android OS magnification or
 * replace an upgrade and gesture check on a physical phone/tablet WebView.
 */
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'

const packed = process.env.FY1_TEST_RUNTIME
const web = path.resolve(process.env.FY1_TEST_WEB ?? (packed ? path.join(packed, 'web') : 'dist/android-original-ui'))
const host = path.resolve(packed ? path.join(packed, 'host/host.js') : 'dist/android-host/host.js')
const data = await mkdtemp(path.join(tmpdir(), 'fy1-page-zoom-'))
await mkdir(path.join(data, 'android-settings'))
await writeFile(path.join(data, 'android-settings/onboarding.v1.json'), '{"version":1,"status":"completed"}')
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: web },
  stdio: ['ignore', 'pipe', 'inherit'],
})

function gestures(page, cdp) {
  const send = (type, touchPoints = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  return {
    async spread(x, y, radius) {
      const points = d => [{ id: 1, x: x - d, y }, { id: 2, x: x + d, y }]
      await send('touchStart', points(24))
      for (let step = 1; step <= 10; step++) {
        await send('touchMove', points(24 + (radius - 24) * step / 10))
        await page.waitForTimeout(17)
      }
      await send('touchEnd')
    },
    async swipeUp(x, y, distance) {
      const point = value => [{ id: 1, x, y: value }]
      await send('touchStart', point(y))
      for (let step = 1; step <= 10; step++) {
        await send('touchMove', point(y - distance * step / 10))
        await page.waitForTimeout(17)
      }
      // Avoid consuming the next tap to cancel native inertial scrolling.
      await page.waitForTimeout(180)
      await send('touchEnd')
    },
    async doubleTap(x, y) {
      await page.touchscreen.tap(x, y)
      await page.waitForTimeout(80)
      await page.touchscreen.tap(x, y)
    },
  }
}

async function checkZoom(page, label, gesture) {
  const before = await page.evaluate(() => {
    const viewport = window.visualViewport
    const scales = [viewport.scale]
    const sample = () => scales.push(viewport.scale)
    viewport.addEventListener('resize', sample)
    window.__readZoomSample = () => {
      viewport.removeEventListener('resize', sample)
      sample()
      return { min: Math.min(...scales), max: Math.max(...scales), width: viewport.width }
    }
    return { width: viewport.width, scale: viewport.scale }
  })
  assert.equal(before.scale, 1, label + ' initial scale')
  await gesture()
  await page.waitForTimeout(330)
  const after = await page.evaluate(() => window.__readZoomSample())
  assert.equal(after.max, 1, label + ' page was magnified')
  assert.equal(after.min, 1, label + ' page shrank')
  assert.ok(Math.abs(after.width - before.width) < 1, label + ' changed viewport width')
}

// A deterministic long *Douyu* list for the scroll check. No provider traffic.
const items = Array.from({ length: 26 }, (_, i) => {
  const roomId = String(83000 + i)
  return { id: 'douyu:' + roomId, roomId, nickname: '触控测试 ' + i, platform: 'douyu', status: 'live',
    url: 'https://www.douyu.com/' + roomId, title: '本地测试' }
})

let browser
try {
  const [url] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') })])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] })

  for (const [width, height] of [[390, 844], [844, 390], [1280, 854], [854, 1280]]) {
    const page = await browser.newPage({ viewport: { width, height }, screen: { width, height },
      hasTouch: true, isMobile: true, deviceScaleFactor: width >= 854 ? 2 : 2.5 })
    page.setDefaultTimeout(8000)
    const problems = []
    page.on('pageerror', error => problems.push(error.name))
    const { spread, swipeUp, doubleTap } = gestures(page, await page.context().newCDPSession(page))

    // Require a working two-finger gesture, not a no-op driver or a script
    // that sets the scale directly and bypasses browser gesture restrictions.
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><body>Control</body>')
    await spread(width / 2, height / 2, 138)
    await expect.poll(() => page.evaluate(() => visualViewport.scale)).toBeGreaterThan(1.3)
    await page.route('**/mobile/invoke', route => {
      const { method } = route.request().postDataJSON()
      if (method !== 'searchLiveRooms') return route.continue()
      return route.fulfill({ json: { ok: true, value: { items,
        platforms: [{ platform: 'douyu', ok: true, count: items.length }] } } })
    })
    await page.goto(url)
    const dialog = name => page.getByRole('dialog', { name, exact: true })
    const button = (scope, name) => scope.getByRole('button', { name, exact: true })
    const home = dialog('添加直播间')
    await expect(home).toBeVisible()
    await checkZoom(page, 'home', () => spread(width / 2, height / 2, 138))
    await home.getByRole('radio', { name: /^解说/ }).tap()
    await button(home, '搜索直播间').tap()
    const search = dialog('搜索直播间')
    await expect(search.getByText('载入到「解说」', { exact: true })).toBeVisible()
    const tab = name => search.getByRole('tab', { name, exact: true })
    await tab('抖音').tap()
    const field = search.getByRole('searchbox')
    await field.tap()
    await field.fill('金铲铲')
    const title = search.locator('.android-section-title')
    await title.scrollIntoViewIfNeeded()
    const heading = await title.boundingBox()
    const tx = heading.x + heading.width / 2
    const ty = heading.y + heading.height / 2
    await checkZoom(page, 'Douyin search sheet', () => spread(tx, ty, 125))
    await checkZoom(page, 'Douyin double tap', () => doubleTap(tx, ty))
    await expect(field).toHaveValue('金铲铲')
    await expect(tab('抖音')).toHaveAttribute('aria-selected', 'true')
    await tab('斗鱼').tap()
    await field.fill('触控测试')
    await button(search, '搜索').tap()
    await expect(search.locator('.search-card')).toHaveCount(items.length)
    const scroller = search.locator('.search-sheet-body')
    const bounds = await scroller.boundingBox()
    const top = () => scroller.evaluate(el => el.scrollTop)
    const start = await top()
    await swipeUp(bounds.x + bounds.width * .55, bounds.y + bounds.height * .85, bounds.height * .5)
    await expect.poll(top).toBeGreaterThan(start + 35)
    await button(search, '关闭').tap()
    await expect(search).toBeHidden()

    await home.getByRole('radio', { name: /^画面/ }).tap()
    await home.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion-live/index.m3u8')
    await button(home, '添加').tap()
    await button(home, '开始观看').tap()
    const video = page.locator('video.media-element[data-role=official]')
    const time = () => video.evaluate(v => v.currentTime)
    await expect.poll(time, { timeout: 15000 }).toBeGreaterThan(20)
    const originalVideo = await video.elementHandle()
    const theater = page.locator('main.theater')
    for (const fullscreen of [false, true]) {
      if (fullscreen) {
        await button(page, '全屏').tap()
        await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
        await expect(theater).toHaveAttribute('data-chrome', 'off')
      }
      const box = await theater.boundingBox()
      const x = box.x + box.width * .45
      const y = box.y + box.height * .41
      const before = await time()
      const previousChrome = await theater.getAttribute('data-chrome')
      await checkZoom(page, fullscreen ? 'fullscreen video' : 'inline video', () => spread(x, y, 125))
      if (previousChrome === 'off') await expect(theater).toHaveAttribute('data-chrome', 'off', { timeout: 200 })
      const toggle = async state => {
        await page.touchscreen.tap(x, y)
        await expect(theater).toHaveAttribute('data-chrome', state, { timeout: 750 })
      }
      if (await theater.getAttribute('data-chrome') === 'off') await toggle('on')
      await toggle('off')
      await toggle('on')
      await expect.poll(time).toBeGreaterThan(before)
      assert.ok(await video.evaluate((v, previous) => v === previous && !v.paused, originalVideo))
    }
    assert.deepEqual(problems, [])
    console.log(width + '×' + height + ': pinch control works; home / Douyin / inline / fullscreen stay at 1×; keyword, single-finger scroll, controls and HLS playback passed')
    await page.close()
  }
} finally {
  await browser?.close()
  if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit')
    const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
    child.kill()
    try { await ended } finally { clearTimeout(deadline) }
  }
  await rm(data, { recursive: true, force: true })
}
