#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# No people, sound, camera, or downloaded footage. Finite, seekable WebM.
# The changing test pattern exercises decoding, not action recognition.
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=size=160x120:rate=15:duration=12" \
  -an -c:v libvpx-vp9 -threads 1 -b:v 40k -fflags +bitexact \
  -flags:v +bitexact -map_metadata -1 synthetic-pattern.webm
