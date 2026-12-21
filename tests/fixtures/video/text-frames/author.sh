#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Author these small AVC GOPs with FFmpeg 9.1 and libx264. CI builds the MP4s using Bun.
set -euo pipefail
cd "$(dirname "$0")"
for sample in 1664x1248:24 1248x1664:24 2206x946:24 2176x928:24 2016x1024:24 1920x1088:24 1088x1920:24 2208x946:24 2206x946:60 2176x928:60 1440x1440:60 \
  1920x1080:24 1440x1440:24 1080x1920:24 1920x1080:60 946x2206:60 2048x1000:24 2176x960:60 960x2176:60; do
  frame="${sample%:*}"
  rate="${sample#*:}"
  ffmpeg -y -hide_banner -loglevel error -f lavfi \
    -i "color=c=0x203040:s=$frame:r=$rate:d=1,drawbox=x=24:y=24:w=80:h=80:color=0xe0b440:t=fill" \
    -c:v libx264 -threads:v 1 -preset ultrafast -profile:v baseline -level 4.2 -pix_fmt yuv420p \
    -g "$rate" -keyint_min "$rate" -color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv \
    -an -map_metadata -1 -movflags +faststart "$frame-$rate.mp4"
done
