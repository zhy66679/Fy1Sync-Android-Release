import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-android-controls-'))
const runtime = process.env.FY1_TEST_RUNTIME
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: web },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  const [entry] = await Promise.race([
    once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('host startup failed') }),
  ])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'], headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await page.goto(entry, { waitUntil: 'domcontentloaded' })
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  // This test always starts with a fresh profile. The first-run card can
  // mount after DOMContentLoaded and otherwise intercept landscape taps.
  await skip.tap({ timeout: 6000 })
  const dialog = page.getByRole('dialog', { name: '添加直播间' })
  await dialog.getByRole('radio', { name: /^画面/ }).tap()
  await dialog.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion-live/index.m3u8')
  await dialog.getByRole('button', { name: '添加', exact: true }).tap()
  const video = page.locator('video.media-element[data-role=official]')
  const currentTime = () => video.evaluate(v => v.currentTime)
  await expect.poll(currentTime, { timeout: 15000 }).toBeGreaterThan(20)
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: '开始观看', exact: true }).tap()
  const theater = page.locator('main.theater')
  const playingElement = await video.elementHandle()
  const checkLandscapeVideo = async () => {
    const layout = await video.evaluate((el, first) => ({
      sameElement: el === first, fit: getComputedStyle(el).objectFit, immersive: !!document.fullscreenElement,
    }), playingElement)
    assert.deepEqual(layout, { sameElement: true, fit: 'contain', immersive: false })
    assert.deepEqual(await video.boundingBox(), await theater.boundingBox(),
      'ordinary landscape: overlay buttons must not shrink the contained video')
  }

  const button = name => page.getByRole('button', { name, exact: true })
  const shot = async name => {
    if (process.env.FY1_LAYOUT_SHOTS)
      await page.screenshot({ path: path.join(process.env.FY1_LAYOUT_SHOTS, name + '.png') })
  }
  const back = async () => assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  const tools = page.getByRole('dialog', { name: '播放工具', exact: true })
  const frame = async () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const inspect = async (width, height) => {
    await page.setViewportSize({ width, height })
    if (await theater.getAttribute('data-chrome') === 'off') {
      await page.touchscreen.tap(Math.round(width / 2), Math.round(height / 2))
    }
    await expect(theater).toHaveAttribute('data-chrome', 'on')
    await frame()
    if (width > height) await checkLandscapeVideo()
    await shot('player-' + width)
    const geometry = await page.evaluate(() => {
      const els = document.querySelectorAll('.topbar button, .dock button, .dock input[type="range"]')
      const visible = [...els].filter(el => !el.closest('.pop') && el.getClientRects().length)
      return visible.map(el => {
        const { x, y, width, height } = el.getBoundingClientRect()
        const label = el.getAttribute('aria-label') || el.textContent
        return { label, x, y, width, height,
          hit: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)) }
      })
    })
    for (const item of geometry) {
      assert.ok(item.x >= -0.5 && item.y >= -0.5 && item.x + item.width < width + 0.5
        && item.y + item.height < height + 0.5, 'clipped: ' + JSON.stringify(item))
      assert.ok(item.width >= 43.9 && item.height >= 43.9, 'tiny: ' + JSON.stringify(item))
      assert.ok(item.hit, 'obscured: ' + JSON.stringify(item))
    }
    const primary = geometry.filter(item => /^(暂停|回退 10 秒|追新，回到直播|全屏|更多)$/.test(item.label))
    assert.equal(primary.length, 5)
    // Tablet play/pause is intentionally taller than its siblings. Compare
    // centerlines so unequal touch targets are not mistaken for wrapped rows.
    const centers = primary.map(item => item.y + item.height / 2)
    assert.ok(Math.max(...centers) - Math.min(...centers) <= 3, 'single transport row: ' + JSON.stringify(primary))
    await expect(theater.locator('[data-config-dock], .android-player-config')).toHaveCount(0)
    const bottomGap = height - Math.max(...primary.map(control => control.y + control.height))
    assert.ok(bottomGap >= -1 && bottomGap < 48, 'unexpected project-row reserve: ' + bottomGap)
    const scrub = geometry.find(item => item.label === '播放进度')
    assert.ok(scrub.width >= 150)
    const status = await page.locator('.android-timeline-status').boundingBox()
    assert.ok(status.x > scrub.x + scrub.width, 'time text must not cover slider')
    await button('更多').tap()
    await expect(tools).toBeVisible()
    await tools.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished.catch(() => {}))))
    const box = await tools.boundingBox()
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 0.5 && box.y + box.height <= height + 0.5)
    assert.ok(await tools.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'no horizontal sheet overflow')
    await shot('player-tools-' + width)
    await expect(tools.getByRole('button', { name: /好友同步|赛程|静音/ })).toHaveCount(0)
    await expect(tools.getByRole('button', { name: '设置', exact: true })).toBeVisible()
    await expect(button('声音')).toBeEnabled()
    await back()
    await expect(tools).toBeHidden()
    console.log(width + '×' + height + ': main hit targets ' + geometry.length + ', scrub ' + scrub.width + ', tools + Back')
  }
  for (const [width, height] of [[320, 680], [360, 320], [390, 844], [430, 900], [700, 360], [820, 340], [960, 1280], [1280, 800]]) {
    await inspect(width, height)
  }
  for (const name of ['搜索直播间', '收藏直播间']) {
    await button('更多').tap()
    await tools.getByRole('button', { name, exact: true }).tap()
    const modal = page.getByRole('dialog', { name, exact: true })
    await expect(modal).toBeVisible()
    await expect(tools).toBeHidden()
    await back()
    await expect(modal).toBeHidden()
    await expect(tools).toBeVisible()
    await back()
    await expect(tools).toBeHidden()
  }
  await button('全屏').tap()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
  await expect(page.locator('.android-playback-network')).toBeHidden()
  await expect(theater).toHaveAttribute('data-chrome', 'off')
  const fullBox = await theater.boundingBox()
  await page.touchscreen.tap(Math.round(fullBox.x + fullBox.width / 2), Math.round(fullBox.y + fullBox.height / 2))
  await expect(theater).toHaveAttribute('data-chrome', 'on')
  await expect(page.locator('.android-playback-network')).toBeVisible()
  await expect(page.locator('[data-config-dock="player"]')).toHaveCount(0)
  await button('更多').tap()
  await expect(tools).toBeVisible()
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer(true)), true)
  await expect(tools).toBeHidden()
  // A native fullscreen host must receive false to dismiss its own view.
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer(true)), false)
  assert.ok(await page.evaluate(() => !!document.fullscreenElement))
  await back()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
  await expect(theater).toHaveAttribute('data-chrome', 'off', { timeout: 9500 })
  console.log('Search, favorites, and nested More → Back → fullscreen → Back → auto-hide passed')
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
