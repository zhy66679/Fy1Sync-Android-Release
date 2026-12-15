#!/usr/bin/env bash
# Test-only 2s H.264/AAC segments. Never bundle these generated files.
set -euo pipefail
out="${1:?pass a new isolated fixture directory}"
mkdir -p "$out"
for variant in hi lo; do
  case "$variant" in
    hi) size=1920x1080; fps=60; rate=3600;;
    lo) size=640x360; fps=30; rate=600;;
  esac
  mkdir "$out/$variant"
  "${FY1_TEST_FFMPEG:-ffmpeg}" -nostdin -hide_banner -loglevel error -n \
    -f lavfi -i "testsrc2=s=$size:r=$fps" -f lavfi -i 'sine=frequency=440:sample_rate=48000' -t 90 \
    -c:v libx264 -threads 2 -preset ultrafast -pix_fmt yuv420p -b:v "${rate}k" \
    -maxrate "${rate}k" -bufsize "$((rate*2))k" -g "$((fps*2))" -keyint_min "$((fps*2))" -sc_threshold 0 \
    -c:a aac -b:a 96k -f hls -hls_time 2 -hls_playlist_type vod \
    -hls_segment_filename "$out/$variant/seg-%03d.ts" "$out/$variant/index.m3u8"
done
