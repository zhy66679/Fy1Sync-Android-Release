import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, opendir, rmdir, unlink, type FileHandle } from 'node:fs/promises'
import { isStreamId } from '../electron/streamIdentity'

// This is intentionally NOT a file manager. No paths from the renderer and no
// walking the rest of profile, WebView, user settings, downloads or code_cache.
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const media = /^(?:segment_\d+_\d{9,}\.(?:ts|m4s)|init_\d+\.mp4|raw_\d+\.m3u8|index\.m3u8)(?:\.tmp)?$|^index\.[0-9a-f]{8}\.m3u8\.tmp$/
const owner = /^\.fy1-owner-([1-9]\d{0,8})$/
const minute = 60_000
const unavailable = { ok: false as const, code: 'storage-unavailable', message: '暂时无法检查播放暂存，请稍后重试。' }
const busy = { ok: false as const, code: 'busy', message: '请先关闭画面和解说，再清理播放暂存。' }
type Activity = { sessionId: string, busy: boolean }
type Mode = 'scan' | 'clear' | 'maintenance'
interface Entry {
  name: string
  info: Stats
  children?: Entry[]
}
function missing(e: unknown) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' }
function matches(a: Stats, b: Stats) {
  return a.ino === b.ino && a.dev === b.dev && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}
function liveProcess(pid: number) {
  try { process.kill(pid, 0); return true } catch (e) {
    // ESRCH alone proves the owning process no longer exists. In particular
    // an Android permission denial or a reused PID must keep its directory.
    return (e as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

// Android/Linux lack openat in JS. Pin EVERY parent with an open descriptor;
// only follow the kernel's /proc/self/fd handle, never a user-space symlink.
// If a device forbids this, fail closed rather than switching to recursive rm.
async function directory<T>(path: string, visit: (base: string, handle: FileHandle) => Promise<T>): Promise<T> {
  if (!constants.O_DIRECTORY || !constants.O_NOFOLLOW) throw new Error('directory checks unavailable')
  const h = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { return await visit('/proc/self/fd/' + h.fd, h) } finally { await h.close() }
}
async function ensureDir(path: string) {
  try { await mkdir(path, { mode: 0o700 }) } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
}

export function createAndroidStorage(profile: string, activity: () => Activity | undefined) {
  // Each host creates a random, non-reused session. Android briefly overlaps
  // activities on relaunch. A marker protects even a paused second host; the
  // manager removes it with its own directory on a normal shutdown.
  async function markOwner() {
    const id = activity()?.sessionId
    if (!id || !uuid.test(id)) return
    await directory(profile, async root => {
      await ensureDir(root + '/buffer')
      await directory(root + '/buffer', async buffer => {
        await mkdir(buffer + '/' + id, { mode: 0o700 })
        await directory(buffer + '/' + id, async session => {
          const mark = await open(session + '/.fy1-owner-' + process.pid, 'wx', 0o600)
          await mark.close()
        })
      })
    })
  }

  let inFlight = false
  async function run(mode: Mode) {
    if (inFlight) return { ok: false as const, code: 'storage-in-progress', message: '正在检查播放暂存，请稍后重试。' }
    if (mode !== 'scan' && activity()?.busy) return busy
    inFlight = true
    const automatic = mode === 'maintenance'
    const deadline = performance.now() + (automatic ? 1_500 : 12_000)
    const cutoff = Date.now() - (automatic ? 24 * 60 : 5) * minute
    let budget = automatic ? 2048 : 12_000
    const result = { ok: true as const, cleanableBytes: 0, protectedBytes: 0, clearedBytes: 0,
      skippedCount: 0, partial: false, busy: false }
    const skip = () => { result.skippedCount++; result.partial = true }
    const halt = () => performance.now() > deadline || (mode !== 'scan' && activity()?.busy === true)

    async function visitSession(root: string, id: string) {
      let size = 0
      let protectedSession = id === activity()?.sessionId
      let incomplete = false
      async function inspect(base: string, level: number): Promise<Entry[]> {
        const found: Entry[] = []
        for await (const { name } of await opendir(base)) {
          if (--budget < 0 || halt()) { incomplete = true; break }
          const path = base + '/' + name
          const marker = level === 0 && owner.exec(name)
          if (!marker && !(level === 0 ? isStreamId(name) : level === 1 ? uuid.test(name) : media.test(name))) {
            if (level === 0 && name.startsWith('.fy1-owner-')) protectedSession = true
            skip()
            continue
          }
          try {
            const info = await lstat(path)
            if (info.mtimeMs > cutoff) protectedSession = true
            if (marker || level === 2) {
              if (!info.isFile() || info.nlink !== 1 || !Number.isSafeInteger(info.size)) {
                if (marker) protectedSession = true
                skip()
                continue
              }
              if (marker) {
                if (info.size !== 0 || liveProcess(Number(marker[1]))) protectedSession = true
              } else size += info.size
              found.push({ name, info })
            } else if (info.isDirectory()) {
              const children = await directory(path, async (dir, handle) => {
                if (!matches(info, await handle.stat())) throw new Error('directory changed')
                return inspect(dir, level + 1)
              })
              found.push({ name, info, children })
            } else skip()
          } catch (e) {
            if (!missing(e)) skip()
            // A changing or unreadable session must never be partially assumed stale.
            incomplete = true
          }
        }
        return found
      }

      // Only delete inspected leaf files with exactly the same identity, and
      // use rmdir (not recursive removal) so unknown or newly added files stay.
      async function remove(base: string, entries: Entry[]) {
        for (const { name, info, children } of entries) {
          if (halt()) { skip(); return }
          const path = base + '/' + name
          try {
            if (children) {
              await directory(path, async (dir, handle) => {
                if (!matches(info, await handle.stat())) throw new Error('directory changed')
                await remove(dir, children)
              })
              if (!halt()) await rmdir(path)
            } else {
              const fresh = await lstat(path)
              if (!fresh.isFile() || fresh.nlink !== 1 || !matches(info, fresh) || fresh.size !== info.size) { skip(); continue }
              if (halt()) { skip(); return }
              await unlink(path)
              result.clearedBytes += info.size
              result.cleanableBytes -= info.size
            }
          } catch { skip() }
        }
      }

      const sessionPath = root + '/' + id
      const retire = await directory(sessionPath, async (session, handle) => {
        const info = await handle.stat()
        if (info.mtimeMs > cutoff) protectedSession = true
        if (automatic && protectedSession) return false
        const entries = await inspect(session, 0)
        if (incomplete || !matches(info, await handle.stat())) { skip(); protectedSession = true }
        if (protectedSession) { result.protectedBytes += size; return false }
        result.cleanableBytes += size
        if (mode === 'scan' || halt()) return false
        await remove(session, entries)
        return true
      })
      if (retire && !halt()) await rmdir(sessionPath)
    }

    try {
      await directory(profile, async root => {
        try {
          await directory(root + '/buffer', async cache => {
            for await (const entry of await opendir(cache)) {
              if (--budget < 0 || halt()) { skip(); break }
              if (!entry.isDirectory() || !uuid.test(entry.name)) { skip(); continue }
              try { await visitSession(cache, entry.name) } catch { skip() }
            }
          })
        } catch (e) { if (!missing(e)) throw e }
      })
      result.busy = activity()?.busy === true
      if (mode !== 'scan' && result.busy && !result.clearedBytes) return busy
      return result
    } catch { return unavailable }
    finally { inFlight = false }
  }

  return {
    markOwner,
    maintenance: () => run('maintenance'),
    invoke: (method: string) => run(method === 'clearAndroidStorage' ? 'clear' : 'scan'),
  }
}
