/** Press/cancel feedback and focus restoration in the Android renderer. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-button-press-'))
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
  const firstLaunch = !existsSync(path.join(data, 'android-settings/onboarding.v1.json'))
  await page.goto(entry)
  const guide = page.getByRole('button', { name: '跳过引导', exact: true })
  const launcher = page.locator('[data-config-dock="intake"] button[data-config-id="playback"]')
  if (firstLaunch) await guide.tap({ timeout: 8000 })
  await expect(launcher).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  async function hold(button, { reduced = false, disabled = false } = {}) {
    await button.scrollIntoViewIfNeeded()
    const box = await button.boundingBox()
    assert.ok(box && box.width >= 44 && box.height >= 44)
    const { x, y, width, height } = box
    const point = { x: x + width / 2, y: y + height / 2 }
    const read = () => button.evaluate(el => {
      const glyph = el.querySelector(':scope > .icon')
      const style = getComputedStyle(el)
      return {
        pressed: el.hasAttribute('data-android-press'), opacity: +style.opacity,
        scale: glyph ? getComputedStyle(glyph).scale : null, transition: style.transitionProperty,
        running: el.getAnimations({ subtree: true }).map(a => a.transitionProperty || a.animationName),
      }
    })
    const before = await read()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    if (disabled) assert.deepEqual(await read(), before)
    else {
      await expect.poll(async () => (await read()).opacity).toBeCloseTo(.76)
      const current = await read()
      assert.equal(current.pressed, true)
      assert.equal(current.transition, reduced ? 'none' : 'opacity')
      if (current.scale !== null) {
        if (reduced) assert.equal(current.scale, before.scale)
        else await expect.poll(async () => parseFloat((await read()).scale)).toBeCloseTo(.88)
      }
      assert.deepEqual(await button.boundingBox(), box, 'the pressed hit target must not shrink')
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    const released = await read()
    assert.equal(released.pressed, false)
    assert.ok(released.running.every(p => !reduced && ['opacity', 'scale'].includes(p)))
    await expect.poll(read).toEqual(before)
  }
  const intake = page.getByRole('dialog', { name: '添加直播间' })
  await hold(intake.getByRole('button', { name: '添加', exact: true }), { disabled: true })
  await hold(intake.getByRole('button', { name: '搜索直播间', exact: true }))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await hold(intake.getByRole('button', { name: '搜索直播间', exact: true }), { reduced: true })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await launcher.press('Enter')
  const modal = page.locator('dialog.sheet[open]')
  await expect(modal).toBeVisible()
  assert.equal(await modal.evaluate(el => getComputedStyle(el, '::backdrop').backdropFilter), 'none')
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(modal).toHaveCount(0)
  await expect(launcher).toBeFocused()
  await expect(page.locator('.sheet-exit-ghost')).toHaveCount(0)
  await intake.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion-live/index.m3u8')
  await intake.getByRole('button', { name: '添加', exact: true }).tap()
  const video = page.locator('video.media-element[data-role="official"]')
  await expect.poll(() => video.evaluate(v => v.currentTime), { timeout: 15000 }).toBeGreaterThan(20)
  if (await intake.isVisible()) await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
  await hold(page.locator('.android-transport .play'))
  assert.equal(await video.evaluate(v => v.paused), false, 'cancelled press must not pause')
  const more = page.locator('.android-transport .android-more')
  await hold(more)
  await more.tap()
  const tools = page.getByRole('dialog', { name: '播放工具' })
  await expect(tools).toBeVisible()
  await tools.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)))
  await hold(tools.locator('.volume-mute').first())
  console.log('Press and cancel, reduced motion, stable targets, Back focus and no sheet clones passed')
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
