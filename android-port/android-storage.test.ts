import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAndroidStorage } from './android-storage'
import { BufferManager } from '../electron/bufferManager'

const scan = 'getAndroidStorage'
const clear = 'clearAndroidStorage'
const minute = 60_000
const segment = 'segment_0_000000001.m4s'
const data = 'test segment'
let profile: string
let cache: string
const stale = async (name: string, age = 30 * minute): Promise<void> => {
  const info = await lstat(name)
  if (info.isSymbolicLink()) return
  if (info.isDirectory()) {
    for (const child of await readdir(name)) await stale(path.join(name, child), age)
  }
  const date = new Date(Date.now() - age)
  await utimes(name, date, date)
}
async function fixture(id: string = randomUUID(), role = 'official', file = segment) {
  const session = path.join(cache, id)
  const folder = path.join(session, role, randomUUID())
  await mkdir(folder, { recursive: true })
  const media = path.join(folder, file)
  await writeFile(media, data)
  return { session, folder, media }
}
beforeEach(async () => {
  profile = await mkdtemp(path.join(tmpdir(), 'fy1-dvr-'))
  cache = path.join(profile, 'buffer')
})
afterEach(async () => { await rm(profile, { recursive: true, force: true }) })
describe.skipIf(process.platform !== 'linux' && process.platform !== 'android')('Android DVR maintenance', () => {
  it('does not create directories when merely scanning an empty profile', async () => {
    const storage = createAndroidStorage(profile, () => undefined)
    expect(await storage.invoke(scan)).toEqual({ ok: true, busy: false, protectedBytes: 0, cleanableBytes: 0, clearedBytes: 0, partial: false, skippedCount: 0 })
    expect(await storage.invoke(clear)).toMatchObject({ ok: true, clearedBytes: 0 })
    expect(await readdir(profile)).toEqual([])
  })
  it('removes only canonical orphan DVR files and reports post-clean byte totals, idempotently', async () => {
    const storage = createAndroidStorage(profile, () => undefined)
    const sessions = await Promise.all(['official', 'commentary', 'stream-' + 'a'.repeat(32)].map(role => fixture(randomUUID(), role)))
    const extra = ['init_0.mp4', 'init_0.mp4.tmp', 'segment_1_123456789.ts', 'segment_2_000000123.ts.tmp', 'segment_0_000000002.m4s.tmp', 'raw_2.m3u8', 'raw_8.m3u8.tmp', 'index.m3u8', 'index.a00b123f.m3u8.tmp']
    for (const name of extra) await writeFile(path.join(sessions[0]!.folder, name), data)
    await stale(cache)
    const bytes = (sessions.length + extra.length) * data.length
    expect(await storage.invoke(scan)).toMatchObject({ ok: true, cleanableBytes: bytes, clearedBytes: 0, partial: false })
    expect(await readFile(sessions[0]!.media, 'utf8')).toBe(data)
    expect(await storage.invoke(clear)).toMatchObject({ ok: true, clearedBytes: bytes, cleanableBytes: 0, partial: false })
    expect(await readdir(cache)).toEqual([])
    expect(await storage.invoke(clear)).toMatchObject({ ok: true, clearedBytes: 0 })
  })
  it('does not erase private settings, bookmarks, logs, exports, credentials, malformed paths or unknown media', async () => {
    const storage = createAndroidStorage(profile, () => undefined)
    const normal = await fixture()
    const unexpected = await fixture(randomUUID(), 'commentary', 'export.json')
    const root = await fixture('backup-root')
    const badRole = await fixture(randomUUID(), 'rooms')
    const files = ['android-settings/player.v1.json', 'android-settings/watch-history.v1.json', 'android-settings/media-routing.v1.json',
      'rooms/saved.json', 'credentials.sqlite', 'error.log', 'backup.json', 'code_cache/renderer-123/foo', 'cache/index.m3u8']
    for (const f of files) { await mkdir(path.dirname(path.join(profile, f)), { recursive: true }); await writeFile(path.join(profile, f), data) }
    await stale(profile)
    const result = await storage.invoke(clear)
    expect(result).toMatchObject({ ok: true, partial: true, clearedBytes: data.length })
    expect(JSON.stringify(result)).not.toContain(profile)
    expect(existsSync(normal.session)).toBe(false)
    for (const f of [root.media, badRole.media, unexpected.media, ...files.map(name => path.join(profile, name))]) {
      expect(await readFile(f, 'utf8')).toBe(data)
    }
  })
  it('protects the current actor and overlapping live processes even after long pauses', async () => {
    const state = { sessionId: randomUUID(), busy: false }
    const first = createAndroidStorage(profile, () => state)
    await first.markOwner()
    const marked = await fixture(state.sessionId)
    const secondState = { sessionId: randomUUID(), busy: false }
    const other = createAndroidStorage(profile, () => secondState)
    const unmarked = await fixture(secondState.sessionId)
    await stale(cache, 48 * 60 * minute)
    expect(await other.invoke(clear)).toMatchObject({ ok: true, protectedBytes: data.length * 2, clearedBytes: 0 })
    await other.maintenance()
    expect(await readFile(marked.media, 'utf8')).toBe(data)
    expect(await readFile(unmarked.media, 'utf8')).toBe(data)
  })
  it('protects a fresh file in a stale tree, even if a prior owner has died', async () => {
    const storage = createAndroidStorage(profile, () => undefined)
    const item = await fixture()
    await writeFile(path.join(item.session, '.fy1-owner-99999999'), '')
    await stale(cache)
    await utimes(item.media, new Date(), new Date())
    expect(await storage.invoke(clear)).toMatchObject({ ok: true, protectedBytes: data.length, clearedBytes: 0 })
    await stale(cache)
    expect(await storage.invoke(clear)).toMatchObject({ ok: true, clearedBytes: data.length })
  })
  it('permits scanning but not deletion during activity, including activity beginning mid-scan', async () => {
    const item = await fixture()
    await stale(cache)
    const state = { sessionId: randomUUID(), busy: true }
    const storage = createAndroidStorage(profile, () => state)
    expect(await storage.invoke(scan)).toMatchObject({ ok: true, busy: true, cleanableBytes: data.length })
    expect(await storage.invoke(clear)).toMatchObject({ ok: false, code: 'busy' })
    state.busy = false
    const promise = storage.invoke(clear)
    state.busy = true
    expect(await promise).toMatchObject({ ok: false, code: 'busy' })
    expect(await readFile(item.media, 'utf8')).toBe(data)
  })
  it('has no overlapping clear operations', async () => {
    await fixture()
    await stale(cache)
    const storage = createAndroidStorage(profile, () => undefined)
    const one = storage.invoke(clear)
    expect(await storage.invoke(clear)).toMatchObject({ ok: false, code: 'storage-in-progress' })
    expect(await one).toMatchObject({ ok: true, clearedBytes: data.length })
  })
  it('uses a longer age threshold for automatic maintenance and does not interrupt playback', async () => {
    const dayOld = await fixture(), recent = await fixture()
    await stale(dayOld.session, 25 * 60 * minute)
    await stale(recent.session)
    const state = { sessionId: randomUUID(), busy: true }
    const storage = createAndroidStorage(profile, () => state)
    expect(await storage.maintenance()).toMatchObject({ ok: false, code: 'busy' })
    expect(await readFile(dayOld.media, 'utf8')).toBe(data)
    state.busy = false
    expect(await storage.maintenance()).toMatchObject({ ok: true, clearedBytes: data.length })
    expect(existsSync(dayOld.media)).toBe(false)
    expect(await readFile(recent.media, 'utf8')).toBe(data)
    expect(await storage.invoke(scan)).toMatchObject({ ok: true, cleanableBytes: data.length })
  })
  it('never follows links or unlinks files shared by multiple names, including directory aliases', async () => {
    const storage = createAndroidStorage(profile, () => undefined)
    const item = await fixture()
    const shared = path.join(profile, 'user.txt')
    await link(item.media, shared)
    const alias = path.join(item.folder, 'index.m3u8')
    await symlink(shared, alias)
    const branch = path.join(item.session, 'commentary')
    await symlink(path.dirname(item.folder), branch)
    const session = path.join(cache, randomUUID())
    await symlink(item.session, session)
    await stale(cache)
    expect(await storage.invoke(clear)).toMatchObject({ ok: true, partial: true, clearedBytes: 0 })
    expect((await lstat(alias)).isSymbolicLink()).toBe(true)
    expect((await lstat(branch)).isSymbolicLink()).toBe(true)
    expect((await lstat(session)).isSymbolicLink()).toBe(true)
    expect((await lstat(shared)).nlink).toBe(2)
    expect(await readFile(item.media, 'utf8')).toBe(data)
  })
  it('fails closed if the buffer root itself is a symlink', async () => {
    const target = path.join(profile, 'private')
    const main = path.join(target, randomUUID(), 'official', randomUUID())
    await mkdir(main, { recursive: true })
    await writeFile(path.join(main, segment), data)
    await stale(target)
    await symlink(target, cache)
    const storage = createAndroidStorage(profile, () => ({ sessionId: randomUUID(), busy: false }))
    await expect(storage.markOwner()).rejects.toThrow()
    expect(await storage.invoke(clear)).toMatchObject({ ok: false, code: 'storage-unavailable' })
    expect(await readFile(path.join(main, segment), 'utf8')).toBe(data)
  })
  it('includes a real manager starting, switching, stopping and disposing in the activity guard', async () => {
    const manager = new BufferManager({ userDataDir: profile, ffmpegPath: '/unused' })
    const storage = createAndroidStorage(profile, () => manager.storageActivity())
    await storage.markOwner()
    expect(manager.storageActivity().busy).toBe(false)
    const waiting = () => new Promise<never>(() => {})
    await manager.start('official', waiting)
    expect(manager.storageActivity().busy).toBe(true)
    expect(await storage.invoke(clear)).toMatchObject({ ok: false, code: 'busy' })
    await manager.stop('official')
    await new Promise(resolve => setImmediate(resolve))
    expect(manager.storageActivity().busy).toBe(false)
    const prepared = await manager.stage('commentary', waiting)
    expect(manager.storageActivity().busy).toBe(true)
    await prepared.discard()
    await new Promise(resolve => setImmediate(resolve))
    expect(manager.storageActivity().busy).toBe(false)
    await manager.dispose()
    expect(manager.storageActivity().busy).toBe(true)
    expect(await readdir(cache)).toEqual([])
  })
})
