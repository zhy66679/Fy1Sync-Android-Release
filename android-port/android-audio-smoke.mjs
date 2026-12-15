import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
const runtime = path.resolve(process.env.FY1_TEST_RUNTIME)
const profile = await mkdtemp(path.join(tmpdir(), 'fy1-tablet-start-'))
await mkdir(path.join(profile,'android-settings'))
await writeFile(path.join(profile,'android-settings/onboarding.v1.json'),'{"version":1,"status":"completed"}')
const child = spawn(process.execPath,[path.join(runtime,'host/host.js')],{env:{...process.env,FY1_LOCAL_DATA:profile,FY1_LOCAL_WEB:path.join(runtime,'web')},stdio:['ignore','pipe','inherit']})
let browser
try {
  const [url] = await once(createInterface(child.stdout),'line',{signal:AbortSignal.timeout(12000)})
  browser = await chromium.launch({executablePath:process.env.FY1_CHROME,args:['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required']})
  const page = await browser.newPage({viewport:{width:400,height:806},deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  await page.goto(url)
  const intake = page.getByRole('dialog',{name:'添加直播间',exact:true})
  const sound = page.getByRole('button',{name:'声音',exact:true})
  const soundPanel = page.getByRole('dialog',{name:'声音',exact:true})
  const align = page.locator('.android-adjust .align')
  const video = role => page.locator('video.media-element[data-role="'+role+'"]')
  const load = async (role) => {
    await intake.locator('.slot[data-role="'+role+'"]').getByRole('radio').tap()
    await intake.getByRole('textbox',{name:'直播间链接'}).fill('/test-sources/audio-'+role+'/index.m3u8')
    await intake.getByRole('button',{name:'添加',exact:true}).tap()
    await expect.poll(() => video(role).evaluate(v=>v.videoWidth>0&&v.readyState>=2), {timeout:15000}).toBe(true)
  }
  const isAudible = role => video(role).evaluate(v => !v.muted&&v.volume>0)
  await load('official')
  await expect.poll(() => isAudible('official')).toBe(true)
  await intake.getByRole('button',{name:'开始观看',exact:true}).tap()
  await expect(sound).toBeVisible()
  await expect(align).toHaveCount(0)
  await sound.tap()
  await expect(soundPanel.getByRole('slider')).toHaveCount(1)
  await expect(soundPanel.getByRole('slider',{name:'画面音量'})).toHaveValue('60')
  await expect(soundPanel.locator('.volume-level')).toHaveText('60%')
  await soundPanel.getByRole('button',{name:'画面静音'}).tap()
  await expect.poll(() => isAudible('official')).toBe(false)
  await expect(soundPanel.locator('.volume-level')).toHaveText('0%')
  await soundPanel.getByRole('button',{name:'取消画面静音'}).tap()
  await expect.poll(() => isAudible('official')).toBe(true)
  await soundPanel.getByRole('button',{name:'关闭声音'}).tap()
  const more = page.getByRole('button',{name:'更多',exact:true})
  await more.tap()
  const tools = page.getByRole('dialog',{name:'播放工具',exact:true})
  await expect(tools).toBeVisible()
  await expect(tools.getByRole('slider',{name:/音量/})).toHaveCount(0)
  await tools.getByRole('button',{name:'关闭播放工具'}).tap()
  assert.equal(await page.evaluate(()=>window.fy1ClosePlayerLayer(false)),true)
  await load('commentary')
  await expect(intake).not.toBeVisible()
  await expect.poll(() => isAudible('official')).toBe(false)
  await expect.poll(() => isAudible('commentary')).toBe(true)
  await expect(align).toBeVisible()
  for (const [width,height] of [[320,680],[400,806],[844,390],[1422,902],[902,1422]]) {
    await page.setViewportSize({width,height})
    await expect(sound).toBeVisible()
    const [a,b] = await Promise.all([sound.boundingBox(),align.boundingBox()])
    assert.ok(a.width>=44&&a.x>=0&&a.x+a.width<=b.x+1&&b.x+b.width<=width, JSON.stringify({width,height,a,b}))
    await sound.tap()
    await expect(soundPanel.getByRole('slider',{name:'画面音量'})).toHaveValue('0')
    await expect(soundPanel.getByRole('slider',{name:'解说音量'})).toHaveValue('100')
    await soundPanel.getByRole('button',{name:'关闭声音'}).tap()
  }
  await sound.tap()
  await soundPanel.getByRole('button',{name:'取消画面静音'}).tap()
  await expect.poll(() => isAudible('official')).toBe(true)
  await soundPanel.getByRole('button',{name:'画面静音'}).tap()
  await expect.poll(() => isAudible('official')).toBe(false)
  await soundPanel.getByRole('button',{name:'关闭声音'}).tap()
  assert.equal(await page.evaluate(()=>window.fy1ClosePlayerLayer(false)),true)
  await intake.getByRole('button',{name:'退出解说片源',exact:true}).tap()
  await expect.poll(()=>isAudible('official')).toBe(true)
  await expect.poll(()=>video('official').evaluate(v=>v.currentTime>0.2),{timeout:12000}).toBe(true)
  console.log('Android audio: 1→2→1, manual mute and restore, volume panel and no duplicate; 5 viewports.')
} finally {
  await browser?.close()
  child.kill()
  await rm(profile,{recursive:true,force:true})
}
