/** The real Android bridge and two local live streams; no third-party network. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-player-notice-'))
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
    executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'],
  })
  for (const [width, height] of [[360, 320], [820, 340], [390, 844], [1280, 800]]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
    if (width !== 820) await page.addInitScript(() => {
      Element.prototype.requestFullscreen = () => Promise.reject(new Error('测试全屏接口不可用'))
    })
    await page.goto(url)
    const guide = page.getByRole('button', { name: '跳过引导', exact: true })
    if (await guide.isVisible()) await guide.tap()
    const intake = page.getByRole('dialog', { name: '添加直播间' })
    const field = intake.getByRole('textbox', { name: '直播间链接' })
    const media = '/test-sources/motion-live/index.m3u8'
    await field.fill(media)
    await intake.getByRole('button', { name: '添加', exact: true }).tap()
    await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
    const video = page.locator('video.media-element[data-role=official]')
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(20)
    const chip = page.locator('.chip[data-role="commentary"]')
    await chip.tap()
    const source = page.getByRole('dialog', { name: '解说片源', exact: true })
    await source.getByRole('textbox', { name: '解说链接' }).fill(media)
    await source.getByRole('button', { name: '载入', exact: true }).tap()
    const rack = page.getByRole('region', { name: '通知栏' })
    await expect(rack.locator('.toast').filter({ hasText: '已载入' })).toHaveCount(2)
    assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
    await expect(source).toBeHidden()
    const scrub = page.getByRole('slider', { name: '播放进度' })
    const checkClear = async () => {
      await expect(rack).toBeVisible()
      const notice = await rack.boundingBox()
      assert.ok(notice && notice.height > 20, 'notices must remain available')
      assert.ok(notice.width <= 301 && Math.abs(notice.x + notice.width / 2 - width / 2) <= 2,
        'playback notifications are compact and centered')
      const track = await scrub.boundingBox()
      assert.ok(notice.y + notice.height <= track.y + 1,
        `notice rack bottom ${notice.y + notice.height} overlaps scrubber at ${track.y}`)
      const { x, y, width: trackWidth, height: trackHeight } = track
      for (const fraction of [0.1, 0.5, 0.9]) {
        const outside = await scrub.evaluate((el, [px, py]) => {
          const hit = document.elementFromPoint(px, py)
          return el.contains(hit) ? '' : hit?.outerHTML.slice(0, 200) ?? 'no hit element'
        }, [x + fraction * trackWidth, y + trackHeight / 2])
        assert.equal(outside, '', 'nothing can intercept the scrubber')
      }
      return track
    }
    await checkClear()
    const full = page.getByRole('button', { name: '全屏', exact: true })
    await full.tap()
    if (width === 820) {
      await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true)
      const duplicates = rack.locator('[data-presentation="source-ready"]')
      await expect(duplicates).toHaveCount(2)
      for (const card of await duplicates.all()) await expect(card).toBeHidden()
      await page.evaluate(() => {
        document.exitFullscreen = () => Promise.reject(new Error('测试退出全屏接口不可用'))
      })
      const cinema = page.locator('main.theater')
      await expect(cinema).toHaveAttribute('data-chrome', 'off', { timeout: 5500 })
      await page.touchscreen.tap(width / 2, height / 2)
      await page.getByRole('button', { name: '退出全屏', exact: true }).tap()
    }
    const failed = rack.getByRole('alert').filter({ hasText: '无法切换全屏' })
    await expect(failed).toBeVisible()
    if (process.env.FY1_LAYOUT_SHOTS)
      await page.screenshot({ path: path.join(process.env.FY1_LAYOUT_SHOTS, `notice-${width}x${height}.png`) })
    if (width === 360) {
      assert.ok(await rack.evaluate(el => el.scrollHeight > el.clientHeight), 'short window keeps stacked notices scrollable')
      const first = rack.locator('.toast').filter({ hasText: '已载入' }).first()
      await first.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      const box = await rack.boundingBox()
      const firstBox = await first.boundingBox()
      assert.ok(firstBox.y >= box.y - 1 && firstBox.y + firstBox.height <= box.y + box.height + 1,
        'stacked success notices remain readable by scrolling: ' + JSON.stringify({ box, firstBox }))
    }
    const track = await checkClear()
    const before = await video.evaluate(v => v.currentTime)
    const cdp = await page.context().newCDPSession(page)
    const touch = (type, ratio) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: ratio === undefined
      ? [] : [{ x: Math.round(track.x + track.width * ratio), y: Math.round(track.y + track.height / 2) }] })
    await touch('touchStart', 0.75)
    for (const ratio of [0.65, 0.53, 0.43, 0.25]) await touch('touchMove', ratio)
    await expect(page.locator('.android-timeline-preview')).toBeVisible()
    await touch('touchEnd')
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeLessThan(before - 5)
    /* The dismiss button must stay usable even after the rack was scrolled. */
    await failed.getByRole('button', { name: '关闭全屏错误提示' }).tap()
    await expect(failed).toHaveCount(0)
    await page.close()
    console.log(`${width}×${height}: centered notices, dismissible error and touch scrubbing${width === 820 ? '; fullscreen suppresses duplicate load notices' : ''}`)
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
