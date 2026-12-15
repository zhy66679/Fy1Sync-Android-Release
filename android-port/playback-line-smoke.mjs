/** Real Chromium UI + Android host. The upstream HTTPS CDN responses are controlled fixtures. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = await mkdtemp(path.join(tmpdir(), 'fy1-playback-network-'))
const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : path.resolve('dist/android-host/host.js')
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
const preload = fileURLToPath(new URL('./playback-line-fixture.mjs', import.meta.url))
const fixtures = process.env.FY1_TEST_NETWORK_FIXTURES
assert.ok(fixtures && path.isAbsolute(fixtures), 'Generate fixtures with make-playback-network-fixture.sh')
const child = spawn(process.execPath, ['--import', preload, host], {
  env: { ...process.env, FY1_CHECK_STATS: '1', FY1_LOCAL_DATA: root, FY1_LOCAL_WEB: web,
    FY1_LOCAL_FFMPEG: process.env.FY1_TEST_FFMPEG ?? '/usr/bin/ffmpeg' },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser

try {
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw new Error('local server failed to start') }),
  ])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'], headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await page.goto(url)
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  if (await skip.isVisible()) await skip.tap()
  const intake = page.getByRole('dialog', { name: '添加直播间' })
  await intake.getByRole('textbox', { name: '直播间链接' }).fill('https://live.bilibili.com/12345')
  await intake.getByRole('button', { name: '添加', exact: true }).tap()
  const video = page.locator('video.media-element[data-role=official]')
  await expect.poll(() => video.evaluate(v => v.videoHeight), { timeout: 25000 }).toBe(288)
  if (await intake.isVisible()) await intake.getByRole('button', { name: '开始观看', exact: true }).tap()


  const quality = page.getByRole('button', { name: '画面清晰度', exact: true })
  const segments = () => readFile(path.join(root, 'requested-fixture-segments.txt'), 'utf8')
  assert.match(await segments(), /primary\.bilivideo/)
  assert.doesNotMatch(await segments(), /secondary/)
  const theater = page.locator('main.theater')
  if (await theater.getAttribute('data-chrome') === 'off') {
    await theater.tap({ position: { x: 185, y: 260 } })
  }
  await expect(theater).toHaveAttribute('data-chrome', 'on')
  await quality.tap()
  const panel = page.getByRole('dialog', { name: '画面清晰度' })
  await expect(panel.getByRole('menuitemradio', { name: /蓝光/ })).toBeDisabled()
  await expect(panel.getByRole('link', { name: '在官方核对画质' })).toHaveAttribute('href', 'https://live.bilibili.com/12345')
  await expect(panel.getByText('官方登录不会同步到 Fy1Sync。')).toBeVisible()
  await expect(panel.getByRole('menuitemradio', { name: /超清/ })).toHaveAttribute('aria-checked', 'true')
  const lines = panel.getByRole('radio')
  await expect(lines).toHaveCount(2)
  await expect(lines.first()).toHaveAttribute('aria-checked', 'true')
  for (const [width, height] of [[390, 844], [820, 340], [960, 1280], [320, 680], [390, 844]]) {
    await page.setViewportSize({ width, height })
    await expect.poll(async () => panel.evaluate(el => {
      const b = el.getBoundingClientRect()
      return Math.abs((b.x + b.right) / 2 - innerWidth / 2) < 2 && b.y >= -1 && b.bottom < innerHeight + 1
    })).toBe(true)
    await expect.poll(async () => {
      const b = await lines.last().boundingBox()
      return b && Math.min(b.width, b.height)
    }).toBeGreaterThanOrEqual(44)
  }
  if (process.env.FY1_LINE_SCREENSHOT) await page.screenshot({ path: process.env.FY1_LINE_SCREENSHOT })
  const switched = page.waitForResponse(r => r.url().endsWith('/mobile/invoke') && r.request().method() === 'POST'
    && r.request().postDataJSON().method === 'switchQuality', { timeout: 25000 })
  const old = await video.evaluate(v => v.currentSrc)
  await lines.last().tap()
  const response = await switched
  const args = response.request().postDataJSON().args
  const reply = await response.json()
  assert.equal(args.quality, '250')
  assert.match(args.line.id, /^[a-f0-9]{24}$/)
  assert.equal(reply.value?.ok, true, JSON.stringify(reply.value?.failure))
  assert.doesNotMatch(JSON.stringify(reply), /TESTONLY|bilivideo/)
  const stream = reply.value.stream
  const selected = stream.qualities.find(q => q.id === stream.quality)
  assert.equal(selected.lines.selected, args.line.id)
  assert.notEqual(stream.producerId, args.line.producerId)
  assert.match(await segments(), /secondary\.bilivideo/)
  await expect.poll(() => video.evaluate((v, previous) => v.currentSrc !== previous && v.videoHeight === 288 && !v.paused, old),
    { timeout: 18000 }).toBe(true)
  const t = await video.evaluate(v => v.currentTime)
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(t + 0.25)
  console.log('Bilibili fixture: 2 lines, locked tier disabled, phone/tablet/landscape fit; tap requested line 2, confirmed new CDN TS bytes and moving 288p video.')
} finally {
  await browser?.close()
  if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit')
    const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
    child.kill()
    try { await ended } finally { clearTimeout(timer) }
  }
  await rm(root, { recursive: true, force: true })
}
