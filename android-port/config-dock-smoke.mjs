/**
 * Touch the real Android renderer + host with a local, advancing HLS producer.
 * FY1_TEST_RUNTIME may point to an unpacked APK's assets/runtime; nothing is
 * written into the bundle. Requires Chromium, FFmpeg and Playwright.
 * CSS viewports, not measurements on physical HyperOS devices. Optionally
 * set FY1_DOCK_SIZES=390x844,1280x854 to rerun just those cases.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(process.env.FY1_TEST_WEB ?? (runtime ? path.join(runtime, 'web') : 'dist/android-original-ui'))
const preload = fileURLToPath(new URL('./playback-network-fixture.mjs', import.meta.url))
const data = await mkdtemp(path.join(tmpdir(), 'fy1-config-dock-'))
const fixtures = path.resolve(process.env.FY1_TEST_NETWORK_FIXTURES ?? path.join(data, 'fixtures'))
const sections = { 播放: 'quality', 外观: 'appearance', 网络: 'network', 工具: 'backup' }
const sizes = [[320, 680], [360, 320], [390, 844], [844, 390],
  [1280, 854], [1600, 1068], [640, 854], [426, 854], [854, 1280]]
const subset = process.env.FY1_DOCK_SIZES?.split(',')

// Check actual hit testing before Playwright could scroll a clipped target
// into view. Sample inside the rounded ends, not transparent corner pixels.
async function geometry(dock, place) {
  await expect(dock).toBeVisible()
  await expect(dock.locator('button')).toHaveText(Object.keys(sections))
  assert.deepEqual(await dock.locator('button').evaluateAll(nodes => nodes.map(n => n.dataset.configId)),
    ['playback', 'appearance', 'network', 'tools'])
  const { targets, bottomGap, otherEdge, top } = await dock.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    const targets = [...el.querySelectorAll('button')].map(button => {
      const { x, y, width, height } = button.getBoundingClientRect()
      const hit = [[.5, .5], [.2, .5], [.8, .5], [.5, .2], [.5, .8]].every(([dx, dy]) =>
        button.contains(document.elementFromPoint(x + dx * width, y + dy * height)))
      return { label: button.textContent, x, y, width, height, hit,
        fits: x >= 0 && y >= 0 && x + width <= innerWidth + 1 && y + height <= innerHeight + 1 }
    })
    const dialog = el.closest('dialog')
    const other = dialog?.querySelector('.settings-body') ?? el.closest('.intake')?.querySelector('.android-intake-scroll')
    const transport = el.closest('.theater[data-chrome=on]')?.querySelectorAll('.dock button,.dock input[type=range]') ?? []
    const above = other ? [other] : [...transport].filter(e => e.getClientRects().length && !e.closest('.pop'))
    return { targets, top: bounds.top, bottomGap: (dialog?.getBoundingClientRect().bottom ?? innerHeight) - bounds.bottom,
      otherEdge: Math.max(0, ...above.map(e => e.getBoundingClientRect().bottom)) }
  })
  assert.ok(bottomGap >= -1 && bottomGap < 64, place + ' dock at bottom, gap=' + bottomGap)
  assert.ok(otherEdge <= top + 1, place + ' content overlaps dock: ' + otherEdge + ' > ' + top)
  for (const [i, target] of targets.entries()) {
    const { x, y, width, height, hit, fits } = target
    assert.ok(width >= 44 && height >= 44 && fits && hit, place + ' clipped or covered: ' + JSON.stringify(target))
    if (i) assert.ok(Math.abs(y - targets[0].y) <= 1 && x >= targets[i - 1].x + targets[i - 1].width - .5,
      place + ' must use one horizontal row without overlapping touch areas')
  }
}

async function exercise(page, url, name) {
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(6000)
  const button = label => page.getByRole('button', { name: label, exact: true })
  const back = async () => assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
  const sheet = page.locator('dialog[open]:has(.android-settings)')
  const tabBar = sheet.locator('[data-config-dock=sheet]')
  const stage = page.locator('main.theater')
  const picture = async () => {
    const box = await stage.boundingBox()
    await page.touchscreen.tap(box.x + box.width * .4, box.y + box.height * .4)
  }
  const shot = async place => {
    if (process.env.FY1_LAYOUT_SHOTS) await page.screenshot({
      path: path.join(process.env.FY1_LAYOUT_SHOTS, 'dock-' + name + '-' + place + '.png') })
  }
  const selected = async label => {
    await expect(sheet).toHaveAccessibleName(label)
    await expect(tabBar).toHaveAttribute('aria-orientation', 'horizontal')
    await expect(tabBar.locator('[aria-selected=true]')).toHaveText(label)
    await expect(sheet.locator('.settings-body')).toHaveAccessibleName(label)
    await expect(sheet.locator('.side-panel')).toHaveAttribute('data-page', sections[label])
    await expect(sheet.locator('.side-panel')).toBeVisible()
    await expect(sheet.locator('[aria-orientation=vertical], [data-rail=true]')).toHaveCount(0)
  }
  const noPlayerDock = async () => {
    await expect(stage.locator('[data-config-dock], .android-player-config')).toHaveCount(0)
    await expect(stage).not.toHaveAttribute('data-player-config', 'true')
    assert.equal(await stage.locator('.dock').evaluate(el => getComputedStyle(el, '::after').content), 'none')
  }
  const homeLaunchers = async () => {
    const dock = page.locator('[data-config-dock=intake]')
    await expect(page.locator('[data-config-dock]:visible')).toHaveCount(1)
    await expect(button('设置')).toHaveCount(0)
    await geometry(dock, 'intake')
    await shot('intake')
    for (const label of Object.keys(sections)) {
      await dock.getByRole('button', { name: label, exact: true }).tap()
      await selected(label)
      if (label === '播放') {
        await sheet.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))))
        await expect(page.locator('[data-config-dock]:visible')).toHaveCount(1)
        await geometry(tabBar, 'sheet')
        await shot('sheet')
      }
      if (label === '外观') {
        for (const next of ['网络', '工具']) {
          await tabBar.getByRole('tab', { name: next, exact: true }).tap()
          await selected(next)
        }
      }
      await back()
      await expect(sheet).toHaveCount(0)
      await expect(dock).toBeVisible()
      await expect(intake).toBeVisible()
    }
  }
  const playerSettings = async () => {
    await noPlayerDock()
    await shot('player')
    {
      // A non-interactive meter can obscure a button even if hit testing passes.
      const meter = stage.locator('.android-playback-network')
      if (page.viewportSize().height > 390) await expect(meter).toBeVisible()
      if (await meter.isVisible()) {
        const overlaps = await meter.evaluate(el => {
          const bounds = el.getBoundingClientRect()
          return [...el.closest('.theater').querySelectorAll('.dock button,.dock input[type=range]')]
            .filter(node => !node.closest('.pop') && node.getClientRects().length)
            .filter(node => {
              const r = node.getBoundingClientRect()
              return r.top < bounds.bottom - 1 && r.bottom > bounds.top + 1 &&
                r.left < bounds.right - 1 && r.right > bounds.left + 1
            }).map(node => node.getAttribute('aria-label') || node.textContent)
        })
        assert.deepEqual(overlaps, [], 'network readout must not cover playback targets')
      }
    }
    await button('更多').tap()
    const tools = page.getByRole('dialog', { name: '播放工具', exact: true })
    await tools.getByRole('button', { name: '设置', exact: true }).tap()
    await expect(tools).toBeHidden()
    await selected('播放')
    await expect(page.locator('[data-config-dock]:visible')).toHaveCount(1)
    for (const label of ['外观', '网络', '工具']) {
      await tabBar.getByRole('tab', { name: label, exact: true }).tap()
      await selected(label)
    }
    await back()
    await expect(sheet).toHaveCount(0)
    await expect(tools).toBeHidden()
    await expect(intake).toBeHidden()
    await noPlayerDock()
  }
  await page.goto(url)
  const guide = button('跳过引导')
  const input = intake.getByRole('textbox', { name: '直播间链接' })
  await expect(guide.or(input).first()).toBeVisible()
  if (await guide.isVisible()) await guide.tap()
  await expect(intake).toBeVisible()
  await homeLaunchers()
  await input.fill('https://playback.example.org/master.m3u8')
  await intake.getByRole('button', { name: '添加', exact: true }).tap()
  const video = page.locator('video.media-element[data-role=official]')
  await expect.poll(() => video.evaluate(v => v.videoHeight), { timeout: 20000 }).toBe(288)
  if (await intake.isVisible()) await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
  await expect.poll(() => video.evaluate(v => !v.paused && v.readyState >= 3 && v.currentTime > .2)).toBe(true)
  const original = await video.elementHandle()
  const state = await video.evaluate(v => {
    v.dockEvents = []
    for (const type of ['loadstart', 'emptied', 'pause', 'error']) {
      v.addEventListener(type, () => v.dockEvents.push(type))
    }
    v.dockWaits = []
    let waitStart
    v.addEventListener('waiting', () => { waitStart ??= performance.now() })
    v.addEventListener('playing', () => {
      if (waitStart !== undefined) v.dockWaits.push(Math.round(performance.now() - waitStart))
      waitStart = undefined
    })
    return { source: v.currentSrc, time: v.currentTime }
  })
  if (await stage.getAttribute('data-chrome') !== 'on') await picture()
  await expect(stage).toHaveAttribute('data-chrome', 'on')
  await playerSettings()
  if (name === '390x844') {
    await expect(stage).toHaveAttribute('data-chrome', 'off', { timeout: 9000 })
    await noPlayerDock()
    await picture()
    await expect(stage).toHaveAttribute('data-chrome', 'on')
    await noPlayerDock()
  }
  if (await stage.getAttribute('data-chrome') !== 'on') await picture()
  await button('全屏').tap()
  const fullscreen = () => page.evaluate(() => Boolean(document.fullscreenElement))
  await expect.poll(fullscreen).toBe(true)
  await expect(stage).toHaveAttribute('data-chrome', 'off')
  await expect(page.locator('[data-config-dock]:visible')).toHaveCount(0)
  await picture()
  await expect(stage).toHaveAttribute('data-chrome', 'on')
  await expect(button('退出全屏')).toBeVisible()
  await expect(page.locator('[data-config-dock]:visible')).toHaveCount(0)
  await back()
  await expect.poll(fullscreen).toBe(false)
  await noPlayerDock()
  const before = await video.evaluate(v => v.currentTime)
  await expect.poll(() => video.evaluate((v, node) => v === node &&
    !v.paused && v.readyState >= 3 ? v.currentTime : -1, original)).toBeGreaterThan(Math.max(before, state.time) + .15)
  await back()
  await expect(intake.locator('[data-config-dock=intake]')).toBeVisible()
  await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
  await expect(intake).toBeHidden()
  await noPlayerDock()
  const end = await video.evaluate(v => ({ source: v.currentSrc, events: v.dockEvents, waits: v.dockWaits }))
  assert.equal(end.source, state.source)
  assert.deepEqual(end.events, [], 'no restart or unintended pause')
  assert.deepEqual(errors, [])
  console.log(name + ': 4 home entries, More → Settings, Back, fullscreen, dock-free player, same HLS; waits (ms)=' + JSON.stringify(end.waits))
}

let browser
try {
  if (subset) assert.ok(subset.every(name => sizes.some(size => size.join('x') === name)), 'unknown FY1_DOCK_SIZES value')
  if (!process.env.FY1_TEST_NETWORK_FIXTURES) execFileSync('bash', ['android-port/make-playback-network-fixture.sh', fixtures])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium', headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] })
  for (const [width, height] of sizes) {
    const name = width + 'x' + height
    if (subset && !subset.includes(name)) continue
    // Each host owns a fresh finite live playlist clock, and private settings.
    const child = spawn(process.execPath, ['--import', preload, host], {
      env: { ...process.env, FY1_LOCAL_DATA: path.join(data, name), FY1_LOCAL_WEB: web, FY1_CHECK_STATS: '1',
        FY1_LOCAL_FFMPEG: process.env.FY1_TEST_FFMPEG ?? '/usr/bin/ffmpeg', FY1_TEST_NETWORK_FIXTURES: fixtures },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let page
    try {
      const [url] = await Promise.race([once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(15000) }),
        once(child, 'exit').then(() => { throw Error('Android host startup failed') })])
      page = await browser.newPage({ viewport: { width, height }, screen: { width, height },
        isMobile: true, hasTouch: true, reducedMotion: width === 390 || width === 1280 ? 'no-preference' : 'reduce' })
      await exercise(page, url, name)
    } catch (error) {
      console.error('Failure at ' + name)
      if (process.env.FY1_LAYOUT_SHOTS) await page?.screenshot({ path: path.join(process.env.FY1_LAYOUT_SHOTS, 'failed-' + name + '.png') })
      throw error
    } finally {
      await page?.close()
      if (child.exitCode === null && child.signalCode === null) {
        const ended = once(child, 'exit')
        const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
        child.kill()
        try { await ended } finally { clearTimeout(deadline) }
      }
    }
  }
} finally {
  await browser?.close()
  await rm(data, { recursive: true, force: true })
}
