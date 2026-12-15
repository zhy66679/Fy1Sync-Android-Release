#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
ndk="${ANDROID_NDK_HOME:?Point to the official Linux Android NDK}"
work="${FY1_FFMPEG_WORK:?Use a fresh or dedicated workspace for source and builds}"
out="${FY1_FFMPEG_OUTPUT:?Point to the intended native runtime ABI directories}"
mkdir -p "$work" "$out"; work=$(realpath "$work"); out=$(realpath "$out")
tools="$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin"
lock="$PWD/packaging/ffmpeg/build-lock.json"
# Use the vendor's signed source archive for the same upstream n9.1 release.
# Its archive format differs from the source archive used in the desktop lock.
revision=$(node -p "require(process.argv[1]).revision" "$lock")
[[ "$revision" == n9.1 ]]
a="$work/ffmpeg-9.1.tar.xz"
test -f "$a" || { curl -fLsS --retry 1 --max-time 80 https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz -o "$a.part"; mv "$a.part" "$a"; }
[[ $(stat -c%s "$a") == 12557532 ]]
printf '%s  %s\n' '1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433' "$a" | sha256sum -c -
if [[ ! -d "$work/source" ]]; then mkdir "$work/source"; tar -xf "$a" -C "$work/source" --strip-components=1; fi
mapfile -t codecs < <(node -p "require(process.argv[1]).configure.filter(x=>/^--enable-(?:demuxer|muxer|decoder|encoder|parser|bsf|filter)=/.test(x)).join('\\n')" "$lock")
build() {
  local abi="$1" arch="$2" tr="$3"
  mkdir -p "$work/$abi" "$out/$abi"
  cd "$work/$abi"
  # Remote TLS and header/network policy remain in the original Node media gateway.
  "$work/source/configure" --target-os=android --arch="$arch" --enable-cross-compile \
    --cc="$tools/${tr}26-clang" --cxx="$tools/${tr}26-clang++" --ar="$tools/llvm-ar" --ranlib="$tools/llvm-ranlib" \
    --nm="$tools/llvm-nm" --strip="$tools/llvm-strip" --disable-asm --enable-static --disable-shared --enable-pic \
    --disable-everything --disable-autodetect --disable-doc --disable-debug --disable-ffplay --enable-ffmpeg --enable-ffprobe \
    --enable-avfilter --enable-network --disable-iconv --disable-bzlib --disable-lzma --disable-gpl --disable-version3 --disable-nonfree \
    --enable-protocol=file,pipe,http,tcp,crypto --disable-avdevice --disable-swresample --enable-zlib \
    --extra-version=fy1sync.android.1 --extra-ldflags='-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384' "${codecs[@]}" > configure.log 2>&1
  make -j"${FY1_FFMPEG_JOBS:-6}" ffmpeg ffprobe > compile.log 2>&1
  for n in ffmpeg ffprobe; do
    readelf -lW "$n" | grep -F 'Requesting program interpreter: /system/bin/linker64'
    "$tools/llvm-strip" --strip-unneeded -o "$out/$abi/libfy1$n.so" "$n"
  done
  cp "$work/source/COPYING.LGPLv2.1" "$work/LICENSE-LGPLv2.1.txt"
}
if [[ ${FY1_FFMPEG_ABI:-both} != arm64-v8a ]]; then (build x86_64 x86_64 x86_64-linux-android)& pid=$!;fi
if [[ ${FY1_FFMPEG_ABI:-both} != x86_64 ]]; then build arm64-v8a aarch64 aarch64-linux-android;fi
if [[ -n ${pid:-} ]]; then wait "$pid";fi
