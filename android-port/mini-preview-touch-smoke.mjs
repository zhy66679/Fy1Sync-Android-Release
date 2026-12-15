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

  for (const [width,height] of (process.env.FY1_REPRO_OLD ? [[860,396]] : [[400,806],[860,396],[1422,902],[902,1422],[640,854]])) {
    const page=await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
    await page.goto(url)
    const intake=page.getByRole('dialog',{name:'添加直播间',exact:true})
    const pane=role=>page.locator('.chip[data-role="'+role+'"]')
    const dialogs=role=>page.getByRole('dialog',{name:(role==='official'?'画面':'解说')+'片源',exact:true})
    const pip=page.locator('.pip[data-tour="preview-pip"]')
    const grip=pip.locator('.pip-swap')
    const cdp=await page.context().newCDPSession(page)
    await page.evaluate(()=>document.addEventListener('pointerdown',e=>{if(e.target.closest('.pip')) window.__pipEvents=[e.type+':'+e.target.className]} ,true))
    await page.evaluate(()=>document.addEventListener('lostpointercapture',e=>{if(e.target.closest('.pip')) window.__pipEvents?.push(e.type+':'+e.target.className)},true))
    for(const role of ['official','commentary']){
      await intake.locator('.slot[data-role="'+role+'"]').getByRole('radio').tap()
      await intake.getByRole('textbox',{name:'直播间链接'}).fill('/test-sources/motion/index.m3u8?role='+role)
      await intake.getByRole('button',{name:'添加',exact:true}).tap()
      await expect.poll(()=>page.locator('video[data-role="'+role+'"]').evaluate(v=>v.videoWidth>0),{timeout:15000}).toBe(true)
    }
    await expect(intake).toBeHidden()
    const drag=async()=>{
      await expect(grip).toBeVisible()
      const old=await grip.boundingBox()
      const role=await pip.getAttribute('data-role')
      const x=Math.round(old.x+old.width*.52), y=Math.round(old.y+old.height*.55)
      const dy=y>height*.55?-55:50
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]})
      for(const f of [.08,.2,.4,.65,1]){
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:Math.round(x-105*f),y:Math.round(y+dy*f),id:1}]})
      }
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
      const moved=await grip.boundingBox()
      console.log(JSON.stringify({width,height,x:old.x,y:old.y,afterX:moved.x,afterY:moved.y,events:await page.evaluate(()=>window.__pipEvents)}))
      assert.ok(Math.hypot(moved.x-old.x,moved.y-old.y)>20,'touch drag did not move mini window')
      await expect(pip).toHaveAttribute('data-role',role)
    }
    if(process.env.FY1_REPRO_OLD){
      await drag()
    } else {
      for(const role of ['official','commentary']){
        await pane(role).tap()
        const panel=dialogs(role)
        const toggle=panel.getByRole('switch',{name:'显示小画面',exact:true})
        await expect(toggle).toBeChecked()
        await panel.locator('.preview-toggle-row .switch-track').tap()
        await expect(pip).toHaveCount(0)
        if(!await panel.isVisible()) await pane(role).tap()
        await panel.locator('.preview-toggle-row .switch-track').tap()
        await expect(panel).not.toBeVisible()
        await expect(pip).toHaveAttribute('data-role','commentary')
      }
      await drag()
      const box=await grip.boundingBox()
      const x=Math.round(box.x+box.width*.45), y=Math.round(box.y+box.height*.60)
      await page.evaluate(()=>{window.__tapEvents=[];for(const type of ['pointerdown','pointerup','click','pointercancel'])document.addEventListener(type,e=>window.__tapEvents.push(type+':'+e.target.className),true)})
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:2}]})
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
      try { await expect(pip).toHaveAttribute('data-role','official') }
      catch(e){ console.error(await page.evaluate(()=>window.__tapEvents)); throw e }
      await expect(pane('commentary')).toHaveAttribute('data-main','true')
      await page.close()
    }
  }
} finally {
  await browser?.close()
  child.kill()
  await rm(profile,{recursive:true,force:true})
}
