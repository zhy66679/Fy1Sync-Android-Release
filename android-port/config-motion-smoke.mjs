/** Verify the real Android dock: reusable pill, interrupted taps, reduced motion and rotation. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'

const profile = await mkdtemp(path.join(tmpdir(), 'fy1-config-motion-'))
const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web }, stdio: ['ignore', 'pipe', 'inherit'],
})
async function settled(dock) {
  await expect.poll(() => dock.evaluate(el => {
    const track = el.querySelector('.android-config-indicator')
    const button = el.querySelector('[aria-selected=true]')
    const a = track.getBoundingClientRect()
    const b = button.getBoundingClientRect()
    return !el.getAnimations({ subtree: true }).length && b.width >= 48 && b.height >= 48
      && ['left','right','top','bottom'].every(key => Math.abs(a[key] - b[key]) < 1)
      && button.contains(document.elementFromPoint(a.x + a.width / 2, a.y + a.height / 2))
  })).toBe(true)
}
let browser
try {
  const [url] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') })])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  for (const [width, height, reduced] of [[390,844,false], [1280,854,false], [320,680,true], [854,1280,true]]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true,
      reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await page.goto(url)
    const guide = page.getByRole('button', { name: '跳过引导', exact: true })
    const launcher = page.locator('[data-config-dock="intake"]').getByRole('button', { name: '播放', exact: true })
    await expect(guide.or(launcher).first()).toBeVisible()
    if (await guide.isVisible()) await guide.tap()
    await launcher.tap()
    const dock = page.locator('[data-config-dock="sheet"]')
    const track = dock.locator('.android-config-indicator')
    await expect(track).toHaveCount(1)
    await expect(track).toHaveAttribute('aria-hidden', 'true')
    await settled(dock)
    const original = await track.elementHandle()
    const network = dock.getByRole('tab', { name: '网络', exact: true })
    // WebView can delay :active until the synthetic click. Hold a real
    // pointer, then cancel before release: feedback now, navigation never.
    const touch = await page.context().newCDPSession(page)
    const box = await network.boundingBox()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    await expect(network).toHaveAttribute('data-android-press', '')
    const compressed = () => network.evaluate(el => getComputedStyle(el.querySelector('svg')).transform !== 'none')
    await expect.poll(compressed).toBe(!reduced)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await expect(network).not.toHaveAttribute('data-android-press', '')
    await expect(network).toHaveAttribute('aria-selected', 'false')
    await settled(dock)
    await touch.detach()
    await track.evaluate(el => {
      el.testRuns = []
      el.addEventListener('transitionrun', event => {
        if (!event.pseudoElement) el.testRuns.push(event.propertyName)
      })
    })
    await network.tap()
    await expect(network).toHaveAttribute('aria-selected', 'true')
    const motion = await track.evaluate(el => {
      const indicator = getComputedStyle(el)
      const svg = getComputedStyle(el.parentElement.querySelector('[aria-selected=true] svg'))
      return { property: indicator.transitionProperty, duration: parseFloat(indicator.transitionDuration),
        press: parseFloat(getComputedStyle(el, '::before').transitionDuration), icon: svg.transitionDuration }
    })
    if (reduced) {
      assert.equal(motion.duration, 0)
      assert.equal(motion.press, 0)
      assert.equal(motion.icon, '0s')
      assert.deepEqual(await track.evaluate(el => el.testRuns), [])
    } else {
      assert.equal(motion.property, 'transform')
      assert.ok(motion.duration > 0 && motion.duration < .3)
      assert.ok(motion.press > 0 && motion.press < .3)
      await expect.poll(() => track.evaluate(el => el.testRuns)).toEqual(['transform'])
    }
    await settled(dock)
    // Interrupt successive transitions without waiting for the selected
    // surface to finish. Touch targets must stay fixed throughout.
    const tabs = dock.getByRole('tab')
    const centers = await tabs.evaluateAll(buttons => buttons.map(b => {
      const r = b.getBoundingClientRect()
      return [r.x + r.width / 2, r.y + r.height / 2]
    }))
    for (const i of [0,3,1,0,2]) {
      await page.touchscreen.tap(...centers[i])
      await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true')
    }
    await settled(dock)
    assert.ok(await track.evaluate((el, first) => first === el, original))
    await page.setViewportSize({ width: height, height: width })
    await settled(dock)
    await network.press('ArrowRight')
    await expect(dock.getByRole('tab', { name: '工具' })).toBeFocused()
    await expect(dock.getByRole('tab', { name: '工具' })).toHaveAttribute('aria-selected', 'true')
    await settled(dock)
    assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
    await expect(dock).toHaveCount(0)
    await expect(launcher).toBeVisible()
    await expect(launcher).toBeFocused()
    console.log(width + '×' + height, reduced ? 'static' : 'sliding', 'selection, rapid touch, rotation, keyboard and one Back to the launcher passed.')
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
  await rm(profile, { recursive: true, force: true })
}
