#!/usr/bin/env bash
# Local tests only. Never package media fixtures in APK.
set -euo pipefail
out="${1:?pass an isolated fixture directory}"
mkdir -p "$out/hi" "$out/lo"
for variant in hi lo; do
  case "$variant" in hi) size=512x288;; lo) size=256x144;; esac
  ffmpeg -hide_banner -loglevel error -nostdin -y -f lavfi -i "testsrc2=s=$size:r=24" -t 38 -an -c:v libx264 -threads 2 -preset ultrafast -pix_fmt yuv420p -g 48 -keyint_min 48 -sc_threshold 0 -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_filename "$out/$variant/seg-%03d.ts" "$out/$variant/index.m3u8"
done
