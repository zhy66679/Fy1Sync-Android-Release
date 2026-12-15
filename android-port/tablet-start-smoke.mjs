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
  await expect(intake.getByRole('button',{name:'跳过',exact:true})).toBeVisible()
  await expect(intake.locator('.intake-play-circle')).toHaveCount(0)
  await intake.getByRole('radio',{name:/画面/}).tap()
  await intake.getByRole('textbox',{name:'直播间链接'}).fill('/test-sources/motion/index.m3u8')
  await intake.getByRole('button',{name:'添加',exact:true}).tap()
  const play = intake.getByRole('button',{name:'开始观看',exact:true})
  await expect(play).toHaveClass(/intake-play-circle/)
  for (const [width,height,expected] of [[400,806,92],[844,390,64],[1422,902,96],[902,1422,96],[640,854,92],[426,854,92],[839,520,92],[840,520,92],[320,680,74]]) {
    await page.setViewportSize({width,height})
    await play.scrollIntoViewIfNeeded()
    const state = await play.evaluate(el => {
      const r=el.getBoundingClientRect(), body=el.closest('.intake-body'), dock=el.closest('.intake').querySelector('.android-config-dock'), b=body.getBoundingClientRect()
      return {size:r.width, square:r.width===r.height, columns:getComputedStyle(body).gridTemplateColumns.split(' ').length,
        body:b.width,dock:dock.getBoundingClientRect().width, hit:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),
        circular:getComputedStyle(el).borderRadius==='50%', within:r.left>=0&&r.right<=innerWidth&&r.bottom<=dock.getBoundingClientRect().top}
    })
    assert.ok(Math.abs(state.size-expected)<=1&&state.square&&state.hit&&state.circular&&state.within,JSON.stringify({width,height,state}))
    assert.equal(state.columns,width>=840&&height>=520?2:1)
    if(width===1422){
      assert.ok(state.body>1180&&state.dock===680,JSON.stringify(state))
      if(process.env.FY1_TABLET_PREVIEW) await page.screenshot({path:process.env.FY1_TABLET_PREVIEW})
    }
    console.log(width,height,state.size,state.body,state.dock)
  }
  await play.tap()
  await expect(intake).not.toBeVisible()
  await expect.poll(() => page.locator('video').evaluateAll(v => v.some(x=>x.currentTime>0.1&&x.videoWidth>0)),{timeout:20000}).toBe(true)
} finally {
  await browser?.close()
  child.kill()
  await rm(profile,{recursive:true,force:true})
}
