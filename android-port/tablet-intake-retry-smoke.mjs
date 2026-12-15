/** Exercise the real Android intake with local, repeatable resolver failures. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-intake-retry-'))
const log = path.join(profile, 'egress.log')
const preload = fileURLToPath(new URL('./cs2-schedule-fixture.mjs', import.meta.url))
let browser, child
try {
  await mkdir(path.join(profile, 'android-settings'))
  await writeFile(path.join(profile, 'android-settings/onboarding.v1.json'), '{"version":1,"status":"completed"}')
  await writeFile(log, '')
  child = spawn(process.execPath, ['--import', preload, host], {
    env: { PATH: process.env.PATH, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web, FY1_TEST_EGRESS_LOG: log },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [entry] = await Promise.race([once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(15000) }),
    once(child, 'exit').then(() => { throw Error('Android host startup failed') })])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'] })
  const page = await browser.newPage({ viewport: { width: 1422, height: 902 }, hasTouch: true,
    isMobile: true, reducedMotion: 'reduce', serviceWorkers: 'block' })
  page.setDefaultTimeout(8000)
  const attempts = [], unexpected = []
  page.on('pageerror', error => unexpected.push(error.name))
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== new URL(entry).origin) {
      unexpected.push('external request')
      return route.abort()
    }
    if (url.pathname === '/mobile/invoke' && request.method() === 'POST') {
      const { method, args } = request.postDataJSON()
      if (method === 'resolve') {
        attempts.push(args.role)
        return route.fulfill({ json: { ok: true, value: { ok: false,
          failure: { code: 'upstream-error', message: '测试：直播服务暂未响应' } } } })
      }
    }
    return route.continue()
  })
  await page.goto(entry)
  const dialog = page.getByRole('dialog', { name: '添加直播间' })
  const alerts = dialog.locator('.source-issue[role=alert]')
  const field = dialog.getByRole('textbox', { name: '直播间链接' })
  const button = (root, name) => root.getByRole('button', { name, exact: true })
  async function checkLayout(count) {
    await expect(alerts).toHaveCount(count)
    const { width, height } = page.viewportSize()
    const wide = width >= 840 && height >= 520
    const b = await dialog.evaluate(root => {
      const rect = el => {
        const { top, bottom, left, right } = el.getBoundingClientRect()
        return { top, bottom, left, right }
      }
      return {
        source: rect(root.querySelector('.intake-compose')), actions: rect(root.querySelector('.intake-actions')),
        footer: rect(root.querySelector('.intake-foot')), errors: [...root.querySelectorAll('.source-issue')].map(rect),
        overflow: root.scrollWidth - root.clientWidth,
      }
    })
    const info = JSON.stringify({ width, height, count, ...b })
    assert.ok(b.overflow <= 1, info)
    if (wide) assert.ok(b.actions.left >= b.source.right && Math.abs(b.source.top - b.actions.top) <= 1, info)
    let bottom = b.source.bottom
    for (const error of b.errors) {
      assert.ok(error.top >= bottom && error.top - bottom <= 24, info)
      assert.ok(error.left >= b.source.left - 1 && error.right <= b.source.right + 1, info)
      bottom = error.bottom
    }
    if (!wide) assert.ok(b.actions.top >= bottom, info)
    assert.ok(b.footer.top >= Math.max(b.actions.bottom, bottom) - 1, info)
    console.log(width + '×' + height, count + ' issue(s):', 'source top', b.source.top, 'actions top', b.actions.top)
  }
  await expect(field).toBeEnabled()
  await checkLayout(0)
  for (const [index, role] of ['official', 'commentary'].entries()) {
    await dialog.locator('.slot[data-role="' + role + '"]').getByRole('radio').tap()
    const link = 'https://www.youtube.com/watch?v=' + (index ? '53SxFKpbKDE' : 'LuKwFajn37U')
    await field.fill(link)
    await button(dialog, '添加').tap()
    await expect(alerts.first()).toContainText('直播服务暂未响应')
    await expect(field).toHaveValue(link)
    if (!index && process.env.FY1_LAYOUT_SHOTS)
      await page.screenshot({ path: path.join(process.env.FY1_LAYOUT_SHOTS, 'tablet-retry.png') })
    await checkLayout(index + 1)
    const retry = button(alerts.first(), '重试')
    await retry.tap()
    await expect.poll(() => attempts.length).toBe((index + 1) * 2)
    await checkLayout(index + 1)
  }
  assert.deepEqual(attempts, ['official', 'official', 'commentary', 'commentary'])
  for (const [width, height] of [[1280, 800], [960, 1280], [840, 520], [839, 520], [844, 390], [390, 844], [320, 680]]) {
    await page.setViewportSize({ width, height })
    await checkLayout(2)
  }
  await button(dialog, '历史记录').tap()
  await expect(page.getByRole('dialog', { name: '历史记录' })).toBeVisible()
  assert.deepEqual(unexpected, [])
  assert.equal(await readFile(log, 'utf8'), '')
} finally {
  await browser?.close()
  if (child && child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit')
    const timeout = setTimeout(() => child.kill('SIGKILL'), 2500)
    child.kill()
    try { await ended } finally { clearTimeout(timeout) }
  }
  await rm(profile, { recursive: true, force: true })
}
