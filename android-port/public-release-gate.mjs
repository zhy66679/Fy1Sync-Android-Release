// Android, immediately before aapt2 link. This is an integrity check of a
// maintainer's review, not a way of deriving redistribution rights from hashes.
// Enrol a reviewed Ed25519 public key in source *before* freezing the sources.
// No signing/approval via environment variables; no approved key at present.
// FY1_PUBLIC_RELEASE_ATTESTATION names the exact UTF-8 JSON and <path>.sig
// contains its detached 64-byte signature. Evidence lives beside that JSON.
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const reviewerKeys = Object.freeze(["-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEATnSDzdua1xi+S8p2gCGqSUwiKvbKGRwbdxOZB9L2moo=\n-----END PUBLIC KEY-----\n"])
const here = dirname(fileURLToPath(import.meta.url))

// youtubedl-android 0.18.1, arm64-v8a and x86_64 launcher, input ZIPs
// and the observed packed arm64 ZIP. Input ZIP timestamps are not stable,
// so never treat absence from this list as proof of provenance.
const legacyPython = new Set([
  '58ba29cfc5a6d88281c07b2b480fb1d8cce1b78f280b002347f792cfd9cf5901',
  '894dd7e4f8dcc47dd8e87b5d2696e0e6eb03d125683e8b81475682fb8f619e87',
  '0ec96a092de34d91e57331331d786d7ec708c24691537ce6b214d30430e49b33',
  '3d7843cbf9508304a59c82a9fad8a5d90e9f194536be68f5a35b0b12a6d479e9',
  '8bcbe945af26e7eb7f477a78ebdf1a772c8c3da9c8ebb0a9e974b00bbad0d236',
])

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function file(path) {
  const stat = lstatSync(path)
  check(stat.isFile(), 'Expected a regular file: ' + basename(path))
  return stat.size
}

