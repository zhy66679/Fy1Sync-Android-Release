// Synthetic inputs and throwaway keys exist only in test temp directories.
// This exercises the verifier, not a real build, license audit or release.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const hash = data => createHash('sha256').update(data).digest('hex')
const abi = 'arm64-v8a'
const launcher = 'test-only interpreter'
const runtime = 'test-only Python payload'
const host = 'getCs2Schedule findHuyaOfficialStream peerSyncConnect peerSyncStatus 安卓版未启用在线赛程 安卓版未启用好友同步'

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'android-release-unit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function put(name, data) {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
    return path
  }
  const work = join(root, 'stage')
  const native = join(root, abi)
  const source = [
    'LICENSE', 'android-port/shell/AndroidManifest.xml', 'android-port/build-dev.sh',
    'android-port/host.ts', 'android-port/python-source/build.sh', 'android-port/python-source/stage.py',
  ]
  for (const key of source) put(key, key)
  put('packaging/THIRD-PARTY-NOTICES.md', 'upstream test')
  const gate = join(root, 'android-port/public-release-gate.mjs')
  copyFileSync(new URL('../public-release-gate.mjs', import.meta.url), gate)
  const { collectInputs, verifyPublicRelease } = await import(pathToFileURL(gate).href)
  const provenance = {
    profile: 'fy1-android-cpython-source-v1', abi, api: 26, ndk: '28.2.13676358',
    inputs: {
      'Python-3.14.10.tar.xz': 'de414a57119abef52784d8993e341d53aed635fc2b05c2607d9f98a2c5b72032',
      'openssl-3.5.9.tar.gz': '603f5602e2eef00d77fbd429d34dcd5822bb301757a1bc9cdb24c670f1eb859a',
      'bzip2-1.0.8.tar.gz': 'ab5a03176ee106d3f0fa90e381da478ddae405918153cca248e682cd0c4a2269',
      'xz-5.8.4.tar.xz': '4ce24038fd4221e0d13bc1a2de7a4db56e90b92b3bf75321f6c14be73f65de4b',
      'sqlite-amalgamation-3550000.zip': 'c3408626159420e3096ff78825648787eb92e3e1250ecbae1ea096cfeb1fd782',
    },
    scripts: { 'build.sh': hash(source[4]), 'stage.py': hash(source[5]) },
    outputs: { 'libfy1python.so': hash(launcher), 'python-runtime.zip': hash(runtime) },
  }
  put(abi + '/python-build.json', provenance)
  put(abi + '/libfy1python.so', launcher)
  put(abi + '/python-runtime.zip', runtime)
  put('stage/lib/' + abi + '/libfy1python.so', launcher)
  put('stage/res.zip', 'mock res')
  put('stage/dex/classes.dex', 'mock dex')
  put('stage/assets/FY1SYNC-LICENSE.txt', 'LICENSE')
  put('stage/assets/FY1SYNC-UPSTREAM-NOTICES.md', 'upstream test')
  const notices = { publicCoverage: 'complete', files: { 'sample.txt': { sha256: hash('TEST ONLY') } } }
  put('stage/assets/licenses/android/manifest.json', notices)
  put('android-port/licensing/manifest.json', notices)
  source.push('android-port/public-release-gate.mjs', 'android-port/licensing/manifest.json')
  put('stage/assets/licenses/android/sample.txt', 'TEST ONLY')
  put('stage/assets/runtime/host/host.js', host)
  put('stage/assets/runtime/web/index.html', 'test renderer')
  put('stage/assets/runtime/python-runtime.zip', 'mock packed Python')
  put('stage/assets/runtime/yt-dlp.pyz', 'mock extractor')
  execFileSync('python3', ['-c', `
import sys, zipfile
with zipfile.ZipFile('corresponding-source.zip', 'x') as z:
    for item in sys.argv[1:]: z.write(item, 'fixture/' + item)
    z.writestr('fixture/third-party/other/LICENSE', 'unrelated')
`, ...source], { cwd: root })
  put('notices-review.md', 'TEST ONLY - not a release')
  put('relay-tests.json', {
    hostSha256: hash(host), scheduleBlocked: true, peerSyncBlocked: true, directLiquipediaBlocked: true,
  })
  const review = {
    schema: 'fy1sync-android-public/v1',
    inputs: await collectInputs(native, work),
    findings: {
      androidNotices: 'complete', correspondingSource: 'complete',
      pythonRuntime: 'built-from-reviewed-source', upstreamRelays: 'disabled-and-tested',
    },
    evidence: {},
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const keys = [publicKey.export({ type: 'spki', format: 'pem' })]
  function signTestData() {
    for (const name of ['corresponding-source.zip', 'notices-review.md', 'relay-tests.json']) {
      review.evidence[name] = hash(readFileSync(join(root, name)))
    }
    const path = put('test-review.json', review)
    put('test-review.json.sig', sign(null, readFileSync(path), privateKey))
    return path
  }
  const path = signTestData()
  return { put, work, gate, native, path, review, notices, provenance, signTestData,
    verify: () => verifyPublicRelease(native, work, path, keys) }
}

