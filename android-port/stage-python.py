#!/usr/bin/env python3
"""Stage pinned Android Python and the upstream pinned generic yt-dlp zipapp."""
import argparse, hashlib, io, json, pathlib, re, shutil, stat, subprocess, zipfile
P=pathlib.Path
RUNTIME=('https://repo.maven.apache.org/maven2/io/github/junkfood02/youtubedl-android/library/0.18.1/library-0.18.1.aar', '579b5fb480892b1abc2b218c2089699d52759cc8d7ba256bf876453f0365faef')
YTDLP=('https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp','72dc239eb5d7706361f166198753981d5353ef2d44672d0a5034a57ce595b26d')
def sha(f):
    with f.open('rb') as h:return hashlib.file_digest(h,'sha256').hexdigest()
def get(inp,f):
    if not f.exists():
        t=f.with_suffix('.part')
        subprocess.run(['curl','--fail','--location','--silent','--show-error','--retry','2','--max-time','80',inp[0],'-o',t],check=True)
        t.replace(f)
    if sha(f)!=inp[1]:raise RuntimeError('Input hash mismatch: '+f.name)
def verify_program(f, abi):
    report=subprocess.check_output(['readelf','-hW',str(f)],text=True)+subprocess.check_output(['readelf','-lW',str(f)],text=True)
    if 'Requesting program interpreter: /system/bin/linker64' not in report or ('AArch64' if abi=='arm64-v8a' else 'Advanced Micro Devices X86-64') not in report:
        raise RuntimeError('Incorrect Python system/ABI')
    for row in report.splitlines():
        if row.strip().startswith('LOAD ') and int(row.split()[-1],16)<16384:raise RuntimeError('Bad 16 KB ELF alignment')
p=argparse.ArgumentParser()
p.add_argument('--work',required=True,type=P);p.add_argument('--output',required=True,type=P)
a=p.parse_args();w=a.work.resolve();out=a.output.resolve()
w.mkdir(parents=True,exist_ok=True);out.mkdir(parents=True,exist_ok=True)
aar=w/'runtime.aar';yt=w/'yt-dlp.pyz'
get(RUNTIME,aar);get(YTDLP,yt)
if not zipfile.is_zipfile(yt):raise RuntimeError('yt-dlp asset is not a zipapp')
manifest={}
with zipfile.ZipFile(aar) as src:
    for abi in ('arm64-v8a','x86_64'):
        d=out/abi;d.mkdir(exist_ok=True)
        native=d/'libfy1python.so'
        native.write_bytes(src.read('jni/'+abi+'/libpython.so'));native.chmod(0o755);verify_program(native,abi)
        runtime=d/'python-runtime.zip'
        with zipfile.ZipFile(io.BytesIO(src.read('jni/'+abi+'/libpython.zip.so'))) as z, zipfile.ZipFile(runtime,'w',zipfile.ZIP_DEFLATED,compresslevel=5) as result:
            ents={v.filename:v for v in z.infolist()}
            if len(ents)!=len(z.infolist()):raise RuntimeError('Duplicate runtime paths')
            total=0;aliases=0
            for n,item in sorted(ents.items()):
                pp=pathlib.PurePosixPath(n)
                if not n.startswith('usr/') or '\\' in n or ':' in n or '..' in pp.parts:
                    raise RuntimeError('Unexpected runtime archive path')
                if item.is_dir():continue
                raw=z.read(item)
                if stat.S_ISLNK(item.external_attr>>16):
                    aliases+=1
                    seen={n}; link=item
                    while stat.S_ISLNK(link.external_attr>>16):
                        basename=z.read(link).decode('utf-8')
                        if not re.fullmatch(r'[A-Za-z0-9_.-]+',basename) or basename in ['.','..']:raise RuntimeError('Unexpected Python symlink')
                        target=str(pp.parent/basename)
                        if target in seen or len(seen)>5:raise RuntimeError('Cyclic Python symlink')
                        seen.add(target)
                        link=ents.get(target)
                        if link is None or link.is_dir():raise RuntimeError('Invalid Python symlink')
                    raw=z.read(link)
                total+=len(raw)
                if total>125*1024*1024:raise RuntimeError('Python extract would exceed limits')
                result.writestr(n,raw)
        shutil.copyfile(yt,d/'yt-dlp.pyz')
        manifest[abi]={'aliases_materialized':aliases,'expanded_bytes':total,'files':{n:{'size':(d/n).stat().st_size,'sha256':sha(d/n)} for n in ['libfy1python.so','python-runtime.zip','yt-dlp.pyz']}}
        print(abi,'Python package verified;',aliases,'aliases made regular files;',total,'expanded bytes')
(out/'python-runtime.json').write_text(json.dumps({'androidRuntime':RUNTIME,'ytDlp':YTDLP,'abis':manifest},indent=2)+'\n')
