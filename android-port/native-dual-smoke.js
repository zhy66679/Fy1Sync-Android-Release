// Evaluate only in the fixture-enabled test APK's WebView. The production build
// never enables the debug endpoint. Measures actual decoded frames and UI state.

(async () => {
 const delay = ms => new Promise(r => setTimeout(r,ms))
 const deadline = async (f,ms,why) => {const end=Date.now()+ms;do{const v=f();if(v)return v;await delay(160)}while(Date.now()<end);throw Error(why)}
 const button=(txt,scope=document)=>[...scope.querySelectorAll('button')].find(b=>b.textContent.trim()===txt&&!b.disabled&&b.getClientRects().length)
 const body=()=>document.querySelector('.intake-body')
 const fixture='/test-sources/motion/index.m3u8'
 const stats=()=>Object.fromEntries([...document.querySelectorAll('video.media-element[data-role]')].map(v=>[v.dataset.role,{t:v.currentTime,paused:v.paused,ready:v.readyState,frames:v.getVideoPlaybackQuality().totalVideoFrames}]))
 const dual=()=>{const s=stats();return s.official?.ready>=2&&s.commentary?.ready>=2&&s}
 for (const role of ['画面','解说']) {
   button('跳过引导')?.click()
   if(!body())button('添加直播间')?.click()
   const intake=await deadline(body,4500,'intake not open')
   await deadline(()=>[...intake.querySelectorAll('[role="radio"]')].find(e=>e.textContent.trim().startsWith(role)),4500,'role not shown')
     .then(e=>e.click())
   const field=await deadline(()=>{const f=intake.querySelector('input[aria-label="直播间链接"], form.intake-field input');return f&&!f.disabled&&!f.readOnly&&f},4500,'input not ready')
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,fixture)
   field.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:fixture}))
   await delay(180)
   field.form.requestSubmit()
   const sourceRole=role==='画面'?'official':'commentary'
   await deadline(()=>{const s=stats()[sourceRole];return s?.ready>=2&&s},14000,sourceRole+' not decoding')
 }
 const view=body();if(view)button('开始观看',view)?.click()
 const early=await deadline(dual,5500,'two tracks unavailable')
 await delay(900)
 const later=stats()
 if(['official','commentary'].some(k=>later[k].paused||later[k].t<=early[k].t||later[k].frames<=early[k].frames))
    return {dual:false,early,later}
 for(const e of document.querySelectorAll('video.media-element[data-role]')) e.currentTime=e.dataset.role==='official'?10:7
 await delay(1300)
 await deadline(()=>stats().commentary.t>11,9500,'seek did not settle')
 const before=stats(), prior=before.official.t-before.commentary.t
 const menu=document.querySelector('button.align-more')
 if(!menu)throw Error('align menu missing')
 menu.click()
 const toggle=await deadline(()=>[...document.querySelectorAll('[role="switch"]')].find(e=>e.closest('label')?.textContent.includes('显示手动调整按钮')||e.getAttribute('aria-label')?.includes('显示手动调整按钮')),4500,'manual-adjust toggle not exposed')
 if(toggle.getAttribute('aria-checked')!=='true')(toggle.closest('label')||toggle).click()
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
 await delay(180)
 if(document.querySelector('button.align-more')?.getAttribute('aria-expanded')==='true')document.querySelector('button.align-more').click()
 const align=await deadline(()=>{const b=document.querySelector('button.align-main');return b&&!b.disabled&&b},4500,'align button not enabled')
 if(Math.abs(prior-3)>.55)return {dual:true,reason:'controlled skew not established',prior,before}
 align.click()
 const end=Date.now()+25000
 let caption
 do {
   caption=document.querySelector('.capsule-caption')?.textContent.trim()
   if(caption==='已对齐')break
   await delay(250)
 } while(Date.now()<end)
 const after=stats(), residual=after.official.t-after.commentary.t
 return {dual:true,align:caption==='已对齐'&&Math.abs(residual)<.35,caption,prior,residual,before,after}
})()