test('only an injected unit-test key passes; production CLI refuses a self-signed file', async t => {
  const f = await fixture(t)
  await f.verify()
  const run = spawnSync(process.execPath, [f.gate, f.native, f.work], {
    encoding: 'utf8', env: { FY1_PUBLIC_RELEASE_ATTESTATION: f.path },
  })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /Untrusted release review signature/)
})

test('changing signed bytes, evidence, or findings fails even for test signer', async t => {
  const f = await fixture(t)
  f.put('test-review.json', '{}')
  await assert.rejects(f.verify(), /signature/)
  f.signTestData()
  f.put('notices-review.md', 'different')
  await assert.rejects(f.verify(), /evidence mismatch/)
  delete f.review.findings.correspondingSource
  f.signTestData()
  await assert.rejects(f.verify(), /Incomplete public release/)
})

test('source archive and relay report must match this build, not just their recorded SHA', async t => {
  const f = await fixture(t)
  f.put('android-port/host.ts', 'changed')
  await assert.rejects(f.verify(), /Source archive mismatch/)
  f.put('relay-tests.json', { hostSha256: hash('other host'), scheduleBlocked: true })
  f.signTestData()
  await assert.rejects(f.verify(), /Relay evidence/)
})

test('runtime, provenance and recipe drift fail closed', async t => {
  const f = await fixture(t)
  f.put(abi + '/python-runtime.zip', 'unreviewed')
  await assert.rejects(f.verify(), /does not match build record/)
  f.put(abi + '/python-runtime.zip', runtime)
  f.put('android-port/python-source/build.sh', 'changed')
  await assert.rejects(f.verify(), /recipe mismatch/)
  f.put(abi + '/python-build.json', { ...f.provenance, inputs: {} })
  await assert.rejects(f.verify(), /Unreviewed CPython/)
})

test('evidence-only or malformed notices cannot be published', async t => {
  const f = await fixture(t)
  f.put('stage/assets/licenses/android/manifest.json', { files: f.notices.files })
  await assert.rejects(f.verify(), /evidence only/)
  f.put('stage/assets/licenses/android/sample.txt', '404: Not Found')
  await assert.rejects(f.verify(), /Invalid Android notice/)
})

test('disallowed relay code, changed staged inputs and symlinks fail', async t => {
  const f = await fixture(t)
  f.put('stage/assets/runtime/host/host.js', host + ' /v1/cs2/schedule')
  await assert.rejects(f.verify(), /active upstream/)
  f.put('stage/assets/runtime/host/host.js', host)
  f.put('stage/assets/extra', 'unreviewed')
  await assert.rejects(f.verify(), /exact build inputs/)
  symlinkSync('extra', join(f.work, 'assets/linked'))
  await assert.rejects(f.verify(), /regular file/)
})
