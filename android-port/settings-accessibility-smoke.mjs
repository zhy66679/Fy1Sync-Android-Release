/**
 * Test the Android web UI, not a device: keyboard navigation and mobile insets
 * in Chromium, plus text contrast against actual computed solid backgrounds.
 * Set FY1_TEST_RUNTIME to an unpacked APK's assets/runtime, FY1_CHROME to Chrome.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-tabcheck-'))
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  const [entry] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('host startup failed') })])
  const endpoint = new URL(entry)
  async function settings(method, value) {
    const result = await fetch(endpoint.origin + '/mobile/invoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json',
        'x-fy1-capability': new URLSearchParams(endpoint.hash.slice(1)).get('fy1-cap') },
      body: JSON.stringify({ method, args: JSON.stringify(value) }),
    }).then(r => r.json())
    assert.equal(result.ok, true)
    if (result.value) return JSON.parse(result.value)
  }
  // A theme edit in the touch UI must not reset unrelated legacy preferences.
  await settings('setAndroidSettings', {
    shortcutsEnabled: false, shortcuts: { togglePlayback: ['KeyP', 'KeyV'], openSearch: ['KeyH'] }, performanceMode: true,
  })
  const saved = await settings('getAndroidSettings')
  assert.deepEqual(saved.shortcuts.togglePlayback, ['KeyP', 'KeyV'])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', err => errors.push(err.name))
  await page.goto(entry)
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  const intake = page.getByRole('dialog', { name: '添加直播间' })
  const dock = intake.getByRole('navigation', { name: '播放配置', exact: true })
  const launch = dock.getByRole('button', { name: '播放', exact: true })
  await expect(skip.or(launch).first()).toBeVisible()
  if (await skip.isVisible()) await skip.tap()
  await expect(dock).toHaveAttribute('data-config-dock', 'intake')
  await expect(dock.getByRole('button')).toHaveText(['播放', '外观', '网络', '工具'])
  await expect(dock.locator('button[aria-haspopup="dialog"]')).toHaveCount(4)
  await launch.press('Enter')
  const dialog = page.locator('dialog:has(.android-settings)')
  const panel = dialog.locator('.side-panel')
  const primary = dialog.getByRole('tablist', { name: '设置分区' })
  const tab = name => dialog.getByRole('tab', { name, exact: true })
  const secondary = dialog.getByRole('tablist', { name: '播放' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAccessibleName('播放')
  await expect(primary).toHaveAttribute('data-config-dock', 'sheet')
  await page.evaluate(() => document.fonts.ready)
  const cdp = await page.context().newCDPSession(page)
  async function navigate(key, destination) {
    await page.keyboard.press(key)
    await expect(tab(destination)).toBeFocused()
    await expect(tab(destination)).toHaveAttribute('aria-selected', 'true')
    const valid = await tab(destination).evaluate(button => {
      const style = getComputedStyle(button), box = button.getBoundingClientRect()
      const group = button.parentElement, panel = document.getElementById(button.getAttribute('aria-controls'))
      return button.matches(':focus-visible') && parseFloat(style.outlineWidth) >= 2
        && button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        && group.querySelectorAll('[aria-selected=true]').length === 1
        && group.querySelectorAll('[tabindex="0"]').length === 1 && button.tabIndex === 0
        && panel?.getAttribute('role') === 'tabpanel' && panel.getAttribute('aria-label') === button.textContent.trim()
    })
    assert.ok(valid, key + ': missing focus indicator, roving tab stop or panel association on ' + destination)
  }
  const layouts = [
    // width, height, simulated residual safe area top/bottom/left/right
    [320, 680, 36, 36, 0, 0], [390, 844, 48, 28, 0, 0],
    [844, 390, 0, 28, 40, 12], [680, 320, 0, 0, 0, 0],
    [1280, 800, 35, 28, 0, 0], [576, 460, 0, 22, 48, 0],
    [360, 320, 32, 24, 0, 0], [412, 905, 0, 0, 0, 0],
  ]
  for (const [width, height, top, bottom, left, right] of layouts) {
    const insets = { top, bottom, left, right }
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets })
    await page.setViewportSize({ width, height })
    await expect(primary).toHaveAttribute('aria-orientation', 'horizontal')
    await tab('播放').tap()
    await expect(secondary).toHaveAttribute('aria-orientation', 'horizontal')
    await tab('播放').focus()
    await navigate('ArrowLeft', '工具')
    await expect(dialog).toHaveAccessibleName('工具')
    await navigate('ArrowRight', '播放')
    await expect(dialog).toHaveAccessibleName('播放')
    await navigate('End', '工具')
    await navigate('Home', '播放')
    await page.keyboard.press('Tab')
    await expect(secondary.locator('[aria-selected=true]')).toBeFocused()
    await navigate('Home', '画质')
    await navigate('ArrowLeft', '画面匹配')
    await navigate('ArrowRight', '画质')
    await navigate('End', '画面匹配')
    await navigate('Shift+Tab', '播放')
    await navigate('End', '工具')
    await page.keyboard.press('Tab')
    await expect(tab('换机备份')).toBeFocused()
    await navigate('End', '关于')
    await navigate('ArrowLeft', '报错日志')
    await expect(panel.getByRole('switch', { name: '记录报错' })).not.toBeChecked()
    await navigate('Home', '换机备份')
    await navigate('ArrowRight', '使用指南')
    await page.keyboard.press('Tab')
    await expect(panel).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(panel.getByRole('button', { name: '重看新手引导', exact: true })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(panel).toBeFocused()
    await page.keyboard.press('End')
    await expect.poll(() => panel.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2)
    const outside = await dialog.evaluate((el, { top, bottom, left, right }) => {
      const invalid = [], style = getComputedStyle(el)
      if (parseFloat(style.paddingTop) !== top || parseFloat(style.paddingRight) !== right
        || parseFloat(style.paddingLeft) !== left) invalid.push('safe-area padding')
      for (const item of el.querySelectorAll('[role=tab], .android-settings-tip:last-child p')) {
        const box = item.getBoundingClientRect()
        if (box.left < left - 1 || box.right > innerWidth - right + 1 || box.bottom > innerHeight - bottom + 1
          || (item.tagName !== 'P' && box.top < top - 1)) invalid.push(item.innerText)
      }
      return invalid
    }, insets)
    assert.deepEqual(outside, [], width + 'x' + height + ' inset overlap: ' + outside.join(', '))
    await navigate('Shift+Tab', '使用指南')
    await navigate('Shift+Tab', '工具')
  }
  assert.equal(saved.androidAccent, '#FFAEC8')
  const colors = ['桃粉', '薄荷', '晴空', '雾紫', '杏橙', '麦黄', '#000000', '#FFFFFF', '#0000FF', '#880000']
  let minimum = 21, count = 0
  for (const name of colors) {
    if (name !== '桃粉') {
      await tab('外观').tap()
      const appearance = dialog.locator('.appearance')
      const pending = page.waitForResponse(r => r.url().endsWith('/mobile/invoke')
        && r.request().method() === 'POST' && r.request().postDataJSON().method === 'setAndroidSettings')
      if (name.startsWith('#')) {
        await appearance.getByLabel('自定义颜色').fill(name)
        await appearance.getByRole('button', { name: '应用', exact: true }).tap()
      } else {
        await appearance.getByRole('button', { name, exact: true }).tap()
      }
      assert.equal((await (await pending).json()).ok, true)
      await tab('工具').tap()
      await tab('使用指南').tap()
    }
    await expect(tab('使用指南')).toHaveAttribute('aria-selected', 'true')
    await expect(panel.locator('.android-touch-guide dd')).toHaveCount(13)
    await expect(panel.locator('.android-touch-guide h3')).toHaveText(['开始观看', '全屏播放', '双路直播', '外观与数据'])
    await expect(panel.locator('.android-touch-guide')).toContainText(/不提供在线赛程/)
    await expect(panel.locator('.android-touch-guide')).toContainText('先点 × 关闭画面和解说')
    await expect(panel.locator('.android-touch-guide')).toContainText('清理存储')
    const samples = await dialog.evaluate(el => {
      // Canvas resolves alpha and color spaces before computing relative luminance.
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
      function draw(color) { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1) }
      function luminance() {
        return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)).reduce((sum, v, i) => {
          const c = v / 255
          return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
        }, 0)
      }
      return Array.from(el.querySelectorAll('[role=tab], .android-touch-guide :is(h3,dt,dd)'), item => {
        const stack = []
        for (let node = item; node; node = node.parentElement) stack.push(getComputedStyle(node).backgroundColor)
        draw('#000000')
        stack.reverse().forEach(draw)
        // The selected pill is painted behind the label, not on the button itself.
        if (item.matches('[data-config-id][aria-selected=true]')) {
          const indicator = getComputedStyle(item, '::before')
          ctx.globalAlpha = Number(indicator.opacity)
          draw(indicator.backgroundColor)
          ctx.globalAlpha = 1
        }
        const bg = luminance()
        draw(getComputedStyle(item).color)
        const fg = luminance()
        return { label: item.textContent.slice(0, 8), ratio: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) }
      })
    })
    for (const { label, ratio } of samples) {
      assert.ok(ratio >= 4.5, name + ': low contrast on ' + label + ' (' + ratio + ')')
      minimum = Math.min(minimum, ratio)
      count++
    }
    const stored = await settings('getAndroidSettings')
    assert.deepEqual({ ...stored, androidAccent: saved.androidAccent }, saved)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(intake).toBeVisible()
  await expect(launch).toBeFocused()
  assert.deepEqual(errors, [])
  console.log(layouts.length + ' inset layouts: focus, ARIA, navigation, scrolling, legacy values preserved; '
    + count + ' text samples, min contrast ' + minimum.toFixed(2) + ':1.')
} finally {
  await browser?.close()
  if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit')
    const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
    child.kill()
    try { await ended } finally { clearTimeout(deadline) }
  }
  await rm(profile, { recursive: true, force: true })
}
