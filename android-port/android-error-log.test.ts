import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAndroidErrorLog, ERROR_LOG_FILE } from './android-error-log'

describe('private Android diagnostic journal', () => {
  let dir: string
  let file: string
  let journal: ReturnType<typeof createAndroidErrorLog>
  const example = { category: 'network', role: 'official', platform: 'huya' }
  const enable = () => journal.invoke('setAndroidErrorLogEnabled', { enabled: true })
  const record = () => journal.invoke('recordAndroidError', example)
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'fy1-log-test-'))
    file = path.join(dir, ERROR_LOG_FILE)
    journal = createAndroidErrorLog(dir)
  })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('does not write without consent and restores consent independently of preferences', async () => {
    expect(journal.enabled()).toBe(false)
    expect(await record()).toEqual({ ok: true, value: { recorded: false } })
    expect(existsSync(file)).toBe(false)
    await enable()
    expect(await record()).toEqual({ ok: true, value: { recorded: true } })
    journal = createAndroidErrorLog(dir)
    expect(journal.enabled()).toBe(true)
    expect(await journal.invoke('getAndroidErrorLog')).toEqual({
      ok: true, value: { enabled: true, entries: [{ at: expect.any(Number), ...example }] },
    })
    await journal.invoke('setAndroidErrorLogEnabled', { enabled: false })
    expect(await record()).toEqual({ ok: true, value: { recorded: false } })
    expect(createAndroidErrorLog(dir).enabled()).toBe(false)
  })

  it('never accepts caller text, tokens, account data or timestamps, even with a valid category', async () => {
    await enable()
    const before = readFileSync(file, 'utf8')
    for (const args of [null, [], {}, { category: '__proto__' }, { category: 'unrecognized' },
      { ...example, role: 'extra' }, { ...example, platform: 'https://example.invalid' },
      { ...example, at: 123 }, { ...example, stack: 'SECRET' }, { ...example, cookie: 'SECRET' },
      { ...example, message: 'SECRET' }, { ...example, password: 'SECRET' }]) {
      const reply = await journal.invoke('recordAndroidError', args)
      expect(reply).toMatchObject({ ok: false, code: 'invalid-arguments' })
      expect(JSON.stringify(reply)).not.toContain('SECRET')
    }
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('serializes switching and erasure; no stale write can resurrect an entry', async () => {
    await Promise.all([enable(), record(), journal.invoke('clearAndroidErrorLog')])
    expect(await journal.invoke('getAndroidErrorLog')).toEqual({ ok: true, value: { enabled: true, entries: [] } })
    await Promise.all([journal.invoke('setAndroidErrorLogEnabled', { enabled: false }), record()])
    expect(await createAndroidErrorLog(dir).invoke('getAndroidErrorLog')).toEqual({
      ok: true, value: { enabled: false, entries: [] },
    })
  })

  it('fails closed and allows erasure without retaining a corrupt file', async () => {
    await enable()
    writeFileSync(file, JSON.stringify({ version: 1, enabled: true, entries: [{ ...example, at: 2, cookie: 'SECRET' }] }))
    journal = createAndroidErrorLog(dir)
    expect(journal.enabled()).toBe(false)
    expect(await journal.invoke('getAndroidErrorLog')).toMatchObject({ ok: false, code: 'error-log-storage' })
    expect(await journal.invoke('clearAndroidErrorLog')).toEqual({ ok: true, value: { enabled: false, entries: [] } })
    expect(readFileSync(file, 'utf8')).not.toContain('SECRET')
  })
})
