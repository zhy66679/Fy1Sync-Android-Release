/** Android inline and fullscreen picture taps through the real host and HLS player. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-fullscreen-touch-'))
// This smoke checks idle-hide and taps, not first-run tour overlays.
await mkdir(path.join(data, 'android-settings'))
await writeFile(path.join(data, 'android-settings/onboarding.v1.json'), '{"version":1,"status":"completed"}')
const runtime = process.env.FY1_TEST_RUNTIME
const web = path.resolve(process.env.FY1_TEST_WEB ?? (runtime ? path.join(runtime, 'web') : 'dist/android-original-ui'))
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: web },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  const [url] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') })])
  browser = await chromium.launch({
    executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium', headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'],
  })
  for (const [width, height] of [[869, 400], [1280, 800], [390, 844], [360, 320]]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true })
    const button = name => page.getByRole('button', { name, exact: true })
    await page.goto(url)
    const dialog = page.getByRole('dialog', { name: '添加直播间' })
    await dialog.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion-live/index.m3u8')
    await dialog.getByRole('button', { name: '添加', exact: true }).tap()
    const video = page.locator('video.media-element[data-role=official]')
    const time = () => video.evaluate(v => v.currentTime)
    await expect.poll(time, { timeout: 15000 }).toBeGreaterThan(20)
    if (await dialog.isVisible()) await button('开始观看').tap()
    const originalVideo = await video.elementHandle()
    const theater = page.locator('main.theater')
    const config = page.locator('[data-config-dock="player"]')
    await expect(config).toHaveCount(0)
    const chrome = async (state, timeout = 850) => {
      await expect(theater).toHaveAttribute('data-chrome', state, { timeout })
      await expect.poll(() => theater.locator('.dock,.topbar').evaluateAll(els =>
        els.map(el => Math.round(Number(getComputedStyle(el).opacity) * 100))),
      { timeout: 750 }).toEqual(state === 'off' ? [0, 0] : [100, 100])
      await expect(config).toHaveCount(0)
    }
    await chrome('on')
    const inline = await theater.boundingBox()
    // Compact windows have actual scrub controls near center and a short
    // load confirmation at the top. Tap video space beside them, not the UI.
    const ix = Math.round(inline.x + inline.width * (height <= 340 ? .065 : .32))
    const iy = Math.round(inline.y + inline.height * (height <= 340 ? .29 : .35))
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.matches(
      '.media-element,.theater-main,.danmaku-stage,.streams-primary'), [ix, iy]), true,
    'touch fixture must start on the picture')
    const tapInline = () => page.touchscreen.tap(ix, iy)
    // Tap the former bottom row while controls are hidden: it must only reveal them.
    const oldDockPoint = [inline.x + inline.width * .35, inline.y + inline.height - 32]
    await tapInline()
    await expect(theater).toHaveAttribute('data-chrome', 'off', { timeout: 350 })
    // A WebView may synthesize compatibility mouse activity after a touch.
    await page.mouse.move(ix, iy)
    await page.mouse.move(ix + 8, iy + 8)
    await chrome('off')
    await expect(theater.locator('.android-playback-network')).toBeHidden()
    await tapInline()
    await chrome('on')
    await tapInline()
    await chrome('off')
    await page.touchscreen.tap(...oldDockPoint)
    await chrome('on')
    await expect(page.locator('dialog[open]:has(.android-settings)')).toHaveCount(0)
    assert.equal(await video.evaluate(v => v.paused), false, 'inline reveal must not pause')
    if (width === 1280) {
      await button('更多').tap()
      await button('播放统计信息').tap()
      const hud = page.locator('.stats-hud')
      await expect(hud).toBeVisible()
      const besideHud = () => page.touchscreen.tap(inline.width * .73, inline.height * .42)
      await besideHud()
      await chrome('off')
      await expect(hud).toBeHidden()
      await besideHud()
      await chrome('on')
      await expect(hud).toBeVisible()
      await button('关闭播放统计信息').tap()
      await expect(hud).toBeHidden()
    }
    if (width === 390) {
      await button('暂停').tap()
      await expect.poll(() => video.evaluate(v => v.paused)).toBe(true)
      await tapInline()
      await chrome('off')
      await tapInline()
      await chrome('on')
      await theater.locator('.dock').getByRole('button', { name: '播放', exact: true }).tap()
      await expect.poll(() => video.evaluate(v => v.paused)).toBe(false)
    }
    console.log(`${width}×${height}: inline manual hide/reveal and no click-through passed`)
    await button('全屏').tap()
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
    await chrome('off')
    const hit = await theater.boundingBox()
    const x = Math.round(hit.x + hit.width * 0.32), y = Math.round(hit.y + hit.height * 0.44)
    const tapPicture = () => page.touchscreen.tap(x, y)
    const cdp = await page.context().newCDPSession(page)
    const touch = (type, px = x, py = y) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x: px, y: py }],
    })
    await page.mouse.move(x, y)
    await page.mouse.move(x + 8, y + 8)
    await chrome('off')
    await touch('touchStart')
    await touch('touchMove', x + 50, y)
    await touch('touchEnd')
    await chrome('off')
    await touch('touchStart')
    await page.waitForTimeout(550)
    await touch('touchEnd')
    await chrome('off')
    await tapPicture()
    await chrome('on')
    const pause = await button('暂停').boundingBox()
    await video.evaluate(v => {
      v.dataset.pictureClicks = '0'
      v.addEventListener('click', () => { v.dataset.pictureClicks = '1' }, { once: true })
    })
    await tapPicture()
    await chrome('off')
    await expect(video).toHaveAttribute('data-picture-clicks', '0')
    assert.equal(await video.evaluate(v => v.paused), false, 'hide tap must not activate the picture')

    await page.touchscreen.tap(Math.round(pause.x + pause.width / 2), Math.round(pause.y + pause.height / 2))
    await chrome('on')
    assert.equal(await video.evaluate(v => v.paused), false, 'touch through hidden control must not pause')
    if (width === 869) {
      await button('暂停').tap()
      await expect.poll(() => video.evaluate(v => v.paused)).toBe(true)
      await chrome('on')
      await tapPicture()
      await chrome('off')
      await tapPicture()
      await chrome('on')
      await button('播放').tap()
      await expect.poll(() => video.evaluate(v => v.paused)).toBe(false)
      await chrome('on')
      const slider = await page.getByRole('slider', { name: '播放进度' }).boundingBox()
      const before = await time()
      const sy = Math.round(slider.y + slider.height / 2)
      const point = fraction => Math.round(slider.x + slider.width * fraction)
      await touch('touchStart', point(.75), sy)
      for (const ratio of [.6, .5, .4, .33]) await touch('touchMove', point(ratio), sy)
      await expect(page.locator('.android-timeline-preview')).toBeVisible()
      await page.waitForTimeout(3450)
      await chrome('on')
      await touch('touchEnd')
      await expect.poll(time).toBeLessThan(before - 5)
      await chrome('on')
      await button('更多').tap()
      const tools = page.getByRole('dialog', { name: '播放工具' })
      await expect(tools).toBeVisible()
      await page.waitForTimeout(3450)
      await expect(tools).toBeVisible()
      await chrome('on')
      assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer(true)), true)
      await expect(tools).toBeHidden()
      await chrome('on')
      console.log('Paused tap, active drag, idle menu and Android Back all preserved fullscreen intent.')
    }
    await page.waitForTimeout(1200)
    await chrome('on')
    await chrome('off', 2700)
    await tapPicture()
    await chrome('on')
    await button('退出全屏').tap()
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
    await chrome('on')
    await expect(config).toHaveCount(0)
    assert.ok(await video.evaluate((current, previous) => current === previous, originalVideo))
    console.log(`${width}×${height}: clean entry, ignore swipe/hover/hold, toggle, idle hide and exit passed`)
    await page.close()
  }
} finally {
  await browser?.close()
  if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit')
    const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
    child.kill()
    try { await ended } finally { clearTimeout(timer) }
  }
  await rm(data, { recursive: true, force: true })
}
