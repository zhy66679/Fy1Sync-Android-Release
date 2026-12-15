/** Exercise the shared Android discovery surfaces with the app's local bridge. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-discovery-'))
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
    headless: true, args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'] })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  await page.goto(url)
  const guide = page.getByRole('button', { name: '跳过引导', exact: true })
  const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
  const searchLaunch = intake.getByRole('button', { name: '搜索直播间', exact: true })
  await expect(guide.or(searchLaunch).first()).toBeVisible()
  if (await guide.isVisible()) await guide.tap()
  async function fits(container, width) {
    await expect(container).toBeVisible()
    const box = await container.boundingBox()
    assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1,
      'surface fits: ' + JSON.stringify({ box, width }))
    assert.ok(await container.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'no horizontal page overflow')
  }
  async function touch(target) {
    await target.scrollIntoViewIfNeeded()
    // Wait out the sheet's entrance transform before measuring its final touch target.
    await expect.poll(async () => {
      const box = await target.boundingBox()
      return Boolean(box && box.width >= 43.9 && box.height >= 43.9)
    }, { message: 'settled touch target must be at least 44 CSS pixels' }).toBe(true)
  }
  const shot = async (name, width) => {
    if (process.env.FY1_DISCOVERY_SHOTS && [390,1280].includes(width))
      await page.screenshot({ path: path.join(process.env.FY1_DISCOVERY_SHOTS, name + '-' + width + '.png') })
  }
  for (const [width, height] of [[320,680],[360,320],[390,844],[640,854],[854,1280],[1280,854],[1600,1068]]) {
    await page.setViewportSize({width,height})
    await fits(intake, width)
    await expect(intake.getByRole('heading', { name: '添加片源' })).toBeVisible()
    await expect(intake.getByRole('heading', { name: '寻找直播间' })).toBeVisible()
    const groupColor = await intake.locator('.intake-compose').evaluate(n => getComputedStyle(n).backgroundColor)
    await touch(searchLaunch)
    await shot('intake',width)
    await searchLaunch.tap()
    const search = page.getByRole('dialog', { name: '搜索直播间', exact: true })
    await fits(search.locator('.search-sheet-body'), width)
    await expect(search.getByRole('heading', { name: '查找直播' })).toBeVisible()
    await expect(search.locator('.android-discovery-panel')).toHaveCSS('background-color', groupColor)
    const field = search.getByRole('searchbox')
    await field.fill('本地布局验证')
    await touch(search.getByRole('button', { name: '搜索', exact: true }))
    await shot('search',width)
    assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
    await expect(search).toBeHidden()

    await intake.getByRole('button', { name: '收藏夹', exact: true }).tap()
    const favorites = page.getByRole('dialog', { name: '收藏直播间', exact: true })
    await fits(favorites.locator('.favorites-body'), width)
    await expect(favorites.getByRole('heading', { name: '添加收藏' })).toBeVisible()
    await expect(favorites.getByRole('heading', { name: '已收藏的直播间' })).toBeVisible()
    await expect(favorites.locator('.favorites-add')).toHaveCSS('background-color', groupColor)
    await touch(favorites.getByRole('combobox', { name: '筛选收藏平台' }))
    await shot('favorites',width)
    assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
    await expect(favorites).toBeHidden()
    console.log(width + '×' + height + ': shared groups, visible search and favorites actions, no overflow, Back passed')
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
