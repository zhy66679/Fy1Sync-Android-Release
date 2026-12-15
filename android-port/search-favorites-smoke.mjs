/** Mobile renderer + real Android host check. Use FY1_TEST_RUNTIME for unpacked APK assets/runtime. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const profile = await mkdtemp(path.join(tmpdir(), 'fy1-search-favorites-'))
const fixture = process.env.FY1_SEARCH_PUBLIC !== '1'
const provider = fileURLToPath(new URL('./search-smoke-provider.mjs', import.meta.url))
const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : path.resolve('dist/android-host/host.js')
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
let child, browser, page
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
  child.kill()
  try { await ended } finally { clearTimeout(deadline) }
}
async function start() {
  child = spawn(process.execPath, [...(fixture ? ['--import', provider] : []), host], {
    env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw new Error('local server failed to start') }),
  ])
  return url
}
function invoke(method) {
  return page.waitForResponse(r => r.url().endsWith('/mobile/invoke') && r.request().method() === 'POST'
    && r.request().postDataJSON().method === method, { timeout: 45000 }).then(r => r.json())
}
async function enter(url, viewport) {
  await page?.close()
  page = await browser.newPage({ viewport, isMobile: true, hasTouch: true })
  await page.goto(url)
  await expect(page.locator('.studio')).toBeVisible()
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  if (await skip.isVisible()) await skip.tap()
  return page.getByRole('dialog', { name: '添加直播间' })
}
async function openFavorites(intake) {
  await intake.getByRole('button', { name: '收藏夹', exact: true }).tap()
  const panel = page.getByRole('dialog', { name: '收藏直播间', exact: true })
  await expect(panel).toBeVisible()
  return panel
}
async function checkOverflow(panel) {
  assert.equal(await panel.evaluate(e => e.scrollWidth > e.clientWidth + 2
    || e.querySelector('.favorites-body').scrollWidth > e.querySelector('.favorites-body').clientWidth + 2), false)
}

try {
  const initialUrl = await start()
  const res = await fetch(new URL('/mobile/invoke', initialUrl), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'listSavedRooms' }),
  })
  assert.equal(res.status, 403)
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  let intake = await enter(initialUrl, { width: 390, height: 844 })
  let panel = await openFavorites(intake)
  await expect(panel.getByText('还没有收藏，未开播的房间也能添加')).toBeVisible()
  await panel.getByLabel('收藏平台', { exact: true }).selectOption('direct')
  const input = panel.getByLabel('收藏直播间链接或房间号', { exact: true })
  const direct = 'https://example.org/fy1-sample-live.m3u8'
  const add = () => panel.getByRole('button', { name: '收藏房间', exact: true }).tap()
  await input.fill(direct)
  const [save] = await Promise.all([invoke('saveRoom'), input.press('Enter')])
  assert.equal(save.ok, true)
  await expect(panel.getByRole('status').filter({ hasText: '已保存到收藏夹' })).toBeVisible()
  await expect(input).not.toBeFocused()
  await expect(panel.locator('.favorite-card')).toHaveCount(1)
  await input.fill(direct)
  const [again] = await Promise.all([invoke('saveRoom'), add()])
  assert.equal(again.ok, true)
  assert.equal(again.value.id, save.value.id)
  await expect(panel.locator('.favorite-card')).toHaveCount(1)
  await checkOverflow(panel)
  await panel.getByLabel('搜索收藏直播间').fill('unmatched-123')
  await expect(panel.getByText('没有匹配的收藏直播间', { exact: true })).toBeVisible()
  await panel.getByLabel('搜索收藏直播间').fill('fy1-sample')
  await expect(panel.locator('.favorite-card')).toHaveCount(1)
  await stop()

  const restartUrl = await start()
  intake = await enter(restartUrl, { width: 1280, height: 800 })
  panel = await openFavorites(intake)
  await expect(panel.locator('.favorite-card')).toHaveCount(1)
  await checkOverflow(panel)
  const [removed] = await Promise.all([invoke('removeSavedRoom'), panel.getByRole('button', { name: '取消收藏', exact: true }).tap()])
  assert.deepEqual(removed, { ok: true, value: { removed: true } })
  await expect(panel.getByText('还没有收藏，未开播的房间也能添加')).toBeVisible()
  console.log('Favorites: touch add, dedup, filter, host restart, tablet layout, removal passed.')

  {
    await panel.getByRole('button', { name: '关闭', exact: true }).tap()
    await intake.getByRole('button', { name: /搜索直播间/ }).tap()
    const search = page.getByRole('dialog', { name: '搜索直播间' })
    await expect(search).toBeVisible()
    const platform = process.env.FY1_SEARCH_PLATFORM ?? '斗鱼'
    await search.getByRole('tab', { name: platform, exact: true }).tap()
    async function perform(query) {
      await search.getByRole('searchbox').fill(query)
      const [result] = await Promise.all([invoke('searchLiveRooms'), search.getByRole('button', { name: '搜索', exact: true }).tap()])
      assert.equal(result.ok, true)
      return result.value
    }
    const result = await perform(fixture ? '验收主播' : process.env.FY1_SEARCH_QUERY ?? '若若跑的贼快')
    assert.equal(result.platforms.length, 1)
    if (fixture) {
      assert.equal(result.items.length, 1)
      assert.equal(result.items[0].roomId, '63136')
      assert.equal(result.platforms[0].ok, true)
    } else {
      console.log('Public search:', JSON.stringify({ count: result.items.length, platforms: result.platforms }))
    }
    if (result.items.length > 0) {
      await expect(search.getByRole('list', { name: '直播间搜索结果' })).toBeVisible()
      if (fixture) await expect(search.getByText('离线验收主播', { exact: true })).toBeVisible()
      const favorite = search.getByRole('button', { name: /^收藏 / }).first()
      const [saved] = await Promise.all([invoke('saveRoom'), favorite.tap()])
      assert.equal(saved.ok, true)
      await expect(search.getByRole('button', { name: /^取消收藏 / }).first()).toBeVisible()
      console.log('Search result rendered and was saved from the search card.')
    }
    if (fixture) {
      const empty = await perform('没有房间测试')
      assert.equal(empty.items.length, 0)
      assert.equal(empty.platforms[0].ok, true)
      await expect(search.getByText(/未找到与「没有房间测试」相关/)).toBeVisible()
      const historyWrite = invoke('setAndroidRecentSearch')
      const failed = await perform('不可用测试')
      assert.equal((await historyWrite).ok, true)
      assert.equal(failed.items.length, 0)
      assert.equal(failed.platforms[0].ok, false)
      await expect(search.getByText(/未找到与「不可用测试」相关/)).toHaveCount(0)
      console.log('Search: controlled upstream response, empty result and provider failure are distinguished.')
      await stop()
      const thirdUrl = await start()
      intake = await enter(thirdUrl, { width: 360, height: 740 })
      const restored = await openFavorites(intake)
      await expect(restored.locator('.favorite-card')).toHaveCount(1)
      await checkOverflow(restored)
      await restored.getByRole('button', { name: '关闭', exact: true }).tap()
      await intake.getByRole('button', { name: /搜索直播间/ }).tap()
      const fresh = page.getByRole('dialog', { name: '搜索直播间' })
      await expect(fresh.getByRole('button', { name: '验收主播', exact: true })).toBeVisible()
      const [cleared] = await Promise.all([invoke('setAndroidRecentSearch'), fresh.getByRole('button', { name: '清空', exact: true }).tap()])
      assert.equal(cleared.ok, true)
      await expect(fresh.getByRole('button', { name: '验收主播', exact: true })).toHaveCount(0)
      console.log('Favorite from search and recent keywords survived restart; history clears from the UI.')
    }

  }
} finally {
  await browser?.close()
  await stop()
  await rm(profile, { recursive: true, force: true })
}
