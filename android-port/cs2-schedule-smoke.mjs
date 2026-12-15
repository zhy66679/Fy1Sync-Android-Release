/**
 * Public Android regression: the desktop schedule and friend relay are not
 * offered; both source slots can still start and play. Local generated media
 * lives only in a disposable copy, never inside the app or its build output.
 * Run from repo root with FY1_CHROME and optional FY1_TEST_RUNTIME.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const preload = fileURLToPath(new URL('./cs2-schedule-fixture.mjs', import.meta.url))
const root = await mkdtemp(path.join(tmpdir(), 'fy1-public-ui-'))
const site = path.join(root, 'web')
const log = path.join(root, 'egress.log')

async function exercise(page, entry) {
  const unexpected = []
  page.setDefaultTimeout(8000)
  page.on('pageerror', err => unexpected.push(err.name))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== new URL(entry).origin) {
      unexpected.push('external request')
      return route.abort()
    }
    if (url.pathname === '/mobile/invoke' && request.method() === 'POST') {
      const { method } = request.postDataJSON()
      if (/Cs2Schedule|Liquipedia|peerSync|getStreamTitles|findHuyaOfficialStream/i.test(method))
        unexpected.push(method)
    }
    return route.continue()
  })
  await page.routeWebSocket(/.*/, ws => { unexpected.push('WebSocket'); void ws.close() })
  await page.goto(entry, { waitUntil: 'domcontentloaded' })
  const dialog = name => page.getByRole('dialog', { name, exact: true })
  const button = (at, name) => at.getByRole('button', { name, exact: true })
  const noDeadEntries = async () => {
    await expect(page.locator('[data-tour="intake-schedule"],.peer-sync-trigger')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /赛程|好友同步/, includeHidden: true })).toHaveCount(0)
  }
  const intake = dialog('添加直播间')
  await expect(intake).toBeVisible()
  for (const name of ['搜索直播间', '收藏夹', '历史记录']) await expect(button(intake, name)).toBeEnabled()
  await noDeadEntries()
  for (const role of ['official', 'commentary']) {
    await intake.locator('.slot[data-role="' + role + '"]').getByRole('radio').tap()
    await intake.getByRole('textbox', { name: '直播间链接' }).fill('/test-sources/motion/index.m3u8?role=' + role)
    await button(intake, '添加').tap()
    await expect.poll(() => page.locator('video[data-role="' + role + '"]').evaluate(v => v.videoWidth),
      { timeout: 15000 }).toBe(512)
  }
  await expect(intake).toBeHidden()
  const theater = page.locator('main.theater')
  if (await theater.getAttribute('data-chrome') !== 'on') {
    const { width, height } = page.viewportSize()
    await page.touchscreen.tap(width / 2, height / 2)
  }
  await button(page, '更多').tap()
  const tools = dialog('播放工具')
  await expect(tools).toBeVisible()
  for (const name of ['搜索直播间', '收藏直播间', '播放统计信息']) await expect(button(tools, name)).toBeEnabled()
  await noDeadEntries()
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(tools).toBeHidden()
  const times = () => page.evaluate(() => ['official', 'commentary'].map(role => {
    const video = document.querySelector('video[data-role="' + role + '"]')
    return video && !video.paused && video.readyState >= 2 ? video.currentTime : -1
  }))
  const before = await times()
  await expect.poll(async () => (await times()).every((value, i) => value > Math.max(0, before[i]) + 0.2),
    { timeout: 10000 }).toBe(true)
  assert.deepEqual(unexpected, [])
}

let browser
try {
  await writeFile(log, '')
  await cp(web, site, { recursive: true, filter: file => path.basename(file) !== 'test-sources' })
  const fixtures = path.join(root, 'fixtures')
  execFileSync('bash', ['android-port/make-playback-network-fixture.sh', fixtures])
  await cp(path.join(fixtures, 'hi'), path.join(site, 'test-sources/motion'), { recursive: true })
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium', headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] })
  for (const [width, height] of [[390, 844], [1280, 854]]) {
    const data = path.join(root, 'data-' + width)
    await mkdir(path.join(data, 'android-settings'), { recursive: true })
    await writeFile(path.join(data, 'android-settings/onboarding.v1.json'), JSON.stringify({ version: 1, status: 'completed' }))
    const child = spawn(process.execPath, ['--import', preload, host], {
      env: { PATH: process.env.PATH, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: site, FY1_TEST_EGRESS_LOG: log },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let page
    try {
      const [url] = await Promise.race([once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(15000) }),
        once(child, 'exit').then(() => { throw Error('Android host startup failed') })])
      page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
      await exercise(page, url)
    } finally {
      await page?.close()
      if (child.exitCode === null && child.signalCode === null) {
        const ended = once(child, 'exit')
        const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
        child.kill()
        try { assert.deepEqual(await ended, [0, null]) } finally { clearTimeout(deadline) }
      }
    }
    assert.equal(await readFile(log, 'utf8'), '', 'Unexpected outbound calls')
    console.log(width + 'x' + height + ': no schedule or peer controls; both local HLS streams advance; no egress.')
  }
} finally {
  await browser?.close()
  await rm(root, { recursive: true, force: true })
}
