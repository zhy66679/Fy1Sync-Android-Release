/**
 * Run against a built Android web/host pair. The child-only preload replaces
 * network access with bounded provider responses. Not packaged in the APK.
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

if (process.env.FY1_FAV_CASE) {
  const { lookup } = dns
  dns.lookup = (hostname, ...rest) => ['www.douyu.com', 'm.douyu.com'].includes(hostname) && rest[0]?.all
    ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : lookup(hostname, ...rest)
  syncBuiltinESMExports()
  if (process.env.FY1_FAV_CASE === 'unreachable') {
    // Exercise a stale snapshot right after restart rather than waiting a minute.
    const now = Date.now
    Date.now = () => now() + 75000
  }
  globalThis.fetch = async (target, options) => {
    const url = new URL(target instanceof Request ? target.url : String(target))
    options?.signal?.throwIfAborted()
    if (process.env.FY1_FAV_CASE === 'unreachable') return new Response(null, { status: 503 })
    if (url.hostname === 'm.douyu.com' && url.pathname === '/6657') {
      const data = { pageProps: { room: { roomInfo: { roomInfo: { rid: 6657 } } } } }
      return new Response('<script type="application/json" id="vike_pageContext">' + JSON.stringify(data) + '</script>')
    }
    if (url.hostname === 'www.douyu.com' && url.pathname === '/swf_api/h5room/6657') {
      return Response.json({ error: 0, data: { room_id: '6657', nickname: '安卓收藏验收', room_name: '已缓存的标题', show_status: 2 } })
    }
    return new Response(null, { status: 503 })
  }
} else {
  const { chromium, expect } = await import('@playwright/test')
  const profile = await mkdtemp(path.join(tmpdir(), 'fy1-fav-lifecycle-'))
  const runtime = process.env.FY1_TEST_RUNTIME
  const host = runtime ? path.join(runtime, 'host/host.js') : path.resolve('dist/android-host/host.js')
  const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
  let child, browser, page
  async function stop() {
    await page?.close()
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const ended = once(child, 'exit')
    const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
    child.kill()
    try { await ended } finally { clearTimeout(deadline) }
  }
  async function enter(mode, width) {
    child = spawn(process.execPath, ['--import', import.meta.url, host], {
      env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web, FY1_FAV_CASE: mode },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const [url] = await Promise.race([
      once(createInterface(child.stdout), 'line'),
      once(child, 'exit').then(() => { throw new Error('Android host failed to start') }),
    ])
    page = await browser.newPage({ viewport: { width, height: 760 }, isMobile: true, hasTouch: true })
    const boot = reply('setAndroidFavoritesForeground')
    await page.goto(url)
    assert.deepEqual(await boot, { ok: true, value: true })
    await expect(page.locator('.studio')).toBeVisible()
    const skip = page.getByRole('button', { name: '跳过引导', exact: true })
    if (await skip.isVisible()) await skip.tap()
    await page.getByRole('dialog', { name: '添加直播间' }).getByRole('button', { name: '收藏夹', exact: true }).tap()
    const panel = page.getByRole('dialog', { name: '收藏直播间' })
    await expect(panel).toBeVisible()
    await expect(panel.getByText('开播提醒仅在应用前台显示，不发送系统通知。')).toBeVisible()
    return panel
  }
  function reply(method) {
    return page.waitForResponse(r => r.url().endsWith('/mobile/invoke') && r.request().method() === 'POST'
      && r.request().postDataJSON().method === method, { timeout: 7000 }).then(r => r.json())
  }
  async function visible(value) {
    const result = reply('setAndroidFavoritesForeground')
    await page.evaluate(visible => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: !visible })
      document.dispatchEvent(new Event('visibilitychange'))
    }, value)
    assert.deepEqual(await result, { ok: true, value })
  }
  try {
    browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
      args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
    let panel = await enter('normal', 320)
    await visible(false)
    await panel.getByLabel('收藏直播间链接或房间号').fill('6657')
    const [save] = await Promise.all([reply('saveRoom'), panel.getByRole('button', { name: '收藏房间' }).tap()])
    assert.equal(save.ok, true)
    await expect(panel.locator('.favorite-card')).toHaveCount(1)
    await expect(panel.getByText('直播状态待获取')).toBeVisible()
    await visible(true)
    await expect(panel.getByText('已缓存的标题')).toBeVisible({ timeout: 6000 })
    await expect(panel.getByText('未开播', { exact: true })).toBeVisible()
    await panel.getByText('开播提醒', { exact: true }).tap()
    await expect(panel.getByRole('switch', { name: '开播提醒 安卓收藏验收' })).toBeChecked()
    assert.equal(await panel.locator('.favorites-body').evaluate(e => e.scrollWidth > e.clientWidth + 2), false)
    await stop()
    panel = await enter('unreachable', 390)
    await expect(panel.getByText('更新失败，显示上次信息')).toBeVisible({ timeout: 6000 })
    await expect(panel.getByText('已缓存的标题')).toBeVisible()
    await expect(panel.getByText('上次更新时未开播', { exact: true })).toBeVisible()
    await expect(panel.getByRole('switch', { name: '开播提醒 安卓收藏验收' })).toBeChecked()
    console.log('Mobile favorites: hidden save, foreground refresh, retained metadata and notification preference after failed refresh and host restart passed.')
  } finally {
    await stop()
    await browser?.close()
    await rm(profile, { recursive: true, force: true })
  }
}
