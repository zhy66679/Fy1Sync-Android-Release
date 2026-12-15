import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-android-touch-'))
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
  const endpoint = new URL(entry)
  const energy = await fetch(endpoint.origin + '/mobile/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json',
      'x-fy1-capability': new URLSearchParams(endpoint.hash.slice(1)).get('fy1-cap') },
    body: JSON.stringify({ method: 'setAndroidSettings', args: '{"performanceMode":true}' }),
  }).then(response => response.json())
  assert.equal(energy.ok, true)
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'], headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await page.goto(entry, { waitUntil: 'domcontentloaded' })
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  // Fresh profile; the tutorial mounts asynchronously after DOMContentLoaded.
  await skip.tap({ timeout: 8000 })
  const dialog = page.getByRole('dialog', { name: '添加直播间' })
  await dialog.getByRole('radio', { name: /^画面/ }).tap()
  await dialog.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion-live/index.m3u8')
  await dialog.getByRole('button', { name: '添加', exact: true }).tap()
  const video = page.locator('video.media-element[data-role=official]')
  const currentTime = () => video.evaluate(v => v.currentTime)
  await expect.poll(currentTime, { timeout: 15000 }).toBeGreaterThan(20)
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: '开始观看', exact: true }).tap()
  const theater = page.locator('main.theater')
  await expect(theater).toHaveAttribute('data-chrome', 'off', { timeout: 9500 })
  const picture = await theater.boundingBox()
  await page.touchscreen.tap(Math.round(picture.width / 2), Math.round(picture.height / 2))
  await expect(theater).toHaveAttribute('data-chrome', 'on')
  const slider = page.getByRole('slider', { name: '播放进度' })
  const hit = await slider.boundingBox()
  assert.ok(hit && hit.height >= 43 && hit.width >= 150, 'timeline touch hit area')
  const before = await currentTime()
  const cdp = await page.context().newCDPSession(page)
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }],
  })
  const y = Math.round(hit.y + hit.height / 2)
  await touch('touchStart', Math.round(hit.x + hit.width * 0.75), y)
  for (const ratio of [0.65, 0.53, 0.43, 0.31]) await touch('touchMove', Math.round(hit.x + hit.width * ratio), y)
  await expect(page.locator('.android-timeline-preview')).toHaveText(/回看/)
  assert.ok(await currentTime() >= before - 0.5, 'drag should preview without seeking before release')
  await touch('touchEnd', 0, 0)
  await expect(page.locator('.android-timeline-preview')).toHaveCount(0)
  await expect.poll(currentTime).toBeLessThan(before - 5)
  console.log('Single tap revealed controls after release; trusted touch drag moved the real media playhead back')
  const rewound = await currentTime()
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => video.evaluate(v => v.paused)).toBe(true)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => video.evaluate(v => v.paused)).toBe(false)
  console.log('Power saver paused decoding in a simulated background and restored the original playing intent')
  await page.getByRole('button', { name: /追新/ }).tap()
  await expect.poll(currentTime).toBeGreaterThan(rewound + 5)
  console.log('Single-tap live-edge control moved the real playhead forward')
  const beforeQuickRewind = await currentTime()
  await page.getByRole('button', {name: '回退 10 秒', exact: true}).tap()
  await expect.poll(currentTime).toBeLessThan(beforeQuickRewind - 7)
  await expect(page.locator('.android-timeline-status')).toHaveText(/回看/)
  await page.getByRole('button', {name: /追新/}).tap()
  await expect.poll(currentTime).toBeGreaterThan(beforeQuickRewind - 2)
  await page.getByRole('button', { name: '展开弹幕', exact: true }).tap()
  await expect(page.locator('.studio')).toHaveAttribute('data-chat', 'open')
  assert.ok(Math.abs((await theater.boundingBox()).width - picture.width) < 2, 'phone chat must not squeeze the player')
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(page.locator('.studio')).toHaveAttribute('data-chat', 'closed')
  const config = page.locator('[data-config-dock="player"]')
  const settings = page.locator('dialog:has(.android-settings)')
  const playing = await video.elementHandle()
  await expect(page.getByRole('button', { name: '设置', exact: true })).toHaveCount(0)
  await expect(config).toHaveCount(0)
  await page.getByRole('button', { name: '更多', exact: true }).tap()
  await page.getByRole('dialog', { name: '播放工具' }).getByRole('button', { name: '设置', exact: true }).tap()
  await expect(settings).toHaveAccessibleName('播放')
  await expect(settings.getByRole('tab', { name: '画质', exact: true })).toHaveAttribute('aria-selected', 'true')
  await settings.getByRole('tab', { name: '同步', exact: true }).tap()
  await expect(settings.getByRole('tab', { name: '同步', exact: true })).toHaveAttribute('aria-selected', 'true')
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(settings).toBeHidden()
  await expect(dialog).toBeHidden()
  assert.ok(await video.evaluate((v, original) => v === original && !v.paused, playing), 'Back must preserve playback')
  console.log('Phone chat, More → Settings and one Back from sync → same player passed')
  await expect(page.locator('.android-transport .align')).toHaveCount(0)
  await page.getByRole('button', { name: '声音', exact: true }).tap()
  const level = page.getByRole('slider', { name: '画面音量' })
  await expect(level).toBeVisible()
  await expect(page.getByRole('slider', { name: '解说音量' })).toHaveCount(0)
  await expect(page.locator('.android-sound-panel .volume-level')).toHaveText((await level.inputValue()) + '%')
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(level).toBeHidden()
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(dialog).toBeVisible()
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), false)
  await dialog.getByRole('button', { name: '开始观看', exact: true }).tap()
  await expect(dialog).toBeHidden()
  assert.ok(await video.evaluate((v, original) => v === original && !v.paused, playing), 'Home → player preserves playback')
  await expect(theater).toHaveAttribute('data-chrome', 'off', { timeout: 9500 })
  const activeVideo = await video.elementHandle()
  const beforeRotate = await currentTime()
  await page.setViewportSize({ width: 844, height: 390 })
  assert.ok(await video.evaluate((node, previous) => node === previous, activeVideo), 'rotation must not replace the stream')
  assert.ok(await currentTime() >= beforeRotate - 0.5, 'rotation must not reset the playhead')
  await page.touchscreen.tap(422, 195)
  await expect(theater).toHaveAttribute('data-chrome', 'on')
  const landscapeSlider = await slider.boundingBox()
  assert.ok(landscapeSlider && landscapeSlider.width > 250 && landscapeSlider.y + landscapeSlider.height <= 390)
  console.log('Landscape resize kept the same video and accessible progress control')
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
