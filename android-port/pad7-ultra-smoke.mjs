/** Device-proportion Android regression. CSS widths are estimates at alternate
 * display scales, not values read from a physical Xiaomi tablet. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-pad7-ultra-'))
const packed = process.env.FY1_TEST_RUNTIME
const host = path.resolve(packed ? path.join(packed, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(packed ? path.join(packed, 'web') : 'dist/android-original-ui')
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: web },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const sizes = [
  [1600, 1068, '横屏 2×'], [1280, 854, '横屏 2.5×'],
  [1068, 1600, '竖屏 2×'], [854, 1280, '竖屏 2.5×'],
  [800, 1068, '横屏半幅'], [640, 854, '横屏半幅 2.5×'],
  [426, 854, '横屏三分之一'], [720, 420, '浮窗'],
]
let browser
try {
  const [url] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') })])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium', headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] })
  const init = { width: 1280, height: 854 }
  const page = await browser.newPage({ viewport: init, screen: init, deviceScaleFactor: 2.5,
    isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  const input = intake.getByRole('textbox', { name: '直播间链接' })
  await page.goto(url)
  await expect(skip.or(input).first()).toBeVisible()
  if (await skip.isVisible()) await skip.tap()
  await input.fill('/test-sources/motion-live/index.m3u8')
  await intake.getByRole('button', { name: '添加', exact: true }).tap()
  await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
  const video = page.locator('video.media-element[data-role=official]')
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(20)
  const original = await video.elementHandle()
  const stage = page.locator('main.theater')
  const chat = page.getByRole('button', { name: '展开弹幕', exact: true })
  const drawer = page.locator('.studio > .drawer-slot')
  const back = () => page.evaluate(() => window.fy1ClosePlayerLayer())
  const currentMedia = () => video.evaluate((v, p) => v === p && !v.paused, original)
  for (const [width, height, label] of (process.env.FY1_PAD_SPLIT_ONLY ? sizes.filter(([width]) => width === 640) : sizes)) {
    await page.setViewportSize({ width, height })
    const stageBefore = await stage.boundingBox()
    if (await stage.getAttribute('data-chrome') === 'off') {
      await page.touchscreen.tap(Math.round(width * .35), Math.round(height * .45))
    }
    await expect(stage).toHaveAttribute('data-chrome', 'on')
    await chat.tap()
    await expect(page.locator('.studio')).toHaveAttribute('data-chat', 'open')
    const wide = width >= 1020 && height >= 520
    await expect.poll(async () => Math.round((await stage.boundingBox()).width), { timeout: 3000 }).toBe(
      wide ? Math.round(width - Math.max(300, Math.min(26 * width / 100, 400))) : Math.round(stageBefore.width))
    const [picture, sidebar] = await Promise.all([stage.boundingBox(), drawer.boundingBox()])
    if (wide) {
      assert.ok(picture.width >= 700 && Math.abs(picture.x + picture.width - sidebar.x) <= 1,
        'wide display keeps the video and chat beside each other')
    } else assert.ok(Math.abs(picture.width - width) <= 1 && sidebar.x > 0 && sidebar.width <= 340,
      'split windows use overlay chat, without changing video width')
    assert.ok(await currentMedia(), 'chat and resizing must not replace the video')
    assert.equal(await back(), true)
    await expect(page.locator('.studio')).toHaveAttribute('data-chat', 'closed')
    const config = page.locator('[data-config-dock="player"]')
    await expect(page.getByRole('button', { name: '设置', exact: true })).toHaveCount(0)
    await expect(config).toHaveCount(0)
    await page.getByRole('button', { name: '更多', exact: true }).tap()
    await page.getByRole('dialog', { name: '播放工具' }).getByRole('button', { name: '设置', exact: true }).tap()
    const modal = page.locator('dialog:has(.android-settings)')
    await modal.getByRole('tab', { name: '网络', exact: true }).tap()
    await expect(modal).toHaveAccessibleName('网络')
    const nav = modal.getByRole('tablist', { name: '设置分区' })
    await expect(nav).toHaveAttribute('aria-orientation', 'horizontal')
    await expect(nav.getByRole('tab', { name: '网络', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(nav.getByRole('tab')).toHaveCount(4)
    // Read all rectangles in a single layout pass, after the sheet's own
    // entrance has completed (new tabs can be active before it settles).
    await modal.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished.catch(() => {}))))
    const { dockBox, modalBox, options } = await nav.evaluate(node => ({
      dockBox: node.getBoundingClientRect().toJSON(),
      modalBox: node.closest('dialog').getBoundingClientRect().toJSON(),
      options: Array.from(node.querySelectorAll('[role="tab"]'), el => el.getBoundingClientRect().toJSON()),
    }))
    assert.ok(dockBox.y > modalBox.y + modalBox.height / 2, 'tablet configuration dock stays at the bottom')
    let lastRight = -1
    for (const box of options) {
      assert.ok(box.width >= 44 && box.height >= 44 && box.x >= 0 && box.y >= 0
        && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, 'all settings targets fit')
      assert.ok(box.x + 0.5 >= lastRight && Math.abs(box.y + box.height / 2 - dockBox.y - dockBox.height / 2) <= 1,
        'all four configuration targets stay in one horizontal row: ' + JSON.stringify({ box, dockBox, lastRight }))
      lastRight = box.x + box.width
    }
    if (width >= 1020 && height >= 640) {
      const dims = await modal.boundingBox()
      assert.ok(dims.width >= Math.min(1160, width - 56) - 1, 'wide settings use more of the tablet')
    }
    if (process.env.FY1_PAD_SHOTS) await page.screenshot({ path: path.join(process.env.FY1_PAD_SHOTS, 'settings-' + width + 'x' + height + '.png') })
    assert.equal(await back(), true)
    await expect(modal).toBeHidden()
    const play = page.getByRole('button', { name: '暂停', exact: true })
    const box = await play.boundingBox()
    if (width >= 1020 && height >= 640) {
      assert.ok(box.width >= 60 && box.height >= 60, 'wide tablet play target enlarged')
    } else assert.ok(box.width >= 44 && box.height >= 44, 'compact play target preserved')
    assert.ok(await currentMedia(), 'after settings, the original video still plays')
    console.log(width + '×' + height + ' ' + label + ': ' + (wide ? 'docked' : 'overlay') + ' chat, settings, and same stream')
  }
  if (!process.env.FY1_PAD_SPLIT_ONLY) {
    await page.setViewportSize(init)
    if (await stage.getAttribute('data-chrome') === 'off') await page.touchscreen.tap(init.width * .35, init.height * .42)
    await page.getByRole('button', { name: '全屏', exact: true }).tap()
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true)
    await expect(stage).toHaveAttribute('data-chrome', 'off')
    await page.touchscreen.tap(init.width * .35, init.height * .42)
    await expect(stage).toHaveAttribute('data-chrome', 'on')
    await expect(page.locator('[data-config-dock="player"]')).toHaveCount(0)
    const controls = [
      page.getByRole('button', { name: '暂停', exact: true }),
      page.getByRole('button', { name: '更多', exact: true }),
      page.getByRole('button', { name: '退出全屏', exact: true }),
    ]
    for (const control of controls) {
      const box = await control.boundingBox()
      assert.ok(box.width >= 52 && box.height >= 52 && box.y + box.height <= init.height + 1,
        '3:2 fullscreen keeps expanded touch targets inside the screen')
    }
    assert.ok(await video.evaluate(v => getComputedStyle(v).objectFit === 'contain'), 'wide defaults never stretch the source picture')
    const slider = page.getByRole('slider', { name: '播放进度' })
    await expect(slider).toBeVisible()
    assert.equal(await back(), true)
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false)
    await expect(page.locator('[data-config-dock="player"]')).toHaveCount(0)
    assert.ok(await currentMedia())
    console.log('3:2 fullscreen: larger touch targets, aspect ratio preserved, Back resumes the same video.')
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
