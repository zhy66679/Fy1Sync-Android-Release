/**
 * Exercise the Android renderer and loopback host, without a mock bridge.
 * Provide FY1_TEST_RUNTIME (an unpacked assets/runtime or use local builds),
 * web/test-sources/motion-live from make-smoke-fixture.sh, and optionally
 * FY1_OLD_RUNTIME (Test31 or Test32 assets/runtime) for an in-place upgrade check.
 */
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect } from '@playwright/test'

const runtime = process.env.FY1_TEST_RUNTIME
const base = await mkdtemp(path.join(tmpdir(), 'fy1-android-onboarding-'))
const errors = []
const phone = [390, 844]
const pad = [1280, 854]
const source = '/test-sources/motion-live/index.m3u8'
const button = (root, name) => root.getByRole('button', { name, exact: true })
let browser, child, page, profile
async function stop() {
  if (page && !page.isClosed()) await page.close()
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
  child.kill()
  try { await ended } finally { clearTimeout(deadline) }
}
async function launch(name, [width, height], build = runtime) {
  await stop()
  profile = path.join(base, name)
  const web = path.resolve(build ? path.join(build, 'web') : 'dist/android-original-ui')
  const host = path.resolve(build ? path.join(build, 'host/host.js') : 'dist/android-host/host.js')
  child = spawn(process.execPath, [host], {
    env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [entry] = await Promise.race([
    once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android loopback host did not start') }),
  ])
  const viewport = { width, height }
  // Use a new browser context *and* a new host: WebView localStorage cannot
  // masquerade as the app's private, cross-launch onboarding state.
  page = await browser.newPage({ viewport, screen: viewport, isMobile: true, hasTouch: true,
    reducedMotion: width === phone[0] ? 'no-preference' : 'reduce' })
  page.setDefaultTimeout(15000)
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(entry)
  await expect(page.locator('html')).toHaveAttribute('data-fy1-android', 'true')
  const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
  await expect(intake).toBeVisible({ timeout: 15000 })
  return {
    intake,
    input: intake.getByRole('textbox', { name: '直播间链接' }),
    video: page.locator('video.media-element[data-role=official]'),
    layer: page.locator('[data-tour-active=true]'),
    back: async () => assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true),
  }
}
async function status(expected) {
  await expect.poll(async () => {
    const raw = await readFile(path.join(profile, 'android-settings/onboarding.v1.json'), 'utf8').catch(() => null)
    return raw && JSON.parse(raw).status
  }, { message: 'private onboarding status' }).toBe(expected)
}
async function replay(from = 'intake') {
  const sheet = page.locator('dialog:has(.android-settings)')
  if (from === 'player') {
    const stage = page.locator('main.theater')
    await expect(page.locator('[data-config-dock="player"]')).toHaveCount(0)
    if (await stage.getAttribute('data-chrome') !== 'on') await stage.tap({ position: { x: 180, y: 220 } })
    await button(stage, '更多').tap()
    await button(page.locator('.android-player-tools'), '设置').tap()
    await sheet.getByRole('tab', { name: '工具', exact: true }).tap()
  } else {
    await button(page.locator('[data-config-dock="intake"]'), '工具').tap()
  }
  await sheet.getByRole('tab', { name: '使用指南', exact: true }).tap()
  await button(sheet, '重看新手引导').tap()
  await expect(sheet).toBeHidden()
}
const words = {
  source: [/直播/, /解说/, /Android 8\.0/, /ARM64/, /手机/, /平板/, /导入/, /载入/, /×/, /只退出那一路/],
  discovery: [/搜索/, /收藏/, /历史记录/, /预览/],
  transport: [/轻点|单击|点一下/, /追新/],
  pair: [/解说/, /对齐/, /可选|想|按需|只看|需要|不用|不必|也能|单路|一路/],
  options: [/更多 → 设置/, /播放/, /工具/, /换机备份/, /返回一次/],
}
async function step(id) {
  const layer = page.locator('[data-tour-active=true]')
  await expect(layer).toHaveAttribute('data-tour-step', 'android-' + id)
  const card = layer.locator('.onboarding-card')
  await expect(card).toBeVisible()
  for (const word of words[id]) await expect(card).toContainText(word)
  await expect(card).not.toContainText(/鼠标|快捷键|独立窗口|导入浏览器|右键|齿轮|Cookie|已自动对齐|已成功同步|赛程|好友同步/)
  // Inspect actual hit targets after card/ring transitions, not merely DOM presence.
  await expect.poll(() => layer.evaluate(el => {
    const issues = []
    const card = el.querySelector('.onboarding-card')
    const box = card.getBoundingClientRect()
    const outside = r => r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1
    if (outside(box) || card.scrollWidth > card.clientWidth + 1) issues.push('card outside viewport')
    const copy = card.querySelector('.onboarding-copy')
    if (!copy || copy.scrollHeight > copy.clientHeight + 1 || copy.scrollWidth > copy.clientWidth + 1)
      issues.push('guide text clipped')
    const ring = el.querySelector('.onboarding-ring')?.getBoundingClientRect()
    if (el.dataset.tourStep === 'android-discovery') {
      const tile = document.querySelector('.intake-history')
      const card = tile?.closest('.intake-actions')?.getBoundingClientRect()
      const tileRect = tile?.getBoundingClientRect()
      if (!ring || !card || !tileRect || [ring, card].some(r =>
        tileRect.left < r.left - 1 || tileRect.right > r.right + 1 ||
        tileRect.top < r.top - 1 || tileRect.bottom > r.bottom + 1))
        issues.push('History tile clipped by discovery group or spotlight')
    }
    if (ring?.width && ring.height) {
      if (outside(ring) || ring.height < 20 || ring.width < 20) issues.push('highlight clipped')
      const dx = Math.min(ring.right, box.right) - Math.max(ring.left, box.left)
      const dy = Math.min(ring.bottom, box.bottom) - Math.max(ring.top, box.top)
      if (dx > 1 && dy > 1) issues.push('card covers highlight')
    }
    for (const node of card.querySelectorAll('button')) {
      const r = node.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (outside(r) || !node.contains(hit) || r.height < 47.99 || r.width < 47.99)
        issues.push('inaccessible ' + node.innerText + ' ' + r.width + '×' + r.height)
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches &&
        el.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect?.getTiming().duration > 1))
      issues.push('motion still active')
    return issues
  }), { timeout: 4000, message: id + ' on ' + JSON.stringify(page.viewportSize()) }).toEqual([])
  const screenshots = process.env.FY1_TEST_SCREENSHOTS
  if (screenshots) await page.screenshot({ path: path.join(screenshots, page.viewportSize().width + '-' + id + '.png') })
  return card
}
async function next(id, name = '下一步') {
  await button(await step(id), name).tap()
}
try {
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    headless: true, args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] })

  // Real controls outside the guide must still work on the very first touch.
  const direct = await launch('direct', phone)
  await step('source')
  await page.setViewportSize({ width: 844, height: 390 })
  await step('source')
  await page.setViewportSize({ width: 390, height: 844 })
  await step('source')
  await direct.input.tap()
  await expect(direct.layer).toBeHidden()
  await expect(direct.input).toBeFocused()
  await direct.input.fill('123456')
  await status('pending-player')
  await expect(direct.input).toHaveValue('123456')
  await expect(direct.layer).toBeHidden()
  console.log('Fresh user: first tap reaches input, keeps draft and defers player tips.')

  const discover = await launch('history', phone)
  await next('source')
  await step('discovery')
  await button(discover.intake, '历史记录').tap()
  await expect(discover.layer).toBeHidden()
  await expect(page.getByRole('dialog', { name: '历史记录' })).toBeVisible()
  await status('pending-player')
  console.log('Discovery tips: the history card opens without consuming the first tap.')

  for (const size of [[320, 320], [360, 320], phone, pad]) {
    const name = 'skip-' + size.join('x')
    const fresh = await launch(name, size)
    if (size === pad) {
      const first = await step('source')
      await button(first, '下一步').focus()
      await page.keyboard.press('Tab')
      await expect(fresh.input).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(button(first, '下一步')).toBeFocused()
    }
    await next('source')
    await button(await step('discovery'), '上一步').tap()
    await next('source')
    await fresh.back()
    await button(await step('source'), '跳过引导').tap()
    await expect(fresh.layer).toBeHidden()
    await status('skipped')
    const { intake, layer, input, back } = await launch(name, size)
    await expect(layer).toBeHidden()
    await expect(button(intake, '搜索直播间')).toBeVisible()
    await expect(intake.locator('[data-tour="intake-schedule"]')).toHaveCount(0)
    await input.fill('123456')
    await replay()
    await next('source')
    await next('discovery')
    await step('transport')
    await back()
    await next('discovery')
    await next('transport')
    await next('pair')
    await next('options', '完成引导')
    await expect(layer).toBeHidden()
    await expect(input).toHaveValue('123456')
    await status('skipped') // replay must not silently change the user's preference
    await button(intake, '新手引导').tap()
    await step('source')
    await back()
    await expect(layer).toBeHidden()
    await input.tap()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('123456')
    console.log(size.join('×') + ': previous, OS Back, skip, restart, tools → guide, 5-step replay, draft + focus OK.')
  }

  const start = await launch('auto', phone)
  await next('source')
  await next('discovery', '去添加')
  await status('pending-player')
  await expect(start.layer).toBeHidden()
  const live = await launch('auto', pad)
  await expect(live.layer).toBeHidden()
  await live.input.fill(source)
  await button(live.intake, '添加').tap()
  await expect.poll(() => live.video.evaluate(v => v.currentTime), { timeout: 15000 }).toBeGreaterThan(20)
  await expect(live.layer).toBeHidden()
  await button(live.intake, '开始观看').tap()
  await next('transport')
  await next('pair')
  await next('options', '完成引导')
  await status('completed')
  const original = await live.video.elementHandle()
  await replay('player')
  await step('source')
  await live.back()
  await expect(live.intake).toBeHidden()
  await expect(live.layer).toBeHidden()
  assert.ok(await live.video.evaluate((v, prev) => v === prev && !v.paused, original), 'replay interrupted playback')
  await expect(page.locator('.android-transport')).not.toHaveAttribute('data-paired', 'true')
  const completed = await launch('auto', phone)
  await expect(completed.layer).toBeHidden()
  await completed.input.tap()
  await expect(completed.input).toBeFocused()
  console.log('Fresh → pending → restart → real single HLS → three tips; replay Back preserved media, no fake second source, no repeat after completion.')

  if (process.env.FY1_OLD_RUNTIME) {
    const old = await launch('existing', phone, process.env.FY1_OLD_RUNTIME)
    // Test32 already has persistent onboarding. Preserve an explicit skip;
    // Test31 has no such record and is migrated as an existing user.
    const previous = await page.evaluate(() => window.streamSyncer.invoke('getOnboardingBootstrap', undefined))
    const expected = previous?.value?.firstLaunchEligible ? 'skipped' : 'existing-user'
    if (expected === 'skipped') {
      await button(old.layer, '跳过引导').tap()
      await status(expected)
    }
    await button(old.intake.locator('[data-config-dock="intake"]'), '外观').tap()
    const accent = button(page.locator('dialog:has(.android-settings)'), '晴空')
    await accent.tap()
    await expect(accent).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => page.evaluate(() => window.streamSyncer.flushAndroidSettings())).toBe(true)
    const upgrade = await launch('existing', phone)
    await status(expected)
    await expect(upgrade.layer).toBeHidden()
    await replay()
    await button(await step('source'), '跳过引导').tap()
    await status(expected)
    console.log('Upgrade: no forced guide for existing Android profile; replay preserved ' + expected + '.')
  }
  assert.deepEqual(errors, [])
} finally {
  await stop()
  await browser?.close()
  await rm(base, { recursive: true, force: true })
}
