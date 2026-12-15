/**
 * Touch the packaged unified Android intake. Intercept only resolution so this checks
 * local validation, role, canonical URL, layout and retry without public I/O.
 * For actual host resolution + HLS, see douyin-release-smoke.mjs.
 */
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-douyin-entry-'))
await mkdir(path.join(data, 'android-settings'))
await writeFile(path.join(data, 'android-settings/onboarding.v1.json'), '{"version":1,"status":"completed"}')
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
    once(child, 'exit').then(() => { throw Error('Android host failed to start') }),
  ])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  for (const [width, height] of [[320, 680], [390, 844], [1280, 800]]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true })
    const attempted = []
    const errors = []
    page.on('pageerror', err => errors.push(err.name))
    await page.addInitScript(() => {
      window.reads = 0
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        readText: async () => {
          window.reads++
          return '主播正在直播\t请点击\r\nhttps://v.douyin.com/abc_1/?from=app\n复制链接打开抖音'
        },
      } })
    })
    await page.route('**/mobile/invoke', async route => {
      const body = route.request().postDataJSON()
      if (body.method !== 'resolve') return route.continue()
      attempted.push(body.args)
      await route.fulfill({ json: { ok: true, value: { ok: false,
        failure: { code: 'network-error', message: '测试：直播暂时不可用' } } } })
    })
    await page.goto(entry, { waitUntil: 'domcontentloaded' })
    const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
    const button = name => intake.getByRole('button', { name, exact: true })
    const shortcut = button('历史记录')
    await expect(intake).toBeVisible()
    await expect(button('抖音直播')).toHaveCount(0)
    await expect(intake.locator('.intake-actions button')).toHaveCount(3)
    for (const name of ['搜索直播间', '收藏夹', '历史记录']) await expect(button(name)).toBeEnabled()
    const field = intake.getByRole('textbox', { name: '直播间链接' })
    const submit = button('添加')
    await expect(shortcut).toBeEnabled()
    await shortcut.scrollIntoViewIfNeeded()
    const box = await shortcut.boundingBox()
    assert.ok(box && box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width + 1)
    assert.ok(await shortcut.evaluate(node => {
      const rect = node.getBoundingClientRect()
      const panel = node.parentElement.getBoundingClientRect()
      return rect.bottom <= panel.bottom + 1 && node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    }), 'History should replace the old Douyin tile without clipping or overlaps')
    assert.equal(await page.evaluate(() => window.reads), 0, 'opening the entry must not touch the clipboard')
    await expect(submit).toBeDisabled()
    const invalid = 'https://www.douyin.com/video/123'
    await field.fill(invalid)
    await submit.tap()
    await expect(intake.getByRole('alert').filter({ hasText: /抖音直播间|短视频/ })).toBeVisible()
    await expect(field).toHaveValue(invalid)
    await field.fill('')
    await button('粘贴').tap()
    await expect(field).toHaveValue('https://v.douyin.com/abc_1/')
    assert.equal(await page.evaluate(() => window.reads), 1)
    assert.equal(attempted.length, 0, 'no submission on invalid input or paste')
    await submit.tap()
    await expect(field).toHaveValue('https://v.douyin.com/abc_1/')
    assert.equal(attempted[0].platform, 'douyin')
    assert.equal(attempted[0].role, 'official')
    assert.ok(Object.values(attempted[0]).includes('https://v.douyin.com/abc_1/'))
    await intake.getByRole('radio', { name: /^解说/ }).tap()
    await field.fill('12345678901234567890')
    const picker = intake.getByRole('radiogroup', { name: '选择房间号所属平台' })
    await expect(picker).toBeVisible()
    const douyin = picker.getByRole('radio', { name: '抖音', exact:true })
    await expect(picker.getByRole('radio')).toHaveCount(4)
    await expect(submit).toBeDisabled()
    await douyin.tap()
    await expect(submit).toBeEnabled()
    await submit.tap()
    await expect(douyin).toHaveAttribute('aria-checked', 'true')
    await expect(field).toHaveValue('12345678901234567890')
    assert.equal(attempted[1].platform, 'douyin')
    assert.equal(attempted[1].role, 'commentary')
    assert.ok(Object.values(attempted[1]).includes('https://live.douyin.com/12345678901234567890'))
    await field.evaluate(node => {
      const data = new DataTransfer()
      data.setData('text/plain', '复制下方链接\nhttps://live.douyin.com/321?from=app\n观看直播')
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await expect(field).toHaveValue('https://live.douyin.com/321')
    await expect(picker).toHaveCount(0)
    await field.fill('123')
    await expect(picker).toBeVisible()
    await picker.getByRole('radio', { name: '虎牙', exact: true }).tap()
    await expect(douyin).toHaveAttribute('aria-checked', 'false')
    await submit.tap()
    await expect(field).toHaveValue('123')
    assert.equal(attempted.length, 3)
    assert.equal(attempted[2].platform, 'huya', 'Douyin preference should not override another platform')
    assert.equal(attempted[2].role, 'commentary')
    assert.deepEqual(errors, [])
    console.log(width + '×' + height + ': History tile, common intake, invalid link, both paste paths, role, 20-digit ID, platform switch passed')
    await page.close()
  }
} finally {
  await browser?.close()
  child.kill()
  await rm(data, { recursive: true, force: true })
}
