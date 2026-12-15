#!/usr/bin/env python3
"""Build material for the isolated Fy1Sync Android CPython process; no vendored APKs."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import zipfile

LOCK = """\
de414a57119abef52784d8993e341d53aed635fc2b05c2607d9f98a2c5b72032  https://www.python.org/ftp/python/3.14.10/Python-3.14.10.tar.xz
603f5602e2eef00d77fbd429d34dcd5822bb301757a1bc9cdb24c670f1eb859a  https://github.com/openssl/openssl/releases/download/openssl-3.5.9/openssl-3.5.9.tar.gz
ab5a03176ee106d3f0fa90e381da478ddae405918153cca248e682cd0c4a2269  https://sourceware.org/pub/bzip2/bzip2-1.0.8.tar.gz
c3408626159420e3096ff78825648787eb92e3e1250ecbae1ea096cfeb1fd782  https://www.sqlite.org/2026/sqlite-amalgamation-3550000.zip
4ce24038fd4221e0d13bc1a2de7a4db56e90b92b3bf75321f6c14be73f65de4b  https://github.com/tukaani-project/xz/releases/download/v5.8.4/xz-5.8.4.tar.xz
"""
SOURCES = {url.rsplit('/', 1)[1]: (digest, url)
           for digest, url in (line.split() for line in LOCK.splitlines())}
HERE = Path(__file__).resolve().parent
WORK = Path.cwd()
ABI = 'arm64-v8a'
EXT = '.cpython-314-aarch64-linux-android.so'
LIB = 'usr/lib/python3.14/'
ALLOWED = {'libc.so', 'libm.so', 'libz.so', 'libdl.so', 'liblog.so', 'libandroid.so'}
PRIVATE = {'libpython3.14.so', 'libssl.so', 'libcrypto.so'}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def sources(fetch=False):
    for name, (expected, url) in SOURCES.items():
        p = WORK / name
        require(not p.is_symlink(), f'Unexpected symbolic link: {p.name}')
        if fetch and not p.exists():
            with TemporaryDirectory(dir=WORK) as scratch:
                temp = Path(scratch) / name
                subprocess.run(['curl', '-q', '-fsSL', '--proto', '=https',
                                '--proto-redir', '=https', '--max-time', '300',
                                '--retry', '2', '-o', temp, url], check=True)
                require(digest(temp) == expected, f'Digest mismatch: {name}')
                temp.replace(p)
        require(p.is_file() and digest(p) == expected, f'Missing/incorrect: {name}')
        print('SHA256 OK', name)


def validate_elf(path, launcher):
    out = subprocess.check_output(['readelf', '-hldW', path], text=True)
    require('ELF64' in out and 'AArch64' in out and re.search(r'Type:\s+DYN', out),
            f'Not AArch64 DYN: {path.name}')
    require('RUNPATH' not in out and 'RPATH' not in out and 'TEXTREL' not in out, path.name)
    loads = [line.split() for line in out.splitlines() if line.lstrip().startswith('LOAD ')]
    require(loads and all(int(row[-1], 16) >= 16384 and
                          (int(row[1], 16) - int(row[2], 16)) % 16384 == 0 for row in loads),
            f'Not 16 KB aligned: {path.name}')
    deps = set(re.findall(r'\(NEEDED\).*?\[([^\]]+)\]', out))
    require(not deps - ALLOWED - PRIVATE, f'Unresolved dependencies: {path.name}: {deps}')
    if launcher:
        require('Requesting program interpreter: /system/bin/linker64' in out
                and 'libpython3.14.so' in deps, 'Not an Android Python launcher')
    else:
        require('Requesting program interpreter:' not in out, path.name)
        if path.name in PRIVATE:
            require('Library soname: [' + path.name + ']' in out, path.name)
        if path.name.endswith(EXT):
            require('libpython3.14.so' in deps, path.name)
        if path.name == '_ssl' + EXT:
            require({'libcrypto.so', 'libssl.so'} <= deps, path.name)
        if path.name == '_hashlib' + EXT:
            require('libcrypto.so' in deps, path.name)
    return sorted(deps)


def pack():
    target = WORK / 'target'
    prefix = WORK / 'prefix/usr/lib'
    stdlib = WORK / 'Python-3.14.10/Lib'
    ndk = Path(os.environ['ANDROID_NDK_ROOT'])
    strip = ndk / 'toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip'
    require(re.search(r'^Pkg\.Revision\s*=\s*28\.2\.13676358\s*$',
                      (ndk / 'source.properties').read_text(), re.M), 'Expected NDK r28c')
    destination = WORK / 'out' / ABI
    require(not destination.exists() and not destination.is_symlink(), 'Use an empty output directory')
    entries = {}
    deps = {}

    def put(name, data):
        require(name not in entries and re.fullmatch(r'usr/[A-Za-z0-9_+./-]{1,240}', name)
                and not any(piece in ('', '.', '..') for piece in name.split('/')), name)
        require(os.fsencode(WORK) not in data and os.fsencode(ndk) not in data,
                f'Private build path embedded in {name}')
        entries[name] = data

    # Keep the standard library for the isolated CLI. No site packages, build
    # tools, test fixtures, GUI, wheels, downloaded code or machine bytecode.
    omit = {'ensurepip', 'site-packages', 'test', 'tests', '__pycache__', 'tkinter',
            'idlelib', 'turtledemo', 'venv', '__phello__', 'turtle.py', 'antigravity.py'}
    for p in sorted(stdlib.rglob('*.py')):
        relative = p.relative_to(stdlib)
        if not omit.intersection(relative.parts):
            require(p.is_file() and not p.is_symlink(), str(relative))
            put(LIB + relative.as_posix(), p.read_bytes())
    # sysconfig should describe the target, never import host metadata or leak
    # names of the developer account/scratch path.
    info = target / (target / 'pybuilddir.txt').read_text().strip()
    require(info.resolve().is_relative_to((target / 'build').resolve()), 'Unexpected build directory')
    for kind, suffix in [('data', 'py'), ('_vars', 'json')]:
        name = f'_sysconfig{kind}__android_aarch64-linux-android.{suffix}'
        data = (info / name).read_bytes()
        for original, placeholder in [(ndk, b'/ndk'), (WORK, b'/src')]:
            data = data.replace(os.fsencode(original), placeholder)
        if suffix == 'json':
            # sysconfig --generate-posix-vars may inherit the build user's HOME.
            # User-site packages are disabled for this isolated subprocess.
            config = json.loads(data)
            config['userbase'] = '/usr'
            data = (json.dumps(config, sort_keys=True, indent=2) + '\n').encode()
        require(not re.search(rb'/(?:home|Users|workspace)/', data),
                'Host directory in target sysconfig')
        put(LIB + name, data)
    required = {'_ssl', '_hashlib', '_socket', 'zlib', '_bz2', '_lzma', '_sqlite3',
                '_posixsubprocess', '_struct', '_json', '_queue', 'select', 'binascii'}
    modules = {p.name[:-len(EXT)]: p for p in (target / 'Modules').glob('*' + EXT)}
    require(required <= set(modules), f'Missing Android modules: {sorted(required - set(modules))}')
    require(not {'_gdbm', '_dbm', 'readline', '_ctypes'} & set(modules), 'Unexpected optional dependency')
    with TemporaryDirectory(dir=WORK) as scratch:
        def native(src, name):
            require(not src.is_symlink() and src.is_file(), name)
            local = Path(scratch) / Path(name).name
            subprocess.run([strip, '--strip-unneeded', '-o', local, src], check=True)
            deps[name] = validate_elf(local, name == 'libfy1python.so')
            return local.read_bytes()
        launcher = native(target / 'python', 'libfy1python.so')
        require(os.fsencode(WORK) not in launcher and os.fsencode(ndk) not in launcher,
                'Build path in launcher')
        for name in sorted(PRIVATE):
            src = target if name.startswith('libpython') else prefix
            put('usr/lib/' + name, native(src / name, 'usr/lib/' + name))
        for module, p in sorted(modules.items()):
            name = LIB + 'lib-dynload/' + p.name
            put(name, native(p, name))
    for item in ('ssl.py', '_android_support.py', 'encodings/__init__.py', 'os.py', 'subprocess.py'):
        require(LIB + item in entries, item)
    size = sum(map(len, entries.values()))
    require(100 <= len(entries) <= 12000 and 0 < size <= 130 * 1024**2, 'Invalid ZIP size')
    destination.mkdir(parents=True)
    binary = destination / 'libfy1python.so'
    binary.write_bytes(launcher)
    binary.chmod(0o755)
    archive = destination / 'python-runtime.zip'
    with zipfile.ZipFile(archive, 'x') as z:
        for name, data in sorted(entries.items()):
            rec = zipfile.ZipInfo(name)
            rec.create_system = 3
            rec.external_attr = 0o600 << 16
            z.writestr(rec, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(archive) as z:
        require(sorted(entries) == z.namelist() and all(
            z.read(rec) == entries[rec.filename] and rec.external_attr >> 16 == 0o600
            for rec in z.infolist()), 'ZIP validation failed')
    metadata = {
        'profile': 'fy1-android-cpython-source-v1', 'abi': ABI, 'api': 26,
        'ndk': '28.2.13676358',
        'inputs': {name: d for name, (d, _) in SOURCES.items()},
        'scripts': {name: digest(HERE / name) for name in ('build.sh', 'stage.py')},
        'outputs': {p.name: digest(p) for p in (archive, binary)},
    }
    (destination / 'python-build.json').write_text(json.dumps(metadata, indent=2, sort_keys=True) + '\n')
    (WORK / 'out/python-dependencies.json').write_text(json.dumps(deps, indent=2, sort_keys=True) + '\n')
    print(f'{len(entries)} entries, {len(deps)} validated ELFs, {size} bytes uncompressed')
    print(json.dumps(metadata['outputs']))


if __name__ == '__main__':
    if len(sys.argv) != 2 or sys.argv[1] not in ('fetch', 'verify', 'package'):
        sys.exit('Usage: stage.py fetch|verify|package')
    sources(sys.argv[1] == 'fetch')
    if sys.argv[1] == 'package':
        pack()

