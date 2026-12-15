/**
 * Exercise the release UI, actual room resolver and HLS pipeline, with a local
 * anonymous response fixture only. No assertion about current public rooms.
 * FY1_TEST_RUNTIME=/path/to/unpacked/assets/runtime
 * FY1_TEST_NETWORK_FIXTURES=/path/prepared/by/make-playback-network-fixture.sh
 * FY1_DOUYIN_BASELINE=1 limits this to the unmodified Test32 path for comparison.
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : path.resolve('dist/android-host/host.js')
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
const preload = fileURLToPath(new URL('./douyin-release-fixture.mjs', import.meta.url))
assert.ok(path.isAbsolute(process.env.FY1_TEST_NETWORK_FIXTURES ?? ''), 'Generate network fixture files first')
const baseline = process.env.FY1_DOUYIN_BASELINE === '1'
const browser = await chromium.launch({ executablePath:process.env.FY1_CHROME ?? '/usr/bin/chromium',
  args:['--no-sandbox','--disable-gpu','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], headless:true })
async function run(retry) {
  const root = await mkdtemp(path.join(tmpdir(), 'fy1-douyin-release-'))
  await mkdir(path.join(root, 'android-settings'))
  await writeFile(path.join(root, 'android-settings/onboarding.v1.json'), '{"version":1,"status":"completed"}')
  const child = spawn(process.execPath, ['--import', preload, host], {
    env: { ...process.env, FY1_CHECK_STATS:'1', FY1_LOCAL_DATA:root, FY1_LOCAL_WEB:web,
      FY1_LOCAL_FFMPEG:process.env.FY1_TEST_FFMPEG ?? '/usr/bin/ffmpeg' }, stdio:['ignore','pipe','inherit'] })
  let page
  try {
    const [url] = await Promise.race([
      once(createInterface(child.stdout), 'line'),
      once(child, 'exit').then(() => { throw Error('Local host startup failed') }),
    ])
    page = await browser.newPage({ viewport:retry ? { width:390,height:844 } : { width:1280,height:800 },
      isMobile:true, hasTouch:true })
    const errors = []
    page.on('pageerror', err => errors.push(err.name))
    await page.addInitScript(() => {
      const timing = window.fixtureTiming = { start:0, loaded:0, stages:[] }
      document.addEventListener('click', e => {
        if (e.target.closest('.intake-go,.source-issue button')) {
          timing.start = performance.now()
          timing.stages = []
        }
      }, true)
      document.addEventListener('loadeddata', e => {
        if (e.target.matches('video[data-role=official]') && !timing.loaded) timing.loaded = performance.now()
      }, true)
      new MutationObserver(() => {
        const el = document.querySelector('.android-source-progress[data-role=official]')
        if (!el || timing.stages.at(-1)?.stage === el.dataset.stage) return
        timing.stages.push({ stage:el.dataset.stage, elapsed:Math.round(performance.now()-timing.start) })
      }).observe(document, { childList:true, subtree:true, attributes:true, attributeFilter:['data-stage'] })
    })
    await page.goto(url)
    const intake = page.getByRole('dialog', { name:'添加直播间' })
    const input = intake.getByRole('textbox', { name:'直播间链接' })
    const submit = intake.getByRole('button', { name:'添加', exact:true })
    const progress = intake.locator('.android-source-progress[data-role=official]').first()
    const video = page.locator('video.media-element[data-role=official]')
    const resolveReply = () => page.waitForResponse(r => r.url().endsWith('/mobile/invoke')
      && r.request().method() === 'POST' && r.request().postDataJSON().method === 'resolve', { timeout:25000 })
    if (!baseline) await expect(intake.getByRole('button', { name:'抖音直播', exact:true })).toHaveCount(0)
    if (retry) {
      await input.fill('102')
      const douyin = intake.getByRole('radio', { name:'抖音', exact:true })
      await expect(submit).toBeDisabled()
      await douyin.tap()
      await submit.tap()
      await expect(progress).toBeVisible()
      await expect(progress).toHaveAttribute('role','status')
      await expect(progress).toHaveAttribute('data-stage','resolve')
      await expect(progress).not.toHaveAttribute('data-slow','true')
      await expect(progress).toHaveAttribute('data-slow','true',{ timeout:10000 })
      const slowAt = await page.evaluate(() => performance.now()-window.fixtureTiming.start)
      assert.ok(slowAt >= 7900, 'Slow copy must not appear before the 8 s threshold')
      await expect(progress).toContainText('较慢')
      const cancel = intake.getByRole('button', { name:'取消载入', exact:true })
      await cancel.tap()
      await expect(progress).toBeHidden()
      await expect(submit).toBeVisible()
      await expect(input).toHaveValue('102')
      await expect(douyin).toHaveAttribute('aria-checked','true')
      await input.fill('101')
      const [failed] = await Promise.all([resolveReply(), submit.tap()])
      const response = await failed.json()
      assert.equal(response.value?.failure?.code, 'not-live')
      const alert = intake.locator('.source-issue[role=alert]').first()
      await expect(alert).toBeVisible()
      await expect(alert).toContainText(/未开播|未开始/)
      await expect(alert.getByRole('button',{ name:'重试' })).toHaveCount(0)
      await expect(progress).toBeHidden()
      await expect(input).toHaveValue('101')
      await expect(douyin).toHaveAttribute('aria-checked','true')
      await input.fill('103')
      const [serviceFailure] = await Promise.all([resolveReply(), submit.tap()])
      const unavailable = await serviceFailure.json()
      assert.equal(unavailable.value?.ok, false)
      await expect(alert).toBeVisible()
      await expect(input).toHaveValue('103')
      await expect(alert.getByRole('button',{ name:'重试', exact:true })).toBeVisible()
    } else await input.fill('来看看我的抖音直播 https://v.douyin.com/FyQATest/ 来看！')
    const action = retry ? intake.getByRole('button', { name:'重试', exact:true }).first() : submit
    const [pending] = await Promise.all([resolveReply(), action.tap()])
    const reply = await pending.json()
    assert.equal(reply.value?.ok, true, JSON.stringify(reply.value?.failure))
    const { stream } = reply.value
    assert.equal(stream.platform,'douyin')
    assert.equal(stream.channel, retry ? '103' : '100')
    assert.doesNotMatch(JSON.stringify(reply), /FIXTUREONLY|expired\.flv/)
    await expect.poll(() => video.evaluate(v => v.videoHeight), { timeout:25000 }).toBe(288)
    await expect(progress).toBeHidden()
    await expect(intake.locator('.source-issue[role=alert]')).toHaveCount(0)
    if (await intake.isVisible()) await intake.getByRole('button', { name:'开始观看', exact:true }).tap()
    const before = await video.evaluate(v => v.currentTime)
    await expect.poll(() => video.evaluate(v => v.currentTime), { timeout:12000 }).toBeGreaterThan(before+0.5)
    const timing = await page.evaluate(() => window.fixtureTiming)
    assert.ok(timing.start > 0 && timing.loaded > timing.start)
    if (!baseline) {
      const observed = timing.stages.map(s => s.stage)
      if (retry) assert.equal(observed[0], 'resolve')
      // Very short transitions can be batched; stages must follow real events.
      assert.ok(observed.some(stage => ['connect','buffer','frame'].includes(stage)))
      assert.ok(timing.stages.every(s => s.elapsed >= 0))
    }
    const events = await readFile(path.join(root,'fixture-events.txt'),'utf8')
    assert.match(events, retry ? /room 102\nroom 101 offline\nroom 103 failed\nroom 103\n/ : /share\nreflow\nroom 100\n/)
    assert.match(events,/cdn \/hi\/seg-\d+\.ts/)
    assert.doesNotMatch(events,/expired|cdn \/lo\//)
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({ scenario:retry ? 'phone: slow, cancel, offline, HTTP 503, retry' : 'tablet: share, reflow, room',
      decoded:288, clickToLoadedDataMs:Math.round(timing.loaded-timing.start), stages:timing.stages }))
  } catch (e) {
    console.error('Fixture events:', (await readFile(path.join(root,'fixture-events.txt'),'utf8').catch(()=>'-')).slice(0,256))
    console.error('Intake:', (await page?.locator('.intake').first().textContent({ timeout:800 }).catch(()=>'-'))?.slice(0,300))
    throw e
  } finally {
    await page?.close()
    if (child.exitCode === null && child.signalCode === null) {
      const ended = once(child,'exit')
      const timer = setTimeout(() => child.kill('SIGKILL'),2500)
      child.kill()
      try { await ended } finally { clearTimeout(timer) }
    }
    await rm(root,{ recursive:true, force:true })
  }
}
try {
  await run(false)
  if (!baseline) await run(true)
} finally { await browser.close() }
