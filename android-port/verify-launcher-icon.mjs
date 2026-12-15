// ANDROID_BUILD_TOOLS=/path/to/build-tools node android-port/verify-launcher-icon.mjs Fy1Sync.apk
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const apk = process.argv[2]
assert.ok(apk, 'pass a release or aapt2 test APK')
const desktop = readFileSync('packaging/icon.png')
const fallback = readFileSync('android-port/shell/res/mipmap-xxxhdpi/fy1sync_zhy.png')
const vector = readFileSync('android-port/shell/res/drawable/launcher_foreground.xml', 'utf8')
assert.equal(createHash('sha256').update(desktop).digest('hex'),
  'ce1d302b990742bbadb451b0f0050eeee659bdfa883d40a65188a88da4d7be2a', 'Keep upstream desktop assets unmodified')
assert.notDeepEqual(fallback, desktop)
assert.match(vector, /M257,221[^\n]+\n\s*android:fillColor="#FFAEC8"/)
assert.match(vector, /android:strokeColor="#78EAB3"/)
assert.match(vector, /android:strokeColor="#EFF8F4"/)

const aapt = join(process.env.ANDROID_BUILD_TOOLS ?? '', 'aapt2')
const dump = (...args) => execFileSync(aapt, ['dump', ...args], { encoding: 'utf8' })
const tree = name => dump('xmltree', apk, '--file', name)
const attr = (xml, name) => xml.match(new RegExp(':' + name + '\\([^)]*\\)=@(0x[0-9a-f]+)'))?.[1]
const manifest = tree('AndroidManifest.xml')
const id = attr(manifest, 'icon')
assert.ok(id)
assert.equal(attr(manifest, 'roundIcon'), id)
const resources = dump('resources', apk)
assert.ok(resources.includes('resource ' + id + ' mipmap/ic_launcher'))
assert.ok(resources.includes('@mipmap/fy1sync_zhy'))
assert.ok(!resources.includes('fy1sync_original'))
const refs = Object.fromEntries(['background','foreground','monochrome'].map(role =>
  [role, resources.match(new RegExp('resource (0x[0-9a-f]+) drawable/launcher_' + role))?.[1]]))
for (const level of [26, 33]) {
  const adaptive = tree('res/mipmap-anydpi-v' + level + '/ic_launcher.xml')
  assert.ok(adaptive.includes('E: adaptive-icon'))
  for (const [role, ref] of Object.entries(refs)) {
    assert.ok(ref, 'package contains ' + role)
    assert.equal(adaptive.includes('E: ' + role), level === 33 || role !== 'monochrome')
    if (level === 33 || role !== 'monochrome') assert.ok(adaptive.includes('=@' + ref))
  }
}
const rgba = input => execFileSync('ffmpeg', ['-v','error','-i','pipe:0','-pix_fmt','rgba','-f','rawvideo','pipe:1'], { input })
const png = execFileSync('unzip', ['-p', apk, 'res/mipmap-*/fy1sync_zhy.png'])
const pixels = rgba(png)
assert.equal(pixels.length, 256 * 256 * 4)
assert.deepEqual(pixels, rgba(fallback))
const center = (128 * 256 + 137) * 4
assert.deepEqual([...pixels.subarray(center, center + 4)], [255, 174, 200, 255])
let markRadius = 0
for (let y=0; y<256; y++) for (let x=0; x<256; x++) {
  const i = (y * 256 + x) * 4
  if (pixels[i + 3] < 180 || pixels[i]+pixels[i+1]+pixels[i+2]<290) continue
  markRadius = Math.max(markRadius, Math.hypot(x+0.5-128,y+0.5-128)*108/256)
}
assert.ok(markRadius > 24 && markRadius <= 33, 'Dual-track mark fits adaptive safe area: ' + markRadius)
console.log('zhy dual-track artwork verified; adaptive and monochrome icons present. Radius:', markRadius.toFixed(2), 'dp.')
