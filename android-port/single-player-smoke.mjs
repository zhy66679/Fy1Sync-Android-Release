/**
 * Touch regression for Android's single-stream dock, tested against an extracted
 * assets/runtime (FY1_TEST_RUNTIME) with test-only web/test-sources/motion-live
 * and motion fixtures. No platform login, external CDN or physical device.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect } from '@playwright/test'

const runtime = process.env.FY1_TEST_RUNTIME
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-single-player-'))
let child, browser
try {
  await mkdir(path.join(profile, 'android-settings'))
  await writeFile(path.join(profile, 'android-settings/onboarding.v1.json'), '{"version":1,"status":"completed"}')
  child = spawn(process.execPath, [host], {
    env: { PATH: process.env.PATH, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [entry] = await Promise.race([
    once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(12000) }),
    once(child, 'exit').then(() => { throw Error('Host failed to start') }),
  ])
  const origin = new URL(entry).origin
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--no-proxy-server', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'] })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true,
    isMobile: true, reducedMotion: 'reduce', serviceWorkers: 'block' })
  page.setDefaultTimeout(6000)
  const faults = []
  page.on('pageerror', e => faults.push(e.name))
  await page.route('**/*', r => {
    if (new URL(r.request().url()).origin === origin) return r.continue()
    faults.push('unexpected external request')
    return r.abort()
  })
  await page.goto(entry)
  const dialog = name => page.getByRole('dialog', { name, exact: true })
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const intake = dialog('添加直播间')
  const theater = page.locator('main.theater')
  const dock = theater.locator('.android-transport')
  const chip = role => theater.locator('.chip[data-role="' + role + '"]')
  const video = role => page.locator('video.media-element[data-role="' + role + '"]')
  const time = role => video(role).evaluate(v => v.currentTime)
  const quality = role => dock.locator('.quality-control[data-role="' + role + '"] .quality-btn')
  const controls = async () => {
    if (await theater.getAttribute('data-chrome') === 'off') {
      const box = await theater.boundingBox()
      await page.touchscreen.tap(box.x + .41 * box.width, box.y + .41 * box.height)
    }
    await expect(theater).toHaveAttribute('data-chrome', 'on')
  }
  const single = async (role, label) => {
    await controls()
    await expect(dock.locator('.align, .capsule')).toHaveCount(0)
    await expect(dock.locator('.quality-btn')).toHaveCount(1)
    await expect(quality(role)).toBeVisible()
    await button('声音', dock).tap()
    const sound = dialog('声音')
    await expect(sound.getByRole('slider')).toHaveCount(1)
    await expect(sound.getByRole('slider', { name: label + '音量' })).toBeVisible()
    await button('关闭声音', sound).tap()
    await button('更多', dock).tap()
    const tools = dialog('播放工具')
    await expect(tools).toBeVisible()
    await expect(tools.getByRole('button', { name: /对齐|声音/ })).toHaveCount(0)
    await button('关闭播放工具', tools).tap()
  }
  await intake.locator('.slot[data-role="official"]').getByRole('radio').tap()
  await intake.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion-live/index.m3u8')
  await button('添加', intake).tap()
  await expect.poll(() => time('official'), { timeout: 15000 }).toBeGreaterThan(20)
  await button('开始观看', intake).tap()
  await expect(intake).toBeHidden()
  const main = await video('official').elementHandle()
  await single('official', '画面')
  for (const [width, height] of [[320, 680], [390, 844], [844, 390], [902, 1422], [1422, 902]]) {
    await page.setViewportSize({ width, height })
    await controls()
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    const targets = [chip('commentary'), quality('official'), dock.locator('button.play'),
      ...['声音', '回退 10 秒', '追新，回到直播', '更多', '全屏'].map(n => button(n, dock))]
    for (const target of targets) {
      const geometry = await target.evaluate(el => {
        const { left, top, right, bottom, width, height } = el.getBoundingClientRect()
        return { left, top, right, bottom, width, height, label: el.getAttribute('aria-label') ?? el.textContent,
          hit: el.contains(document.elementFromPoint(left + width / 2, top + height / 2)) }
      })
      assert.ok(geometry.left >= -.5 && geometry.top >= -.5 && geometry.right <= width + .5
        && geometry.bottom <= height + .5 && geometry.width >= 43.9 && geometry.height >= 43.9 && geometry.hit,
      JSON.stringify({ width, height, geometry }))
    }
    await expect(dock.getByRole('slider', { name: '播放进度' })).toBeVisible()
    assert.ok(await video('official').evaluate((v, old) => v === old && v.videoHeight > 0 && !v.paused, main))
    if (process.env.FY1_LAYOUT_SHOTS) await page.screenshot({
      path: path.join(process.env.FY1_LAYOUT_SHOTS, 'single-' + width + '.png'),
    })
    console.log(width + 'x' + height + ': single-player transport, quality, volume and second-source targets OK')
  }
  await controls()
  await quality('official').tap()
  await expect(dialog('画面清晰度').locator('[data-actual-resolution]')).toHaveText(
    '实播分辨率：' + await video('official').evaluate(v => v.videoWidth + '×' + v.videoHeight))
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer(false)), true)
  await button('暂停', dock).tap()
  await expect.poll(() => video('official').evaluate(v => v.paused)).toBe(true)
  await button('播放', dock).tap()
  const start = await time('official')
  await expect.poll(() => time('official')).toBeGreaterThan(start + .15)
  await button('回退 10 秒', dock).tap()
  await expect.poll(() => time('official')).toBeLessThan(start - 6)
  await button('追新，回到直播', dock).tap()
  await expect.poll(() => time('official')).toBeGreaterThan(start - 3)
  await controls()
  await button('全屏', dock).tap()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
  await single('official', '画面')
  await button('退出全屏', dock).tap()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
  await controls()
  await chip('commentary').tap()
  const source = dialog('解说片源')
  await source.getByRole('textbox', { name: '解说链接' }).fill('/test-sources/motion/index.m3u8')
  await button('载入', source).tap()
  await expect(source).toBeHidden()
  await expect.poll(() => time('commentary'), { timeout: 12000 }).toBeGreaterThan(.15)
  await controls()
  await expect(button('对齐选项', dock)).toBeVisible()
  await expect(dock.locator('.quality-btn')).toHaveCount(2)
  await button('声音', dock).tap()
  await expect(dialog('声音').getByRole('slider')).toHaveCount(2)
  await button('关闭声音', dialog('声音')).tap()
  await chip('commentary').tap()
  await button('移除', source).tap()
  await expect(source).toBeHidden()
  await single('official', '画面')
  assert.ok(await video('official').evaluate((v, old) => v === old && v.videoHeight > 0 && !v.paused, main))
  // Standalone use should also work if a viewer starts from the other slot.
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer(false)), true)
  await button('退出画面片源', intake).tap()
  await intake.locator('.slot[data-role="commentary"]').getByRole('radio').tap()
  await intake.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion/index.m3u8')
  await button('添加', intake).tap()
  await expect.poll(() => time('commentary'), { timeout: 12000 }).toBeGreaterThan(.15)
  await button('开始观看', intake).tap()
  await expect(intake).toBeHidden()
  await expect(chip('commentary')).toHaveAttribute('data-main', 'true')
  await single('commentary', '解说')
  await expect(chip('official')).toBeVisible()
  assert.deepEqual(faults, [])
  console.log('Single → paired → single; real HLS decode, pause/play, rewind, return live, fullscreen and controls OK')
} finally {
  await browser?.close()
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit')
    const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
    child.kill()
    try { await exited } finally { clearTimeout(timer) }
  }
  await rm(profile, { recursive: true, force: true })
}
