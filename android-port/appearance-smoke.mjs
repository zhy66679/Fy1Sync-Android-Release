/** Mobile renderer + real Android host check. Use FY1_TEST_RUNTIME for unpacked APK assets/runtime. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const profile = await mkdtemp(path.join(tmpdir(), 'fy1-appearance-'))
const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : path.resolve('dist/android-host/host.js')
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
let child, browser, page
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
  child.kill()
  try { await ended } finally { clearTimeout(deadline) }
}
async function start() {
  child = spawn(process.execPath, [host], {
    env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw new Error('local server failed to start') }),
  ])
  return url
}
function invoke(method) {
  return page.waitForResponse(r => r.url().endsWith('/mobile/invoke') && r.request().method() === 'POST'
    && r.request().postDataJSON().method === method, { timeout: 45000 }).then(r => r.json())
}
async function enter(url, viewport) {
  await page?.close()
  page = await browser.newPage({ viewport, isMobile: true, hasTouch: true })
  await page.goto(url)
  await expect(page.locator('.studio')).toBeVisible()
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  if (await skip.isVisible()) await skip.tap()
  return page.getByRole('dialog', { name: '添加直播间' })
}
async function openAppearance(url, viewport) {
  const intake = await enter(url, viewport)
  await intake.locator('[data-config-dock="intake"]').getByRole('button', { name: '外观', exact: true }).tap()
  const settings = page.locator('dialog:has(.android-settings)')
  const panel = settings.locator('.appearance')
  await expect(panel).toBeVisible()
  return panel
}
async function checkLayout(panel, screenshot) {
  await expect(panel.getByRole('button', { name: '恢复默认' })).toBeVisible()
  // sheet-in starts at 98.5% scale, so a 44px target transiently reports 43.34px.
  await panel.evaluate(e => Promise.all(e.closest('.sheet').getAnimations()
    .filter(a => a.animationName === 'sheet-in' && Number.isFinite(a.effect?.getComputedTiming().endTime))
    .map(a => a.finished.catch(() => {}))))
  assert.equal(await panel.evaluate(e => e.scrollWidth > e.clientWidth + 1 ||
    e.closest('.settings-page').scrollWidth > e.closest('.settings-page').clientWidth + 1 ||
    [...e.querySelectorAll('button, input')].some(x => x.getBoundingClientRect().height < 44)), false)
  if (screenshot && process.env.FY1_APPEARANCE_SHOTS) {
    await page.screenshot({ path: path.join(process.env.FY1_APPEARANCE_SHOTS, screenshot + '.png'), animations: 'disabled' })
  }
}
// Whole-UI tinting can pass a contrast test but shift neutral text toward
// the user's accent. Check the actual home controls mounted under the sheet.
async function checkNeutralText() {
  const colors = await page.locator('.intake').evaluate(root => {
    const color = (selector, pseudo) => getComputedStyle(root.querySelector(selector), pseudo).color
    return {
      title: color('.intake-title'),
      role: color('.slot-role'),
      description: color('.intake-lead'),
      shortcut: color('.intake-find small'),
      dock: color('[data-config-dock] button'),
      hint: color('.intake-field input', '::placeholder'),
    }
  })
  const main = 'rgb(245, 245, 245)', secondary = 'rgb(200, 200, 200)'
  assert.deepEqual(colors, {
    title: main, role: main, description: secondary, shortcut: secondary,
    dock: secondary, hint: 'rgb(178, 178, 178)',
  })
}
const accent = () => page.locator('.studio').evaluate(e => getComputedStyle(e).getPropertyValue('--android-accent').trim())
async function change(action) {
  const [save] = await Promise.all([invoke('setAndroidSettings'), action()])
  assert.equal(save.ok, true)
}
try {
  const initialUrl = await start()
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  const phone = await openAppearance(initialUrl, { width: 390, height: 844 })
  assert.equal(await accent(), '#FFAEC8')
  const first = phone.getByRole('group', { name: '预设颜色' }).getByRole('button').first()
  await expect(first).toHaveAccessibleName('桃粉')
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await expect(phone.getByLabel('自定义颜色')).toHaveValue('#FFAEC8')
  await expect(page.locator('.intake-brand')).toHaveCSS('color', 'rgb(255, 174, 200)')
  await checkLayout(phone, 'phone-default')
  await checkNeutralText()
  await change(() => phone.getByRole('button', { name: '晴空', exact: true }).tap())
  assert.equal(await accent(), '#91CBFF')
  await expect(phone.getByRole('button', { name: '晴空' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.intake-brand')).toHaveCSS('color', 'rgb(145, 203, 255)')
  await checkNeutralText()
  await checkLayout(phone, 'phone')
  const slider = phone.getByRole('slider', { name: '色相' })
  await change(() => slider.tap({ position: { x: 30, y: 21 } }))
  assert.notEqual(await accent(), '#91CBFF')
  const hex = phone.getByLabel('自定义颜色')
  const submit = phone.getByRole('button', { name: '应用', exact: true })
  await hex.fill('#nope')
  await expect(submit).toBeDisabled()
  await expect(hex).toHaveAttribute('aria-invalid', 'true')
  await hex.fill('85ffd0')
  await change(() => submit.tap())
  assert.equal(await accent(), '#85FFD0')
  for (const viewport of [{ width: 320, height: 680 }, { width: 680, height: 320 }]) {
    await page.setViewportSize(viewport)
    await checkLayout(phone)
  }
  await stop()
  const restartUrl = await start()
  const tablet = await openAppearance(restartUrl, { width: 1280, height: 800 })
  assert.equal(await accent(), '#85FFD0')
  await checkNeutralText()
  await expect(tablet.getByLabel('自定义颜色')).toHaveValue('#85FFD0')
  await checkLayout(tablet, 'tablet')
  await change(() => tablet.getByRole('button', { name: '恢复默认' }).tap())
  assert.equal(await accent(), '#FFAEC8')
  await expect(tablet.getByRole('button', { name: '桃粉', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(tablet.getByLabel('自定义颜色')).toHaveValue('#FFAEC8')
  await stop()
  await enter(await start(), { width: 390, height: 844 })
  assert.equal(await accent(), '#FFAEC8')
  console.log('Appearance: preset, slider, custom HEX, invalid input, persistence and reset passed on four layouts.')
} finally {
  await browser?.close()
  await stop()
  await rm(profile, { recursive: true, force: true })
}
