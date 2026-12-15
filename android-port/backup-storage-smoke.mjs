/** Offline, using the actual capability-protected Android host and a fresh private profile. */
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : path.resolve('dist/android-host/host.js')
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-backup-'))
const method = 'importAndroidBackupRooms'
const room = { role: 'official', platform: 'douyu', label: '本机收藏', input: '6657' }
let child, origin, headers
async function start() {
  child = spawn(process.execPath, [host], {
    env: { PATH: process.env.PATH, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(10000) }),
    once(child, 'exit').then(() => { throw new Error('Android host failed to start') }),
  ])
  const boot = new URL(url)
  origin = boot.origin
  headers = { 'content-type': 'application/json', 'x-fy1-capability': new URLSearchParams(boot.hash.slice(1)).get('fy1-cap') }
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = once(child, 'exit')
  const deadline = setTimeout(() => child.kill('SIGKILL'), 3000)
  child.kill()
  try { await ended } finally { clearTimeout(deadline) }
}
function post(request, customHeaders = headers, padding = 0) {
  return fetch(origin + '/mobile/invoke', {
    method: 'POST', headers: customHeaders, body: JSON.stringify(request) + ' '.repeat(padding),
    signal: AbortSignal.timeout(5000),
  })
}
async function invoke(method, args, padding = 0) {
  const reply = await post({ method, args }, headers, padding)
  assert.equal(reply.status, 200)
  return reply.json()
}
try {
  await start()
  const request = { method, args: [room] }
  assert.equal((await post(request, { 'content-type': 'application/json' })).status, 403)
  assert.equal((await post(request, { ...headers, origin: 'https://example.invalid' })).status, 403)
  assert.equal((await post({ method: 'listSavedRooms' }, headers, 65536)).status, 413)
  assert.equal((await post(request, headers, 524288)).status, 413)
  assert.equal((await invoke(method, { rooms: [room] })).ok, false)
  assert.equal((await invoke(method, Array(101).fill(room))).ok, false)
  assert.deepEqual(await invoke('listSavedRooms'), { ok: true, value: [] })
  const local = await invoke('saveRoom', room)
  assert.equal(local.ok, true)
  const rows = [
    { ...room, label: '不覆盖本机', input: 'https://www.douyu.com/6657', notify: true },
    { ...room, label: '一号', input: '100', notify: true },
    { ...room, label: '重复一号', input: 'https://www.douyu.com/100' },
    { ...room, label: '二号', platform: 'bilibili', input: '101' },
    { ...room, input: '102', headers: { Authorization: 'unsafe-test-value' } },
    { ...room, input: '103', metadata: { nickname: 'unsafe-test-value' } },
    { ...room, platform: 'direct', input: 'http://127.0.0.1/private.m3u8' },
    { ...room, platform: 'direct', input: 'rtmp://example.invalid/app/key' },
    { ...room, input: 'https://user:pass@www.douyu.com/104' },
  ]
  const events = await fetch(origin + '/mobile/events/features', { headers, signal: AbortSignal.timeout(6000) })
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader()
  assert.deepEqual(await invoke(method, rows, 65536), { ok: true, value: { added: 2, duplicates: 2, skipped: 5 } })
  let event = ''
  while (!event.trim() || !event.endsWith('\n')) {
    const next = await reader.read()
    assert.equal(next.done, false)
    event += next.value
  }
  await reader.cancel()
  const snapshot = JSON.parse(event)
  assert.equal(snapshot.topic, 'saved-rooms')
  const saved = (await invoke('listSavedRooms')).value
  assert.deepEqual(snapshot.data.rooms, saved)
  assert.equal(saved.length, 3)
  assert.deepEqual(saved[0], local.value)
  assert.deepEqual(saved.slice(1).map(r => [r.label, r.notify, r.metadata]), [['一号', true, undefined], ['二号', undefined, undefined]])
  await stop()
  await start()
  assert.deepEqual(await invoke(method, rows), { ok: true, value: { added: 0, duplicates: 4, skipped: 5 } })
  assert.deepEqual((await invoke('listSavedRooms')).value, saved)
  const more = [
    { ...room, platform: 'douyin', input: '12345678' },
    { ...room, platform: 'huya', input: 'esports' },
    { ...room, platform: 'twitch', input: 'esports' },
    { ...room, platform: 'youtube', input: 'We5j4c4AcDg' },
    { ...room, platform: 'youtube', input: 'https://youtu.be/We5j4c4AcDg' },
    ...Array.from({ length: 95 }, (_, i) => ({ ...room, platform: 'direct',
      input: 'https://media.example.com/' + 'public/'.repeat(120) + i + '.m3u8' })),
  ]
  assert.ok(Buffer.byteLength(JSON.stringify(more)) > 65536)
  assert.deepEqual(await invoke(method, more), { ok: true, value: { added: 97, duplicates: 1, skipped: 2 } })
  await stop()
  await start()
  const full = (await invoke('listSavedRooms')).value
  assert.equal(full.length, 100)
  assert.deepEqual(full.slice(0, 3), saved)
  assert.deepEqual(full.slice(3, 7).map(r => r.platform), ['douyin', 'huya', 'twitch', 'youtube'])
  assert.deepEqual(await invoke(method, more), { ok: true, value: { added: 0, duplicates: 98, skipped: 2 } })
  console.log('Backup host: origin/capability, per-method limits, sanitization, merge, event, persistence and idempotency passed.')
} finally {
  await stop()
  await rm(profile, { recursive: true, force: true })
}
