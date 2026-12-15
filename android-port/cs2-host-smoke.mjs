/** Run with node android-port/cs2-host-smoke.mjs after building the Android host.
 * Check the public Android boundary without using any public service.
 */
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

const runtime = process.env.FY1_TEST_RUNTIME && path.resolve(process.env.FY1_TEST_RUNTIME)
const host = runtime ? path.join(runtime, 'host/host.js') : path.resolve('dist/android-host/host.js')
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-cs2-'))
const preload = fileURLToPath(new URL('./cs2-schedule-fixture.mjs', import.meta.url))
const log = path.join(profile, 'egress.log')
let child, origin, headers
async function start() {
  child = spawn(process.execPath, ['--import', preload, host], {
    env: { PATH: process.env.PATH, FY1_LOCAL_DATA: profile, FY1_LOCAL_WEB: web,
      FY1_TEST_EGRESS_LOG: log, FY1SYNC_SCHEDULE_RELAY: 'http://127.0.0.1:9' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [url] = await Promise.race([
    once(createInterface(child.stdout), 'line', { signal: AbortSignal.timeout(10000) }),
    once(child, 'exit').then(() => { throw new Error('Host failed to start') }),
  ])
  const boot = new URL(url)
  origin = boot.origin
  headers = { 'content-type': 'application/json', 'x-fy1-capability': new URLSearchParams(boot.hash.slice(1)).get('fy1-cap') }
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  const deadline = setTimeout(() => child.kill('SIGKILL'), 3000)
  child.kill()
  try { assert.deepEqual(await exit, [0, null]) } finally { clearTimeout(deadline) }
}
async function invoke(method, args, supplied = headers, status = 200) {
  const reply = await fetch(origin + '/mobile/invoke', { method: 'POST', headers: supplied,
    body: JSON.stringify({ method, args }), signal: AbortSignal.timeout(5000) })
  assert.equal(reply.status, status)
  if (status === 200) return reply.json()
}
try {
  await writeFile(log, '')
  // Shared routing compares bare hostnames. Reject actual relay clients and URLs, not this inert metadata.
  assert.ok(!/(?:https?|wss?):\/\/(?:(?:schedule|friend)\.fy1ng\.cn|(?:www\.)?liquipedia\.net)|\/v1\/(?:cs2\/|sync\b)|RelayScheduleService|HuyaOfficialStreamMatcher|teamLogoResponse|registerAndroidSchedule|FY1SYNC_SCHEDULE_RELAY/i.test(await readFile(host, 'utf8')),
    'Android host must not ship a schedule or Liquipedia endpoint')
  await start()
  assert.deepEqual((await invoke('getOnboardingBootstrap')).value, { firstLaunchEligible: true })
  assert.equal((await invoke('getAndroidOnboarding')).value, null)
  const state = JSON.stringify({ version: 1, status: 'pending-player' })
  assert.equal((await invoke('setAndroidOnboarding', state)).ok, true)
  for (const invalid of ['{', 'x'.repeat(513), JSON.stringify({ version: 1, status: 'unknown' }),
    JSON.stringify({ version: 1, status: 'skipped', extra: true }), JSON.stringify({ version: 1, status: 'skipped', completedAt: -1 })])
    assert.equal((await invoke('setAndroidOnboarding', invalid)).code, 'invalid-arguments')
  assert.equal((await invoke('getOnboardingBootstrap')).value.firstLaunchEligible, true)
  await invoke('getCs2Schedule', undefined, {}, 403)
  await invoke('getCs2Schedule', undefined, { ...headers, origin: 'https://example.invalid' }, 403)
  const checkDisabled = async () => {
    for (const [method, args] of [
      ['getCs2Schedule'], ['getCs2Schedule', { refresh: true }],
      ['getCs2Schedule', { relay: 'https://example.invalid' }],
      ['getStreamTitles', { streams: [{ platform: 'twitch', channel: 'pgl', videoId: null }] }],
      ['setCs2ScheduleFocus', { eventPath: '/counterstrike/PGL' }],
      ['openLiquipediaVerification'], ['refreshCs2ScheduleAfterVerification'], ['openExternal'],
      ['peerSyncConnect'], ['peerSyncStatus'], ['peerSyncSend'], ['peerSyncDisconnect'],
    ]) {
      const result = await invoke(method, args)
      assert.equal(result.ok, false, method)
      assert.equal(result.code, 'not-available', method)
    }
    for (const args of [{ platform: 'twitch', input: 'pgl' }, { platform: 'youtube', input: 'abcdefghijk' }])
      assert.deepEqual(await invoke('findHuyaOfficialStream', args), { ok: true, value: null })
    const logo = origin + '/team-logo/sample?v=' + 'a'.repeat(64)
    for (const method of ['GET', 'HEAD']) assert.equal((await fetch(logo, { method })).status, 404)
  }
  await checkDisabled()
  for (const foreground of [false, true])
    assert.equal((await invoke('setAndroidFavoritesForeground', foreground)).ok, true)
  await stop()
  await start()
  assert.equal((await invoke('getOnboardingBootstrap')).value.firstLaunchEligible, false)
  assert.equal((await invoke('getAndroidOnboarding')).value, state)
  await checkDisabled()
  await stop()
  assert.equal(await readFile(log, 'utf8'), '', 'Unexpected outbound calls from Android host')
  console.log('Android host: schedule, titles, verification, peer and logo endpoints unavailable; Huya fallback null; onboarding persists; no egress.')
} finally {
  await stop()
  await rm(profile, { recursive: true, force: true })
}
