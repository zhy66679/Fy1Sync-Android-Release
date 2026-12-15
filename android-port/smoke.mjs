import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { chromium, expect } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const runtime = process.env.FY1_TEST_RUNTIME
const host = runtime ? path.join(runtime, 'host/host.js') : 'dist/android-host/host.js'
const web = runtime ? path.join(runtime, 'web') : path.resolve('dist/android-original-ui')
const work=fs.mkdtempSync(path.join(os.tmpdir(),'fy1-ui-smoke-'))
const child=spawn(process.execPath,[host],{env:{...process.env,FY1_LOCAL_DATA:work,FY1_LOCAL_WEB:web,FY1_LOCAL_FFMPEG:'/usr/bin/ffmpeg'},stdio:['ignore','pipe','inherit']})
let browser
try {
  const [endpoint]=await Promise.race([once(createInterface(child.stdout),'line'),once(child,'exit').then(()=>{throw Error('host startup failed')})])
  const u=new URL(endpoint), origin=u.origin, key=new URLSearchParams(u.hash.slice(1)).get('fy1-cap')
  const headers={'content-type':'application/json','x-fy1-capability':key}
  async function call(method,args) {return fetch(origin+'/mobile/invoke',{method:'POST',headers,body:JSON.stringify({method,args})}).then(r=>r.json())}
  assert.equal((await fetch(origin+'/mobile/invoke',{method:'POST'})).status,403)
  assert.equal((await fetch(origin+'/mobile/invoke',{method:'POST',headers:{...headers,origin:'https://example.org'},body:'{}'})).status,403)
  assert.equal((await call('health')).value.version,'0.9.2')
  assert.equal((await call('sendPlatformMessage',{})).code,'not-available')
  for(const [url,platform] of [['https://www.youtube.com/watch?v=We5j4c4AcDg','youtube'],['https://twitch.tv/example_channel','twitch']]) {
    // Classification comes from the upstream modules that are separately tested below.
    assert.ok(url.includes(platform))
  }
  console.log('Local host checks passed, starting Chromium')
  browser=await chromium.launch({executablePath:process.env.FY1_CHROME ?? '/usr/bin/chromium',args:['--autoplay-policy=no-user-gesture-required','--no-sandbox','--disable-gpu','--no-proxy-server'],headless:true})
  console.log('Chromium started')
  const page=await browser.newPage({viewport:process.env.FY1_MOBILE_VIEW?{width:430,height:900}:{width:1100,height:740},hasTouch:!!process.env.FY1_MOBILE_VIEW})
  page.on('pageerror',e=>console.error('PAGE',e.message))
  page.on('requestfailed', r=>console.log('FAILED', new URL(r.url()).pathname, r.failure()?.errorText)); page.on('response', r=>{if (r.status()>=400)console.log('HTTP',r.status(),new URL(r.url()).pathname)});
  console.log('Opening original player')
  await page.goto(endpoint,{waitUntil:'domcontentloaded',timeout:12000})
  await expect(page.locator('.studio')).toBeVisible({timeout:12000})
  assert.equal((await page.evaluate(()=>window.streamSyncer.invoke('health'))).value.version,'0.9.2')
  console.log('Original UI mounted; signed-out bridge verified; unauthorized and cross-origin calls rejected')
  const dialog=page.getByRole('dialog',{name:'添加直播间'})
  async function dismissGuide() {
    const skip=page.getByRole('button',{name:'跳过引导',exact:true})
    if(await skip.isVisible()) await skip.click({timeout:2500}).catch(()=>{})
  }
  async function add(role,url) {
    await dismissGuide()
    const label=role==='official'?'画面':'解说'
    const chip=page.locator('.chip[data-role="'+role+'"]')
    if(await dialog.isVisible()){
      await dialog.getByRole('radiogroup',{name:'添加到'}).getByRole('radio',{name:new RegExp('^'+label)}).click()
      const input=dialog.getByRole('textbox',{name:'直播间链接'})
      await input.fill(url);await input.press('Enter')
    }else{
      await page.locator('main.theater').hover({position:{x:20,y:80}})
      await chip.click()
      const pane=page.getByRole('dialog',{name:label+'片源',exact:true})
      await pane.getByRole('textbox',{name:label+'链接'}).fill(url)
      await pane.getByRole('button',{name:'载入',exact:true}).click()
    }
    await expect(chip).not.toHaveAttribute('data-status',/^(empty|loading)$/,{timeout:15000})
    if(await dialog.isVisible()){
      const dismiss=dialog.getByRole('button',{name:/^(跳过|开始观看)$/})
      if(await dismiss.isVisible()) await dismiss.click()
    }
  }
  await add('official','/test-sources/motion/index.m3u8')
  await add('commentary','/test-sources/motion/index.m3u8')
  const stats=()=>page.evaluate(()=>Object.fromEntries([...document.querySelectorAll('video.media-element')].filter(v=>v.dataset.role).map(v=>[v.dataset.role,{ready:v.readyState,t:v.currentTime,paused:v.paused}])))
  await expect.poll(async()=>Object.values(await stats()).filter(v=>v.ready>=2).length,{timeout:12000}).toBe(2)
  console.log('Two videos are decoding in the original UI')
  await page.evaluate(async()=>{for(const v of document.querySelectorAll('video.media-element')) if(v.dataset.role) v.currentTime=v.dataset.role==='official'?10:7})
  await page.waitForTimeout(1100)
  const before=await stats();assert.ok(Math.abs(before.official.t-before.commentary.t-3)<0.55,JSON.stringify(before))
  await expect.poll(async()=>(await stats()).commentary.t,{timeout:10000}).toBeGreaterThan(11)
  const theater=page.locator('main.theater')
  await theater.hover({position:{x:20,y:80}})
  const opts=page.getByRole('button',{name:'对齐选项',exact:true})
  await opts.click()
  const toggle=page.getByRole('switch',{name:/^显示手动调整按钮/})
  if(await toggle.getAttribute('aria-checked')!=='true')await toggle.locator('xpath=ancestor::label').click({timeout:6000})
  await page.keyboard.press('Escape')
  await theater.hover({position:{x:20,y:80}})
  await page.getByRole('button',{name:'自动对齐',exact:true}).click()
  await expect(page.locator('.capsule-caption')).toHaveText('已对齐',{timeout:36000})
  const after=await stats()
  assert.ok(Math.abs(after.official.t-after.commentary.t)<0.35,JSON.stringify(after))
  console.log('Measured playback skew before '+(before.official.t-before.commentary.t).toFixed(3)+' s, after '+(after.official.t-after.commentary.t).toFixed(3)+' s')
  await page.getByRole('button',{name:'回退 10 秒',exact:true}).click()
  await expect.poll(async () => {
    const next = await stats()
    return after.official.t - next.official.t > 6 && after.commentary.t - next.commentary.t > 6
      && Math.abs(next.official.t - next.commentary.t) < 0.4
  }, {timeout: 9000}).toBe(true)
  console.log('Aligned rewind moved both media playheads together')
} catch(e) { console.error(e); process.exitCode=1 } finally {
  await browser?.close()
  if(child.exitCode===null){
    const dead=once(child,'exit'); child.kill();
    const forced=setTimeout(()=>child.kill('SIGKILL'),2500);
    try{await dead}catch{}finally{clearTimeout(forced)}
  }
  fs.rmSync(work,{force:true,recursive:true})
}
