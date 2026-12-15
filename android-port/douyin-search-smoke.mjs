/**
 * Exercise the shared search sheet with a simulated discovery API, same-origin
 * image responses, history and resolver failure. No accounts or live requests.
 * FY1_TEST_RUNTIME can point to the assets/runtime extracted from a signed APK.
 */
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-douyin-search-'))
await mkdir(path.join(data, 'android-settings'))
await writeFile(path.join(data, 'android-settings/onboarding.v1.json'), '{"version":1,"status":"completed"}')
const runtime = process.env.FY1_TEST_RUNTIME
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const cover = '/search-image/' + 'a'.repeat(32)
const avatar = '/search-image/' + 'b'.repeat(32)
const broken = '/search-image/' + 'c'.repeat(32)
const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270" width="480" height="270">' +
  '<rect width="480" height="270" fill="#164268"/><circle cx="305" cy="112" r="71" fill="#f3cb71"/>' +
  '<path d="M0 210 L134 82 L253 194 L361 139 L480 232 V270 H0Z" fill="#49769a"/>' +
  '<path d="M0 190 L158 242 L290 174 L404 204 L480 152 V270 H0Z" fill="#103255"/></svg>'
const room = {
  id: 'douyin:online:444', platform: 'douyin', roomId: '444', nickname: '验收小站',
  title: '金铲铲之战 · 测试直播间', viewerText: '1.2万', url: 'https://live.douyin.com/444',
  coverUrl: cover, avatarUrl: avatar,
}
const button = (where, name) => where.getByRole('button', { name, exact: true })
const fits = el => el.scrollWidth <= el.clientWidth + 1
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: web },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  const [entry] = await Promise.race([
    once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') }),
  ])
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  for (const [width, height] of [[320, 680], [360, 320], [390, 844], [640, 854], [1280, 800]]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true })
    page.setDefaultTimeout(6000)
    const attempted = []
    const errors = []
    const publicQueries = []
    const otherQueries = []
    const savedQueries = []
    page.on('pageerror', err => errors.push(err.name))
    page.on('popup', () => errors.push('external popup'))
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin !== new URL(entry).origin) {
        errors.push('external request')
        return route.abort()
      }
      return route.continue()
    })
    await page.route('**/search-image/**', route => {
      const url = new URL(route.request().url())
      assert.equal(url.origin, new URL(entry).origin)
      assert.ok([cover, avatar, broken].includes(url.pathname))
      return url.pathname === broken ? route.fulfill({ status: 404 })
        : route.fulfill({ contentType: 'image/svg+xml', body: art })
    })
    await page.route('**/mobile/invoke', async route => {
      const { method, args } = route.request().postDataJSON()
      const reply = value => route.fulfill({ json: { ok: true, value } })
      if (method === 'getAndroidWatchHistory') return reply([
        { id: 'old', role: 'official', platform: 'douyin', label: '赛事解说历史', input: 'https://live.douyin.com/321' },
      ])
      if (method === 'listSavedRooms') return reply([
        { id: 'fav', role: 'commentary', platform: 'douyin', label: '赛事解说收藏', input: 'https://live.douyin.com/123' },
      ])
      if (method === 'searchAndroidDouyin') {
        publicQueries.push(args.query)
        if (args.query === '验证失败') return route.fulfill({ json: { ok: false, code: 'unavailable' } })
        const items = args.query === '金铲铲' || args.query === '验收小站' ? [room]
          : args.query === '封面失效' ? [{ ...room, id: 'douyin:online:445', roomId: '445',
            url: 'https://live.douyin.com/445', coverUrl: broken }] : []
        return reply({ scope: '金铲铲之战', items })
      }
      if (method === 'resolve') {
        attempted.push(args)
        return reply({ ok: false, failure: { code: 'network-error', message: '测试：直播暂时不可用' } })
      }
      if (method === 'setAndroidRecentSearch') savedQueries.push(...JSON.parse(args))
      if (method === 'searchLiveRooms') {
        otherQueries.push(args)
        return reply({ items: args.platforms.includes('douyu') ? [
          { ...room, id: 'douyu:999', platform: 'douyu', nickname: '对照直播', roomId: '999',
            url: 'https://www.douyu.com/999', status: 'live', relevanceRank: 0 },
          { ...room, id: 'douyu:998', platform: 'douyu', nickname: '对照未开播', roomId: '998',
            url: 'https://www.douyu.com/998', status: 'offline', relevanceRank: 1 },
        ] : [], platforms: args.platforms.map(platform => ({ platform, ok: true })) })
      }
      return route.continue()
    })
    await page.goto(entry, { waitUntil: 'domcontentloaded' })
    const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
    await button(intake, '搜索直播间').tap()
    const search = page.getByRole('dialog', { name: '搜索直播间', exact: true })
    const unlock = button(search, '切换为自由选择')
    if (await unlock.isVisible()) await unlock.tap()
    const field = search.getByRole('searchbox')
    const tab = name => search.getByRole('tab', { name, exact: true })
    const submit = button(search, '搜索')
    const cards = search.locator('.search-grid .search-card')
    const hit = cards.filter({ hasText: '验收小站' })
    const noDetour = async () => {
      await expect(search.locator('a[href], .search-douyin-head, .search-douyin-hit')).toHaveCount(0)
      await expect(search).not.toContainText(/搜用户|用户搜索|搜直播|抖音站内搜索|打开抖音直播|搜公开分区|本机抖音|赛事解说历史|赛事解说收藏/)
      await expect(search.getByRole('searchbox')).toHaveCount(1)
      await expect(submit).toHaveCount(1)
    }
    const checkPicture = async image => {
      await image.scrollIntoViewIfNeeded()
      await expect.poll(() => image.evaluate(el => el.complete && el.naturalWidth > 0 && el.offsetHeight > 0)).toBe(true)
    }
    const load = async (target, role, url) => {
      const count = attempted.length
      await button(target, role === 'official' ? '载入画面' : '载入解说').tap()
      await expect.poll(() => attempted.length).toBe(count + 1)
      assert.equal(attempted[count].role, role)
      assert.equal(attempted[count].platform, 'douyin')
      assert.ok(JSON.stringify(attempted[count]).includes(url))
      // Dismiss the intentional resolver error before it obscures the search bar on short screens.
      await expect(search.getByRole('alert')).toContainText('失败')
      const dismiss = page.locator('.notice-center .toast-dismiss')
      await dismiss.evaluateAll(elements => elements.forEach(el => el.click()))
    }
    const offline = search.getByText(/^未开播(?:\s|$)/).first()
    await tab('抖音').tap()
    await noDetour()
    await expect(search.locator('.search-idle-hint')).toHaveText('搜主播、房号或赛事。')
    await field.fill('金铲铲')
    await noDetour()
    assert.deepEqual(publicQueries, [])
    await submit.tap()
    await expect(cards).toHaveCount(1)
    await expect(hit.locator('.search-card-room')).toHaveText('房号 444')
    await expect(hit.locator('.search-platform-badge')).toHaveText('抖音')
    await expect(hit.locator('.search-status-badge')).toHaveText('直播中')
    await expect(hit.locator('.search-viewer-badge')).toHaveText('1.2万')
    await expect(button(hit, '收藏 验收小站')).toBeEnabled()
    await expect(hit.locator('.search-thumb .search-cover')).toHaveAttribute('src', cover)
    await checkPicture(hit.locator('.search-cover'))
    await noDetour()
    assert.deepEqual(publicQueries, ['金铲铲'])
    for (const node of [search.locator('.search-sheet-body'), search.locator('.search-platforms'), hit]) {
      assert.equal(await node.evaluate(fits), true)
    }
    assert.equal(await hit.locator('button').evaluateAll(nodes =>
      nodes.length === 3 && nodes.every(el => el.offsetHeight >= 44 && el.offsetWidth >= 44)), true)
    const structure = item => item.evaluate(el => Array.from(el.querySelectorAll('[class^=search-]'),
      node => node.classList[0]))
    const template = await structure(hit)
    if (process.env.FY1_DISCOVERY_SHOTS) await page.screenshot({
      path: path.join(process.env.FY1_DISCOVERY_SHOTS, 'search-douyin-' + width + '.png'), animations: 'disabled',
    })
    await load(hit, 'commentary', room.url)
    await load(hit, 'official', room.url)
    await field.fill('验收小站')
    await field.press('Enter')
    await expect.poll(() => publicQueries.slice()).toEqual(['金铲铲', '验收小站'])
    await expect(hit).toHaveCount(1)
    await offline.tap()
    await expect(cards).toHaveCount(0)
    await expect(search.getByText(/暂时无法查询未开播/)).toBeVisible()
    await search.getByText(/^全部\s*\(/).first().tap()
    await expect(hit).toHaveCount(1)
    await field.fill('封面失效')
    await submit.tap()
    await checkPicture(hit.locator('.search-fallback-avatar'))
    await expect(hit.locator('.search-cover')).toHaveCount(0)
    await field.fill('验证失败')
    await submit.tap()
    await expect(search.getByText(/暂时无法|搜索失败|搜索服务暂不可用/)).toBeVisible()
    await expect(cards).toHaveCount(0)
    await field.fill('赛事解说')
    await submit.tap()
    await expect(search.getByText(/公开直播中没有匹配项/)).toBeVisible()
    await noDetour()
    await expect(cards).toHaveCount(0)
    const direct = search.locator('.search-douyin-room')
    await field.fill('98765432101234567890')
    await expect(direct).toHaveCount(1)
    await load(direct, 'official', 'https://live.douyin.com/98765432101234567890')
    await field.fill('https://live.douyin.com/777')
    await expect(direct).toContainText('房号 777')
    await load(direct, 'commentary', 'https://live.douyin.com/777')
    assert.deepEqual(publicQueries, ['金铲铲', '验收小站', '封面失效', '验证失败', '赛事解说'])
    assert.deepEqual(otherQueries, [])
    await field.fill('')
    await tab('斗鱼').tap()
    await field.fill('对照')
    await submit.tap()
    await expect(cards).toHaveCount(2)
    const control = cards.filter({ hasText: '对照直播' })
    await checkPicture(control.locator('.search-cover'))
    assert.deepEqual(await structure(control), template)
    await offline.tap()
    await expect(cards).toHaveCount(1)
    await expect(cards.locator('.search-status-badge')).toHaveText('未开播')
    assert.deepEqual(otherQueries.map(q => q.platforms), [['douyu']])
    assert.ok(savedQueries.includes('验收小站'))
    assert.ok(!savedQueries.some(query => query.includes('douyin.com') || /^\d+$/.test(query)))
    // The aggregate tab must not render the Android-only provider as a separate section.
    if (width === 390 || width === 1280) {
      await field.fill('')
      await tab('全部').tap()
      await search.getByText(/^全部状态$/).tap()
      await field.fill('验收小站')
      await submit.tap()
      await expect(cards).toHaveCount(3)
      await expect(hit).toHaveCount(1)
      await expect(cards.first().locator('.search-card-nick')).toHaveText('验收小站')
      await expect(search.locator('.search-grid')).toHaveCount(1)
      await noDetour()
      await search.getByRole('tab', { name: /^抖音/ }).tap()
      await expect(cards).toHaveCount(1)
      await expect(hit).toHaveCount(1)
      assert.equal(publicQueries.length, 6)
    }
    assert.deepEqual(errors, [])
    console.log(width + '×' + height + ': single search, same card as Douyu, cover + avatar fallback, both roles, no external links or local substitution, state filters and direct rooms passed')
    await page.close()
  }
} finally {
  await browser?.close()
  child.kill()
  await rm(data, { recursive: true, force: true })
}
