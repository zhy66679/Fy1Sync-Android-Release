/** Real Chromium UI + Android host. The upstream HTTPS CDN responses are controlled fixtures. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = await mkdtemp(path.join(tmpdir(), 'fy1-playback-network-'))
const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : path.resolve('dist/android-host/host.js')
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
const preload = fileURLToPath(new URL('./playback-network-fixture.mjs', import.meta.url))
const fixtures = process.env.FY1_TEST_NETWORK_FIXTURES
assert.ok(fixtures && path.isAbsolute(fixtures), 'Generate fixtures with make-playback-network-fixture.sh')
const child = spawn(process.execPath, ['--import', preload, host], {
  env: { ...process.env, FY1_LOCAL_DATA: root, FY1_LOCAL_WEB: web,
    FY1_LOCAL_FFMPEG: process.env.FY1_TEST_FFMPEG ?? '/usr/bin/ffmpeg' },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser

try {
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw new Error('local server failed to start') }),
  ])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'], headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  let statsRequests = 0
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/mobile/invoke')
      && request.postDataJSON()?.method === 'getAndroidPlaybackNetwork') statsRequests++
  })
  await page.goto(url)
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  if (await skip.isVisible()) await skip.tap()
  const intake = page.getByRole('dialog', { name: '添加直播间' })
  await intake.getByRole('textbox', { name: '直播间链接' }).fill('https://playback.example.org/master.m3u8')
  await intake.getByRole('button', { name: '添加', exact: true }).tap()
  const video = page.locator('video.media-element[data-role=official]')
  await expect.poll(() => video.evaluate(v => v.videoHeight), { timeout: 25000 }).toBe(288)
  if (await intake.isVisible()) await intake.getByRole('button', { name: '开始观看', exact: true }).tap()

  if (process.env.FY1_CHECK_PLAYER_LAYOUT === '1') {
    const originalVideo = await video.elementHandle()
    const touchMatrix = [[320, 680], [390, 844], [844, 390], [960, 1280], [1280, 800], [390, 844]]
    for (const [width, height] of touchMatrix) {
      await page.setViewportSize({ width, height })
      const theater = page.locator('main.theater')
      const more = page.getByRole('button', { name: '更多', exact: true })
      if (!await more.isVisible()) {
        const box = await theater.boundingBox()
        await theater.tap({ position: { x: Math.round(box.width / 2), y: Math.round(box.height / 2) } })
      }
      const actions = [
        page.locator('button.play').and(page.getByRole('button', { name: /^(播放|暂停)$/ })),
        page.getByRole('button', { name: '回退 10 秒', exact: true }),
        page.getByRole('button', { name: /追新/ }),
        page.getByRole('button', { name: '全屏', exact: true }), more,
      ]
      const boxes = await Promise.all(actions.map(async control => {
        await expect(control).toBeVisible()
        const box = await control.boundingBox()
        assert.ok(box && box.width >= 43 && box.height >= 43 && box.x >= -1 && box.y >= -1
          && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
          `usable control at ${width}×${height}: ${JSON.stringify(box)}`)
        return box
      }))
      assert.ok(boxes.every(box => box.y + box.height / 2 >= height * .56),
        `transport commands stay in the lower portion of ${width}×${height}`)
      for (let i = 0; i < boxes.length; ++i) for (let j = i + 1; j < boxes.length; ++j) {
        const a = boxes[i], b = boxes[j]
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
        assert.ok(overlapX <= 1 || overlapY <= 1, `transport click areas cannot overlap at ${width}×${height}`)
      }
      assert.ok(await video.evaluate((current, old) => current === old && current.videoHeight === 288, originalVideo),
        'reflow must not replace or reload the playing stream')
      if (process.env.FY1_LAYOUT_SHOTS && [320, 960, 1280].includes(width)) await page.screenshot({
        path: path.join(process.env.FY1_LAYOUT_SHOTS, `controls-${width}x${height}.png`)
      })
      console.log(`Player touch geometry OK at ${width}×${height}`)
    }
    await page.getByRole('button', { name: '更多', exact: true }).tap()
    await expect(page.getByRole('slider', { name: '解说音量' })).toBeVisible()
    assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
    await expect(page.getByRole('slider', { name: '解说音量' })).toBeHidden()
  }

  const theater = page.locator('main.theater')
  const pictureTap = async () => {
    const point = await theater.evaluate(node => {
      const b = node.getBoundingClientRect()
      for (const y of [.43, .36, .32, .52, .28, .58]) for (const x of [.48, .65, .35, .22, .8]) {
        const left = Math.round(b.width * x), top = Math.round(b.height * y)
        const hit = document.elementFromPoint(b.left + left, b.top + top)
        if (hit?.matches('.theater, .streams-stage, .streams-primary, .theater-main, .theater-main .media-element, .danmaku-stage, .danmaku-stage .danmaku-item')) {
          return { x: b.left + left, y: b.top + top }
        }
      }
      return null
    })
    assert.ok(point, 'touch test must hit free picture/glass, not an interactive timeline or control')
    await page.touchscreen.tap(point.x, point.y)
  }
  const showChrome = async () => {
    if (await theater.getAttribute('data-chrome') !== 'on') await pictureTap()
    await expect(theater).toHaveAttribute('data-chrome', 'on', { timeout: 900 })
  }
  if (process.env.FY1_CHECK_STATS === '1') {
    const stats = page.getByRole('status', { name: '播放网络', exact: true })
    await showChrome()
    await expect(stats).toBeVisible()
    await expect(stats.locator('[data-metric=download]')).toContainText(/[1-9][\d.]*\s*(?:Mb|kb|MB|KB)/, { timeout: 2500 })
    await expect(stats.locator('[data-metric=bandwidth]')).toContainText(/[1-9][\d.]*\s*(?:Mb|kb)/, { timeout: 2500 })
    const meterBox = await stats.boundingBox()
    const playingBox = await video.boundingBox()
    assert.ok(meterBox && playingBox && meterBox.x >= playingBox.x - 1
      && meterBox.x + meterBox.width <= playingBox.x + playingBox.width + 1, 'network readout fits phone width')
    if (process.env.FY1_METER_SCREENSHOT) await page.screenshot({ path: process.env.FY1_METER_SCREENSHOT })
    const verifyCleanAndResume = async () => {
      await showChrome()
      await expect(stats).toBeVisible()
      await pictureTap()
      await expect(theater).toHaveAttribute('data-chrome', 'off', { timeout: 900 })
      await expect(stats).toBeHidden()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      const hiddenRequests = statsRequests
      const before = await video.evaluate(v => v.currentTime)
      await page.waitForTimeout(2250)
      assert.equal(statsRequests, hiddenRequests, 'clean picture must stop in-app network sampling')
      assert.ok(await video.evaluate(v => v.currentTime) > before + 0.5, 'video continues while controls are hidden')
      await pictureTap()
      await expect(theater).toHaveAttribute('data-chrome', 'on', { timeout: 900 })
      await expect(stats).toBeVisible()
      await expect.poll(() => statsRequests, { timeout: 900 }).toBeGreaterThan(hiddenRequests)
    }
    await verifyCleanAndResume()
    if (process.env.FY1_CHECK_SHORT_METER === '1') {
      await page.setViewportSize({ width: 390, height: 340 })
      await showChrome()
      await expect(stats).toBeVisible()
      await verifyCleanAndResume()
    }
    await page.setViewportSize({ width: 844, height: 390 })
    await showChrome()
    await verifyCleanAndResume()
    await page.getByRole('button', { name: '全屏', exact: true }).tap()
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement), { timeout: 5000 }).toBe(true)
    await verifyCleanAndResume()
    await page.evaluate(() => document.exitFullscreen())
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
    await page.setViewportSize({ width: 390, height: 844 })
    console.log('Visible chrome samples and displays network metrics in portrait, landscape and real fullscreen; clean picture hides and stops sampling without pausing video.')
  }

  const quality = page.getByRole('button', { name: '画面清晰度', exact: true })
  await showChrome()
  await quality.tap()
  const mislabeled = process.env.FY1_MISLABEL_QUALITY === '1'
  const panel = page.getByRole('dialog', { name: '画面清晰度' })
  if (mislabeled) {
    await expect(quality).toContainText('288p')
    await expect(panel.locator('[data-actual-resolution]')).toHaveText(/512×288/)
    await expect(panel.getByText(/档位标签（非实播）：1080p/)).toBeVisible()
    await expect(panel.getByText(/档位标称「1080p」，实播为 512×288/)).toBeVisible()
  }
  const options = page.getByRole('menuitemradio').filter({ hasText: mislabeled ? /1080p|720p/ : /288p|144p/ })
  await expect(options).toHaveCount(2)
  const low = page.getByRole('menuitemradio', { name: mislabeled ? /720p/ : /144p/ })
  const switched = page.waitForResponse(r => r.url().endsWith('/mobile/invoke') && r.request().method() === 'POST'
    && r.request().postDataJSON().method === 'switchQuality', { timeout: 25000 })
  await low.tap()
  const reply = await (await switched).json()
  assert.equal(reply.ok, true)
  assert.equal(reply.value.ok, true)
  await expect.poll(() => video.evaluate(v => v.videoHeight), { timeout: 18000 }).toBe(144)
  await expect(quality).toContainText('144p')
  if (mislabeled) {
    await quality.tap()
    await expect(panel.getByText(/档位标签（非实播）：720p/)).toBeVisible()
    await expect(panel.locator('[data-actual-resolution]')).toHaveText(/256×144/)
    await expect(panel.getByText(/档位标称「720p」，实播为 256×144/)).toBeVisible()
  }
  console.log('Two declared direct HLS qualities; touch changed decoded video 288p → 144p, and UI acknowledged actual quality.')
} finally {
  await browser?.close()
  if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit')
    const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
    child.kill()
    try { await ended } finally { clearTimeout(timer) }
  }
  await rm(root, { recursive: true, force: true })
}
