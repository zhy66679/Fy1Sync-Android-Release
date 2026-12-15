#!/usr/bin/env bash
# Build a development APK only with a prevalidated Android-native tool bundle.
# The cloud build intentionally never downloads or packages unverified runtimes.
set -euo pipefail
cd "$(dirname "$0")/.."
platform="${ANDROID_PLATFORM:?set to Android SDK platform containing android.jar}"
bt="${ANDROID_BUILD_TOOLS:?set to Android SDK build-tools}"
ecj="${ECJ_JAR:?set to Eclipse Java compiler jar}"
native="${FY1_NATIVE_ROOT:?set to vetted Bionic executables and shared libraries for the requested ABI}"
abi="${FY1_ANDROID_ABI:-arm64-v8a}"
out="${OUTPUT_DIR:-$PWD/dist/android-apk}"
public_release="${FY1_PUBLIC_RELEASE:-0}"
case "$public_release" in 0|1) ;; *) echo 'FY1_PUBLIC_RELEASE must be 0 or 1' >&2; exit 1;; esac
if [[ "$public_release" == 1 ]]; then
  if [[ "${FY1_INCLUDE_TEST_ASSETS:-0}" != 0 || "${FY1_SKIP_REBUILD:-0}" != 0 ]]; then
    echo 'A public APK must rebuild from source and omit test assets' >&2
    exit 1
  fi
  : "${FY1_PUBLIC_RELEASE_ATTESTATION:?set to a verified approval matching the new runtime and source}"
fi
case "$abi" in arm64-v8a) machine=AArch64;; x86_64) machine=X86-64;; *) echo 'Unsupported development ABI' >&2; exit 1;; esac
for f in libfy1node.so libfy1ffmpeg.so libfy1ffprobe.so libfy1python.so; do
  p="$native/$abi/$f"
  if [[ ! -f "$p" || -L "$p" ]]; then echo "Required Android-native tool absent: $f" >&2; exit 1; fi
  readelf -hW "$p" | grep -F "$machine" >/dev/null
  readelf -lW "$p" | grep -F 'Requesting program interpreter: /system/bin/linker64' >/dev/null
done
for data in python-runtime.zip yt-dlp.pyz; do
  if [[ ! -f "$native/$abi/$data" || -L "$native/$abi/$data" ]]; then echo "Missing pinned runtime asset: $data" >&2; exit 1; fi
done
mkdir -p "$out"
out=$(realpath "$out")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{classes,dex,assets/runtime/{host/node_modules,web},lib/"$abi"}
if [[ ${FY1_SKIP_REBUILD:-0} != 1 ]]; then
  ./node_modules/.bin/vite build --config android-port/vite.config.ts
  ./node_modules/.bin/vite build --ssr android-port/host.ts --outDir dist/android-host
fi
node --input-type=module -e "import { buildNetworkRuntime } from './scripts/build-electron.mjs'; await buildNetworkRuntime(true, 'dist/android-host')"
test -f dist/android-original-ui/index.html
cp -r dist/android-original-ui/. "$work/assets/runtime/web/"
if [[ ${FY1_INCLUDE_TEST_ASSETS:-0} == 1 ]]; then
  if [[ ! -d "${FY1_MEDIA_FIXTURES:?point to offline HLS fixtures}" ]]; then exit 1; fi
  mkdir -p "$work/assets/runtime/web/test-sources"
  cp -r "$FY1_MEDIA_FIXTURES"/. "$work/assets/runtime/web/test-sources/"
else
  rm -rf -- "$work/assets/runtime/web/test-sources"
fi
python3 android-port/pack-python.py "$native/$abi/python-runtime.zip" "$work/assets/runtime/python-runtime.zip"
cp "$native/$abi/yt-dlp.pyz" "$work/assets/runtime/"

find "$work/assets/runtime/web" -type f -name '*.map' -delete
cp dist/android-host/{host.js,network-runtime.cjs} "$work/assets/runtime/host/"
echo '{"type":"module","private":true}' > "$work/assets/runtime/host/package.json"
for dep in undici parse5 entities; do cp -r "node_modules/$dep" "$work/assets/runtime/host/node_modules/$dep"; done
cp LICENSE "$work/assets/FY1SYNC-LICENSE.txt"
cp packaging/THIRD-PARTY-NOTICES.md "$work/assets/FY1SYNC-UPSTREAM-NOTICES.md"
if [[ -f android-port/licensing/bundle.py ]]; then
  python3 android-port/licensing/bundle.py stage --output "$work/assets/licenses/android"
