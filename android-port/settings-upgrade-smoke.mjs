/** Switch two unpacked, signed APK runtimes over the same synthetic app profile. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'

const oldRuntime = process.env.FY1_OLD_RUNTIME
const newRuntime = process.env.FY1_TEST_RUNTIME
assert.ok(oldRuntime && newRuntime, 'Set old and new unpacked assets/runtime paths.')
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-settings-upgrade-'))
let browser, child
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
  child.kill()
  try { await exited } finally { clearTimeout(timer) }
}
async function boot(runtime, legacy) {
  await stop()
  child = spawn(process.execPath, [path.join(runtime, 'host/host.js')], {
    env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: path.join(runtime, 'web') },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') })])
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await page.goto(url)
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
  const gear = intake.getByRole('button', { name: '设置', exact: true })
  const appearance = intake.locator('[data-config-dock="intake"]').getByRole('button', { name: '外观', exact: true })
  await expect(skip.or(gear).or(appearance).first()).toBeVisible()
  if (await skip.isVisible()) await skip.tap()
  await expect(gear.or(appearance).first()).toBeVisible()
  const gearLayout = legacy && await gear.isVisible()
  if (!gearLayout) await expect(gear).toHaveCount(0)
  await (gearLayout ? gear : appearance).tap()
  const dialog = page.locator('dialog:has(.android-settings)')
  await expect(dialog).toHaveAccessibleName(gearLayout ? '设置' : '外观')
  return { page, dialog, intake }
}
const tab = (dialog, label) => dialog.getByRole('tab', { name: label, exact: true })
const proxyField = dialog => dialog.getByRole('textbox', { name: 'YouTube / Twitch 代理地址' })
const proxy = 'http://127.0.0.1:7788'
try {
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    headless: true, args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'] })
  const before = await boot(oldRuntime, true)
  if (await tab(before.dialog, '通用').count()) {
    await tab(before.dialog, '通用').tap()
    // Versions up to Test25 used a keyboard editor; Test26–30 use a touch guide.
    if (await tab(before.dialog, '快捷键').count()) {
      await tab(before.dialog, '快捷键').tap()
      await expect(before.dialog.locator('.side-panel')).toContainText('回退解说')
    } else {
      await tab(before.dialog, '触控').tap()
      await expect(before.dialog.locator('[data-page="touch"]')).toContainText('全屏')
    }
  } else {
    // Test31 already has four destinations and the same stored preferences.
    await tab(before.dialog, '工具').tap()
    await tab(before.dialog, '使用指南').tap()
    await expect(before.dialog.locator('[data-page="touch"]')).toContainText('全屏')
  }
  await tab(before.dialog, '外观').tap()
  await before.dialog.getByRole('button', { name: '晴空', exact: true }).tap()
  await expect(before.dialog.getByRole('button', { name: '晴空', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await tab(before.dialog, '网络').tap()
  await proxyField(before.dialog).fill(proxy)
  await before.dialog.getByRole('button', { name: '保存', exact: true }).tap()
  await expect(before.dialog.getByRole('status').filter({ hasText: '已保存' })).toBeVisible()
  await before.page.close()

  const after = await boot(newRuntime, false)
  await expect(tab(after.dialog, '外观')).toHaveAttribute('aria-selected', 'true')
  await expect(after.dialog.getByRole('button', { name: '晴空', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await tab(after.dialog, '网络').tap()
  await expect(proxyField(after.dialog)).toHaveValue(proxy + '/')
  await tab(after.dialog, '工具').tap()
  await expect(tab(after.dialog, '换机备份')).toHaveAttribute('aria-selected', 'true')
  await expect(tab(after.dialog, '快捷键')).toHaveCount(0)
  await tab(after.dialog, '使用指南').tap()
  await expect(after.dialog.locator('[data-page="touch"]')).toContainText('全屏')
  assert.equal(await after.page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(after.dialog).toBeHidden()
  await expect(after.intake).toBeVisible()
  console.log('Upgrade between unpacked Android releases: persisted accent and app routing survive, touch guide and Back work.')
} finally {
  await browser?.close()
  await stop()
  await rm(profile, { recursive: true, force: true })
}
