/**
 * Android watch history: use an isolated profile, real loopback host, web bundle,
 * resolver, HLS and FFmpeg. Only upstream DNS and responses are test fixtures.
 * Same FY1_TEST_RUNTIME, FY1_TEST_NETWORK_FIXTURES and FY1_CHROME as
 * douyin-release-smoke.mjs; no claims about public availability or phone hardware.
 * FY1_HISTORY_STRESS=1 also scrolls 200 synthetic long names at seven widths.
 * FY1_HISTORY_OUTPUT may point to a directory for synthetic UI previews.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

assert.ok(path.isAbsolute(process.env.FY1_TEST_NETWORK_FIXTURES ?? ''), 'Prepare network fixture files first')
const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const preload = fileURLToPath(new URL('./douyin-release-fixture.mjs', import.meta.url))
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-watch-e2e-'))
const settings = path.join(profile, 'android-settings')
const file = path.join(settings, 'watch-history.v1.json')
const read = async () => JSON.parse(await readFile(file, 'utf8'))
const phone = { width: 390, height: 844 }
const tablet = { width: 1280, height: 800 }
const small = { width: 320, height: 680 }
const canonical = 'https://live.douyin.com/100'
const events = async () => readFile(path.join(profile, 'fixture-events.txt'), 'utf8')
const errors = []
const back = async () => assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
let browser, child, page
const intake = () => page.getByRole('dialog', { name: '添加直播间', exact: true })
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const sheet = () => page.locator('dialog[open]:has(.android-history)')
const rows = () => sheet().locator('.android-history-row')
const days = () => sheet().locator('.android-history-day')
const video = role => page.locator('video.media-element[data-role=' + role + ']')
const list = async () => {
  const data = await page.evaluate(() => window.streamSyncer.invoke('getAndroidWatchHistory'))
  assert.equal(data.ok, true, 'History bridge must be available')
  return data.value
}
const waitReply = method => page.waitForResponse(response => response.url().endsWith('/mobile/invoke')
  && response.request().method() === 'POST' && response.request().postDataJSON().method === method,
  { timeout: 25000 }).then(response => response.json())

async function stop() {
  await page?.close()
  page = undefined
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
  child.kill()
  try { await ended } finally { clearTimeout(timer) }
}

async function start(viewport) {
  await stop()
  child = spawn(process.execPath, ['--import', preload, host], {
    env: { ...process.env, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web, TZ: 'UTC',
      FY1_LOCAL_FFMPEG: process.env.FY1_TEST_FFMPEG ?? '/usr/bin/ffmpeg', FY1_CHECK_STATS: '1', FY1_TEST_DOUYIN_NICK: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(15000) }),
    once(child, 'exit').then(() => { throw Error('Local Android host startup failed') }),
  ])
  page = await browser.newPage({ viewport, screen: viewport, isMobile: true, hasTouch: true, timezoneId: 'Asia/Shanghai' })
  page.setDefaultTimeout(6500)
  page.on('pageerror', err => errors.push(err.name))
  await page.goto(url)
  await expect(intake()).toBeVisible()
  await expect(button(intake(), '抖音直播')).toHaveCount(0)
  await expect(button(intake(), '历史记录')).toBeEnabled()
  // A new browser context and host must not start playing by themselves.
  assert.equal((await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(item => /^\/(?:media|buffer)\//.test(new URL(item.name).pathname)).length)), 0)
}

async function openHistory(count) {
  await button(intake(), '历史记录').tap()
  await expect(sheet()).toBeVisible()
  await expect(rows()).toHaveCount(count)
  if (count === 0) {
    await expect(sheet()).toContainText('还没有观看记录')
    return
  }
  await expect(rows().first()).toContainText('抖音')
  await expect.poll(() => sheet().evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1)
  for (const name of ['载入画面', '载入解说', '删除记录']) {
    const target = button(rows().first(), name)
    await expect(target).toBeEnabled()
    await target.scrollIntoViewIfNeeded()
    await expect.poll(() => target.evaluate(node => {
      const r = node.getBoundingClientRect()
      return r.x >= 0 && r.right <= innerWidth + 1 && r.y >= 0 && r.bottom <= innerHeight + 1
        && r.width >= 43 && r.height >= 43 && node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }), { message: 'Tap target clipped or overlapped: ' + name }).toBe(true)
  }
  if (process.env.FY1_HISTORY_OUTPUT) await page.screenshot({
    path: path.join(process.env.FY1_HISTORY_OUTPUT, 'history-' + page.viewportSize().width + '.png'),
    animations: 'disabled',
  })
}

async function checkHistoryIsolation() {
  const calls = []
  const track = request => {
    if (request.method() === 'POST' && request.url().endsWith('/mobile/invoke')) {
      const { method } = request.postDataJSON()
      if (['searchLiveRooms', 'searchAndroidDouyin', 'resolve', 'setAndroidRecentSearch'].includes(method)) calls.push(method)
    }
  }
  page.on('request', track)
  await button(intake(), '搜索直播间').tap()
  const search = page.getByRole('dialog', { name: '搜索直播间', exact: true })
  await search.getByRole('tab', { name: '抖音', exact: true }).tap()
  await search.getByRole('searchbox').fill('验收小')
  const results = search.locator('.search-card, .search-douyin-room')
  await expect(results).toHaveCount(0)
  await expect(search).not.toContainText('验收小站')
  assert.deepEqual(calls, [], 'Typing a keyword must not trigger a request or store it')
  // This upstream fixture provides rooms but not discovery. A failed search
  // must not be disguised as a match in the local watch history.
  await Promise.all([waitReply('searchAndroidDouyin'), button(search, '搜索').tap()])
  await expect(search.getByText(/暂时无法读取公开直播/)).toBeVisible()
  await expect(results).toHaveCount(0)
  await expect(search).not.toContainText('验收小站')
  await back()
  await expect(search).toHaveCount(0)
  page.off('request', track)
  assert.deepEqual(calls.filter(method => method !== 'setAndroidRecentSearch'), ['searchAndroidDouyin'])
}

async function playing(role) {
  const el = video(role)
  await expect.poll(() => el.evaluate(node => node.readyState), { timeout: 25000 }).toBeGreaterThanOrEqual(2)
  if (role === 'official') {
    await expect.poll(() => el.evaluate(node => [node.videoWidth, node.videoHeight])).toEqual([512, 288])
  }
  const initial = await el.evaluate(node => node.currentTime)
  await expect.poll(() => el.evaluate(node => node.currentTime), { timeout: 12000 }).toBeGreaterThan(initial + 0.4)
}

async function resume(role) {
  const before = await events()
  const [resolved, recorded] = await Promise.all([waitReply('resolve'), waitReply('recordAndroidWatch'),
    button(rows().first(), role === 'official' ? '载入画面' : '载入解说').tap()])
  assert.equal(resolved.value?.ok, true)
  assert.equal(resolved.value.stream.channel, '100')
  assert.equal(recorded.ok, true)
  await expect(sheet()).toHaveCount(0)
  await playing(role)
  const playback = (await events()).slice(before.length)
  assert.match(playback, /^room 100$/m, 'Resume must retrieve the latest stream for the saved room')
  assert.match(playback, /cdn \/hi\/seg-\d+\.ts/)
  const [first] = await list()
  assert.equal(first.role, role)
  assert.equal(first.input, canonical)
  return first
}

async function longHistory() {
  await stop()
  const now = Date.now()
  const entries = Array.from({ length: 200 }, (_, i) => ({
    role: i % 2 ? 'official' : 'commentary', platform: 'douyin',
    input: 'https://live.douyin.com/' + (100000000 + i), label: '长名字的主播名称'.repeat(3) + i,
    watchedAt: now - Math.floor(i / 3) * 86_400_000, id: randomUUID(), timezoneOffset: -480,
  }))
  await writeFile(file, JSON.stringify({ version: 1, entries }))
  await start(phone)
  for (const [width, height] of [[320,680],[360,320],[640,320],[800,380],[390,844],[860,1280],[1280,800]]) {
    await page.setViewportSize({ width, height })
    await button(intake(), '历史记录').tap()
    await expect(rows()).toHaveCount(200)
    await expect(days()).toHaveCount(67)
    const target = button(rows().last(), '载入解说')
    await target.scrollIntoViewIfNeeded()
    await expect.poll(() => target.evaluate(node => {
      const r = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })).toBe(true)
    for (const selector of ['.ah-list', '.ah-toolbar']) {
      assert.ok(await sheet().locator(selector).evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    }
    await back()
    await expect(sheet()).toHaveCount(0)
  }
  console.log('200 entries across 67 dates: last action reachable and no horizontal overflow at seven viewport sizes.')
}

try {
  await mkdir(settings)
  await writeFile(path.join(settings, 'onboarding.v1.json'), '{"version":1,"status":"completed"}')
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'], headless: true })
  await start(phone)
  const field = intake().getByRole('textbox', { name: '直播间链接' })
  const submit = button(intake(), '添加')
  await field.fill('https://live.douyin.com/101')
  const [offline] = await Promise.all([waitReply('resolve'), submit.tap()])
  assert.equal(offline.value?.failure?.code, 'not-live')
  await expect(field).toHaveValue('https://live.douyin.com/101')
  assert.deepEqual(await list(), [])

  // Block transport, not resolution, long enough to prove a parsed URL alone
  // does not count as a watch. Then allow the original request to continue.
  let unblock
  const gate = new Promise(resolve => { unblock = resolve })
  let waiting = false
  await page.route(url => /^\/(?:media|buffer)\//.test(url.pathname), async route => {
    waiting = true
    await gate
    await route.continue()
  })
  await field.fill('来看看我的抖音直播 https://v.douyin.com/FyQATest/?share_id=REMOVEME 来看！')
  try {
    const [online] = await Promise.all([waitReply('resolve'), submit.tap()])
    assert.equal(online.value?.ok, true)
    await expect.poll(() => waiting, { timeout: 12000 }).toBe(true)
    assert.equal(await video('official').evaluate(node => node.readyState), 0)
    assert.deepEqual(await list(), [])
  } finally { unblock() }
  await playing('official')
  await expect.poll(async () => (await list()).length).toBe(1)
  const [first] = await list()
  assert.equal(first.input, canonical)
  assert.equal(first.role, 'official')
  const disk = await read()
  assert.equal(disk.entries[0].timezoneOffset, -480)
  assert.doesNotMatch(JSON.stringify(disk), /FIXTUREONLY|REMOVEME|sign=|share_id|FyQATest|localhost|127\.0\.0\.1|\.m3u8|\.flv|Cookie|Authorization|douyincdn/i)
  console.log('390: offline and resolved-but-buffering excluded; HLS playback saved one canonical public room, no share/CDN secrets.')

  await start(tablet)
  assert.deepEqual(await list(), [first])
  await openHistory(1)
  await expect(days()).toHaveCount(1)
  const again = await resume('commentary')
  assert.equal(again.id, first.id)
  assert.ok(again.watchedAt > first.watchedAt)
  assert.deepEqual(await list(), [again])
  console.log('1280: host restart and new Chromium context, tap 载入解说, playback advanced; same-day room refreshed without duplication.')

  // Advance the fixture to the next day without changing device clock or app code.
  await stop()
  const previous = await read()
  previous.entries[0].watchedAt -= 86_400_000
  await writeFile(file, JSON.stringify(previous))
  await start(small)
  await openHistory(1)
  await expect(days()).toHaveCount(1)
  await expect(days().first()).toContainText('昨天')
  const today = await resume('official')
  assert.notEqual(today.id, first.id)
  assert.equal((await list()).length, 2)
  console.log('320: previous day accessible as 载入画面; decoded 512×288 and preserved both dates.')

  await start(phone)
  await checkHistoryIsolation()
  await openHistory(2)
  await expect(days()).toHaveCount(2)
  await expect(days().first()).toContainText('今天')
  await expect(days().last()).toContainText('昨天')
  const date = sheet().getByRole('combobox', { name: '按日期筛选' })
  await date.selectOption({ index: 2 })
  await expect(days()).toHaveCount(1)
  await expect(days().first()).toContainText('昨天')
  await expect(rows()).toHaveCount(1)
  await expect(rows().first()).toContainText('上次：解说')
  await date.selectOption({ index: 0 })
  await expect(days()).toHaveCount(2)
  await expect(rows().first()).toContainText('上次：画面')
  await button(sheet(), '清空历史').tap()
  await expect(button(sheet(), '确认清空')).toBeVisible()
  await back()
  await expect(button(sheet(), '确认清空')).toHaveCount(0)
  await expect(rows()).toHaveCount(2)
  await back()
  await expect(sheet()).toHaveCount(0)
  await expect(intake()).toBeVisible()
  await openHistory(2)
  await button(rows().first(), '删除记录').tap()
  await expect(button(sheet(), '确认删除')).toBeVisible()
  assert.equal((await list()).length, 2)
  await button(sheet(), '确认删除').tap()
  await expect(rows()).toHaveCount(1)
  assert.equal((await list())[0].id, first.id)
  await button(sheet(), '清空历史').tap()
  await expect(button(sheet(), '确认清空')).toBeVisible()
  assert.equal((await list()).length, 1)
  await button(sheet(), '确认清空').tap()
  await expect(rows()).toHaveCount(0)
  assert.deepEqual(await list(), [])
  await start(tablet)
  await checkHistoryIsolation()
  await openHistory(0)
  assert.deepEqual(await list(), [])
  assert.deepEqual((await read()).entries, [])
  const log = await events()
  assert.equal(log.match(/^share$/gm)?.length, 1, 'Resume must not reuse the original share')
  assert.match(log, /cdn \/hi\/seg-\d+\.ts/)
  if (process.env.FY1_HISTORY_STRESS === '1') await longHistory()
  assert.deepEqual(errors, [])
  console.log('390→1280: Douyin search/history isolation, date filters, Android Back, single delete, clear and cold start. Fresh stream and segments on each resume.')
} finally {
  await stop()
  await browser?.close()
  await rm(profile, { recursive: true, force: true })
}