elif [[ "$public_release" == 1 ]]; then
  echo 'Android-specific notices are required for publication' >&2
  exit 1
fi
# Keep the complete, unmodified font notices at the paths referenced by the
# bundled upstream credits. Android uses system CJK, not the Noto webfonts.
for family in inter barlow-semi-condensed smiley-sans noto-sans-sc dinish; do
  notice="src/studio/fonts/$family/OFL.txt"
  if [[ "$family" == dinish ]]; then notice=src/recognition/basic-glyphs/DINish-OFL.txt; fi
  mkdir -p "$work/assets/licenses/fonts/$family"
  cp "$notice" "$work/assets/licenses/fonts/$family/OFL.txt"
done
for f in "$native/$abi"/lib*.so; do
  [[ -f "$f" && ! -L "$f" ]] || exit 1
  readelf -hW "$f" | grep -F "$machine" >/dev/null
  if readelf -lW "$f" | awk '$1=="LOAD" && ($NF=="0x1000" || $NF=="0x2000"){bad=1} END {exit !bad}'; then
     echo "Native tool not 16 KB compatible: ${f##*/}" >&2; exit 1
  fi
  cp "$f" "$work/lib/$abi/"
done
digest=$(find "$work/assets/runtime" -type f -print0 | sort -z | xargs -0 sha256sum | sed "s|$work/||" | sha256sum | cut -c1-24)
smoke=false
if [ "${FY1_INCLUDE_TEST_ASSETS:-0}" = 1 ]; then smoke=true; fi
printf 'package dev.fy1.port; final class BuildTag { static final String VALUE="%s"; static final boolean SMOKE=%s; }\n' "$digest" "$smoke" > "$work/BuildTag.java"
java -jar "$ecj" -source 8 -target 8 -encoding UTF-8 -warn:none -proc:none -bootclasspath "$platform/android.jar:$bt/core-lambda-stubs.jar" -d "$work/classes" android-port/shell/src/dev/fy1/port/{PortActivity,PythonRuntime,RuntimeInstall}.java "$work/BuildTag.java"
"$bt/d8" --min-api 26 --lib "$platform/android.jar" --output "$work/dex" $(find "$work/classes" -name '*.class')
"$bt/aapt2" compile --dir android-port/shell/res -o "$work/res.zip"
if [[ "$public_release" == 1 ]]; then
  node android-port/public-release-gate.mjs "$native/$abi" "$work"
fi
"$bt/aapt2" link -I "$platform/android.jar" --manifest android-port/shell/AndroidManifest.xml -A "$work/assets" -o "$work/core.apk" "$work/res.zip"
(cd "$work/dex" && zip -q -0 "$work/core.apk" classes.dex)
(cd "$work" && zip -q -r -6 "$work/core.apk" lib)
# Optional lossless repack. Never rewrite signed output; always align afterwards.
case "${FY1_COMPACT_APK:-0}" in
  0) input_apk="$work/core.apk" ;;
  1) input_apk="$work/compact.apk"
     python3 android-port/pack-apk.py "$work/core.apk" "$input_apk" ;;
  *) echo 'FY1_COMPACT_APK must be 0 or 1' >&2; exit 1 ;;
esac
"$bt/zipalign" -P 16 -f 4 "$input_apk" "$work/aligned.apk"
# Sign and verify in scratch first. A failed check must not leave an output
# that can be confused with a public signed deliverable.
"$bt/apksigner" sign --ks "${KEYSTORE:?set an Android signing file}" --ks-key-alias "${APK_ALIAS:-fy1preview}" --ks-pass env:KS_PASS --key-pass env:KS_PASS --out "$work/verified.apk" "$work/aligned.apk"
"$bt/apksigner" verify --verbose "$work/verified.apk"
"$bt/zipalign" -c -P 16 4 "$work/verified.apk"
if [[ -f android-port/licensing/bundle.py ]]; then
  python3 android-port/licensing/bundle.py verify --apk "$work/verified.apk"
fi
if [[ "$public_release" == 1 ]]; then
  output_name="Fy1Sync-Android-$("$bt/aapt" dump badging "$work/verified.apk" | sed -n "s/^package:.* versionName='\([^']*\)'.*/\1/p")-$abi.apk"
else
  output_name="Fy1Sync-0.9.2-Android-$abi-dev.apk"
fi
mv "$work/verified.apk" "$out/$output_name"
