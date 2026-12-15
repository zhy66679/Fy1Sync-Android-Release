/** HLS still advances on the same video element when the Android UI accent is updated. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js'
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const manifest = await readFile('android-port/shell/AndroidManifest.xml', 'utf8')
const version = manifest.match(/android:versionName="([0-9A-Za-z.+-]+)"/)?.[1]
assert.ok(version, 'fixture requires the Android build version')
const data = await mkdtemp(path.join(tmpdir(), 'fy1-appearance-playback-'))
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: web, FY1_ANDROID_VERSION: version },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  const [entry] = await Promise.race([
    once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw new Error('Android host failed to start') }),
  ])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'], headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  page.setDefaultTimeout(7000)
  await page.route('**/*', r => new URL(r.request().url()).origin === new URL(entry).origin ? r.continue() : r.abort())
  await page.goto(entry)
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  await expect(skip.or(page.getByRole('button', { name: '播放', exact: true })).first()).toBeVisible()
  if (await skip.isVisible()) await skip.tap()
  const intake = page.getByRole('dialog', { name: '添加直播间' })
  await expect(intake.locator('.intake-brand')).toHaveText('Fy1Sync Android')
  await expect(page).toHaveTitle('Fy1Sync Android')
  await intake.locator('.slot[data-role="official"]').getByRole('radio').tap()
  await intake.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion-live/index.m3u8')
  await intake.getByRole('button', { name: '添加', exact: true }).tap()
  const video = page.locator('video.media-element[data-role=official]')
  await expect.poll(() => video.evaluate(v => v.currentTime), { timeout: 20000 }).toBeGreaterThan(20)
  if (await intake.isVisible()) await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
  const state = await video.evaluate(v => {
    window.originalThemeVideo = v
    return { time: v.currentTime, source: v.currentSrc, paused: v.paused }
  })
  assert.equal(state.paused, false)
  const theater = page.locator('main.theater')
  if (await theater.getAttribute('data-chrome') !== 'on') {
    await theater.tap({ position: { x: 180, y: 220 } })
  }
  await page.getByRole('button', { name: '更多', exact: true }).tap()
  await page.getByRole('dialog', { name: '播放工具' }).getByRole('button', { name: '设置', exact: true }).tap()
  const pane = page.locator('dialog:has(.android-settings)')
  await pane.getByRole('tab', { name: '外观', exact: true }).tap()
  const studio = page.locator('.studio')
  const accent = () => studio.evaluate(el => getComputedStyle(el).getPropertyValue('--android-accent').trim())
  const original = await accent()
  await pane.getByRole('button', { name: '晴空', exact: true }).first().tap()
  await expect.poll(accent).toBe('#91CBFF'); assert.notEqual(original,'#91CBFF')
  await expect.poll(() => video.evaluate((v, before) => v === window.originalThemeVideo
    && !v.paused && v.currentSrc === before.source && v.currentTime > before.time + 0.2, state)).toBe(true)
  await pane.getByRole('tab', { name: '工具', exact: true }).tap()
  await pane.getByRole('tab', { name: '关于', exact: true }).tap()
  const testBuild = version.match(/-android-dev(\d+)$/i)?.[1]
  await expect(pane.getByText(testBuild ? `Android 测试版 Test${testBuild}` : `Android ${version}`, { exact: true })).toBeVisible()
  await expect(pane.getByText('Fy1Sync Android', { exact: true })).toBeVisible()
  await expect(pane.getByText(/Fy1ng.*独立安卓移植版.*GPL-3.0-or-later/)).toBeVisible()
  await expect(pane.getByRole('button', { name: '重新读取状态', exact: true })).toHaveCount(0)
  for (const [title, file] of [
    ['查看 GPL 第 3 版全文', 'LICENSE'],
    ['查看原桌面版第三方声明', 'packaging/THIRD-PARTY-NOTICES.md'],
  ]) {
    const summary = pane.getByText(title, { exact: true })
    const content = pane.getByLabel(title, { exact: true })
    const expected = await readFile(file, 'utf8')
    await summary.tap()
    await expect(content).toBeVisible()
    assert.equal(await content.textContent(), expected)
    assert.ok(await content.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight > el.clientHeight))
    await summary.tap()
    await expect(content).toBeHidden()
  }
  await expect.poll(() => video.evaluate(v => v === window.originalThemeVideo && !v.paused)).toBe(true)
  console.log('Touch changed accent while HLS kept playing; About shows the Android APK version, not the desktop updater.')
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
