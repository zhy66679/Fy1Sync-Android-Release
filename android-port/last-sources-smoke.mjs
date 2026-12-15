import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js'
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')

const root = await mkdtemp(path.join(tmpdir(), 'fy1-source-restart-'))
let child, browser
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
  child.kill()
  try { await ended } finally { clearTimeout(deadline) }
}
async function start() {
  child = spawn(process.execPath, [host], {
    env: { ...process.env, FY1_LOCAL_DATA: root, FY1_LOCAL_WEB: web },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw new Error('local server failed to start') }),
  ])
  const u = new URL(url)
  const token = new URLSearchParams(u.hash.slice(1)).get('fy1-cap')
  const call = (method, args, capability = token) => fetch(u.origin + '/mobile/invoke', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-fy1-capability': capability },
    body: JSON.stringify({ method, args }),
  })
  return { url, u, token, call }
}

try {
  const a = await start()
  assert.equal((await a.call('getAndroidLastSources', undefined, 'wrong')).status, 403)
  assert.deepEqual(await a.call('getAndroidLastSources').then(r => r.json()), { ok: true, value: null })
  const official = { input: 'https://www.huya.com/10188', platform: 'huya', label: '安卓恢复测试' }
  const payload = { version: 1, sources: {
    official,
    commentary: { input: 'rtmp://example.org/stream/TEST_KEY', platform: 'direct', label: 'reject' },
  } }
  assert.equal((await a.call('setAndroidLastSources', JSON.stringify(payload)).then(r => r.json())).ok, true)
  assert.equal((await a.call('getAndroidSettings').then(r => r.json())).value, null)
  assert.equal((await a.call('setAndroidSettings', '{}', 'wrong')).status, 403)
  assert.equal((await a.call('setAndroidSettings', '[1]').then(r => r.json())).code, 'invalid-argument')
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  const page = await browser.newPage({ viewport: { width: 430, height: 900 }, hasTouch: true })
  const manual = async () => {
    const skip = page.getByRole('button', { name: '跳过引导', exact: true })
    if (await skip.isVisible()) await skip.click()
    const intake = page.locator('[data-config-dock="intake"]')
    await intake.getByRole('button', { name: '播放', exact: true }).click()
    await page.getByRole('tab', { name: '同步', exact: true }).click()
    return page.getByRole('switch', { name: /^显示手动调整按钮/ })
  }
  await page.goto(a.url, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('.studio')).toBeVisible()
  const toggle = await manual()
  await expect(toggle).not.toBeChecked()
  await toggle.locator('xpath=ancestor::label').click()
  await expect.poll(async () => {
    const { value } = await a.call('getAndroidSettings').then(r => r.json())
    return value && JSON.parse(value).showManualAdjustControls
  }).toBe(true)
  await stop()
  const b = await start()
  assert.notEqual(a.u.origin, b.u.origin, 'restart must change renderer origin')
  assert.equal((await b.call('getAndroidLastSources', undefined, a.token)).status, 403)
  const reply = await b.call('getAndroidLastSources').then(r => r.json())
  const value = JSON.parse(reply.value)
  assert.equal(value.version, 1)
  assert.deepEqual(Object.keys(value.sources), ['official'])
  assert.equal(value.sources.official.platform, 'huya')
  assert.equal(value.sources.official.label, official.label)
  const hydrated = page.waitForResponse(r => r.url().endsWith('/mobile/invoke')
    && JSON.parse(r.request().postData() || '{}').method === 'getAndroidLastSources')
  await page.goto(b.url, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('.studio')).toBeVisible()
  assert.equal((await (await hydrated).json()).value, reply.value)
  const restore = page.getByRole('button', { name: '恢复上次' }); await expect(restore).toBeEnabled({ timeout: 6000 }); await expect(restore).toHaveAttribute('title', new RegExp(official.label))
  await expect(await manual()).toBeChecked()
  console.log('Restart test passed: original UI restored the room and manual alignment setting on a new port; unauthorized writes and saved RTMP credentials rejected')
} finally {
  await browser?.close()
  await stop()
  await rm(root, { recursive: true, force: true })
}
