#!/usr/bin/env python3
"""Dev-only APK transport: copy unchanged compressed payloads, preserve target APK signature byte-for-byte."""
import argparse, hashlib, io, json, pathlib, struct, zipfile
p=argparse.ArgumentParser()
for n in ['base','target','out']:p.add_argument('--'+n,required=True,type=pathlib.Path)
a=p.parse_args()
old=a.base.read_bytes(); new=a.target.read_bytes()
def data_ranges(blob,path):
    packed={}
    with zipfile.ZipFile(path) as z:
        for item in z.infolist():
            header=struct.unpack_from('<4s5H3I2H',blob,item.header_offset)
            if header[0]!=b'\x50\x4b\x03\x04':raise ValueError('Invalid local header')
            off=item.header_offset+30+header[-2]+header[-1]
            if off<0 or off+item.compress_size>len(blob):raise ValueError('Invalid entry bounds')
            if item.filename in packed:raise ValueError('Duplicate entry')
            packed[item.filename]=(off,item.compress_size,item.CRC)
    return packed
old_map=data_ranges(old,a.base);new_map=data_ranges(new,a.target)
blocks=[]
for name,(to,n,crc) in new_map.items():
    if n<64 or name not in old_map:continue
    start,m,prev=old_map[name]
    if (n,crc)==(m,prev) and old[start:start+n]==new[to:to+n]:blocks.append((to,start,n))
plan=[];extra=bytearray();pos=0
def literal(end):
    global pos
    if pos<end:
        n=end-pos;start=len(extra)
        extra.extend(new[pos:end]);plan.append(('extra',start,n));pos=end
for to,start,n in sorted(blocks):
    if to<pos:raise ValueError('Overlapping blocks')
    literal(to)
    plan.append(('base',start,n));pos+=n
literal(len(new))
i=io.BytesIO()
for source,start,n in plan:
    f=old if source=='base' else extra
    i.write(f[start:start+n])
if i.getvalue()!=new:raise ValueError('Rebuild did not match signed APK')
manifest={'base_sha256':hashlib.sha256(old).hexdigest(),'target_sha256':hashlib.sha256(new).hexdigest(),
          'target_size':len(new),'extra_size':len(extra),'blocks':plan}
with zipfile.ZipFile(a.out,'w',zipfile.ZIP_DEFLATED,compresslevel=7) as z:
    z.writestr('manifest.json',json.dumps(manifest,separators=(',',':')))
    z.writestr('extra.bin',extra)
print(json.dumps({k:v for k,v in manifest.items() if k!='blocks'}))
print('delta_size',a.out.stat().st_size)
