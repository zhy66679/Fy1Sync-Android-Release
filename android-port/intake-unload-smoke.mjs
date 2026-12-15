/**
 * Android intake: test two local HLS decoders, both exit orders, and a late
 * resolver. Run against a staging runtime with make-smoke-fixture.sh media.
 * Browser coverage only: no credentials, live services or physical devices.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, expect } from '@playwright/test'

const data = await mkdtemp(path.join(tmpdir(), 'fy1-intake-unload-'))
const runtime = process.env.FY1_TEST_RUNTIME
const host = path.resolve(runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js')
const web = path.resolve(runtime ? path.join(runtime, 'web') : 'dist/android-original-ui')
const child = spawn(process.execPath, [host], {
  env: { ...process.env, FY1_LOCAL_DATA: data, FY1_LOCAL_WEB: web },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const windows = [[320, 680], [390, 844], [680, 320], [844, 390], [960, 1280], [1280, 800]]
const labels = { official: '画面', commentary: '解说' }
const media = '/test-sources/motion/index.m3u8'
let browser
try {
  const [entry] = await Promise.race([once(createInterface(child.stdout), 'line'),
    once(child, 'exit').then(() => { throw Error('Android host failed to start') })])
  browser = await chromium.launch({
    executablePath: process.env.FY1_CHROME ?? '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'],
  })
  for (const [index, [width, height]] of windows.entries()) {
    const page = await browser.newPage({ viewport: { width, height }, screen: { width, height },
      isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
    page.setDefaultTimeout(8000)
    const errors = []
    page.on('pageerror', error => errors.push(error.name))
    const stops = []
    page.on('request', req => {
      if (!req.url().endsWith('/mobile/invoke') || req.method() !== 'POST') return
      const { method, args } = req.postDataJSON()
      if (method === 'stopBuffer') stops.push(args.role)
    })
    const intake = page.getByRole('dialog', { name: '添加直播间', exact: true })
    const input = intake.getByRole('textbox', { name: '直播间链接' })
    const slot = side => intake.locator('.slot[data-role="' + side + '"]')
    const radio = side => slot(side).getByRole('radio')
    const exit = side => slot(side).getByRole('button', { name: '退出' + labels[side] + '片源', exact: true })
    const video = side => page.locator('video.media-element[data-role="' + side + '"]')
    const load = async (side, source = media) => {
      await radio(side).tap()
      await input.fill(source)
      await intake.getByRole('button', { name: '添加', exact: true }).tap()
      if (source === media) {
        await expect.poll(() => video(side).evaluate(v => !v.paused && v.videoHeight > 0 && v.readyState >= 2),
          { timeout: 15000 }).toBe(true)
      }
    }
    const release = async side => {
      const prior = stops.length
      await exit(side).tap()
      await expect(slot(side)).toHaveAttribute('data-status', 'empty')
      await expect(exit(side)).toHaveCount(0)
      await expect.poll(() => video(side).evaluate(v => ({
        src: v.hasAttribute('src') || !!v.srcObject, network: v.networkState, ready: v.readyState, paused: v.paused,
      }))).toMatchObject({ src: false, network: 0, ready: 0, paused: true })
      await expect.poll(() => stops.slice(prior)).toEqual([side])
    }
    const guide = page.getByRole('button', { name: '跳过引导', exact: true })
    await page.goto(entry)
    await expect(guide.or(radio('official')).first()).toBeVisible()
    if (await guide.isVisible()) await guide.tap()
    await expect(intake.locator('.slot-unload')).toHaveCount(0)
    await load('official')
    await expect(exit('official')).toBeVisible()
    await expect(exit('commentary')).toHaveCount(0)
    await load('commentary')
    await expect(intake).toBeHidden()
    assert.equal(await page.evaluate(() => window.fy1ClosePlayerLayer(false)), true)
    await expect(intake).toBeVisible()
    await intake.locator('.intake-slots').scrollIntoViewIfNeeded()
    for (const side of Object.keys(labels)) {
      await expect(slot(side)).toHaveAttribute('data-status', 'ready')
      await expect(exit(side)).toBeVisible()
      const fit = await slot(side).evaluate(el => {
        const btn = el.querySelector('.slot-unload')
        const pick = el.querySelector('.slot-pick')
        const r = btn.getBoundingClientRect(), p = pick.getBoundingClientRect()
        const hit = (b, rect) => b.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        return r.width >= 47.9 && r.height >= 47.9 && p.width >= 44 && p.height >= 44 &&
          p.right <= r.left + 0.5 && el.scrollWidth <= el.clientWidth + 1 && hit(btn, r) && hit(pick, p)
      })
      assert.ok(fit, side + ' tap targets at ' + width + '×' + height)
    }
    const [drop, keep] = index % 2 ? ['commentary', 'official'] : ['official', 'commentary']
    const peer = await video(keep).elementHandle()
    const before = await peer.evaluate(v => v.currentTime)
    const draft = 'https://example.test/next.m3u8'
    await radio(keep).tap()
    await input.fill(draft)
    await release(drop)
    await expect(radio(keep)).toHaveAttribute('aria-checked', 'true')
    await expect(input).toHaveValue(draft)
    await expect(slot(keep)).toHaveAttribute('data-status', 'ready')
    await expect.poll(() => peer.evaluate(v => v.isConnected && !v.paused ? v.currentTime : -1)).toBeGreaterThan(before + .15)
    await release(keep)
    await expect(input).toHaveValue(draft)
    await expect(intake.locator('.slot-unload')).toHaveCount(0)

    if (index < 2) {
      // Hold a synthetic response until the replacement is already playing.
      // No network platform requests are sent to the host or to a provider.
      let pending
      await page.route('**/mobile/invoke', route => {
        if (route.request().postDataJSON()?.method !== 'resolve') return route.continue()
        pending = route
      })
      await load(drop, 'https://www.huya.com/10188')
      await expect.poll(() => !!pending).toBe(true)
      await expect(slot(drop)).toHaveAttribute('data-status', 'loading')
      await release(drop)
      await load(drop)
      await expect(slot(drop)).toHaveAttribute('data-status', 'ready')
      const replacement = await video(drop).elementHandle()
      const t = await replacement.evaluate(v => v.currentTime)
      await pending.fulfill({ json: { ok: false, code: 'fixture', message: '迟到的旧请求' } })
      await expect.poll(() => replacement.evaluate(v => v.isConnected && !v.paused ? v.currentTime : -1)).toBeGreaterThan(t + .3)
      await expect(input).toHaveValue('')
      await expect(slot(drop)).toHaveAttribute('data-status', 'ready')
      await expect(intake.getByText('迟到的旧请求')).toHaveCount(0)
      await release(drop)
    }
    assert.deepEqual(errors, [])
    console.log(width + '×' + height, drop + ' → ' + keep, 'OK', index < 2 ? 'including late response' : '')
    await page.close()
  }
} finally {
  await browser?.close()
  if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit')
    child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 2500)
    try { await ended } finally { clearTimeout(timer) }
  }
  await rm(data, { recursive: true, force: true })
}
