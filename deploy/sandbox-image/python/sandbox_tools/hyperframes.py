"""A HyperFrames composition rendered to a labelled MP4, in the machine, offline (B6; decisions MMV4, MMV5).

    sandbox-video render <project folder> <out.mp4> [--fps 30] [--voice narration.mp3] [--frames png|webm]
    sandbox-video check  <project folder>

HyperFrames (Apache-2.0, github.com/heygen-com/hyperframes) turns an HTML page whose timeline can be
seeked into frames through a headless Chromium. It comes from the read-only `video` bundle at
/opt/sandbox/bundles/video: its own Node 22, the pinned `hyperframes` packages installed with
--ignore-scripts, and a pinned headless shell. A machine without the bundle says so and makes
nothing.

What this driver holds, whatever a model writes:
- It runs `hyperframes render` and nothing else. The CLI's hosted and account commands (cloud,
  lambda, cloudrun, publish, auth, feedback and the rest in `FORBIDDEN`) can never be in its
  command, and its telemetry, update checks, skill installs and auto-installs are switched off by
  their own variables. The machine's network is denied as well.
- HyperFrames' own MP4 path needs libx264, which our LGPL FFmpeg deliberately lacks (HX11), so it
  renders only frames (`png-sequence`, or `webm`) with one worker, and our FFmpeg encodes H.264
  through OpenH264 with the "Made with AI" label burned in and in the comment tag.
- A project may load only its own files: an address to anywhere (a script, a stylesheet, a font from
  a font service) is refused before the render, as is GSAP, whose licence is not ours to use.
- At most 60 s and 1080 x 1920 (the plan's caps, set by the proof run).
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from .common import finish
from .madevideo import FFMPEG, MADE, VIDEO_SECONDS, _bitrate, _probe_json, even, label_filter, open_source

BUNDLE = Path(os.environ.get("SANDBOX_VIDEO_BUNDLE", "/opt/sandbox/bundles/video"))
NODE = BUNDLE / "bin" / "node"
CLI = BUNDLE / "node_modules" / "hyperframes" / "bin" / "hyperframes.mjs"

# Every CLI command that reaches HeyGen, an account, a cloud, the registry or the network.
FORBIDDEN = frozenset(
    {
        "feedback", "cloud", "lambda", "cloudrun", "publish", "auth", "share", "telemetry", "events",
        "upgrade", "update", "add", "catalog", "capture", "tts", "transcribe", "remove-background",
        "browser", "skills", "docs", "init", "preview", "play", "present", "billing", "login", "--docker",
    }
)
QUIET = {
    "HYPERFRAMES_NO_TELEMETRY": "1",
    "DO_NOT_TRACK": "1",
    "HYPERFRAMES_NO_UPDATE_CHECK": "1",
    "HYPERFRAMES_SKIP_UPDATE_CHECK": "1",
    "HYPERFRAMES_SKIP_SKILLS": "1",
    "HYPERFRAMES_NO_AUTO_INSTALL": "1",
    "HYPERFRAMES_NO_OPTIONAL_INSTALL": "1",
    "HYPERFRAMES_NO_CAPTURE_DOTENV": "1",
    "CONTAINER": "true",
    "CI": "1",
}
MAX_WIDTH, MAX_HEIGHT = 1920, 1920
MAX_PIXELS = 1080 * 1920
MAX_PROJECT_BYTES = 200 * 1024 * 1024
TEXT_SUFFIXES = {".html", ".htm", ".css", ".js", ".mjs", ".json", ".svg"}
# An address in a project is refused unless it is an XML namespace, which nothing fetches.
_ADDRESS = re.compile(r"(?i)(?:[a-z][a-z0-9+.-]*:)?//([a-z0-9.-]+\.[a-z]{2,})")
_NAMESPACES = {"www.w3.org"}
_GSAP = re.compile(r"(?i)\bgsap\b|greensock")


def shell_path() -> str:
    try:
        return (BUNDLE / "shell-path").read_text().strip()
    except OSError:
        return ""


def render_command(project: Path, frames: Path, *, fps: int, kind: str) -> list[str]:
    """The one HyperFrames command this driver runs: render, frames only, one worker."""
    if kind not in ("png", "webm"):
        raise ValueError("frames are png or webm")
    command = [
        str(NODE), str(CLI), "render", str(project),
        "--format", "png-sequence" if kind == "png" else "webm",
        "--output", str(frames), "--workers", "1", "--fps", str(fps), "--quiet",
    ]
    guard(command)
    return command


def guard(command: list[str]) -> None:
    """Refuse a command that is not exactly a render, or names anything forbidden."""
    words = command[2:]
    if not words or words[0] != "render":
        raise ValueError("only render")
    if any(word in FORBIDDEN for word in words):
        raise ValueError("a forbidden HyperFrames command")
    if "mp4" in words or "--docker" in words:
        raise ValueError("frames only, never HyperFrames' own MP4 or Docker")


def render_env(home: Path) -> dict[str, str]:
    env = {
        "PATH": f"{NODE.parent}:/opt/ffmpeg/bin:/usr/bin:/bin",
        "HOME": str(home),
        "TMPDIR": str(home),
        "XDG_CONFIG_HOME": str(home / "config"),
        "XDG_CACHE_HOME": str(home / "cache"),
        "HYPERFRAMES_CONFIG_DIR": str(home / "config"),
        "HYPERFRAMES_CACHE_DIR": str(home / "cache"),
        "HYPERFRAMES_FFMPEG_PATH": FFMPEG,
        "HYPERFRAMES_FFPROBE_PATH": "/opt/ffmpeg/bin/ffprobe",
        "LANG": "C.UTF-8",
        **QUIET,
    }
    shell = shell_path()
    if shell:
        env["HYPERFRAMES_BROWSER_PATH"] = shell
        env["PRODUCER_HEADLESS_SHELL_PATH"] = shell
    for name in ("OMP_NUM_THREADS", "SANDBOX_CPUS"):
        if name in os.environ:
            env[name] = os.environ[name]
    return env


def encode_command(frames: Path, kind: str, output: Path, *, fps: int, width: int, height: int, voice: Path | None) -> list[str]:
    """Our FFmpeg: frames to H.264 through OpenH264, the label burned in, the voice under it."""
    source = ["-framerate", str(fps), "-f", "image2", "-pattern_type", "sequence", "-i", str(frames / "frame_%06d.png")] if kind == "png" else ["-i", str(frames)]
    arguments = [FFMPEG, "-nostdin", "-hide_banner", "-nostats", "-loglevel", "error", "-y", "-protocol_whitelist", "file", *source]
    maps = ["-map", "[v]"]
    graph = f"[0:v]scale={width}:{height},setsar=1,{label_filter(height)},format=yuv420p[v]"
    if voice is not None:
        arguments += ["-protocol_whitelist", "file", "-i", str(voice)]
        graph += ";[1:a]aresample=48000,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]"
        maps += ["-map", "[a]", "-c:a", "aac", "-b:a", "128k", "-shortest"]
    return arguments + [
        "-filter_complex", graph, *maps, "-t", f"{VIDEO_SECONDS:.0f}",
        "-c:v", "libopenh264", "-rc_mode", "bitrate", "-b:v", _bitrate(width, height), "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        "-map_metadata", "-1", "-metadata", f"comment={MADE}", str(output),
    ]


def check_project(project: Path) -> dict:
    """What the composition says about itself, after refusing anything that would reach out."""
    try:
        root = project.resolve(strict=True)
    except (OSError, RuntimeError):
        finish("unreadable", error="no such project folder")
    index = root / "index.html"
    if not index.is_file():
        finish("unreadable", error="the project has no index.html")
    total = 0
    for path in root.rglob("*"):
        if path.is_symlink():
            finish("refused", error=f"{path.name} is a link; a project holds its own files")
        if not path.is_file():
            continue
        total += path.stat().st_size
        if total > MAX_PROJECT_BYTES:
            finish("too_large", error="the project is over 200 MB")
        if path.suffix.lower() in TEXT_SUFFIXES:
            text = path.read_text(encoding="utf-8", errors="replace")
            for match in _ADDRESS.finditer(text):
                if match.group(1).lower() not in _NAMESPACES:
                    finish("refused", error=f"{path.name} loads something from {match.group(0)}: a project uses its own files only")
            if _GSAP.search(text):
                finish("refused", error=f"{path.name} uses GSAP: use CSS, the Web Animations API or Anime.js")
    html = index.read_text(encoding="utf-8", errors="replace")

    def attribute(name: str) -> float:
        found = re.search(rf'data-{name}\s*=\s*"([\d.]+)"', html)
        return float(found.group(1)) if found else 0

    width, height, seconds = int(attribute("width")), int(attribute("height")), attribute("duration")
    if width <= 0 or height <= 0:
        finish("unreadable", error="the root composition names no data-width and data-height")
    if width > MAX_WIDTH or height > MAX_HEIGHT or width * height > MAX_PIXELS:
        finish("too_large", error="a made video is at most 1080 x 1920")
    if seconds > VIDEO_SECONDS:
        finish("too_large", error=f"a made video is at most {int(VIDEO_SECONDS)} s")
    return {"width": even(width), "height": even(height), "seconds": seconds or None, "bytes": total}


def render(project: Path, output: Path, *, fps: int, voice_path: Path | None, kind: str) -> dict:
    if not CLI.is_file() or not NODE.is_file() or not shell_path():
        finish("unsupported", error="this machine has no video bundle: make a slideshow with sandbox-media instead")
    if output.suffix.lower() != ".mp4":
        finish("refused", error="the output ends in .mp4")
    info = check_project(project)
    fps = max(12, min(fps, 30))
    output = output.absolute()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="hf-", dir=output.parent) as scratch:
        work = Path(scratch)
        home = work / "home"
        home.mkdir()
        # A copy, so the render's own files never land in the person's project.
        copy = work / "project"
        shutil.copytree(project.resolve(strict=True), copy, symlinks=False)
        frames = work / ("frames" if kind == "png" else "frames.webm")
        started = time.monotonic()
        result = subprocess.run(render_command(copy, frames, fps=fps, kind=kind), capture_output=True, text=True, env=render_env(home), cwd=work, timeout=900)
        render_seconds = time.monotonic() - started
        if result.returncode != 0:
            tail = "\n".join((result.stderr or result.stdout or "").strip().splitlines()[-6:])
            finish("failed", error=f"HyperFrames could not render it: {tail[:800]}")
        voice = open_source(voice_path, work, 0, want="audio").path if voice_path else None
        encode = subprocess.run(encode_command(frames, kind, output, fps=fps, width=info["width"], height=info["height"], voice=voice), capture_output=True, text=True, timeout=900)
        if encode.returncode != 0:
            finish("failed", error=f"ffmpeg could not encode it: {(encode.stderr or '')[-500:]}")
    data = _probe_json(output)
    seconds = float(data.get("format", {}).get("duration") or 0)
    return {
        "output": str(output), "seconds": round(seconds, 3), "width": info["width"], "height": info["height"],
        "mb": round(output.stat().st_size / 1048576, 2), "render_seconds": round(render_seconds, 1),
        "label": MADE, "caption": f"{MADE}.",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").strip().split("\n")[0] or None)
    sub = parser.add_subparsers(dest="command", required=True)
    r = sub.add_parser("render")
    r.add_argument("project", type=Path)
    r.add_argument("output", type=Path)
    r.add_argument("--fps", type=int, default=30)
    r.add_argument("--voice", type=Path)
    r.add_argument("--frames", choices=("png", "webm"), default="png")
    c = sub.add_parser("check")
    c.add_argument("project", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "check":
            finish("ok", **check_project(args.project))
        finish("ok", **render(args.project, args.output, fps=args.fps, voice_path=args.voice, kind=args.frames))
    except subprocess.TimeoutExpired:
        finish("timeout", error="the render ran past 15 minutes")


if __name__ == "__main__":
    main()

