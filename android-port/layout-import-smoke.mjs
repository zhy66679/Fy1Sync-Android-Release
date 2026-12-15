import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-android-layout-'))
// The first-launch tutorial has its own touch tests. Exercise normal intake.
await mkdir(path.join(data, 'android-settings'))
await writeFile(path.join(data, 'android-settings/onboarding.v1.json'), JSON.stringify({ version: 1, status: 'completed' }))
const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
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
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  for (const [width, height] of [[320, 680], [360, 320], [390, 844], [430, 900], [820, 340], [960, 1280], [1280, 800]]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true })
    await page.addInitScript(() => {
      Element.prototype.requestFullscreen = () => Promise.reject(new Error('安卓全屏提示测试'))
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        readText: async () => 'https://www.youtube.com/watch?v=LuKwFajn37U',
      } })
    })
    let attempted
    await page.route('**/mobile/invoke', async route => {
      const body = route.request().postDataJSON()
      if (body.method !== 'resolve') return route.continue()
      attempted = body.args
      await route.fulfill({ json: { ok: true, value: { ok: false,
        failure: { code: 'network-error', message: '测试：直播服务暂未响应' } } } })
    })
    await page.goto(entry, { waitUntil: 'domcontentloaded' })
    const dialog = page.getByRole('dialog', { name: '添加直播间' })
    const skip = page.getByRole('button', { name: '跳过引导', exact: true })
    if (await skip.isVisible()) await skip.click()
    const picture = dialog.getByRole('radio', { name: /^画面/ })
    const field = dialog.getByRole('textbox', { name: '直播间链接' })
    const submit = dialog.getByRole('button', { name: '添加', exact: true })
    await expect(field).toBeEnabled()
    await expect(picture).toBeChecked()
    const compose = await dialog.locator('.intake-compose').boundingBox()
    const actions = await dialog.locator('.intake-actions').boundingBox()
    for (const name of ['搜索直播间', '收藏夹', '历史记录']) {
      const button = dialog.getByRole('button', { name, exact: true })
      await button.scrollIntoViewIfNeeded()
      const touch = await button.boundingBox()
      assert.ok(touch && touch.height >= 44 && touch.width >= 44 && touch.x >= 0
        && touch.x + touch.width <= width + 1 && touch.y >= -1 && touch.y + touch.height <= height + 1,
        `reachable Android intake control: ${name}`)
      await expect.poll(() => button.evaluate(node => {
        const box = node.getBoundingClientRect()
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      }), { message: `unobscured Android intake control: ${name}` }).toBe(true)
    }
    if (width >= 840 && height >= 520) assert.ok(actions.x >= compose.x + compose.width, 'tablet tools should occupy a separate pane')
    else assert.ok(actions.y > compose.y, 'phone tools should be stacked below the form')
    if (process.env.FY1_LAYOUT_SHOTS && (width === 390 || width === 1280))
      await page.screenshot({ path: path.join(process.env.FY1_LAYOUT_SHOTS, `intake-${width}.png`) })
    await picture.click()
    await expect(field).not.toBeFocused()
    await expect(field).toHaveAttribute('enterkeyhint', 'go')
    const link = 'https://www.youtube.com/watch?v=LuKwFajn37U'
    if (width === 390) {
      await page.evaluate(() => { navigator.clipboard.readText = async () => { throw new Error('denied') } })
      await dialog.getByRole('button', { name: '粘贴', exact: true }).tap()
      await expect(dialog.getByRole('status').filter({hasText:'请用键盘的粘贴功能'})).toBeVisible()
      await page.evaluate(value => { navigator.clipboard.readText = async () => value }, link)
      await dialog.getByRole('button', { name: '粘贴', exact: true }).tap()
      await expect(field).toHaveValue(link)
      assert.equal(attempted, undefined, 'pasting must never start playback by itself')
      await page.setViewportSize({width, height: 360})
      await submit.scrollIntoViewIfNeeded()
      const compact = await submit.boundingBox()
      assert.ok(compact && compact.y >= 0 && compact.y + compact.height <= 361, 'submit remains reachable while keyboard reduces viewport')
      await page.setViewportSize({width, height})
    } else {
      await field.fill(link)
    }
    await submit.scrollIntoViewIfNeeded()
    const bounds = await submit.boundingBox()
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= height + 1)
    await submit.tap()
    await expect(dialog.getByRole('alert').filter({ hasText: '直播服务暂未响应' })).toBeVisible()
    await expect(field).toHaveValue(link)
    await expect(picture).toBeChecked()
    assert.equal(attempted.platform, 'youtube')
    assert.equal(attempted.role, 'official')
    assert.ok(Object.values(attempted).includes(link))
    const skipIntake = dialog.getByRole('button', { name: '跳过', exact: true })
    await skipIntake.scrollIntoViewIfNeeded()
    await skipIntake.tap()
    await expect(dialog).toBeHidden()
    await expect(page.locator('.titlebar-controls')).toHaveCount(0)
    await expect(page.locator('.xs-state-error')).toHaveCount(0)
    if (width === 320) {
      const sound = page.getByRole('button', { name: '声音', exact: true })
      await sound.tap()
      const slider = page.getByRole('slider', { name: '画面音量' })
      await expect(slider).toBeVisible()
      const volume = await slider.boundingBox()
      assert.ok(volume && volume.x >= 0 && volume.x + volume.width <= width, 'volume slider fits the 320 px sound panel')
      await page.evaluate(() => window.fy1ClosePlayerLayer())
      await expect(slider).toBeHidden()
    }
    const openSettings = async () => {
      await expect(page.locator('[data-config-dock="player"]')).toHaveCount(0)
      await page.getByRole('button', { name: '更多', exact: true }).tap()
      await page.getByRole('dialog', { name: '播放工具' }).getByRole('button', { name: '设置', exact: true }).tap()
    }
    if (width <= 600 && height >= 700) {
      const header = page.locator('header.topbar')
      await page.getByRole('button', { name: '全屏', exact: true }).tap()
      const toast = page.getByRole('region', { name: '通知栏' }).getByRole('alert').filter({ hasText: '无法切换全屏' })
      await expect(toast).toBeVisible()
      const lastButtonBottom = await header.locator('button:visible').evaluateAll(buttons =>
        Math.max(...buttons.map(button => button.getBoundingClientRect().bottom)))
      assert.ok((await toast.boundingBox()).y >= lastButtonBottom, 'notice must be below player buttons')
      if (process.env.FY1_LAYOUT_SHOTS && width === 390)
        await page.screenshot({ path: path.join(process.env.FY1_LAYOUT_SHOTS, 'player.png') })
      await toast.getByRole('button', { name: '关闭全屏错误提示' }).tap()
      await openSettings()
      const settings = page.locator('dialog:has(.android-settings)')
      await expect(settings).toBeVisible()
      await settings.evaluate(node => Promise.all(node.getAnimations({ subtree: true })
        .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
        .map(animation => animation.finished.catch(() => {}))))
      const tablist = settings.getByRole('tablist', { name: '设置分区', exact: true })
      const tabs = tablist.getByRole('tab')
      await expect(tabs).toHaveCount(4)
      const mainPanel = settings.getByRole('tabpanel', { name: '播放', exact: true })
      const panelBox = await mainPanel.boundingBox()
      const tabsBox = await tablist.boundingBox()
      assert.ok(panelBox && tabsBox && tabsBox.y >= panelBox.y + panelBox.height - 2
        && tabsBox.y + tabsBox.height <= height + 1, 'phone settings navigation sits below its full-width content')
      assert.ok(panelBox.width >= width - 20, 'phone settings does not waste a side column')
      for (const name of ['播放', '外观', '网络', '工具']) {
        const rect = await tablist.getByRole('tab', { name, exact: true }).boundingBox()
        assert.ok(rect && rect.width >= 44 && rect.height >= 44 && rect.x >= 0
          && rect.x + rect.width <= width + 1, `reachable settings destination: ${name}`)
      }
      if (process.env.FY1_LAYOUT_SHOTS && width === 390)
        await page.screenshot({ path: path.join(process.env.FY1_LAYOUT_SHOTS, 'settings.png') })
      await settings.getByRole('tab', { name: '画面匹配', exact: true }).tap()
      await expect(settings.getByRole('tabpanel', { name: '画面匹配' })).toBeVisible()
    }
    if (width >= 960 && height >= 520) {
      await openSettings()
      const settings = page.locator('dialog:has(.android-settings)')
      await expect(settings).toBeVisible()
      const rail = settings.getByRole('tablist', { name: '设置分区', exact: true })
      const panel = settings.getByRole('tabpanel', { name: '播放', exact: true })
      const [railBox, box] = await Promise.all([rail.boundingBox(), panel.boundingBox()])
      assert.ok(railBox && box && railBox.y >= box.y + box.height - 2
        && box.width >= 480, 'wide tablet places navigation below the settings')
      await rail.getByRole('tab', { name: '网络', exact: true }).tap()
      await expect(settings.getByRole('tabpanel', { name: '网络', exact: true })).toBeVisible()
      if (process.env.FY1_LAYOUT_SHOTS && width === 1280)
        await page.screenshot({ path: path.join(process.env.FY1_LAYOUT_SHOTS, 'settings-tablet.png') })
    }
    await page.close()
    console.log(`${width}×${height}: add/retry/exit controls are reachable, failed import keeps original URL and slot`)
  }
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
