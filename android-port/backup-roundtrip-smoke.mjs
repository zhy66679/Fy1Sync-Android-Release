/**
 * Drive the Android renderer and Node host in isolated profiles. Use an unpacked
 * APK's assets/runtime via FY1_TEST_RUNTIME, or the local Android build output.
 * Playwright drives file selection and download. The native Save event bridge
 * is separately simulated; this does not test the system DocumentsUI or SAF.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const provider = fileURLToPath(new URL('./search-smoke-provider.mjs', import.meta.url))
const tmp = await mkdtemp(path.join(tmpdir(), 'fy1-backup-'))
const backupFile = path.join(tmp, 'backup.json')
const phone = { width: 390, height: 844 }
const tablet = { width: 1280, height: 854 }
const errors = []
let browser, child, page
async function stop() {
  await page?.close()
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
  child.kill()
  try { await ended } finally { clearTimeout(timer) }
}
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const intake = () => page.getByRole('dialog', { name: '添加直播间', exact: true })
const launch = name => button(intake().locator('[data-config-dock=intake]'), name).tap()
const sheet = () => page.locator('dialog[open]:has(.android-settings)')
const panel = () => sheet().locator('[data-page=backup] .android-backup')
const preview = () => panel().locator('[data-backup-preview]')
const status = () => panel().getByRole('status')
const checkbox = name => preview().getByRole('checkbox', { name, exact: true })
const accent = () => page.locator('.studio').evaluate(el => getComputedStyle(el).getPropertyValue('--android-accent').trim())
async function rpc(method, args) {
  const reply = await page.evaluate(([method, args]) => window.streamSyncer.invoke(method, args), [method, args])
  assert.equal(reply.ok, true, method + ': ' + (reply.message ?? reply.code ?? 'failed'))
  return reply.value
}
async function snapshot() {
  return {
    // Notification-enabled rooms can refresh immediately after a cold start.
    // Ignore only transient polling fields; compare order, IDs and dates too.
    rooms: (await rpc('listSavedRooms')).map(({ metadata, refreshError, lastAttemptAt, ...room }) => room),
    settings: JSON.parse(await rpc('getAndroidSettings')),
    route: await rpc('getAndroidMediaRouting'),
    searches: JSON.parse(await rpc('getAndroidRecentSearch')),
  }
}
async function start(profile, viewport) {
  await stop()
  child = spawn(process.execPath, ['--import', provider, host], {
    env: { ...process.env, FY1_LOCAL_DATA: path.join(tmp, profile), FY1_LOCAL_WEB: web },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(15000) }),
    once(child, 'exit').then(() => { throw Error('Android host startup failed') }),
  ])
  page = await browser.newPage({ viewport, screen: viewport, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  page.setDefaultTimeout(7500)
  page.on('pageerror', err => errors.push(err.message))
  await page.goto(url)
  const skip = button(page, '跳过引导')
  await expect(skip.or(button(intake(), '工具')).first()).toBeVisible()
  if (await skip.isVisible()) await skip.tap()
  await expect(intake()).toBeVisible()
  // Suspend metadata polling, not persistence or the host's favorites event channel.
  await rpc('setAndroidFavoritesForeground', false)
}
async function preferences(color, port, query) {
  await rpc('setAndroidRecentSearch', JSON.stringify([query]))
  await rpc('setAndroidMediaRouting', { foreignProxyUrl: 'http://127.0.0.1:' + port })
  await launch('外观')
  const saved = page.waitForResponse(r => r.url().endsWith('/mobile/invoke') &&
    r.request().method() === 'POST' && r.request().postDataJSON().method === 'setAndroidSettings')
  await button(sheet(), color).tap()
  assert.equal((await (await saved).json()).ok, true)
  await button(sheet(), '关闭').tap()
}
async function choose(file = backupFile) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(panel(), '导入备份').tap()])
  assert.equal(picker.isMultiple(), false)
  await picker.setFiles(file)
}
async function previewBackup(file) {
  await choose(file)
  await expect(preview()).toBeVisible()
  await expect(checkbox('合并收藏')).toBeChecked()
  await expect(checkbox('应用设置')).toBeChecked()
  await expect(button(preview(), '确认导入')).toBeEnabled()
}
const synthetic = text => ({ name: 'untrusted.json', mimeType: 'application/json', buffer: Buffer.from(text) })
const direct = { role: 'official', platform: 'direct', input: 'https://example.org/live.m3u8', label: '源端名称' }
const presenter = { role: 'official', platform: 'douyu', input: '63136', label: '离线验收主播' }
try {
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    headless: true, args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'] })
  await start('source', phone)
  await preferences('晴空', 37111, 'SOURCE_HISTORY')
  await rpc('saveRoom', direct)
  const anchor = await rpc('saveRoom', presenter)
  await rpc('setSavedRoomNotify', { id: anchor.id, notify: true })
  await rpc('saveRoom', { ...direct, label: '私有地址', input: 'https://example.org/private.m3u8?token=TEST_SECRET' })
  const beforeExport = await snapshot()
  assert.equal(beforeExport.rooms.length, 3)
  await launch('工具')
  const [download] = await Promise.all([page.waitForEvent('download'), button(panel(), '导出备份').tap()])
  assert.match(download.suggestedFilename(), /\.json$/i)
  await download.saveAs(backupFile)
  const json = await readFile(backupFile, 'utf8')
  const backup = JSON.parse(json)
  assert.equal(backup.format, 'fy1sync-android-backup')
  assert.equal(backup.version, 1)
  assert.equal(backup.settings.androidAccent, '#91CBFF')
  assert.equal(backup.skippedRooms, 1)
  assert.deepEqual(backup.rooms, [{ ...presenter, notify: true }, direct])
  assert.doesNotMatch(json, /127\.0\.0\.1|37111|SOURCE_HISTORY|TEST_SECRET|private\.m3u8|"(?:headers|metadata|id|savedAt|shortcuts|foreignProxyUrl|cookie)"/i)
  assert.deepEqual(await snapshot(), beforeExport)
  // Verify the WebView-facing half of the save handshake in addition to a
  // genuine downloaded file above. Never report success just for opening it.
  await page.evaluate(() => {
    window.Fy1AndroidBackup = { saveJson(id, json) { window.testSave = { id, json } } }
  })
  const send = status => page.evaluate(status => window.dispatchEvent(new CustomEvent('fy1-backup-save-result',
    { detail: { id: window.testSave.id, status } })), status)
  await button(panel(), '导出备份').tap()
  await page.waitForFunction(() => !!window.testSave)
  assert.deepEqual(JSON.parse(await page.evaluate(() => window.testSave.json)).rooms, backup.rooms)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fy1-backup-save-result',
    { detail: { id: 'unrelated-request', status: 'saved' } })))
  await expect(panel()).not.toContainText('备份已保存')
  await expect(button(panel(), '等待保存…')).toBeDisabled()
  await send('cancelled')
  await expect(panel()).toContainText('取消')
  await page.evaluate(() => { delete window.testSave })
  await button(panel(), '导出备份').tap()
  await page.waitForFunction(() => !!window.testSave)
  await send('saved')
  await expect(status()).toContainText('备份已保存')
  console.log('Phone: downloaded JSON excludes signed links, history and proxy; simulated save/cancel callbacks passed.')

  await start('target', tablet)
  await preferences('杏橙', 37222, 'TARGET_HISTORY')
  await rpc('saveRoom', { ...direct, label: '保留本机名称' })
  await rpc('saveRoom', { ...direct, label: '平板独有收藏', input: 'https://example.org/tablet.m3u8' })
  const old = await snapshot()
  assert.equal(old.rooms.length, 2)
  assert.equal(old.settings.androidAccent, '#FFBC8D')
  await launch('工具')
  await previewBackup()
  assert.deepEqual(await snapshot(), old)
  await checkbox('应用设置').uncheck()
  await checkbox('合并收藏').uncheck()
  await expect(button(preview(), '确认导入')).toBeDisabled()
  await button(preview(), '取消').tap()
  await expect(preview()).toHaveCount(0)
  assert.deepEqual(await snapshot(), old)

  // A real confirmation consumes Back first, even after switching both rows
  // of sibling tabs. The next Back closes the sheet, not a previous tab.
  for (const name of ['播放', '同步', '外观', '工具']) {
    await sheet().getByRole('tab', { name, exact: true }).tap()
  }
  await previewBackup()
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(preview()).toHaveCount(0)
  await expect(button(panel(), '导入备份')).toBeVisible()
  assert.deepEqual(await snapshot(), old)
  assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
  await expect(sheet()).toHaveCount(0)
  await expect(intake()).toBeVisible()
  await launch('工具')

  // A malformed document may contain legitimate-looking data. Reject it
  // before any preview or save; never echo the untrusted input to the user.
  for (const [bad, error] of [
    ['{"TEST_SECRET":', /格式/],
    [JSON.stringify({ ...backup, version: 0 }), /版本/],
    [JSON.stringify({ ...backup, ['__proto__']: { polluted: true } }), /格式/],
    [JSON.stringify({ ...backup, rooms: Array(101).fill(presenter) }), /100/],
    [' '.repeat(512 * 1024) + json, /512/],
  ]) {
    await choose(synthetic(bad))
    await expect(panel().getByRole('alert')).toContainText(error)
    await expect(panel()).not.toContainText('TEST_SECRET')
    await expect(preview()).toHaveCount(0)
    assert.deepEqual(await snapshot(), old)
  }
  assert.equal(await page.evaluate(() => ({}).polluted), undefined)
  console.log('Tablet: preview/cancel, empty selection, malformed, unsupported, poisoned and oversized backups leave both stores unchanged.')

  await previewBackup()
  await button(preview(), '确认导入').tap()
  await expect(status()).toContainText(/新增\s*1/)
  await expect(status()).toContainText(/重复\s*1/)
  await expect.poll(accent).toBe('#91CBFF')
  await expect.poll(async () => (await snapshot()).settings.androidAccent).toBe('#91CBFF')
  const merged = await snapshot()
  assert.equal(merged.rooms.length, 3)
  assert.deepEqual(merged.rooms.slice(0, 2), old.rooms)
  const { id, savedAt, ...imported } = merged.rooms[2]
  assert.notEqual(id, anchor.id)
  assert.ok(savedAt > 0)
  assert.deepEqual(imported, { ...presenter, notify: true })
  assert.deepEqual(merged.route, old.route)
  assert.deepEqual(merged.searches, old.searches)
  await previewBackup()
  await button(preview(), '确认导入').tap()
  await expect(status()).toContainText(/重复\s*2/)
  assert.deepEqual(await snapshot(), merged)
  console.log('Merge: retained local favorite IDs, order, labels, route and history. Imported new streamer and notification once, repeat was idempotent.')

  await start('target', phone)
  assert.deepEqual(await snapshot(), merged)
  await expect.poll(accent).toBe('#91CBFF')
  await button(intake(), '收藏夹').tap()
  const favorites = page.getByRole('dialog', { name: '收藏直播间', exact: true })
  await expect(favorites.locator('.favorite-card')).toHaveCount(3)
  await favorites.getByLabel('搜索收藏直播间').fill(presenter.label)
  await expect(favorites.locator('.favorite-card')).toHaveCount(1)
  await button(favorites, '关闭').tap()
  await launch('工具')
  await page.setViewportSize({ width: 320, height: 680 })
  await previewBackup(synthetic(JSON.stringify({ ...backup, settings: { androidAccent: '#FFAEC8' },
    rooms: [{ ...direct, input: 'https://example.org/new.m3u8' }] })))
  await checkbox('应用设置').uncheck()
  await button(preview(), '确认导入').tap()
  await expect(status()).toContainText(/新增\s*1/)
  const roomsOnly = await snapshot()
  assert.equal(roomsOnly.rooms.length, 4)
  assert.deepEqual(roomsOnly.settings, merged.settings)
  await page.setViewportSize({ width: 844, height: 390 })
  await previewBackup(synthetic(JSON.stringify({ ...backup, settings: { androidAccent: '#FFAEC8' },
    rooms: [{ ...direct, input: 'https://example.org/ignore.m3u8' }] })))
  await checkbox('合并收藏').uncheck()
  await button(preview(), '确认导入').tap()
  await expect.poll(accent).toBe('#FFAEC8')
  await expect.poll(async () => (await snapshot()).settings.androidAccent).toBe('#FFAEC8')
  const settingsOnly = await snapshot()
  assert.deepEqual(settingsOnly.rooms, roomsOnly.rooms)
  assert.deepEqual(settingsOnly.settings, { ...roomsOnly.settings, androidAccent: '#FFAEC8' })
  assert.deepEqual(errors, [])
  console.log('Fresh host + browser: persisted favorites, search and theme; separate favorites-only and settings-only imports passed.')
} finally {
  await stop()
  await browser?.close()
  await rm(tmp, { recursive: true, force: true })
}
