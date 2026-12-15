#!/usr/bin/env python3
"""Stage Node 24 for Android using signed Termux package metadata (no package scripts)."""
import argparse, concurrent.futures, gzip, hashlib, json, pathlib, re, shutil, subprocess
from urllib.parse import quote
P=pathlib.Path
REPO='https://packages.termux.dev/apt/termux-main/'
KEY='CC72CF8BA7DBFA0182877D045A897D96E57CF20C'
KEY_URL='https://raw.githubusercontent.com/termux/termux-packages/master/packages/termux-keyring/termux-autobuilds.gpg'
PACKAGES=('nodejs-lts','libc++','openssl','c-ares','libicu','libsqlite','zlib')
PLATFORM={'libc.so','libm.so','libdl.so','liblog.so','libandroid.so','libz.so'}
ARCH={'aarch64':('arm64-v8a','AArch64'),'x86_64':('x86_64','Advanced Micro Devices X86-64')}
def run(*args,show=True):
    return subprocess.run([str(x) for x in args],check=True,text=True,capture_output=show).stdout
def fetch(url,dest):
    if not dest.exists():
        temp=dest.with_suffix(dest.suffix+'.part')
        run('curl','--fail','--location','--silent','--show-error','--retry','2','--max-time','65',url,'-o',temp)
        temp.replace(dest)
def digest(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def check(path,sha,size):
    if path.stat().st_size!=int(size) or digest(path)!=sha: raise ValueError('Integrity mismatch: '+path.name)
def elf(path):
    if not path.is_file():return False
    with path.open('rb') as f:return f.read(4)==b'\x7fELF'
def mapped(name):
    return 'libfy1node_dep_'+re.sub(r'[^A-Za-z0-9_]','_',name.removeprefix('lib'))+'.so'
pa=argparse.ArgumentParser()
pa.add_argument('--work',type=P,required=True);pa.add_argument('--output',type=P,required=True);pa.add_argument('--patchelf',type=P,required=True);q=pa.parse_args()
work=q.work.resolve();work.mkdir(parents=True,exist_ok=True)
out=q.output.resolve();out.mkdir(parents=True,exist_ok=True)
gp=work/'gnupg';gp.mkdir(mode=0o700,exist_ok=True)
key=work/'termux-builds.gpg';fetch(KEY_URL,key)
inrelease=work/'InRelease';fetch(REPO+'dists/stable/InRelease',inrelease)
# Import warnings about unavailable agent are harmless for verification; only successful pinned signature is accepted.
subprocess.run(['gpg','--homedir',str(gp),'--batch','--import',str(key)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
verify=run('gpg','--homedir',gp,'--batch','--status-fd','1','--verify',inrelease)
if '[GNUPG:] VALIDSIG '+KEY+' ' not in verify: raise ValueError('Unexpected Termux signing key')
signed=inrelease.read_text().split('SHA256:\n',1)[1].split('\nSHA512:',1)[0]
manifest={}
for arch,(abi,machine) in ARCH.items():
    root=work/arch;root.mkdir(exist_ok=True)
    index=root/'Packages.gz'
    rel=f'main/binary-{arch}/Packages.gz'
    items=[x.split() for x in signed.splitlines() if x.strip().endswith(' '+rel)]
    if len(items)!=1: raise ValueError('Missing signed index digest')
    fetch(REPO+'dists/stable/'+rel,index);check(index,items[0][0],items[0][1])
    content=gzip.open(index,'rt').read()
    di={}
    for block in content.split('\n\n'):
        fields=dict(x.split(': ',1) for x in block.splitlines() if ': ' in x and not x.startswith((' ','\t')))
        if 'Package' in fields:di[fields['Package']]=fields
    if di['nodejs-lts']['Version']!='24.23.0':raise ValueError('Chosen Node version not found in cached signed snapshot')
    def extract(name):
        x=di[name]; f=x['Filename']
        if not re.fullmatch(r'pool/main/[A-Za-z0-9_./+%:-]+\.deb',f) or '..' in f.split('/'): raise ValueError('Invalid package path')
        deb=root/f'{name}.deb'
        fetch(REPO+quote(f,safe='/:+.%'),deb);check(deb,x['SHA256'],x['Size'])
        unpack=root/name;unpack.mkdir(exist_ok=True)
        run('dpkg-deb','-x',deb,unpack)
        return name,x,unpack
    with concurrent.futures.ThreadPoolExecutor(max_workers=7) as pool:
        expanded={n:(x,d) for n,x,d in pool.map(extract,PACKAGES)}
    debprefix=P('data/data/com.termux/files/usr')
    libs={}
    for _,d in expanded.values():
        for p in (d/debprefix/'lib').glob('lib*.so*'):
            # Only follow a package link within that package's lib directory.
            resolved=p.resolve()
            if resolved.is_relative_to((d/debprefix/'lib').resolve()) and elf(resolved):
                libs.setdefault(p.name,resolved)
    node=expanded['nodejs-lts'][1]/debprefix/'bin/node'
    assert elf(node)
    visited={}
    stage=out/abi;stage.mkdir(exist_ok=True)
    def visit(n,p,new,entry=False):
        if n in visited:return
        visited[n]=new
        liblist=re.findall(r'Shared library: \[([^\]]+)\]',run('readelf','-dW',p))
        output=stage/new
        shutil.copyfile(p,output);output.chmod(0o755)
        cmd=[q.patchelf,'--page-size','16384','--set-rpath','$ORIGIN']
        if not entry:cmd+=['--set-soname',new]
        for lib in liblist:
            if lib in PLATFORM:continue
            if lib not in libs:raise ValueError(f'{arch}: missing required {lib} from {p.name}')
            alias=mapped(lib);cmd+=['--replace-needed',lib,alias]
            visit(lib,libs[lib],alias)
        run(*cmd,output)
        head=run('readelf','-hW',output)
        if machine not in head:raise ValueError('Bad ABI: '+new)
        for row in run('readelf','-lW',output).splitlines():
            if row.strip().startswith('LOAD ') and int(row.split()[-1],16)<16384:raise ValueError('Bad page alignment: '+new)
        if '/data/data/com.termux' in run('readelf','-dW',output):raise ValueError('Non-relocatable path: '+new)
    assert 'Requesting program interpreter: /system/bin/linker64' in run('readelf','-lW',node)
    visit('node',node,'libfy1node.so',entry=True)
    manifest[abi]={'packages':{k:{a:v[0][a] for a in ('Version','Filename','SHA256','Size')} for k,v in expanded.items()},
        'files':{n:{'sha256':digest(stage/n),'size':(stage/n).stat().st_size} for n in sorted(visited.values())}}
    print(f'{abi}: {len(visited)} ELF files verified, {sum((stage/n).stat().st_size for n in visited.values()):,} bytes')
(out/'node-packages.json').write_text(json.dumps({'signer':KEY,'inReleaseSHA256':digest(inrelease),'abis':manifest},indent=2)+'\n')
