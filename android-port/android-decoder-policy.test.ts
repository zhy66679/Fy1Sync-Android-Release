import { describe, expect, it, vi } from 'vitest'
import { preferredAndroidVideo, requiresExtendedVideo, supportedAndroidVideoCodecs } from '../src/core/androidVideo'
import { createAndroidDecoderPolicy } from './android-decoder-policy'
import { resolveTwitch } from '../server/platforms/twitch'
import { resolveYouTube } from '../server/platforms/youtube'
import { resolveBilibili } from '../server/platforms/bilibili'
import { resolveHuya } from '../server/platforms/huya'
import { inspectDirectHlsStream, parseDirectHlsMaster } from '../server/platforms/directHls'
import { resolveConfig } from '../server/config'
import { DEFAULT_MEDIA_NETWORK } from '../server/mediaNetworkOptions'
import type { ResolverDeps } from '../server/platforms/types'

vi.mock('node:dns/promises', () => { const lookup = vi.fn(async () => [{ address: '8.8.8.8', family: 4 }]); return { lookup, default: { lookup } } })

const master = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=3840x2160,FRAME-RATE=60,VIDEO="uhd",CODECS="hvc1.1.6.L153.90,mp4a.40.2"', 'uhd.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,VIDEO="hd",CODECS="avc1.64002A,mp4a.40.2"', 'hd.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1900000,RESOLUTION=1280x720,FRAME-RATE=30,VIDEO="sd",CODECS="avc1.4d401F,mp4a.40.2"', 'sd.m3u8',
].join('\n')
const deps = (native = 'avc:1080:60', mse = ['avc', 'hevc', 'vp9', 'av1']): ResolverDeps => {
  const decoder = createAndroidDecoderPolicy(native)
  decoder.configure(mse)
  return {
    androidVideo: decoder.policy, preferHighestQuality: true, preferAdaptive: true,
    fetchText: async () => master, proxify: url => url,
    fetchJson: async () => ({ data: { streamPlaybackAccessToken: { value: 't', signature: 's' } } }),
  }
}
describe('Android hardware-compatible selection', () => {
  it('requires agreement between WebView and the signed shell, validates input, and cannot enable hardware by renderer alone', () => {
    const codec = createAndroidDecoderPolicy('avc:1080:60,hevc:2160:60,garbage:1080:60')
    expect(codec.configure(['avc', 'vp9'])).toEqual({ok:true,value:['avc']})
    for (const raw of [['avc','avc'], ['other'], {avc:true}, 'hevc', [1]]) expect(codec.configure(raw)).toMatchObject({ok:false})
    expect(codec.policy({codec:'avc',height:1080})).toBeGreaterThan(codec.policy({codec:'hevc',height:2160}))
    expect(createAndroidDecoderPolicy(undefined).configure(['avc'])).toEqual({ok:true,value:[]})
    expect(supportedAndroidVideoCodecs(mime => mime.includes('avc1.'))).toEqual(['avc'])
    expect(supportedAndroidVideoCodecs(() => { throw Error() })).toEqual([])
  })
  it('never infers high-bit-depth or HDR support from 8-bit samples', () => {
    for(const codec of ['dvhe.05.03','hvc1.2.4.L150.B0','av01.0.13M.10','vp09.02.51.10']) expect(requiresExtendedVideo(codec)).toBe(true)
    expect(requiresExtendedVideo('avc1.64002a,mp4a.40.2')).toBe(false)
    expect(requiresExtendedVideo('hvc1.1.6.L150.B0', 'PQ')).toBe(true)
  })
  it('prefers supported frame rate, then same-height AVC and AAC, while keeping the only available stream', () => {
    const video = deps('avc:1080:60,hevc:2160:30').androidVideo
    const sorted = parseDirectHlsMaster(master, 'https://cdn.example/master.m3u8')!
    expect(preferredAndroidVideo(sorted, video, item=>item)?.id).toBe('hd')
    expect(preferredAndroidVideo(sorted.slice(0,1), video, item=>item)?.id).toBe('uhd')
    const avc = video!({codec:'avc',height:1080})
    expect(avc).toBeGreaterThan(video!({codec:'avc',height:1080, otherAudio:true}))
    expect(avc).toBeGreaterThan(video!({codec:'hevc',height:1080}))
    expect(avc).toBeGreaterThan(video!({codec:'hevc',height:2160, hdr:true}))
    expect(avc).toBeLessThan(video!({codec:'hevc',height:2160,fps:30}))
  })
  it('prioritizes greatest confirmed quality before the codec preference, and never promotes a rejected candidate', () => {
    const renditions = [
      { id: 'hi', height: 1080, fps: 60, score: 2 },
      { id: 'lo', height: 720, fps: 30, score: 9 },
      { id: 'unusable', height: 2160, fps: 60, score: -1 },
    ]
    const score = (r: { height?: number }) => renditions.find(item => item.height === r.height)!.score
    expect(preferredAndroidVideo(renditions, score, item => item)?.id).toBe('lo')
    expect(preferredAndroidVideo(renditions, score, item => item, true)?.id).toBe('hi')
  })
  it('selects actual direct HLS rendition before remux, keeps manual IDs and untouched desktop behavior', async () => {
    const inspect = (quality?:string, androidVideo = deps().androidVideo) => inspectDirectHlsStream(
      { platform:'direct', url:'https://cdn.example/master.m3u8', kind:'hls', label:'test',channel:'test',requiresProxy:false },
      quality,resolveConfig({}).proxy,{route:async()=>({kind:'direct'}),media:DEFAULT_MEDIA_NETWORK},
      async()=>new Response(master),androidVideo,
    )
    expect(await inspect()).toMatchObject({quality:'hd',url:'https://cdn.example/hd.m3u8'})
    expect(await inspect('uhd')).toMatchObject({quality:'uhd'})
    expect(await inspect('auto',deps('avc:1080:60,hevc:2160:60').androidVideo)).toMatchObject({quality:'uhd'})
    expect(await inspect('auto',deps('avc:720:30').androidVideo)).toMatchObject({quality:'sd'})
    expect(await inspectDirectHlsStream(
      { platform:'direct', url:'https://cdn.example/master.m3u8', kind:'hls', label:'test',channel:'test',requiresProxy:false },
      undefined,resolveConfig({}).proxy,{route:async()=>({kind:'direct'}),media:DEFAULT_MEDIA_NETWORK},
      async()=>new Response(master),deps('avc:1080:60,hevc:2160:60').androidVideo,false,
    )).toMatchObject({quality:'hd'})
  })
  it('uses matched 4K HEVC when supported, respects Twitch manual choices, HDR and the 1080p cap', async()=>{
    const resolve=(d:ResolverDeps)=>resolveTwitch('test_stream',d)
    const all=deps('avc:1080:60,hevc:2160:60')
    expect(await resolve(deps())).toMatchObject({ok:true,stream:{quality:'hd'}})
    expect(await resolve({...deps(),quality:'uhd'})).toMatchObject({ok:true,stream:{quality:'uhd'}})
    expect(await resolve(all)).toMatchObject({ok:true,stream:{quality:'uhd'}})
    expect(await resolve({...all,preferHighestQuality:false})).toMatchObject({ok:true,stream:{quality:'hd'}})
    expect(await resolve({...all,fetchText:async()=>master.replace('hvc1.1','hvc1.2')})).toMatchObject({ok:true,stream:{quality:'hd'}})
    expect(await resolve({...deps(),androidVideo:undefined})).toMatchObject({ok:true,stream:{quality:'uhd'}})
  })
  it('preserves YouTube manual selection and power-saving caps while preferring hardware-capable tracks on auto', async()=>{
    const variant = (format_id:string,height:number,vcodec:string,acodec:string) => ({
      format_id,height,vcodec,acodec,protocol:'m3u8_native',fps:30,tbr:1000,url:'https://manifest.googlevideo.com/itag/'+format_id+'/index.m3u8',
    })
    const runYtDlp=async()=>({is_live:true,formats:[variant('234',0,'none','mp4a'),variant('620',1440,'vp09.00.50.08','none'),variant('301',1080,'avc1','mp4a'),variant('96',720,'avc1','mp4a')]})
    const resolve=(d:ResolverDeps)=>resolveYouTube('youtu.be/abcdefghijk',{...d,runYtDlp})
    expect(await resolve(deps())).toMatchObject({ok:true,stream:{quality:'301'}})
    expect(await resolve({...deps(),quality:'620'})).toMatchObject({ok:true,stream:{quality:'620'}})
    expect(await resolve(deps('avc:1080:60,vp9:1440:60'))).toMatchObject({ok:true,stream:{quality:'620'}})
    expect(await resolve({...deps(),quality:'android-commentary-auto'})).toMatchObject({ok:true,stream:{quality:'96'}})
  })
  it('respects Bilibili hardware tier and explicit quality',async()=>{
    const fetchJson=async()=>({code:0,data:{live_status:1,playurl_info:{playurl:{stream:[{protocol_name:'http_hls',format:[{format_name:'fmp4',codec:[
      {codec_name:'avc',current_qn:10000,base_url:'/avc.m3u8',url_info:[{host:'https://live.bilivideo.com'}]},
      {codec_name:'hevc',current_qn:20000,base_url:'/hevc.m3u8',url_info:[{host:'https://live.bilivideo.com'}]},
    ]}]}]}}}})
    const resolve=(d:ResolverDeps)=>resolveBilibili('123456',{...d,fetchJson})
    expect(await resolve(deps())).toMatchObject({ok:true,stream:{quality:'10000'}})
    expect(await resolve({...deps(),quality:'20000'})).toMatchObject({ok:true,stream:{quality:'20000'}})
    const hardware = deps('avc:1080:60,hevc:2160:60')
    expect(await resolve({...hardware,preferHighestQuality:false})).toMatchObject({ok:true,stream:{quality:'10000'}})
    expect(await resolve({...hardware,preferHighestQuality:true})).toMatchObject({ok:true,stream:{quality:'20000'}})
  })
  it('keeps Huya manual IDs and avoids unsupported 4K HEVC selection',async()=>{
    const lines=[{sCdnType:'TX',iWebPriorityRate:100,sStreamName:'example-stream',sFlvUrl:'https://high.flv.huya.com/src',sFlvUrlSuffix:'flv',
      lPresenterUid:'12345678',sFlvAntiCode:'wsTime=6ad3bc50&fm=Zml4dHVyZV9zdHJlYW0%3D&ctype=huya_live&t=100&fs=bgct'}]
    const stream={data:[{gameLiveInfo:{},gameStreamInfoList:lines}],vMultiStreamInfo:[{iBitRate:0,sDisplayName:'原画'},{iBitRate:18000,sDisplayName:'4K',iCodecType:1}]}
    const fetchText=async()=>'<script>var TT_ROOM_DATA = {"state":"ON","profileRoom":123456};\nvar player = { stream: '+JSON.stringify(stream)+' };</script>'
    const resolve=(d:ResolverDeps)=>resolveHuya('123456',{...d,fetchText,fetchBytes:async()=>{throw Error('fixture')},now:()=>1_792_257_600_000})
    expect(await resolve(deps())).toMatchObject({ok:true,stream:{quality:'0'}})
    expect(await resolve({...deps(),quality:'18000'})).toMatchObject({ok:true,stream:{quality:'18000'}})
    expect(await resolve(deps('avc:1080:60,hevc:2160:60'))).toMatchObject({ok:true,stream:{quality:'18000'}})
  })
})