async function digest(path) {
  file(path)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function pythonDigest(path) {
  const value = await digest(path)
  check(!legacyPython.has(value), 'Blocked legacy Python runtime (youtubedl-android 0.18.1)')
  return value
}

async function inventory(work, folder, hashes) {
  const dir = join(work, folder)
  check(lstatSync(dir).isDirectory(), 'Missing or linked stage: ' + folder)
  for (const name of readdirSync(dir).sort()) {
    const key = folder + '/' + name
    const path = join(work, key)
    if (lstatSync(path).isDirectory()) {
      await inventory(work, key, hashes)
    } else {
      hashes[key] = await digest(path)
      if (key === 'assets/licenses/android/rust-toolchain/COPYRIGHT-library.html.txt'
        && hashes[key] === '3aa41caccecaeddad6fcf2f36ce14146ab7baae57064b05b12ecc6b52d5e917f') continue
      if (key.startsWith('assets/licenses/android/')) {
        const body = readFileSync(path, 'utf8').trim()
        check(body && !/^(?:404[: ]|<!doctype html|<html\b)/i.test(body), 'Invalid Android notice: ' + key)
      }
    }
  }
}

async function runtimeEvidence(native, abi, launcher, runtime) {
  const path = join(native, 'python-build.json')
  const sha = await digest(path)
  const meta = JSON.parse(readFileSync(path, 'utf8'))
  check(meta.profile === 'fy1-android-cpython-source-v1' && meta.abi === abi && meta.api === 26
    && meta.ndk === '28.2.13676358' && isDeepStrictEqual(meta.inputs, {
      'Python-3.14.10.tar.xz': 'de414a57119abef52784d8993e341d53aed635fc2b05c2607d9f98a2c5b72032',
      'openssl-3.5.9.tar.gz': '603f5602e2eef00d77fbd429d34dcd5822bb301757a1bc9cdb24c670f1eb859a',
      'bzip2-1.0.8.tar.gz': 'ab5a03176ee106d3f0fa90e381da478ddae405918153cca248e682cd0c4a2269',
      'xz-5.8.4.tar.xz': '4ce24038fd4221e0d13bc1a2de7a4db56e90b92b3bf75321f6c14be73f65de4b',
      'sqlite-amalgamation-3550000.zip': 'c3408626159420e3096ff78825648787eb92e3e1250ecbae1ea096cfeb1fd782',
    }), 'Unreviewed CPython build inputs')
  for (const script of ['build.sh', 'stage.py']) {
    check(meta.scripts?.[script] === await digest(join(here, 'python-source', script)), 'Python recipe mismatch: ' + script)
  }
  check(meta.outputs?.['libfy1python.so'] === launcher && meta.outputs?.['python-runtime.zip'] === runtime,
    'Python runtime does not match build record')
  return sha
}

// Bind every staged file (including extra files), manifest and pre-pack runtime.
export async function collectInputs(native, work) {
  const abi = basename(native)
  check(['arm64-v8a', 'x86_64'].includes(abi), 'Unexpected ABI')
  const launcher = await pythonDigest(join(native, 'libfy1python.so'))
  const runtime = await pythonDigest(join(native, 'python-runtime.zip'))
  const hashes = {
    'input/python-runtime.zip': runtime,
    'input/python-build.json': await runtimeEvidence(native, abi, launcher, runtime),
    'AndroidManifest.xml': await digest(join(here, 'shell/AndroidManifest.xml')),
    'res.zip': await digest(join(work, 'res.zip')),
    'dex/classes.dex': await digest(join(work, 'dex/classes.dex')),
  }
  await inventory(work, 'lib', hashes)
  await inventory(work, 'assets', hashes)
  check(hashes['lib/' + abi + '/libfy1python.so'] === launcher, 'Python launcher changed during staging')
  const packed = hashes['assets/runtime/python-runtime.zip']
  check(packed && !legacyPython.has(packed), 'Missing or blocked legacy packed Python runtime')
  check(hashes['assets/runtime/yt-dlp.pyz'] && hashes['assets/runtime/web/index.html'], 'Missing runtime assets')
  check(!Object.keys(hashes).some(key => key.startsWith('assets/runtime/web/test-sources/')), 'Test content staged')
  check(hashes['assets/FY1SYNC-LICENSE.txt'] === await digest(join(here, '../LICENSE'))
    && hashes['assets/FY1SYNC-UPSTREAM-NOTICES.md'] === await digest(join(here, '../packaging/THIRD-PARTY-NOTICES.md'))
    && hashes['assets/licenses/android/manifest.json'], 'Missing or changed license bundle')
  const prefix = 'assets/licenses/android/'
  const notices = JSON.parse(readFileSync(join(work, prefix, 'manifest.json'), 'utf8'))
  check(notices.publicCoverage === 'complete' && Object.keys(notices.files).length > 0,
    'Android notice bundle is evidence only, not reviewed as complete')
  check(hashes[prefix + 'manifest.json'] === await digest(join(here, 'licensing/manifest.json'))
    && Object.keys(hashes).filter(key => key.startsWith(prefix)).length === Object.keys(notices.files).length + 1,
    'Unexpected notice manifest or unlisted file')
  for (const [name, record] of Object.entries(notices.files)) {
    check(hashes[prefix + name] && hashes[prefix + name] === record.sha256, 'Missing or changed Android notice: ' + name)
  }
  // Unused metadata allowlist constants may remain. Scan operational markers
  // in addition to requiring the separately reviewed relay-isolation report.
  const host = readFileSync(join(work, 'assets/runtime/host/host.js'), 'utf8')
  const forbidden = /FY1SYNC_SCHEDULE_RELAY|RelayScheduleService|HuyaOfficialStreamMatcher|\/v1\/(?:cs2\/|sync)|liquipedia\.net|team-logo\//i
  const denials = ['getCs2Schedule', 'findHuyaOfficialStream', 'peerSyncConnect', 'peerSyncStatus',
    '安卓版未启用在线赛程', '安卓版未启用好友同步']
  check(!forbidden.test(host) && denials.every(text => host.includes(text)),
    'Missing relay denials or active upstream services in Android host')
  return hashes
}

// Require a readable package containing matching key build files. The reviewer
// still has to inspect complete corresponding source, patches and build tools.
function checkSourceArchive(path) {
  execFileSync('python3', ['-c', `
from pathlib import Path
from sys import argv
from zipfile import ZipFile
with ZipFile(argv[1]) as archive:
    manifest = 'android-port/shell/AndroidManifest.xml'
    roots = [n[:-len(manifest)] for n in archive.namelist() if n == manifest or n.endswith('/' + manifest)]
    if len(roots) != 1 or roots[0].startswith('/') or '..' in Path(roots[0]).parts:
        raise ValueError('Expected a single Android source root')
    for rel in ('LICENSE', manifest, 'android-port/build-dev.sh', 'android-port/host.ts',
                'android-port/python-source/build.sh', 'android-port/python-source/stage.py',
                'android-port/public-release-gate.mjs', 'android-port/licensing/manifest.json'):
        expected = (Path(argv[2]) / rel).read_bytes()
        found = [f for f in archive.infolist() if f.filename == roots[0] + rel]
        if len(found) != 1 or found[0].file_size != len(expected) or archive.read(found[0]) != expected:
            raise ValueError('Source archive mismatch: ' + rel)
`, path, dirname(here)], { stdio: 'pipe' })
}

// Inject ephemeral keys in unit tests only. The CLI never takes a key argument.
export async function verifyPublicRelease(native, work, path, keys = reviewerKeys) {
  const inputs = await collectInputs(native, work)
  check(path, 'Missing FY1_PUBLIC_RELEASE_ATTESTATION')
  check(keys.length, 'No reviewed Android release public key has been enrolled')
  check(file(path) <= 4 * 1024 * 1024 && file(path + '.sig') === 64, 'Invalid review files')
  const body = readFileSync(path)
  const signature = readFileSync(path + '.sig')
  check(keys.some(pem => {
    const key = createPublicKey(pem)
    return key.asymmetricKeyType === 'ed25519' && verify(null, body, key, signature)
  }), 'Untrusted release review signature')
  const review = JSON.parse(body)
  check(review.schema === 'fy1sync-android-public/v1' && isDeepStrictEqual(review.inputs, inputs),
    'Release review does not match the exact build inputs')
  check(isDeepStrictEqual(review.findings, {
    androidNotices: 'complete',
    correspondingSource: 'complete',
    pythonRuntime: 'built-from-reviewed-source',
    upstreamRelays: 'disabled-and-tested',
  }), 'Incomplete public release review')
  const evidence = {}
  for (const name of ['corresponding-source.zip', 'notices-review.md', 'relay-tests.json']) {
    const item = join(dirname(path), name)
    check(file(item) > 0, 'Empty evidence: ' + name)
    evidence[name] = await digest(item)
  }
  check(isDeepStrictEqual(review.evidence, evidence), 'Release evidence mismatch')
  const relay = JSON.parse(readFileSync(join(dirname(path), 'relay-tests.json'), 'utf8'))
  check(relay.hostSha256 === inputs['assets/runtime/host/host.js'] && relay.scheduleBlocked === true
    && relay.peerSyncBlocked === true && relay.directLiquipediaBlocked === true, 'Relay evidence incomplete or stale')
  checkSourceArchive(join(dirname(path), 'corresponding-source.zip'))
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    check(process.argv.length === 4, 'Expected <native/ABI> <staging-dir>')
    await verifyPublicRelease(process.argv[2], process.argv[3], process.env.FY1_PUBLIC_RELEASE_ATTESTATION)
    console.log('Verified the signed public build review and its input hashes; final APK checks still required.')
  } catch (error) {
    console.error('Android public release blocked:', error.message)
    process.exitCode = 1
  }
}
