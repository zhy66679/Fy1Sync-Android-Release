/**
 * Android local diagnostics against a real loopback host and an isolated profile.
 * FY1_TEST_RUNTIME: unpacked assets/runtime. FY1_LOG_RENDERER=1 additionally
 * checks the touch UI via FY1_CHROME. No remote service or real history required.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const data = await mkdtemp(path.join(tmpdir(), 'fy1-local-errors-'))
const file = path.join(data, 'android-settings/error-log.v1.json')
const read = 'getAndroidErrorLog', toggle = 'setAndroidErrorLogEnabled'
const add = 'recordAndroidError', clear = 'clearAndroidErrorLog'
const initial = { enabled: false, entries: [] }
const sample = { category: 'decode', role: 'commentary', platform: 'bilibili' }
const marker = 'SYNTHETIC_PRIVATE_4287'
const privateUrl = 'https://viewer:' + marker + '@example.invalid/watch?token=' + marker
let child, entry, headers

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
  child.kill()
  try { await ended } finally { clearTimeout(timer) }
}
async function start() {
  await stop()
  child = spawn(process.execPath, [host], {
    env: { PATH: process.env.PATH, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: web },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(15000) }),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') }),
  ])
  entry = new URL(url)
  headers = { 'content-type': 'application/json', 'x-fy1-capability': new URLSearchParams(entry.hash.slice(1)).get('fy1-cap') }
}
function post(method, args, hdr = headers) {
  return fetch(entry.origin + '/mobile/invoke', { method: 'POST', headers: hdr,
    body: JSON.stringify({ method, args }), signal: AbortSignal.timeout(6000) })
}
async function call(method, args, expectedCode) {
  const response = await post(method, args)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const reply = await response.json()
  assert.ok(!JSON.stringify(reply).includes(marker), method + ' echoed a rejected argument')
  assert.equal(reply.ok, !expectedCode, method + ': ' + (reply.code || 'ok'))
  if (expectedCode) assert.equal(reply.code, expectedCode)
  return reply
}
const state = async () => (await call(read)).value
const enabled = async () => (await call('getAndroidSettings')).errorLogEnabled
const record = async item => (await call(add, item)).value.recorded
const set = async flag => (await call(toggle, { enabled: flag })).value
const erase = async () => (await call(clear)).value

async function checkHost() {
  await start()
  assert.equal((await post(read, undefined, { 'content-type': 'application/json' })).status, 403)
  assert.equal((await post(clear, undefined, { ...headers, origin: 'https://example.invalid' })).status, 403)
  assert.equal(await enabled(), false)
  assert.deepEqual(await state(), initial)
  assert.equal(await record(sample), false)
  assert.equal(existsSync(file), false, 'disabled logging should not create a log')
  assert.deepEqual(await set(true), { enabled: true, entries: [] })
  assert.equal(await enabled(), true)
  for (const bad of [
    undefined, null, [], {}, marker, { category: 'other' }, { role: 'official' },
    { ...sample, at: 0 }, { ...sample, category: 'network\n' }, { ...sample, role: 'guest' },
    { ...sample, platform: privateUrl }, { ...sample, category: [sample.category] },
    { ...sample, input: privateUrl }, { ...sample, message: 'Cookie: ' + marker },
    { ...sample, headers: { Authorization: marker } }, { ...sample, stack: marker },
    { ...sample, platform: null }, { ...sample, role: null },
  ]) await call(add, bad, 'invalid-arguments')
  for (const bad of [true, {}, { enabled: 1 }, { enabled: false, url: privateUrl }]) {
    await call(toggle, bad, 'invalid-arguments')
  }
  await call(clear, true, 'invalid-arguments')
  await call(read, marker, 'invalid-arguments')
  assert.deepEqual(await state(), { enabled: true, entries: [] })
  const from = Date.now()
  assert.equal(await record(sample), true)
  const snapshot = await state()
  const at = snapshot.entries[0]?.at
  assert.ok(Number.isSafeInteger(at) && at >= from && at <= Date.now())
  assert.deepEqual(snapshot, { enabled: true, entries: [{ ...sample, at }] })
  assert.ok(!(await readFile(file, 'utf8')).includes(marker))
  await start()
  assert.equal(await enabled(), true)
  assert.deepEqual(await state(), snapshot)
  assert.deepEqual(await set(false), { ...snapshot, enabled: false })
  assert.equal(await record({ category: 'runtime' }), false)
  await start()
  assert.equal(await enabled(), false)
  assert.deepEqual(await state(), { ...snapshot, enabled: false })
  assert.deepEqual(await erase(), initial)
  await set(true)
  const categories = ['network', 'resolve', 'playback', 'decode', 'search', 'storage', 'sync', 'runtime']
  const platforms = ['douyu', 'huya', 'bilibili', 'douyin', 'youtube', 'twitch', 'direct']
  const rows = Array.from({ length: 103 }, (_, i) => ({
    category: categories[i % categories.length], platform: platforms[i % platforms.length],
    role: i % 2 ? 'official' : 'commentary',
  }))
  for (const row of rows) assert.equal(await record(row), true)
  await start()
  const bounded = (await state()).entries
  assert.deepEqual(bounded.map(({ at, ...row }) => row), rows.slice(-100).reverse())
  assert.deepEqual(await erase(), { enabled: true, entries: [] })
  await start()
  assert.deepEqual(await state(), { enabled: true, entries: [] })
  assert.equal(await record({ category: 'runtime' }), true)
  await stop()
  await writeFile(file, '{' + marker)
  await start()
  assert.equal(await enabled(), false)
  await call(read, undefined, 'error-log-storage')
  assert.deepEqual(await erase(), initial)
  await start()
  assert.deepEqual(await state(), initial)
  assert.deepEqual((await readdir(path.dirname(file))).filter(name => name.includes('error-log')), [path.basename(file)])
  assert.ok(!(await readFile(file, 'utf8')).includes(marker))
  console.log('Local diagnostics: opt-in, strict enum schema, rejection of raw data, cap=100, restart, clear and corruption recovery passed.')
}

async function checkRenderer() {
  const { chromium, expect } = await import('@playwright/test')
  const browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'] })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 },
      isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
    page.setDefaultTimeout(8000)
    const button = (parent, name) => parent.getByRole('button', { name, exact: true })
    const skip = button(page, '跳过引导')
    const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
    const tools = button(intake, '工具')
    const panel = page.locator('[data-page=error-log]')
    const control = panel.getByRole('switch', { name: '记录报错', exact: true })
    const open = async () => {
      await tools.tap()
      await page.getByRole('tab', { name: '报错日志', exact: true }).tap()
      await expect(control).toBeEnabled()
    }
    const tapSwitch = () => panel.locator('label.switch').tap()
    const back = async () => {
      assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer()), true)
      await expect(panel).toBeHidden()
    }
    await page.goto(entry.href)
    await expect(skip.or(tools).first()).toBeVisible()
    if (await skip.isVisible()) await skip.tap()
    await open()
    await expect(control).not.toBeChecked()
    await tapSwitch()
    await expect(control).toBeChecked()
    assert.equal(await enabled(), true)
    await back()
    // Only the platform resolver is a fixture. UI→IPC→journal writes are real.
    const sent = []
    await page.route('**/mobile/invoke', async route => {
      const { method, args } = route.request().postDataJSON()
      if (method === 'recordAndroidError') sent.push(args)
      if (method !== 'resolve') return route.continue()
      return route.fulfill({ json: { ok: false, code: 'dns-failed', message: privateUrl } })
    })
    const fail = async () => {
      await intake.getByRole('radio', { name: /^画面/ }).tap()
      await intake.getByRole('textbox', { name: '直播间链接' }).fill('https://www.douyu.com/6657')
      const last = page.waitForResponse(r => r.url().endsWith('/mobile/invoke') &&
        r.request().postDataJSON()?.method === 'resolve', { timeout: 8000 })
      await button(intake, '添加').tap()
      await last
      await expect(button(intake, '添加')).toBeVisible()
    }
    await fail()
    const expected = [{ category: 'network', role: 'official', platform: 'douyu' }]
    await expect.poll(async () => (await state()).entries.map(({ at, ...row }) => row)).toEqual(expected)
    assert.deepEqual(sent, expected)
    assert.ok(!(await readFile(file, 'utf8')).includes(marker))
    await open()
    await expect(control).toBeChecked()
    await expect(panel).not.toContainText(marker)
    await button(panel, '清空日志').tap()
    await button(panel, '取消').tap()
    assert.equal((await state()).entries.length, 1)
    await button(panel, '清空日志').tap()
    await button(panel, '确认清空').tap()
    await expect.poll(state).toEqual({ enabled: true, entries: [] })
    await tapSwitch()
    await expect(control).not.toBeChecked()
    await expect.poll(state).toEqual(initial)
    await back()
    await fail()
    await open()
    assert.deepEqual(await state(), initial)
    assert.deepEqual(sent, expected, 'disabled diagnostics must not even submit an event')
    console.log('Android browser + host: opted-in local capture, no raw message, cancel/confirm clear, disable passed.')
  } finally { await browser.close() }
}

try {
  await checkHost()
  if (process.env.FY1_LOG_RENDERER === '1') await checkRenderer()
} finally {
  await stop()
  await rm(data, { recursive: true, force: true })
}
