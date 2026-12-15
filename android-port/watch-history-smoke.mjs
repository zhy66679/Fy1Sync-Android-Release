/** Exercise the actual Android HTTP bridge without touching any user profile or live service. */
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : path.resolve('dist/android-host/host.js')
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-history-'))
const file = path.join(profile, 'android-settings/watch-history.v1.json')
const room = { role: 'official', platform: 'douyu', label: '解说员', input: '6657', timezoneOffset: -480 }
const done = { ok: true, value: null }
const listMethod = 'getAndroidWatchHistory'
const clearMethod = 'clearAndroidWatchHistory'
const add = patch => invoke('recordAndroidWatch', { ...room, ...patch })
let child, endpoint, headers

async function start() {
  child = spawn(process.execPath, [host], {
    env: { PATH: process.env.PATH, TZ: 'UTC', FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(10000) }),
    once(child, 'exit').then(() => { throw new Error('Android host failed to start') }),
  ])
  const boot = new URL(url)
  endpoint = boot.origin + '/mobile/invoke'
  headers = { 'content-type': 'application/json', 'x-fy1-capability': new URLSearchParams(boot.hash.slice(1)).get('fy1-cap') }
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const deadline = setTimeout(() => child.kill('SIGKILL'), 3000)
  child.kill()
  try { await ended } finally { clearTimeout(deadline) }
}
function post(method, args, customHeaders = headers) {
  return fetch(endpoint, {
    method: 'POST', headers: customHeaders, body: JSON.stringify({ method, args }), signal: AbortSignal.timeout(10000),
  })
}
async function invoke(method, args) {
  const response = await post(method, args)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return response.json()
}
async function list() {
  const result = await invoke(listMethod)
  assert.equal(result.ok, true)
  return result.value
}

