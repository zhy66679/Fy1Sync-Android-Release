#!/usr/bin/env bash
# Run from a new scratch directory on Linux x86-64, never the project tree.
# See README.md. No package manager, no prebuilt Android Python or OpenSSL.
set -euo pipefail
umask 022
src="$(cd "$(dirname "$0")" && pwd -P)"
if [[ "${1:-}" == --fetch && "$#" == 1 ]]; then
  exec python3 -I "$src/stage.py" fetch
fi
if [[ "$#" != 0 ]]; then echo "Usage: bash $0 [--fetch]" >&2; exit 2; fi
: "${ANDROID_NDK_ROOT:?Supply the absolute path to Android NDK r28c}"
[[ "$(uname -s)-$(uname -m)" == Linux-x86_64 && "$ANDROID_NDK_ROOT" == /* ]]
[[ "$PWD" =~ ^/[a-zA-Z0-9./_+-]+$ && "$ANDROID_NDK_ROOT" =~ ^/[a-zA-Z0-9./_+-]+$ ]]
grep -Eq '^Pkg.Revision[[:space:]]*=[[:space:]]*28\.2\.13676358[[:space:]]*$' "$ANDROID_NDK_ROOT/source.properties"
unset PYTHONHOME PYTHONPATH PYTHONSTARTUP LD_PRELOAD LD_LIBRARY_PATH CONFIG_SITE
unset CPPFLAGS CFLAGS CXXFLAGS LDFLAGS CC CXX CPP AR AS RANLIB LD NM STRIP READELF
unset CPATH C_INCLUDE_PATH CPLUS_INCLUDE_PATH LIBRARY_PATH PKG_CONFIG PKG_CONFIG_PATH PKG_CONFIG_LIBDIR
export WORK=$PWD LC_ALL=C SOURCE_DATE_EPOCH=1792886400 PYTHONDONTWRITEBYTECODE=1
for dir in Python-3.14.10 openssl-3.5.9 bzip2-1.0.8 sqlite-amalgamation-3550000 xz-5.8.4 build target prefix out; do
  if [[ -e "$dir" || -L "$dir" ]]; then echo "Build needs a fresh directory ($dir exists)" >&2; exit 1; fi
done
python3 -I "$src/stage.py" verify
for archive in Python-3.14.10.tar.xz openssl-3.5.9.tar.gz bzip2-1.0.8.tar.gz xz-5.8.4.tar.xz; do
  tar --no-same-owner -xf "$archive"
done
unzip -q sqlite-amalgamation-3550000.zip

echo '1/4 Native build interpreter (not included in the application)'
mkdir build
(cd build
CFLAGS="-O1 -g0" ../Python-3.14.10/configure --without-ensurepip --disable-test-modules > ../configure-host.log 2>&1
make -j3 > ../make-host.log 2>&1
./python -V
)

echo '2/4 OpenSSL for Android'
export PATH="$ANDROID_NDK_ROOT/toolchains/llvm/prebuilt/linux-x86_64/bin:$PATH"
export LC_ALL=C SOURCE_DATE_EPOCH=1792886400 PYTHONDONTWRITEBYTECODE=1
(cd openssl-3.5.9
perl ./Configure android-arm64 -D__ANDROID_API__=26 -D__BIONIC_NO_PAGE_SIZE_MACRO -Wl,-z,max-page-size=16384 -Wl,--build-id=sha1 -Wl,--no-rosegment -ffile-prefix-map="$WORK=/src" --prefix=/usr --openssldir=/usr/etc/tls --libdir=lib shared no-engine no-module no-tests no-docs no-apps no-legacy > ../configure-openssl.log 2>&1
# OpenSSL exposes the compilation flags to clients. Keep only path-free flags
# in its generated version string, never the absolute value of -ffile-prefix-map.
make -W util/mkbuildinf.pl crypto/buildinf.h CFLAGS="-Wall -O3" > ../configure-openssl-meta.log 2>&1
make -j3 build_libs > ../make-openssl.log 2>&1
make -j3 install_dev DESTDIR="$WORK/prefix" > ../install-openssl.log 2>&1)
ls -l "$WORK"/prefix/usr/lib/lib*.so*

echo '3/4 bzip2, SQLite, liblzma and CPython for Android'
export WORK=$PWD ANDROID_NDK_ROOT="${ANDROID_NDK_ROOT:-$PWD/android-ndk-r28c}"
BIN="$ANDROID_NDK_ROOT/toolchains/llvm/prebuilt/linux-x86_64/bin"
export PATH="$BIN:$PATH"
export LC_ALL=C SOURCE_DATE_EPOCH=1792886400 PYTHONDONTWRITEBYTECODE=1
export CC="$BIN/aarch64-linux-android26-clang" CXX="$BIN/aarch64-linux-android26-clang++"
export AR="$BIN/llvm-ar" AS="$BIN/llvm-as" LD="$BIN/ld" NM="$BIN/llvm-nm" RANLIB="$BIN/llvm-ranlib" STRIP="$BIN/llvm-strip" READELF="$BIN/llvm-readelf"
export CFLAGS="-Os -g0 -fPIC -D__BIONIC_NO_PAGE_SIZE_MACRO -ffile-prefix-map=$WORK=/src -ffile-prefix-map=$ANDROID_NDK_ROOT=/ndk"
export LDFLAGS="-Wl,--build-id=sha1 -Wl,--no-rosegment -Wl,-z,max-page-size=16384 -Wl,--no-undefined -lm"
export PKG_CONFIG_LIBDIR="$WORK/prefix/usr/lib/pkgconfig" PKG_CONFIG_PATH=''
P="$WORK/prefix/usr"
mkdir -p "$P"/{lib,include}
(cd bzip2-1.0.8
"$CC" $CFLAGS -c blocksort.c huffman.c crctable.c randtable.c compress.c decompress.c bzlib.c
"$AR" rcs "$P/lib/libbz2.a" blocksort.o huffman.o crctable.o randtable.o compress.o decompress.o bzlib.o
cp bzlib.h "$P/include/"
)
(cd sqlite-amalgamation-3550000
"$CC" $CFLAGS -DSQLITE_THREADSAFE=1 -DSQLITE_OMIT_LOAD_EXTENSION=1 -DSQLITE_TEMP_STORE=2 -c sqlite3.c
"$AR" rcs "$P/lib/libsqlite3.a" sqlite3.o
cp sqlite3.h sqlite3ext.h "$P/include/"
)
(cd xz-5.8.4
./configure --build=x86_64-pc-linux-gnu --host=aarch64-linux-android --disable-shared --enable-static --with-pic --disable-nls --disable-xz --disable-xzdec --disable-lzmadec --disable-lzmainfo --disable-lzma-links --disable-scripts --disable-doc --prefix=/usr > ../configure-xz.log 2>&1
make -j2 -C src/liblzma > ../make-xz.log 2>&1
cp src/liblzma/.libs/liblzma.a "$P/lib/"
cp -R src/liblzma/api/{lzma,lzma.h} "$P/include/"
)
ls -l "$P/lib"/*.a
mkdir target
(cd target
export CFLAGS="$CFLAGS -I$P/include"
export CXXFLAGS="$CFLAGS"
export LDFLAGS="$LDFLAGS -L$P/lib"
export PKG_CONFIG="pkg-config --define-prefix"
../Python-3.14.10/configure --prefix=/usr --host=aarch64-linux-android --build=x86_64-pc-linux-gnu --with-build-python="$WORK/build/python" --without-ensurepip --enable-shared --without-static-libpython --disable-test-modules --without-readline --with-openssl="$P" --with-openssl-rpath=no > ../configure-android.log 2>&1
make -j3 > ../make-android.log 2>&1
)
ls -lah target/python target/libpython3.14.so

echo '4/4 Strip, validate and generate runtime assets'
python3 -I "$src/stage.py" package
python3 -I "$src/../pack-python.py" out/arm64-v8a/python-runtime.zip out/python-packed-check.zip

