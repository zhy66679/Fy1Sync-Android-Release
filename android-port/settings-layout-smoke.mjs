/** Exercise Android Settings through the same mobile bridge used in the APK. */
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
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-settings-'))
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  const [entry] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('host startup failed') })])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  const emulation = await page.context().newCDPSession(page)
  const errors = []
  page.on('pageerror', err => errors.push(err.name))
  await page.goto(entry)
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  const intake = page.getByRole('dialog', { name: '添加直播间' })
  const launch = name => intake.locator('[data-config-dock="intake"]').getByRole('button', { name, exact: true })
  await expect(skip.or(launch('播放')).first()).toBeVisible({ timeout: 15000 })
  if (await skip.isVisible()) await skip.tap()
  await expect(intake.getByRole('button', { name: '设置', exact: true })).toHaveCount(0)
  await launch('播放').tap()
  const dialog = page.locator('dialog:has(.android-settings)')
  const panel = dialog.locator('.side-panel')
  const primary = dialog.getByRole('tablist', { name: '设置分区' })
  const tab = name => dialog.getByRole('tab', { name, exact: true })
  const tap = async name => {
    await tab(name).tap()
    await expect(tab(name)).toHaveAttribute('aria-selected', 'true')
  }
  await expect(dialog).toBeVisible()
  await expect(panel).toHaveAttribute('data-page', 'quality')
  await expect(primary).toHaveAttribute('data-config-dock', 'sheet')
  await page.evaluate(() => document.fonts.ready)
  const check = async (name, width) => {
    const issues = await dialog.evaluate(el => {
      const failures = []
      for (const node of el.querySelectorAll('.side-panel,.settings-page,[role="tablist"],[role="tab"]')) {
        if (node.scrollWidth > node.clientWidth + 1) failures.push([node.className, node.getAttribute('role'), node.scrollWidth, node.clientWidth])
        if (node.getAttribute('role') !== 'tab') continue
        const box = node.getBoundingClientRect()
        if (box.width < 47.99 || box.height < 47.99 || box.left < 0 || box.right > innerWidth + 1) failures.push([node.innerText, box])
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        if (box.top < -1 || box.bottom > innerHeight + 1 || !node.contains(hit)) {
          failures.push(['obscured tab', node.innerText, box, hit?.className])
        }
      }
      return failures
    })
    assert.deepEqual(issues, [], name + ' @' + width + 'px ' + JSON.stringify(issues))
    await expect(dialog.locator('[role="alert"]')).toHaveCount(0)
    await expect(dialog.locator('.shortcut-table,.shortcut-keys,kbd')).toHaveCount(0)
    assert.doesNotMatch(await dialog.innerText(), /快捷键|\b(?:Shift|Ctrl|Alt)\b/i, 'no desktop key editor or keyboard hints')
    if (process.env.FY1_SETTINGS_SHOTS && [320, 390, 820, 1280].includes(width))
      await page.screenshot({ path: path.join(process.env.FY1_SETTINGS_SHOTS, 'settings-' + width + '-' + name + '.png'), animations: 'disabled' })
  }
  const checkDock = async (width, height, bottomInset = 0) => {
    await expect(primary).toHaveAttribute('aria-orientation', 'horizontal')
    await expect(primary.getByRole('tab')).toHaveCount(4)
    await expect(primary.getByRole('tab', { selected: true })).toHaveCount(1)
    await expect(primary).toBeInViewport({ ratio: 0.99 })
    const reduced = await primary.getByRole('tab').evaluateAll(tabs => tabs.every(tab =>
      [getComputedStyle(tab), getComputedStyle(tab, '::before'), getComputedStyle(tab.querySelector('svg'))]
        .every(style => style.animationName === 'none' && style.transitionDuration.split(',').every(t => parseFloat(t) <= 0.001))))
    assert.ok(reduced, 'reduced motion must suppress visible dock transitions and jelly animation')
    const navBox = await primary.boundingBox(), content = await panel.boundingBox(), sheet = await dialog.boundingBox()
    assert.ok(navBox && content && sheet, 'configuration dock and active panel must be on screen')
    const bottom = height - navBox.y - navBox.height
    assert.ok(navBox.x >= 4 && Math.abs(navBox.x * 2 + navBox.width - width) <= 2 && bottom >= Math.max(3, bottomInset),
      'phone and tablet navigation should float with clear margins: ' + JSON.stringify({ width, height, navBox }))
    assert.ok(content.y + content.height <= navBox.y + 1 && navBox.y - content.y - content.height < 24,
      'dock must be below the panel without covering or wasting content space')
    assert.ok(content.width >= sheet.width - 20, 'settings occupy the available sheet width without a rail')
  }
  const checkLastRow = async (target, name) => {
    await panel.evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }))
    const onScreen = await target.evaluate(el => {
      const rect = el.getBoundingClientRect()
      const scroller = el.closest('.side-panel').getBoundingClientRect()
      const dock = el.closest('.android-settings').querySelector('[data-config-dock="sheet"]')
      const bottom = Math.min(scroller.bottom, dock.getBoundingClientRect().top)
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 2)
      return rect.bottom <= bottom + 1 && rect.bottom > scroller.top && el.contains(hit)
    })
    assert.ok(onScreen, name + ': scrolling to the end must reveal the last row above the dock')
  }
  for (const [width, height] of [[320, 680], [360, 320], [390, 844], [430, 900], [600, 330], [680, 320], [820, 340], [960, 1280], [1280, 800]]) {
    await page.setViewportSize({ width, height })
    // The native host normally handles system bars. Exercise a residual gesture
    // inset too so the WebView dock cannot occupy the home gesture region.
    const bottomInset = width === 430 ? 24 : 0
    await emulation.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: bottomInset } })
    await tap('播放')
    await checkDock(width, height, bottomInset)
    await expect(dialog.getByRole('tab', { name: '快捷键' })).toHaveCount(0)
    for (const name of ['画质', '同步', '解码', '画面匹配', '外观', '网络', '工具', '换机备份', '使用指南', '清理存储', '取流工具', '报错日志', '关于']) {
      await tap(name)
      if (name === '取流工具') {
        await expect(panel.getByText('ffmpeg', { exact: true })).toBeVisible()
        await expect(panel.getByRole('button', { name: '更新 yt-dlp' })).toHaveCount(0)
      } else if (name === '换机备份') {
        await expect(panel).toHaveAttribute('data-page', 'backup')
        for (const label of ['导入备份', '导出备份']) {
          const button = panel.getByRole('button', { name: label, exact: true })
          await expect(button).toBeVisible()
          const bounds = await button.boundingBox()
          assert.ok(bounds.width >= 44 && bounds.height >= 44 && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
        }
      } else if (name === '使用指南') {
        await expect(panel.getByText('弹幕记录', { exact: true })).toBeVisible()
        await expect(panel.locator('input')).toHaveCount(0)
        await expect(panel.getByRole('button')).toHaveCount(1)
        await expect(panel.getByRole('button', { name: '重看新手引导' })).toBeVisible()
        await expect(panel).toHaveAttribute('data-page', 'touch')
        const guide = await panel.innerText()
        for (const term of [/轻点|单击/, /静置|无操作/, /3(?:\.2)?\s*秒/, /进度条/, /追新/, /更多/, /主播名或关键词/, /暂不支持账号登录/, /文件未加密/]) assert.match(guide, term)
        assert.doesNotMatch(guide, /抖音/)
        await expect(panel.locator('.shortcut-table, .shortcut-keys, kbd')).toHaveCount(0)
      } else if (name === '清理存储') {
        await expect(panel).toHaveAttribute('data-page', 'storage')
        await expect(panel.getByRole('button', { name: '重新扫描' })).toBeEnabled()
        for (const label of ['重新扫描', '清理暂存']) {
          const box = await panel.getByRole('button', { name: label, exact: true }).boundingBox()
          assert.ok(box.width >= 48 && box.height >= 48 && box.x >= 0 && box.x + box.width <= width + 1)
        }
        await checkLastRow(panel.locator('.storage-note p').last(), name)
      } else if (name === '报错日志') {
        await expect(panel).toHaveAttribute('data-page', 'error-log')
        await expect(panel.getByRole('switch', { name: '记录报错' })).not.toBeChecked()
        await expect(panel.locator('.log-empty')).toBeVisible()
        await checkLastRow(panel.locator('.log-empty'), name)
      } else if (name === '关于') {
        const about = await panel.innerText()
        for (const term of [/Android 8\.0/, /arm64-v8a/, /小米平板 7 Ultra/, /K100PM/, /澎湃 OS 4/, /换机备份/]) assert.match(about, term)
        await checkLastRow(panel.getByRole('button', { name: '重新查看新手引导' }), name)
      }
      await check(name, width)
      if (name === '使用指南') await checkLastRow(panel.locator('.android-settings-tip p').last(), name)
      if (name === '网络') await checkLastRow(panel.getByRole('button', { name: '保存', exact: true }), name)
    }
    console.log(width + '×' + height + ': 12 settings pages accessible')
  }
  await tap('网络')
  const input = dialog.getByRole('textbox', { name: 'YouTube / Twitch 代理地址' })
  await input.fill('http://127.0.0.1:7788')
  await page.setViewportSize({ width: 390, height: 360 })
  await expect(primary).toHaveAttribute('aria-orientation', 'horizontal')
  await expect(input).toHaveValue('http://127.0.0.1:7788')
  await expect(input).toBeFocused()
  await expect(input).toBeInViewport({ ratio: 0.99 })
  await checkDock(390, 360)
  const save = panel.getByRole('button', { name: '保存', exact: true })
  await checkLastRow(save, 'keyboard-sized network panel')
  await save.tap()
  await expect(panel.getByRole('status').filter({ hasText: '已保存' })).toBeVisible()
  await checkLastRow(panel.getByRole('status'), 'proxy save confirmation')
  await tap('外观')
  await panel.getByRole('button', { name: '晴空', exact: true }).tap()
  await expect(tab('外观')).toHaveCSS('color', 'rgb(145, 203, 255)')
  await tap('网络')
  await expect(input).toHaveValue('http://127.0.0.1:7788/')
  await tab('网络').press('ArrowRight')
  await expect(tab('工具')).toBeFocused()
  await expect(tab('换机备份')).toHaveAttribute('aria-selected', 'true')
  await tap('播放')
  await expect(tab('画面匹配')).toHaveAttribute('aria-selected', 'true')
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(dialog).toHaveCount(0)
  await expect(intake).toBeVisible()
  await page.setViewportSize({ width: 960, height: 1280 })
  // The intake launcher is an explicit destination, not "restore last page".
  await launch('播放').tap()
  await expect(panel).toHaveAttribute('data-page', 'quality')
  await expect(tab('播放')).toHaveCSS('color', 'rgb(145, 203, 255)')
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(dialog).toHaveCount(0)
  // A network page opened directly must handle the IME even before any internal tab change.
  await launch('网络').tap()
  await expect(panel).toHaveAttribute('data-page', 'network')
  await expect(input).toHaveValue('http://127.0.0.1:7788/')
  await input.fill('http://127.0.0.1:7799')
  await page.setViewportSize({ width: 360, height: 320 })
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('http://127.0.0.1:7799')
  await expect(input).toBeInViewport({ ratio: 0.99 })
  await checkDock(360, 320)
  await dialog.getByRole('button', { name: '关闭', exact: true }).tap()
  await expect(dialog).toHaveCount(0)
  await launch('网络').tap()
  await expect(input).toHaveValue('http://127.0.0.1:7788/')
  assert.deepEqual(errors, [])
  console.log('Direct and in-sheet proxy drafts survive resize; explicit save, discard, accent, arrow keys, tab retention and Android Back passed.')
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
