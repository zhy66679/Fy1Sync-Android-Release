#!/usr/bin/env python3
"""Shrink an *unsigned* APK by lossless DEFLATE; use before zipalign.

Requires Linux libdeflate.so.0. No network or signing key.
Only APK storage method changes: native binaries, runtime and source files
must all survive exact decompressed byte comparison, or the output is removed.
"""
import argparse
import ctypes as c
import hashlib
import os
from pathlib import Path, PurePosixPath
import struct
import zipfile

def compressor():
    lib = c.CDLL('libdeflate.so.0')
    lib.libdeflate_alloc_compressor.argtypes = [c.c_int]
    lib.libdeflate_alloc_compressor.restype = c.c_void_p
    lib.libdeflate_free_compressor.argtypes = [c.c_void_p]
    lib.libdeflate_free_compressor.restype = None
    f = lib.libdeflate_deflate_compress
    f.argtypes = [c.c_void_p,c.c_char_p,c.c_size_t,c.c_void_p,c.c_size_t]
    f.restype = c.c_size_t
    ctx = lib.libdeflate_alloc_compressor(12)
    if not ctx:
        raise RuntimeError('Cannot allocate libdeflate compressor')
    def compress(raw, smaller_than):
        # Keep existing stream when recompression cannot reduce its length.
        out = c.create_string_buffer(smaller_than)
        n = f(ctx,raw,len(raw),out,smaller_than)
        return out.raw[:n] if 0 < n < smaller_than else None
    return compress, lambda:lib.libdeflate_free_compressor(ctx)

def hash_members(z):
    return {i.filename:hashlib.sha256(z.read(i)).digest() for i in z.infolist()}

def raw_stream(z, i):
    z.fp.seek(i.header_offset)
    fields = struct.unpack('<4s5H3I2H',z.fp.read(30))
    if fields[0] != b'PK\x03\x04' or fields[3] != i.compress_type:
        raise ValueError('Invalid local header')
    z.fp.seek(sum(fields[-2:]),os.SEEK_CUR)
    data = z.fp.read(i.compress_size)
    if len(data) != i.compress_size:
        raise ValueError('Missing compressed bytes')
    return data

def safe_input(z):
    names = z.namelist()
    if not (0 < len(names) < 65535 and len(names)==len(set(names))):
        raise ValueError('Bad APK member count/duplicates')
    if not {'classes.dex','AndroidManifest.xml','resources.arsc'}.issubset(names):
        raise ValueError('Not an unsigned Android package')
    if any(n.upper().startswith('META-INF/') for n in names):
        raise ValueError('Never repack an existing signature')
    z.fp.seek(z.start_dir-16)
    if z.fp.read(16) == b'APK Sig Block 42':
        raise ValueError('Signing block present')
    for i in z.infolist():
        s=i.filename
        if (s.startswith('/') or '..' in PurePosixPath(s).parts or '\\' in s or
            i.flag_bits & ~0x080e or i.compress_type not in (0,8) or
            i.file_size >= (1<<29) or i.compress_size >= (1<<29) or
            (i.external_attr >> 16) & 0o170000 == 0o120000):
            raise ValueError('Unsafe or unexpected APK member: '+s)

def eligible(i):
    n=i.filename
    # Do not deflate classes.dex, resources.arsc, icon files or already
    # compressed nested runtimes; leave all other stored data untouched.
    # .bin is read by AssetManager.open(), never openFd(). Keep the exact
    # bytes copied by installTree. Native libs require extractNativeLibs=true.
    return i.compress_size >= 256 and (
        (i.compress_type==8 and n.startswith(('lib/','assets/'))) or
        (n.startswith('assets/runtime/web/assets/live-action-span-') and n.endswith('.bin')))

def pack(z,out):
    cdef,end=compressor()
    try:
        directory = []
        count=saved=0
        for i in z.infolist():
            off = out.tell()
            name = i.filename.encode('utf-8')
            data = raw_stream(z,i)
            method=i.compress_type
            if eligible(i):
                candidate=cdef(z.read(i),len(data))
                if candidate is not None:
                    saved+=len(data)-len(candidate)
                    count+=1
                    method=8
                    data=candidate
            # Standard, non-ZIP64 ZIP. Drop input alignment extras (zipalign
            # adds the correct ones in the next build step); fix timestamps.
            header=(20, 0 if name.isascii() else 0x800, method, 0, 33,
                    i.CRC,len(data),i.file_size,len(name),0)
            out.write(struct.pack('<4s5H3I2H',b'PK\x03\x04',*header))
            out.write(name)
            out.write(data)
            directory.append(struct.pack('<4s6H3I5H2I',b'PK\x01\x02',
                (i.create_system << 8) | i.create_version,*header,0,0,
                i.internal_attr,i.external_attr,off)+name)
        offset = out.tell()
        for d in directory:
            out.write(d)
        out.write(struct.pack('<4s4H2IH',b'PK\x05\x06',0,0,
            len(directory),len(directory),out.tell()-offset,offset,0))
        return count,saved
    finally:
        end()

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('input',type=Path)
    ap.add_argument('output',type=Path)
    args=ap.parse_args()
    if not args.input.is_file() or args.input.is_symlink():
        raise ValueError('Input must be the original unsigned build file')
    with zipfile.ZipFile(args.input) as a:
        safe_input(a)
        # Always exclusive-create: never modify signatures or existing files.
        out=args.output.open('xb')
        try:
            with out:
                count,saved=pack(a,out)
            with zipfile.ZipFile(args.output) as b:
                if a.namelist()!=b.namelist() or hash_members(a)!=hash_members(b):
                    raise ValueError('APK payload mismatch')
                for i in a.infolist():
                    q=b.getinfo(i.filename)
                    if q.compress_size>i.compress_size or (not eligible(i) and q.compress_type!=i.compress_type):
                        raise ValueError('Unexpected compression change')
            print('Archive verified:',len(a.namelist()),'entries unchanged;',
                  count,'streams improved;',saved,'fewer DEFLATE payload bytes.')
        except BaseException:
            args.output.unlink(missing_ok=True)
            raise

if __name__=='__main__':
    main()
