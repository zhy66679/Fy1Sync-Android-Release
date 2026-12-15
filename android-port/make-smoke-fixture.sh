#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
h=dist/android-original-ui/test-sources/motion
mkdir -p "$h"
ffmpeg -hide_banner -loglevel error -nostdin -y -f lavfi -i 'color=c=gray:s=32x18:r=24,format=gray,noise=alls=90:allf=t+u:all_seed=73,scale=512:288:flags=neighbor' -t 45 -an -c:v libx264 -threads 2 -preset ultrafast -pix_fmt yuv420p -g 48 -keyint_min 48 -sc_threshold 0 -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_filename "$h/seg-%03d.ts" "$h/index.m3u8"
live=dist/android-original-ui/test-sources/motion-live
mkdir -p "$live"
sed '/#EXT-X-ENDLIST/d; /#EXT-X-PLAYLIST-TYPE/d; s/^seg-/..\/motion\/seg-/' "$h/index.m3u8" > "$live/index.m3u8"