try {
  await start()
  assert.equal((await post(listMethod, undefined, { 'content-type': 'application/json' })).status, 403)
  assert.equal((await post(clearMethod, undefined, { ...headers, origin: 'https://example.invalid' })).status, 403)
  assert.deepEqual(await list(), [])
  for (const bad of [
    { headers: {} }, { cookie: 'abc' }, { watchedAt: 1 }, { metadata: {} }, { role: 'main' }, { timezoneOffset: 2000 },
    { input: 'https://viewer:pw@www.douyu.com/100' }, { input: 'https://cdn.douyu.com/100' },
    { input: 'http://127.0.0.1/100' }, { input: 'https://m.douyu.com:1001/100' },
    { platform: 'test', input: '/test-sources/movie.mp4' }, { platform: 'file', input: 'file:///movie.mp4' },
    { platform: 'direct', input: 'https://media.example.com/live.m3u8?sig=123' },
    { platform: 'direct', input: 'rtmp://127.0.0.1/pub/key' },
    { platform: 'youtube', input: 'https://www.youtube.com/oauth' },
    { platform: 'douyin', input: 'https://www.douyin.com/video/100' },
  ]) assert.equal((await add(bad)).ok, false)
  assert.deepEqual(await list(), [])
  const fixtures = [
    ['douyu', 'https://m.douyu.com/?rid=6657&foo=private', 'https://www.douyu.com/6657'],
    ['bilibili', 'b 6657', 'https://live.bilibili.com/6657'],
    ['douyin', 'https://live.douyin.com/12345678901234567890?from=private', 'https://live.douyin.com/12345678901234567890'],
    ['huya', 'https://m.huya.com/abc?share=private', 'https://www.huya.com/abc'],
    ['twitch', 'https://www.twitch.tv/Caster123?session=private', 'https://www.twitch.tv/Caster123'],
    ['youtube', 'https://youtu.be/LuKwFajn37U?si=private', 'https://www.youtube.com/watch?v=LuKwFajn37U'],
  ]
  const results = await Promise.all(fixtures.map(([platform, input]) => add({ platform, input,
    streamerName: '测试主播', label: 'https://private.invalid', displayRoom: 'private' })))
  for (const result of results) assert.deepEqual(result, done)
  const rows = await list()
  assert.equal(rows.length, fixtures.length)
  for (const [platform, , canonical] of fixtures) {
    const row = rows.find(candidate => candidate.platform === platform)
    assert.equal(row.input, canonical)
    assert.equal(row.streamerName, '测试主播')
    assert.ok(Number.isSafeInteger(row.watchedAt))
    assert.equal(row.timezoneOffset, undefined)
  }
  const firstId = rows.find(candidate => candidate.platform === 'douyu').id
  assert.deepEqual(await add({ role: 'commentary' }), done)
  assert.deepEqual(await add({ role: 'commentary' }), done)
  const updated = await list()
  assert.equal(updated.length, 6)
  assert.equal(updated[0].id, firstId)
  assert.equal(updated[0].role, 'commentary')
  assert.equal(updated[0].streamerName, '测试主播')
  assert.deepEqual(await add({ platform: 'douyin', input: 'https://v.douyin.com/Abc_1/?share_id=private',
    label: 'Cookie: private', streamerName: 'Bearer privateprivate' }), done)
  assert.doesNotMatch(await readFile(file, 'utf8'), /private|Bearer|Cookie|share_id|session|\.m3u8/)
  assert.deepEqual((await invoke('getAndroidLastSources')).value, null)
  assert.deepEqual((await invoke('listSavedRooms')).value, [])
  const saved = await list()
  await stop()
  await start()
  assert.deepEqual(await list(), saved)
  assert.equal((await invoke(clearMethod, true)).ok, false)
  assert.equal((await invoke('removeAndroidWatch', '6657')).ok, false)
  assert.deepEqual(await invoke('removeAndroidWatch', saved[0].id), done)
  assert.deepEqual(await list(), updated)
  await stop()

  // Two visits straddling midnight in UTC+8 are distinct, even on a UTC host.
  const before = { ...updated[0], timezoneOffset: -480, watchedAt: Date.parse('2026-01-12T15:59:59Z') }
  const after = { ...before, id: randomUUID(), watchedAt: before.watchedAt + 2000 }
  const entries = [before, after, { ...after, id: randomUUID(), watchedAt: after.watchedAt - 500 },
    null, { ...after, input: 'https://private.invalid/key' }, { ...after, input: '101', id: 'not-an-id' }]
  await writeFile(file, JSON.stringify({ version: 1, entries }))
  await start()
  assert.deepEqual((await list()).map(row => row.id), [after.id, before.id])
  assert.deepEqual(await invoke(clearMethod), done)
  for (let batch = 0; batch < 21; batch++) {
    const writes = await Promise.all(Array.from({ length: 10 }, (_, i) => add({ input: String(100 + batch * 10 + i) })))
    for (const reply of writes) assert.deepEqual(reply, done)
  }
  const full = await list()
  assert.equal(full.length, 200)
  assert.equal(new Set(full.map(entry => entry.id)).size, 200)
  assert.ok(full.every((row, i) => Number(row.displayRoom) >= 110 && (!i || row.watchedAt <= full[i - 1].watchedAt)))
  await stop()
  await start()
  assert.deepEqual(await list(), full)
  assert.deepEqual(await invoke(clearMethod), done)
  await stop()
  await start()
  assert.deepEqual(await list(), [])
  await stop()
  await writeFile(file, '{invalid')
  await start()
  assert.equal((await invoke(listMethod)).code, 'history-storage')
  assert.deepEqual(await invoke(clearMethod), done)
  assert.deepEqual(await list(), [])
  assert.deepEqual((await readdir(path.dirname(file))).filter(name => name.includes('watch-history')), [path.basename(file)])
  console.log('History host OK: protected bridge, privacy, six platforms, concurrent writes, daily dedup, restart, 200-entry cap, removal, clear and recovery.')
} finally {
  await stop()
  await rm(profile, { recursive: true, force: true })
}
