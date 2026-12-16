"""Audio and video with the LGPL FFmpeg build (decisions HX11, HX58).

    sandbox-media probe    <file>
    sandbox-media chunk    <file> --out DIR [--max-seconds 600] [--max-bytes 24000000]
    sandbox-media cut      <file> <output> --start 00:01:10 --end 00:01:20 [--exact]
    sandbox-media compress <file> <output.mp4> [--target-mb 15] [--max-height 720]
    sandbox-media frames   <file> --out DIR [--every 10] [--max 30]
    sandbox-media gif | animation | srt-burn | reframe | loudnorm | denoise | slideshow ...

The made-video commands (a GIF, a silent animation, captions burned in, a 9:16 reframe, loudness
and noise fixes, a photo slideshow with a voice) are in `madevideo.py`, each labelled as made or
edited with AI (decisions MMV1 to MMV6).

`chunk` is how an hour of audio gets transcribed (SR18): there is no speech
model in the machine, so it cuts the sound into pieces the speech port takes,
each ending in a pause where it can, and writes `manifest.json` with each
piece's start and end in the original, so the transcripts can be put back in
order with their times. Pieces are mono 16 kHz MP3 at 48 kb/s: about 21 MB an
hour, far under the port's 25 MB a file.

`compress` makes an MP4 a phone plays inline: H.264 through OpenH264 (BSD,
inside the LGPL build; there is no x264) and AAC, sized to `--target-mb`.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
from pathlib import Path

from . import madevideo
from .common import finish

FFMPEG = "/opt/ffmpeg/bin/ffmpeg"
FFPROBE = "/opt/ffmpeg/bin/ffprobe"


def input_file(path: Path) -> list[str]:
    """An input by FFmpeg's file protocol alone, so no file name reads as a protocol (concat:, subfile,)
    or an option, and nothing it names can reach past the file system (decision MY3)."""
    return ["-protocol_whitelist", "file", "-i", file_url(path)]


def file_url(path: Path) -> str:
    """A file by its absolute path through the file protocol, whatever its name says (MY3)."""
    return f"file:{Path(path).absolute()}"


def run(arguments: list[str], timeout: int = 3600) -> subprocess.CompletedProcess:
    result = subprocess.run(arguments, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        tail = "\n".join((result.stderr or "").strip().splitlines()[-4:])
        finish("unreadable", error=f"ffmpeg could not process it: {tail[:500]}")
    return result


def probe(path: Path) -> dict:
    result = run([FFPROBE, "-v", "error", "-protocol_whitelist", "file", "-print_format", "json", "-show_format", "-show_streams", file_url(path)], timeout=120)
    data = json.loads(result.stdout or "{}")
    streams = [
        {
            "type": s.get("codec_type"),
            "codec": s.get("codec_name"),
            **({"width": s.get("width"), "height": s.get("height")} if s.get("codec_type") == "video" else {}),
            **({"channels": s.get("channels"), "sample_rate": s.get("sample_rate")} if s.get("codec_type") == "audio" else {}),
        }
        for s in data.get("streams", [])
    ]
    fmt = data.get("format", {})
    return {
        "seconds": float(fmt.get("duration") or 0),
        "bytes": int(fmt.get("size") or 0),
        "container": fmt.get("format_name"),
        "streams": streams,
    }


def silences(path: Path) -> list[float]:
    """Midpoints of the pauses (at least 0.4 s under -35 dB), in seconds."""
    result = subprocess.run(
        [FFMPEG, "-hide_banner", "-nostats", *input_file(path), "-vn", "-af", "silencedetect=noise=-35dB:d=0.4", "-f", "null", "-"],
        capture_output=True,
        text=True,
        timeout=3600,
    )
    starts = [float(m) for m in re.findall(r"silence_start: (-?[\d.]+)", result.stderr)]
    ends = [float(m) for m in re.findall(r"silence_end: (-?[\d.]+)", result.stderr)]
    return [(a + b) / 2 for a, b in zip(starts, ends)]


def chunk(path: Path, out: Path, max_seconds: int, max_bytes: int) -> dict:
    info = probe(path)
    total = info["seconds"]
    if total <= 0 or not any(s["type"] == "audio" for s in info["streams"]):
        finish("unreadable", error="it has no sound to cut")
    # 48 kb/s is 6,000 bytes a second; keep a margin under the byte cap.
    max_seconds = max(30, min(max_seconds, int(max_bytes * 0.9 / 6000)))
    pauses = silences(path)
    cuts, start = [], 0.0
    while total - start > max_seconds:
        target = start + max_seconds
        nearby = [p for p in pauses if start + max_seconds * 0.6 <= p <= target]
        cut = max(nearby) if nearby else target
        cuts.append((start, cut, bool(nearby)))
        start = cut
    cuts.append((start, total, True))
    out.mkdir(parents=True, exist_ok=True)
    pieces = []
    for index, (begin, end, at_pause) in enumerate(cuts, start=1):
        name = f"part-{index:03d}.mp3"
        run(
            [FFMPEG, "-hide_banner", "-nostats", "-y", "-ss", f"{begin:.3f}", "-to", f"{end:.3f}", *input_file(path),
             "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "48k", file_url(out / name)]
        )
        pieces.append({"file": name, "start": round(begin, 3), "end": round(end, 3), "endsAtPause": at_pause, "bytes": (out / name).stat().st_size})
    manifest = {"source_seconds": round(total, 3), "pieces": pieces}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return {"pieces": len(pieces), "manifest": str(out / "manifest.json"), "longest_seconds": round(max(p["end"] - p["start"] for p in pieces), 1)}


def cut(path: Path, output: Path, start: str, end: str, exact: bool) -> dict:
    arguments = [FFMPEG, "-hide_banner", "-nostats", "-y", "-ss", start, "-to", end, *input_file(path)]
    if exact:
        arguments += ["-c:v", "libopenh264", "-b:v", "4M", "-c:a", "aac", "-b:a", "128k", file_url(output)]
    else:
        # Stream copy is instant and loses nothing, but starts at the key frame before `start`.
        arguments += ["-c", "copy", "-avoid_negative_ts", "make_zero", file_url(output)]
    run(arguments)
    return {"output": str(output), "exact": exact, **probe(output)}


def compress(path: Path, output: Path, target_mb: float, max_height: int) -> dict:
    info = probe(path)
    seconds = info["seconds"] or 1
    audio_kbps = 96
    video_kbps = max(150, int(target_mb * 8 * 1024 * 0.95 / seconds) - audio_kbps)
    scale = f"scale=-2:'min({max_height},ih)'"
    run(
        [FFMPEG, "-hide_banner", "-nostats", "-y", *input_file(path), "-vf", scale, "-c:v", "libopenh264",
         "-b:v", f"{video_kbps}k", "-maxrate", f"{int(video_kbps * 1.5)}k", "-c:a", "aac", "-b:a", f"{audio_kbps}k",
         "-movflags", "+faststart", file_url(output)]
    )
    result = probe(output)
    return {"output": str(output), "target_mb": target_mb, "mb": round(result["bytes"] / 1048576, 2), **result}


def frames(path: Path, out: Path, every: float, limit: int) -> dict:
    info = probe(path)
    out.mkdir(parents=True, exist_ok=True)
    count = min(limit, max(1, math.ceil((info["seconds"] or 1) / every)))
    written = []
    for index in range(count):
        at = index * every
        still = out / f"frame-{index + 1:03d}-{int(at)}s.jpg"
        run([FFMPEG, "-hide_banner", "-nostats", "-y", "-ss", f"{at:.3f}", *input_file(path), "-frames:v", "1",
             "-vf", "scale='min(1280,iw)':-2", "-q:v", "4", file_url(still)])
        written.append(str(still))
    return {"frames": written}


def main() -> None:
    # A docstring is None under python -OO: the tool still answers --help.
    parser = argparse.ArgumentParser(description=(__doc__ or "").strip().split("\n")[0] or None)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("probe")
    p.add_argument("file", type=Path)
    c = sub.add_parser("chunk")
    c.add_argument("file", type=Path)
    c.add_argument("--out", type=Path, required=True)
    c.add_argument("--max-seconds", type=int, default=600)
    c.add_argument("--max-bytes", type=int, default=24_000_000)
    k = sub.add_parser("cut")
    k.add_argument("file", type=Path)
    k.add_argument("output", type=Path)
    k.add_argument("--start", required=True)
    k.add_argument("--end", required=True)
    k.add_argument("--exact", action="store_true", help="re-encode, so the cut lands on the exact frame")
    m = sub.add_parser("compress")
    m.add_argument("file", type=Path)
    m.add_argument("output", type=Path)
    m.add_argument("--target-mb", type=float, default=15)
    m.add_argument("--max-height", type=int, default=720)
    f = sub.add_parser("frames")
    f.add_argument("file", type=Path)
    f.add_argument("--out", type=Path, required=True)
    f.add_argument("--every", type=float, default=10)
    f.add_argument("--max", type=int, default=30)
    madevideo.add_parsers(sub)
    args = parser.parse_args()
    if args.command in madevideo.COMMANDS:
        try:
            finish("ok", **madevideo.dispatch(args))
        except subprocess.TimeoutExpired:
            finish("timeout", error="ffmpeg ran past its half hour; make it shorter or smaller")
    if not args.file.is_file():
        finish("unreadable", error=f"no such file: {args.file}")
    try:
        if args.command == "probe":
            finish("ok", **probe(args.file))
        if args.command == "chunk":
            finish("ok", **chunk(args.file, args.out, args.max_seconds, args.max_bytes))
        if args.command == "cut":
            finish("ok", **cut(args.file, args.output, args.start, args.end, args.exact))
        if args.command == "compress":
            finish("ok", **compress(args.file, args.output, args.target_mb, args.max_height))
        if args.command == "frames":
            finish("ok", **frames(args.file, args.out, args.every, args.max))
    except subprocess.TimeoutExpired:
        finish("timeout", error="ffmpeg ran past its hour; run it as a detached job and cut the work smaller")


if __name__ == "__main__":
    main()
