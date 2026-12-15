#!/usr/bin/env python3
"""Losslessly factor duplicate SO names from the already verified Android runtime."""
import hashlib
import re
import sys
import zipfile
from pathlib import Path

LIB = re.compile(r'usr/lib/lib[A-Za-z0-9_+.-]+\.so(?:\.[0-9]+)*')
SAFE = re.compile(r'usr/[A-Za-z0-9_+./-]{1,240}')


def check(ok):
    if not ok:
        raise ValueError('Invalid Android Python runtime or alias')


def pack(source, output):
    check(source.resolve() != output.resolve() and not output.exists())
    with zipfile.ZipFile(source) as z:
        entries = z.infolist()
        total = sum(item.file_size for item in entries)
        check(100 <= len(entries) <= 12000 and 0 < total <= 130 * 1024 * 1024)
        seen, aliases, names = {}, {}, set()
        for item in entries:
            name = item.filename
            check(SAFE.fullmatch(name) and name not in names and item.external_attr >> 16 == 0o600)
            check(not any(part in ('', '.', '..') for part in name.split('/')))
            names.add(name)
            if not LIB.fullmatch(name):
                continue
            raw = z.read(item)
            check(raw.startswith(b'\x7fELF'))
            first = seen.setdefault(hashlib.sha256(raw).digest(), name)
            if first != name:
                check(z.read(first) == raw)
                aliases[name] = first
        check(len(aliases) <= 256)
        header = f'_fy1_v1/{len(names)}/{len(aliases)}/{total}'
        with zipfile.ZipFile(output, 'x', zipfile.ZIP_DEFLATED, compresslevel=9) as packed:
            # Fixed timestamps keep the cache digest stable on identical input.
            def add(name, data):
                record = zipfile.ZipInfo(name)
                record.create_system = 3
                record.external_attr = 0o600 << 16
                packed.writestr(record, data, compress_type=zipfile.ZIP_DEFLATED if data else zipfile.ZIP_STORED,
                                compresslevel=9)
            add(header, b'')
            for item in entries:
                name = item.filename
                if name in aliases:
                    origin, dest = Path(aliases[name]).name, Path(name).name
                    add(f'_fy1_copy/{origin}/{dest}/{item.file_size}/{item.CRC:08x}', b'')
                else:
                    add(name, z.read(item))
        # Read back every decompressed byte, logical name and mode before packaging.
        with zipfile.ZipFile(output) as packed:
            check(packed.namelist()[0] == header and packed.read(header) == b'')
            check(len(packed.infolist()) == len(entries) + 1)
            for item, record in zip(entries, packed.infolist()[1:]):
                name = record.filename
                if name.startswith('_fy1_copy/'):
                    _, origin, dest, size, crc = name.split('/')
                    check(packed.read(record) == b'' and int(size) == item.file_size and int(crc, 16) == item.CRC)
                    check(aliases[item.filename] == 'usr/lib/' + origin)
                    name = 'usr/lib/' + dest
                    record = packed.getinfo('usr/lib/' + origin)
                check(name == item.filename and record.external_attr >> 16 == item.external_attr >> 16)
                check(packed.read(record) == z.read(item))
        print(f'Python: {len(names)} files, {len(aliases)} duplicate libraries, {total} bytes verified; '
              f'archive {source.stat().st_size} -> {output.stat().st_size} bytes')


if __name__ == '__main__':
    pack(Path(sys.argv[1]), Path(sys.argv[2]))
