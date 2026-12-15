import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js'
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'

const root = await mkdtemp(path.join(tmpdir(), 'fy1-android-routing-'))
const destinations = []
const proxy = createServer((_, res) => res.writeHead(502).end())
proxy.on('connect', (request, socket) => {
  destinations.push(request.url)
  socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
})
proxy.listen(0, '127.0.0.1')
await once(proxy, 'listening')
const address = 'http://127.0.0.1:' + proxy.address().port
let child, browser
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const deadline = setTimeout(() => child.kill('SIGKILL'), 2500)
  child.kill()
  try { await ended } finally { clearTimeout(deadline) }
}
async function start() {
  child = spawn(process.execPath, [host], { env: {
    ...process.env, FY1_LOCAL_DATA: root, FY1_LOCAL_WEB: web,
    FY1_LOCAL_FFMPEG: process.env.FY1_TEST_FFMPEG ?? '/usr/bin/ffmpeg',
  }, stdio: ['ignore', 'pipe', 'inherit'] })
  const [entry] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('host startup failed') })])
  const u = new URL(entry)
  const cap = new URLSearchParams(u.hash.slice(1)).get('fy1-cap')
  const call = (method, args, token = cap) => fetch(u.origin + '/mobile/invoke', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-fy1-capability': token },
    body: JSON.stringify({ method, args }), signal: AbortSignal.timeout(25_000),
  })
  return { entry, call }
}

try {
  const a = await start()
  assert.equal((await a.call('setAndroidMediaRouting', { foreignProxyUrl: address }, 'wrong')).status, 403)
  assert.equal((await a.call('setAndroidMediaRouting', { foreignProxyUrl: 'http://name:pass@localhost:7890' }).then(r => r.json())).code, 'invalid-arguments')
  assert.equal((await a.call('reconnectDanmaku', { room: 'bad/id' }).then(r => r.json())).code, 'invalid-arguments')
  assert.equal((await a.call('reconnectDanmaku', { room: '1' }).then(r => r.json())).code, 'room-not-subscribed')
  browser = await chromium.launch({ executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server'], headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await page.goto(a.entry, { waitUntil: 'domcontentloaded' })
  const skip = page.getByRole('button', { name: '跳过引导', exact: true })
  if (await skip.isVisible()) await skip.tap()
  await page.locator('[data-config-dock="intake"]').getByRole('button', { name: '网络', exact: true }).tap()
  const settings = page.locator('dialog:has(.android-settings)')
  const input = settings.getByRole('textbox', { name: 'YouTube / Twitch 代理地址' })
  await input.fill(address)
  await settings.getByRole('button', { name: '保存', exact: true }).tap()
  await expect(settings.getByRole('status').filter({ hasText: '已保存' })).toBeVisible()
  await stop()
  const b = await start()
  assert.deepEqual(await b.call('getAndroidMediaRouting').then(r => r.json()), { ok: true, value: { foreignProxyUrl: address + '/' } })
  const result = await b.call('resolve', { role: 'official', platform: 'twitch', input: 'https://www.twitch.tv/bobross' }).then(r => r.json())
  assert.equal(result.value?.ok, false)
  assert.ok(destinations.some(destination => destination === 'gql.twitch.tv:443'))
  assert.ok(destinations.every(destination => destination.endsWith('.twitch.tv:443')))
  assert.equal((await b.call('setAndroidMediaRouting', { foreignProxyUrl: '' }).then(r => r.json())).value?.foreignProxyUrl, '')
  console.log('Android network panel saved and restored routing; Twitch acquisition used the test CONNECT proxy and failed closed; unauthorized writes rejected')
} finally {
  await browser?.close()
  await stop()
  await new Promise(resolve => proxy.close(resolve))
  await rm(root, { recursive: true, force: true })
}
