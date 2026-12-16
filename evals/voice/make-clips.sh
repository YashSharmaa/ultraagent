#!/usr/bin/env bash
# The made-up voice notes MM-VOICE-MEASURE hears (decision EV18): each a sentence from
# `evals/voice/clips.ts` or `evals/voice/measure.ts`, read by a synthetic macOS voice and roughened
# with ffmpeg, so none of it is anyone's voice. The clips are made locally by whoever runs the
# measurement, for their own use, into evals/voice/audio/, and are not part of the repository
# (git ignores that folder). Run on a Mac with ffmpeg (libopus):
#
#   pnpm eval:voice --list-all | evals/voice/make-clips.sh     every clip
#   pnpm eval:voice --list-new | evals/voice/make-clips.sh     the measurement's new clips alone
#
# Each input line is `id<TAB>voice<TAB>takes<TAB>sentence`, takes being `noisy` or `noisy,hard`.
#   noisy  a phone mic in a room: 300 Hz to 3.4 kHz, steady pink noise, Opus at 16 kbps
#   hard   much more noise, 15% faster, 8 kHz, Opus at 8 kbps
# The noise is seeded by the clip, so the same clip comes out the same each time.
set -euo pipefail

folder="$(cd "$(dirname "$0")" && pwd)/audio"
mkdir -p "$folder"
work=$(mktemp -d)
seed=1
while IFS=$'\t' read -r id voice takes sentence; do
  [ -n "$id" ] || continue
  seed=$((seed + 1))
  say -v "$voice" -o "$work/$id.aiff" -- "$sentence"
  for take in ${takes//,/ }; do
    case "$take" in
      noisy)
        chain="[0:a]aresample=16000,highpass=f=300,lowpass=f=3400[v];[1:a]aresample=16000,volume=0.5[n];[v][n]amix=inputs=2:duration=first:normalize=0"
        rate=16k ;;
      hard)
        chain="[0:a]atempo=1.15,aresample=8000,highpass=f=300,lowpass=f=3000[v];[1:a]aresample=8000,volume=1.6[n];[v][n]amix=inputs=2:duration=first:normalize=0"
        rate=8k ;;
      *) echo "Unknown take: $take" >&2; exit 1 ;;
    esac
    ffmpeg -hide_banner -loglevel error -y -i "$work/$id.aiff" \
      -f lavfi -i "anoisesrc=color=pink:amplitude=0.06:seed=$seed" \
      -filter_complex "$chain" -ac 1 -c:a libopus -b:a "$rate" "$folder/$id.$take.ogg"
  done
done
rm -r "$work"
