/** Exercise the actual Android bridge Back callback with a local live stream. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-back-stack-'))
const packed = process.env.FY1_TEST_RUNTIME
const host = path.resolve(packed ? path.join(packed, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(packed ? path.join(packed, 'web') : 'dist/android-original-ui')
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: web },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  const [url] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') })])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    headless: true, args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] })
  for (const [width, height] of [[390, 844], [844, 390], [1280, 800]]) {
    const page = await browser.newPage({ viewport: { width, height }, screen: { width, height },
      isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
    // Stub only the native screen flag and exercise the real renderer lifecycle.
    await page.addInitScript(() => {
      window.Fy1AndroidScreen = { setVideoActive(value) { window.testKeepScreenOn = value } }
    })
    const screenOn = () => page.evaluate(() => window.testKeepScreenOn)
    const back = async (expected = true, full = false) => assert.equal(
      await page.evaluate(full => window.fy1ClosePlayerLayer(full), full), expected)
    const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
    const launch = name => intake.locator('[data-config-dock="intake"]').getByRole('button', { name, exact: true })
    const guide = page.getByRole('button', { name: '跳过引导', exact: true })
    await page.goto(url)
    await expect(guide.or(launch('播放')).first()).toBeVisible()
    if (await guide.isVisible()) await back()
    await expect(intake).toBeVisible()
    const link = intake.getByRole('textbox', { name: '直播间链接' })
    await back(false)
    await expect(intake).toBeVisible()
    await link.fill('125890')
    await intake.getByRole('radio', { name: '虎牙', exact: true }).tap()
    await intake.getByRole('button', { name: '跳过', exact: true }).tap()
    await expect(intake).toBeHidden()
    await back()
    await expect(link).toHaveValue('125890')
    await expect(intake.getByRole('radio', { name: '虎牙', exact: true })).toHaveAttribute('aria-checked', 'true')
    await link.fill('')
    await intake.getByRole('button', { name: '纯流选项', exact: true }).tap()
    await back()
    await expect(intake.getByRole('group', { name: '纯直播流选项' })).toBeHidden()
    await back(false)
    await expect(intake).toBeVisible()
    const settings = page.locator('dialog:has(.android-settings)')
    const tab = name => settings.getByRole('tab', { name, exact: true })
    // Sibling tabs are destinations in ONE sheet, never separate Back layers.
    // Verify every tap took effect so a broken switch cannot make Back pass.
    for (const [start, ...next] of [
      ['播放', '外观', '网络'],
      ['播放', '同步', '画面匹配', '外观', '网络', '工具', '使用指南', '关于'],
      ['网络', '网络', '工具', '网络'],
      ['工具', '使用指南', '关于'],
    ]) {
      await launch(start).tap()
      await expect(tab(start)).toHaveAttribute('aria-selected', 'true')
      if (start === '播放') await expect(tab('画质')).toHaveAttribute('aria-selected', 'true')
      for (const name of next) {
        await tab(name).tap()
        await expect(tab(name)).toHaveAttribute('aria-selected', 'true')
      }
      await back()
      await expect(settings, [start, ...next, 'Back', '添加直播间'].join(' → ')).toBeHidden()
      await expect(intake).toBeVisible()
      await expect(launch(start)).toBeVisible()
      await back(false) // no stale history, only the host's root exit prompt
    }

    // Later-opened dialog need not be last in DOM. Native Back follows display
    // order even before the next animation frame.
    const reverse = await page.evaluate(() => {
      const earlier = document.createElement('dialog')
      const later = document.createElement('dialog')
      document.body.append(later, earlier)
      earlier.showModal()
      later.showModal()
      const outcome = [window.fy1ClosePlayerLayer(), earlier.open, later.open]
      earlier.close(); earlier.remove(); later.remove()
      return outcome
    })
    assert.deepEqual(reverse, [true, true, false])

    await link.fill('/test-sources/motion-live/index.m3u8')
    await intake.getByRole('button', { name: '添加', exact: true }).tap()
    await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
    const video = page.locator('video.media-element[data-role=official]')
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(20)
    const node = await video.elementHandle()
    await expect.poll(screenOn).toBe(true)
    if (width === 1280) {
      await page.getByRole('button', { name: '更多', exact: true }).tap()
      await page.getByRole('button', { name: '播放统计信息', exact: true }).tap()
      await expect(page.locator('.stats-hud')).toBeVisible()
      await back()
      await expect(page.locator('.stats-hud')).toBeHidden()
      await expect(intake).toBeHidden()
    }
    const fullscreen = () => page.evaluate(() => Boolean(document.fullscreenElement))
    await page.getByRole('button', { name: '全屏', exact: true }).tap()
    await expect.poll(fullscreen).toBe(true)
    const player = page.locator('main.theater')
    await expect(player).toHaveAttribute('data-chrome', 'off')
    const box = await player.boundingBox()
    await page.touchscreen.tap(box.x + box.width * .4, box.y + box.height * .45)
    const tools = page.getByRole('dialog', { name: '播放工具', exact: true })
    await page.getByRole('button', { name: '更多', exact: true }).tap()
    await tools.getByRole('button', { name: '搜索直播间', exact: true }).tap()
    const search = page.getByRole('dialog', { name: '搜索直播间', exact: true })
    await expect(search).toBeVisible()
    await back(true, true)
    await expect(search).toBeHidden()
    await expect(tools).toBeVisible()
    await back(true, true)
    await expect(tools).toBeHidden()
    assert.equal(await fullscreen(), true)
    await back(false, true) // the native container now owns this one Back
    assert.equal(await fullscreen(), true)
    await back()
    await expect.poll(fullscreen).toBe(false)
    await expect(intake).toBeHidden()
    const beforeHome = await video.evaluate(v => v.currentTime)
    await back() // The normal player is one level above home, even while playing.
    await expect(intake).toBeVisible()
    await expect(page.getByRole('button', { name: '暂停', exact: true })).toHaveCount(0)
    await expect.poll(screenOn).toBe(false)
    await expect(link).toHaveValue('')
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(beforeHome)
    await intake.getByRole('radio', { name: /^解说/ }).tap()
    await link.fill('https://example.com/audio.m3u8')
    await launch('网络').tap()
    await expect(settings).toBeVisible()
    await tab('外观').tap()
    await tab('工具').tap()
    await expect(tab('换机备份')).toHaveAttribute('aria-selected', 'true')
    await back()
    await expect(settings).toBeHidden()
    await expect(link).toHaveValue('https://example.com/audio.m3u8')
    await back(false) // only now may the native host display its exit confirmation
    await expect(intake).toBeVisible()
    await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
    await expect(intake).toBeHidden()
    await expect.poll(screenOn).toBe(true)
    assert.ok(await video.evaluate((current, original) => current === original && !current.paused, node))
    await back()
    await expect(link).toHaveValue('https://example.com/audio.m3u8')
    await expect(intake.getByRole('radio', { name: /^解说/ })).toHaveAttribute('aria-checked', 'true')
    await back(false)
    if (width === 1280) {
      await link.fill('/test-sources/motion/index.m3u8')
      await intake.getByRole('button', { name: '添加', exact: true }).tap()
      const commentary = page.locator('video.media-element[data-role=commentary]')
      await expect(intake).toBeHidden()
      await expect.poll(() => commentary.evaluate(v => v.currentTime)).toBeGreaterThan(.1)
      const second = await commentary.elementHandle()
      await back()
      await expect(intake).toBeVisible()
      await expect(link).toHaveValue('')
      await back(false)
      await intake.getByRole('button', { name: '开始观看', exact: true }).tap()
      await expect(intake).toBeHidden()
      for (const [media, original] of [[video, node], [commentary, second]]) {
        assert.ok(await media.evaluate((current, previous) => current === previous && !current.paused, original))
      }
      console.log('Two loaded sources → home → same player, no stale draft or bounce to player at home')
    }
    console.log(width + '×' + height + ': one Back from sibling tabs → home; reverse-DOM dialogs; search → tools → fullscreen → player → home → exit prompt handoff; same video and drafts')
    await page.close()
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
