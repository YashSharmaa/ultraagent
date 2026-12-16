"""Made video and GIFs with the LGPL FFmpeg build (the files-and-media round, B6; decisions MMV1 to MMV6).

    sandbox-media gif        <clip or photos...> <out.gif>  [--start 0] [--seconds 10] [--each 1.0]
    sandbox-media animation  <clip or photos...> <out.mp4>  [--start 0] [--seconds 10] [--each 1.0]
    sandbox-media srt-burn   <video> <captions.srt|.vtt> <out.mp4>
    sandbox-media reframe    <video> <out.mp4> [--size 1080x1920] [--mode crop|blur]
    sandbox-media loudnorm   <audio or video> <out> [--target -16]
    sandbox-media denoise    <audio or video> <out> [--strength 12]
    sandbox-media slideshow  <photos...> <out.mp4> [--voice v.mp3] [--music m.mp3] [--captions c.srt]
                             [--effect fx.mp3@<start s>]... [--ambience fx.mp3]... [--size 1080x1920] [--each 3]
    sandbox-media bed        <voice.mp3> <music.mp3> <out.mp3>

Sound under a made video or a narration (the sound round, SNB): each sound is set its own distance
under the voice's measured loudness (SNY1), the music bed ducks under the voice (a sidechain
compressor keyed on it), an ambience loops through one seamless cycle (its end
crossfaded into its start), a one-off effect lands at its photo's start with short fades, the bed
and the ambience fade out over the last second, and the mix is brought to -16 LUFS. A sound input
this cannot read is left out and named in the result (`left_out`); the voice and the photos stay
required.

Every picture this makes carries a visible label burned into its corner, and every file the
comment tag: "Made with AI" for a thing we made (a GIF, an animation, a slideshow), "Edited with AI"
for someone's own footage we changed (captions burned in, reframed, its sound fixed). That is the
synthetic-media rule (VS3), so no command here leaves it out (tests/media/made-video-commands).

Files people send are untrusted. Each input is opened under a fixed name in a private folder, so a
name can never be an option, a protocol, a `%d` picture pattern or a filter's argument; only local
files are read (`-protocol_whitelist file`); the demuxer the probe found is named again for the
decode, from a short list; a picture's size is read from its header and refused past 50 million
pixels before anything decodes it; a caption file is parsed by us and written again as plain SRT,
so a tag that would restyle or move the text never reaches libass; and every output has a cap.
"""

from __future__ import annotations

import json
import math
import re
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from .common import finish

FFMPEG = "/opt/ffmpeg/bin/ffmpeg"
FFPROBE = "/opt/ffmpeg/bin/ffprobe"

MADE = "Made with AI"
EDITED = "Edited with AI"
# A monospaced face, whose capital I has bars, so "AI" never reads as "Al" (to a reader or to OCR).
LABEL_FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
CAPTION_FONT = "Noto Sans"

# The plan's caps (section 2.6). A GIF: 10 s, 480 px, 15 MB. A silent animation for sendAnimation:
# 50 MB. A made video: 60 s and 1080 x 1920. Someone's own footage we edit: 10 minutes.
GIF_SECONDS = 10.0
GIF_WIDTH = 480
GIF_BYTES = 15 * 1024 * 1024
ANIMATION_SECONDS = 30.0
ANIMATION_BYTES = 50 * 1024 * 1024
VIDEO_SECONDS = 60.0
EDIT_SECONDS = 600.0
MAX_SIDE = 1920
MAX_PHOTOS = 30
MAX_PICTURE_PIXELS = 50_000_000
MAX_VIDEO_PIXELS = 4096 * 4096
MAX_INPUT_BYTES = 2 * 1024 * 1024 * 1024
MAX_CAPTION_BYTES = 1024 * 1024
MAX_CUES = 5000
ALLOC = "536870912"

# The demuxers a probe may name, each named again for the decode (the first of FFmpeg's list).
PICTURE_DEMUXERS = {"png_pipe", "jpeg_pipe", "webp_pipe", "bmp_pipe", "tiff_pipe", "image2", "gif"}
MEDIA_DEMUXERS = {"mov", "matroska", "avi", "gif", "mpegts", "flv", "ogg", "mp3", "wav", "flac", "aac", "webm"}

# Sound under a made video or a narration (SNB). Four sound inputs at most beside the voice and the
# bed; the bed ducks by a sidechain compressor keyed on the voice; an ambience's end is crossfaded
# into its start over XFADE seconds; a one-off effect fades in and out over EFFECT_FADE.
MAX_EFFECTS = 4
BED_SECONDS = 600.0
RATE = 48000
XFADE = 0.3
FADE_OUT = 1.0
EFFECT_FADE = 0.03
DUCK = "sidechaincompress=threshold=0.02:ratio=8:attack=20:release=400"
# How far under the voice's own loudness each sound sits before the duck takes the bed and an
# ambience further down while it speaks (the verifier, SNY1): a vendor's song is mastered about
# 10 dB louder than a narration, so a fixed gain left the bed level with the voice. Measured on
# each file (EBU R128), never assumed; one that cannot be measured gets UNMEASURED_DB.
UNDER_VOICE = {"bed": 10.0, "ambience": 12.0, "effect": 6.0}
UNMEASURED_DB = -14.0
_EFFECT = re.compile(r"(\d{1,3}(?:\.\d{1,3})?)")

AUDIO_OUT = {".mp3": ["-c:a", "libmp3lame", "-b:a", "160k"], ".m4a": ["-c:a", "aac", "-b:a", "160k"], ".wav": ["-c:a", "pcm_s16le"]}


@dataclass(frozen=True)
class Source:
    """An input, opened under a fixed name, with what its header says."""

    path: Path
    demuxer: str
    seconds: float
    width: int = 0
    height: int = 0
    audio: bool = False
    video: bool = False
    picture: bool = False


# ---------------------------------------------------------------------------------------------
# Reading inputs defensively


class Refused(Exception):
    """An input refused, for a caller that leaves it out rather than stopping (a sound under a video)."""

    def __init__(self, outcome: str, error: str):
        super().__init__(error)
        self.outcome = outcome
        self.error = error


def _refuse(outcome: str, error: str, soft: bool):
    if soft:
        raise Refused(outcome, error)
    finish(outcome, error=error)


def _probe_json(path: Path, demuxer: str | None = None, *, soft: bool = False) -> dict:
    arguments = [FFPROBE, "-v", "error", "-protocol_whitelist", "file"]
    if demuxer:
        arguments += ["-f", demuxer]
    arguments += ["-print_format", "json", "-show_format", "-show_streams", str(path)]
    result = subprocess.run(arguments, capture_output=True, text=True, timeout=120)
    if result.returncode != 0:
        _refuse("unreadable", "it is not a picture, video or sound this can read", soft)
    return json.loads(result.stdout or "{}")


def open_source(original: Path, folder: Path, index: int, *, want: str, soft: bool = False) -> Source:
    """Open one input under a fixed name in `folder`; `want` is picture, video, audio or media.

    With `soft`, a refusal raises `Refused` instead of finishing the job, so the caller can leave
    that one input out; every check is the same either way.
    """
    try:
        real = original.resolve(strict=True)
    except (OSError, RuntimeError):
        _refuse("unreadable", f"no such file: {original.name}", soft)
    if not real.is_file():
        _refuse("unreadable", f"not a file: {original.name}", soft)
    if real.stat().st_size > MAX_INPUT_BYTES:
        _refuse("too_large", "an input is over 2 GB", soft)
    staged = folder / f"in-{index:02d}"
    staged.symlink_to(real)
    data = _probe_json(staged, soft=soft)
    demuxer = (data.get("format", {}).get("format_name") or "").split(",")[0]
    allowed = PICTURE_DEMUXERS if want == "picture" else MEDIA_DEMUXERS | PICTURE_DEMUXERS
    if demuxer not in allowed:
        _refuse("unsupported", f"{original.name} is a {demuxer or 'file'} this does not read", soft)
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = any(s.get("codec_type") == "audio" for s in streams)
    width = int((video or {}).get("width") or 0)
    height = int((video or {}).get("height") or 0)
    picture = demuxer in PICTURE_DEMUXERS and demuxer != "gif"
    if video is not None and width * height > (MAX_PICTURE_PIXELS if picture else MAX_VIDEO_PIXELS):
        _refuse("too_large", f"{original.name} is {width} x {height} pixels, past the limit", soft)
    seconds = float(data.get("format", {}).get("duration") or 0)
    if want == "picture" and not picture:
        _refuse("unsupported", f"{original.name} is not a photo", soft)
    if want == "video" and (video is None or picture):
        _refuse("unsupported", f"{original.name} has no moving picture", soft)
    if want == "audio" and not audio:
        _refuse("unsupported", f"{original.name} has no sound", soft)
    if video is not None and (width <= 0 or height <= 0):
        _refuse("unreadable", f"{original.name} has no picture size", soft)
    return Source(staged, demuxer, seconds, width, height, audio, video is not None, picture)


def input_args(source: Source, *, loop_seconds: float | None = None, start: float = 0, seconds: float | None = None) -> list[str]:
    arguments = ["-protocol_whitelist", "file"]
    if loop_seconds is not None:
        arguments += ["-loop", "1", "-t", f"{loop_seconds:.3f}"]
    if start > 0:
        arguments += ["-ss", f"{start:.3f}"]
    if seconds is not None:
        arguments += ["-t", f"{seconds:.3f}"]
    return arguments + ["-f", source.demuxer, "-i", str(source.path)]


# ---------------------------------------------------------------------------------------------
# Captions: parsed by us, written again plain

_TIME = re.compile(r"(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})")
_TAG = re.compile(r"\{[^}]*\}|<[^>]*>")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f‎‏‪-‮⁦-⁩]")


def _ms(match: re.Match) -> int:
    hours, minutes, seconds, fraction = match.groups()
    return ((int(hours or 0) * 60 + int(minutes)) * 60 + int(seconds)) * 1000 + int(fraction.ljust(3, "0")[:3])


def parse_captions(text: str) -> list[tuple[int, int, str]]:
    """SRT or WebVTT to (start ms, end ms, plain text); tags and controls taken out, times checked."""
    cues: list[tuple[int, int, str]] = []
    for block in re.split(r"\r?\n\s*\r?\n", text.replace("﻿", "")):
        lines = [line for line in block.splitlines() if line.strip()]
        timing = next((i for i, line in enumerate(lines) if "-->" in line), None)
        if timing is None:
            continue
        left, _, right = lines[timing].partition("-->")
        start, end = _TIME.search(left), _TIME.search(right)
        if not start or not end:
            continue
        begin, finish_ms = _ms(start), _ms(end)
        if finish_ms <= begin or finish_ms > 6 * 3600 * 1000:
            continue
        words = " ".join(_CONTROL.sub("", _TAG.sub("", line)).replace("\\N", " ").replace("\\n", " ") for line in lines[timing + 1:])
        words = re.sub(r"\s+", " ", words).replace("-->", "->").strip()[:300]
        if words:
            cues.append((begin, finish_ms, words))
        if len(cues) >= MAX_CUES:
            break
    return sorted(cues)


def _stamp(ms: int) -> str:
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def write_captions(original: Path, target: Path) -> int:
    try:
        if original.resolve(strict=True).stat().st_size > MAX_CAPTION_BYTES:
            finish("too_large", error="the caption file is over 1 MB")
        text = original.resolve(strict=True).read_text(encoding="utf-8", errors="replace")
    except (OSError, RuntimeError):
        finish("unreadable", error=f"no such file: {original.name}")
    cues = parse_captions(text)
    if not cues:
        finish("unreadable", error="the caption file has no cue this can read")
    body = "\n".join(f"{i}\n{_stamp(a)} --> {_stamp(b)}\n{words}\n" for i, (a, b, words) in enumerate(cues, start=1))
    target.write_text(body, encoding="utf-8")
    return len(cues)


# ---------------------------------------------------------------------------------------------
# The filters every command shares


def label_filter(height: int, words: str = MADE) -> str:
    """The visible label, top right, sized to the picture; the text is ours, never expanded."""
    if words not in (MADE, EDITED):
        raise ValueError("the label is one of ours")
    size = max(12, round(height / 40))
    margin = max(6, round(height / 60))
    return (
        f"drawtext=fontfile={LABEL_FONT}:text='{words}':expansion=none:fontsize={size}"
        f":fontcolor=white:box=1:boxcolor=black:boxborderw={max(6, size // 2)}"
        f":x=w-tw-{margin}:y={margin}"
    )


def caption_filter(path: Path, height: int, portrait: bool = True) -> str:
    # libass sizes SRT text against a 288-line frame: 9 there is about 1/32 of the picture's height.
    style = f"FontName={CAPTION_FONT},FontSize={9 if portrait else 14},Outline=1.2,Shadow=0,BorderStyle=1,MarginV={18 if height > 1000 else 14},WrapStyle=0"
    return f"subtitles=filename={path}:force_style='{style}'"


def even(value: float) -> int:
    return max(2, int(value) // 2 * 2)


def parse_size(text: str) -> tuple[int, int]:
    match = re.fullmatch(r"(\d{2,4})x(\d{2,4})", text)
    if not match:
        finish("refused", error="a size is WIDTHxHEIGHT, such as 1080x1920")
    width, height = even(int(match.group(1))), even(int(match.group(2)))
    if max(width, height) > MAX_SIDE or min(width, height) < 64:
        finish("too_large", error=f"a made video is at most {MAX_SIDE} pixels on its long side")
    return width, height


def video_out(bitrate: str, words: str) -> list[str]:
    return [
        # OpenH264's default rate control is by quality and overshoots a target; by bitrate it holds.
        "-c:v", "libopenh264", "-rc_mode", "bitrate", "-b:v", bitrate, "-maxrate", bitrate, "-pix_fmt", "yuv420p",
        "-movflags", "+faststart", "-metadata", f"comment={words}", "-map_metadata", "-1",
    ]


def base() -> list[str]:
    return [FFMPEG, "-nostdin", "-hide_banner", "-nostats", "-loglevel", "error", "-y", "-max_alloc", ALLOC]


# ---------------------------------------------------------------------------------------------
# The commands, as pure argument lists (tests read them)


def _frames_from(sources: list[Source], *, width: int, height: int | None, fps: int, start: float, seconds: float, each: float) -> tuple[list[str], str, int]:
    """Inputs and the filter chain to a scaled, labelled `[v]`, from one clip or several photos."""
    arguments: list[str] = []
    if len(sources) == 1 and not sources[0].picture:
        clip = sources[0]
        out_height = even(clip.height * width / clip.width) if height is None else height
        arguments += input_args(clip, start=start, seconds=seconds)
        chain = f"[0:v]fps={fps},scale={width}:{out_height}:flags=lanczos,setsar=1,{label_filter(out_height)}[v]"
        return arguments, chain, out_height
    first = sources[0]
    out_height = even(first.height * width / first.width) if height is None else height
    parts = []
    for index, photo in enumerate(sources):
        arguments += input_args(photo, loop_seconds=each)
        parts.append(
            f"[{index}:v]fps={fps},scale={width}:{out_height}:force_original_aspect_ratio=decrease:flags=lanczos,"
            f"pad={width}:{out_height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=rgb24[p{index}]"
        )
    joined = "".join(f"[p{i}]" for i in range(len(sources)))
    chain = ";".join(parts) + f";{joined}concat=n={len(sources)}:v=1:a=0,{label_filter(out_height)}[v]"
    return arguments, chain, out_height


def gif_command(sources: list[Source], output: Path, *, fps: int, width: int, start: float, seconds: float, each: float) -> list[str]:
    arguments, chain, _ = _frames_from(sources, width=width, height=None, fps=fps, start=start, seconds=seconds, each=each)
    palette = "[v]split[a][b];[a]palettegen=stats_mode=diff:max_colors=200[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle[g]"
    return base() + arguments + ["-filter_complex", f"{chain};{palette}", "-map", "[g]", "-t", f"{seconds:.3f}", "-loop", "0", "-f", "gif", str(output)]


def animation_command(sources: list[Source], output: Path, *, fps: int, width: int, start: float, seconds: float, each: float) -> list[str]:
    arguments, chain, _ = _frames_from(sources, width=even(width), height=None, fps=fps, start=start, seconds=seconds, each=each)
    return base() + arguments + [
        "-filter_complex", f"{chain};[v]format=yuv420p[o]", "-map", "[o]", "-an", "-sn", "-dn", "-t", f"{seconds:.3f}",
        *video_out("2M", MADE), "-fs", str(ANIMATION_BYTES), str(output),
    ]


def burn_command(video: Source, captions: Path, output: Path) -> list[str]:
    width, height = even(video.width), even(video.height)
    chain = f"[0:v]scale={width}:{height},setsar=1,{caption_filter(captions, height, height > width)},{label_filter(height, EDITED)},format=yuv420p[v]"
    return base() + input_args(video, seconds=EDIT_SECONDS) + [
        "-filter_complex", chain, "-map", "[v]", "-map", "0:a?", *video_out(_bitrate(width, height), EDITED),
        "-c:a", "aac", "-b:a", "128k", str(output),
    ]


def reframe_command(video: Source, output: Path, *, width: int, height: int, mode: str) -> list[str]:
    fill = f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}"
    if mode == "crop":
        chain = f"[0:v]{fill},setsar=1,{label_filter(height, EDITED)},format=yuv420p[v]"
    else:
        chain = (
            f"[0:v]split[bg][fg];[bg]{fill},gblur=sigma=30[b];"
            f"[fg]scale={width}:{height}:force_original_aspect_ratio=decrease[f];"
            f"[b][f]overlay=(W-w)/2:(H-h)/2,setsar=1,{label_filter(height, EDITED)},format=yuv420p[v]"
        )
    return base() + input_args(video, seconds=EDIT_SECONDS) + [
        "-filter_complex", chain, "-map", "[v]", "-map", "0:a?", *video_out(_bitrate(width, height), EDITED),
        "-c:a", "aac", "-b:a", "128k", str(output),
    ]


def _bitrate(width: int, height: int) -> str:
    # About 2 Mb/s at 1080 x 1920; OpenH264 runs over on busy pictures, so the lane measures it.
    return f"{min(2000, max(600, round(width * height * 30 * 0.032 / 1000)))}k"


def _audio_job(source: Source, output: Path, audio_filter: str, words: str) -> list[str]:
    """One sound filter over a recording or a video; a video keeps its picture, with the label."""
    suffix = output.suffix.lower()
    arguments = base() + input_args(source, seconds=EDIT_SECONDS)
    if source.video and not source.picture and suffix == ".mp4":
        width, height = even(source.width), even(source.height)
        return arguments + [
            "-filter_complex", f"[0:v]scale={width}:{height},setsar=1,{label_filter(height, words)},format=yuv420p[v];[0:a]{audio_filter}[a]",
            "-map", "[v]", "-map", "[a]", *video_out(_bitrate(width, height), words), "-c:a", "aac", "-b:a", "160k", str(output),
        ]
    if suffix not in AUDIO_OUT:
        finish("refused", error="the output is .mp3, .m4a or .wav (or .mp4 for a video)")
    return arguments + ["-vn", "-af", audio_filter, *AUDIO_OUT[suffix], "-map_metadata", "-1", "-metadata", f"comment={words}", str(output)]


def loudnorm_measure_command(source: Source, target: float) -> list[str]:
    return [FFMPEG, "-nostdin", "-hide_banner", "-nostats", "-max_alloc", ALLOC] + input_args(source, seconds=EDIT_SECONDS) + [
        "-vn", "-af", f"loudnorm=I={target}:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-",
    ]


def loudnorm_command(source: Source, output: Path, target: float, measured: dict) -> list[str]:
    keys = ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")
    values = {key: float(measured[key]) for key in keys}
    audio = (
        f"loudnorm=I={target}:TP=-1.5:LRA=11:measured_I={values['input_i']}:measured_TP={values['input_tp']}"
        f":measured_LRA={values['input_lra']}:measured_thresh={values['input_thresh']}:offset={values['target_offset']}"
        ":linear=true,aresample=48000"
    )
    return _audio_job(source, output, audio, EDITED)


def denoise_command(source: Source, output: Path, strength: float) -> list[str]:
    return _audio_job(source, output, f"highpass=f=70,afftdn=nr={strength:g}:nf=-40:tn=1,aresample=48000", EDITED)


def _ambience_cycle(index: int, n: int, clip: Source, seconds: float) -> str:
    """An ambience looped under `seconds` through one seamless cycle, to `[c{n}]`.

    Neither `aloop` nor `-stream_loop` crossfades, so a clip not made to loop would click at every
    join. The cycle is the clip's tail crossfaded into its head, then the clip between them: its
    last sample runs on into the tail's first, so every repeat joins where the clip itself is
    continuous. Cut in samples, so the cycle `aloop` repeats is exactly as long as `size` says.
    """
    fmt = f"[{index}:a]aresample={RATE},aformat=sample_fmts=fltp:channel_layouts=stereo"
    fade = round(XFADE * RATE)
    # A little short of the end the probe gives, since a header's length can run past the samples.
    end = math.floor(max(0.0, clip.seconds - 0.05) * RATE)
    if end <= 2 * fade + RATE // 10:
        # Too short to cut a cycle from: repeated as it is.
        return f"{fmt},aloop=loop=-1:size={max(1, end or RATE)},atrim=end={seconds:.3f}[c{n}]"
    return (
        f"{fmt},asplit=3[x{n}a][x{n}b][x{n}c];"
        f"[x{n}a]atrim=start_sample={end - fade}:end_sample={end},asetpts=N/SR/TB[t{n}];"
        f"[x{n}b]atrim=end_sample={fade},asetpts=N/SR/TB[h{n}];"
        f"[t{n}][h{n}]acrossfade=d={XFADE}[j{n}];"
        f"[x{n}c]atrim=start_sample={fade}:end_sample={end - fade},asetpts=N/SR/TB[m{n}];"
        f"[j{n}][m{n}]concat=n=2:v=0:a=1,aloop=loop=-1:size={end - fade},atrim=end={seconds:.3f}[c{n}]"
    )


def sound_mix(
    first: int, *, seconds: float, voice: Source | None, music: Source | None,
    ambience: list[Source] = (), effects: list[tuple[Source, float]] = (), gains: dict[Path, float] | None = None,
) -> tuple[list[str], str]:
    """The inputs and the graph to `[a]` that every voice-and-sound mix here shares.

    The voice is the clock: the mix ends when it does. The bed sits 10 dB under the voice's measured
    loudness (0.5 where nothing was measured) and ducks under the
    voice (a sidechain compressor keyed on it), or plays at 0.8 with no voice; an ambience loops
    through its seamless cycle at 0.4, ducked the same way; both fade out over the last second. A
    one-off effect starts at its time with 30 ms fades at 0.7, not ducked (it marks a photo), and is cut at the end. Then
    one `amix` with no normalising, and loudnorm to -16 LUFS. With a voice alone, the graph is the
    voice to loudnorm, as before there was sound. Where `gains` has a sound's level (`levels_under`,
    measured against the voice), that replaces its fixed volume (SNY1).
    """
    gains = gains or {}

    def level(source: Source, fixed: float) -> str:
        return f"volume={gains[source.path]:.2f}dB" if source.path in gains else f"volume={fixed}"

    if len(ambience) + len(effects) > MAX_EFFECTS:
        finish("refused", error=f"at most {MAX_EFFECTS} sound effects and ambiences")
    arguments: list[str] = []
    parts: list[str] = []
    at = first
    end = f"{seconds:.3f}"
    fade_at = f"{max(0.0, seconds - FADE_OUT):.3f}"
    voice_at = None
    if voice is not None:
        arguments += input_args(voice, seconds=seconds)
        voice_at = at
        at += 1
    ducked: list[str] = []
    if music is not None:
        arguments += ["-stream_loop", "-1"] + input_args(music)
        parts.append(
            f"[{at}:a]aresample={RATE},aformat=channel_layouts=stereo,atrim=end={end},"
            f"{level(music, 0.5 if voice is not None else 0.8)}[bed]"
        )
        ducked.append("bed")
        at += 1
    for n, clip in enumerate(ambience):
        arguments += input_args(clip)
        parts.append(_ambience_cycle(at, n, clip, seconds))
        parts.append(f"[c{n}]{level(clip, 0.4)}[amb{n}]")
        ducked.append(f"amb{n}")
        at += 1
    hits: list[str] = []
    for n, (clip, start) in enumerate(effects):
        if start >= seconds:
            continue
        arguments += input_args(clip)
        length = min(clip.seconds if clip.seconds > 0 else seconds, seconds - start)
        delay = round(start * 1000)
        parts.append(
            f"[{at}:a]aresample={RATE},aformat=channel_layouts=stereo,atrim=end={length:.3f},"
            f"afade=t=in:d={EFFECT_FADE},afade=t=out:st={max(0.0, length - EFFECT_FADE):.3f}:d={EFFECT_FADE},"
            f"{level(clip, 0.7)},adelay={delay}|{delay}[fx{n}]"
        )
        hits.append(f"fx{n}")
        at += 1
    loud = "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]"
    if voice_at is not None and not ducked and not hits:
        return arguments, f"[{voice_at}:a]aresample=48000,aformat=channel_layouts=stereo[a0];[a0]{loud}"
    mix: list[str] = []
    if voice_at is not None:
        keys = "".join(f"[k{i}]" for i in range(len(ducked)))
        split = f",asplit={len(ducked) + 1}[a0]{keys}" if ducked else "[a0]"
        parts.insert(0, f"[{voice_at}:a]aresample={RATE},aformat=channel_layouts=stereo{split}")
        mix.append("[a0]")
    else:
        # Silence as long as the video, as the clock the mix ends on.
        parts.append(f"anullsrc=r={RATE}:cl=stereo,atrim=end={end}[a0]")
        mix.append("[a0]")
    for i, label in enumerate(ducked):
        duck = f"[{label}][k{i}]{DUCK}," if voice_at is not None else f"[{label}]"
        parts.append(f"{duck}afade=t=out:st={fade_at}:d={FADE_OUT}[{label}o]")
        mix.append(f"[{label}o]")
    mix += [f"[{label}]" for label in hits]
    parts.append(f"{''.join(mix)}amix=inputs={len(mix)}:duration=first:dropout_transition=0:normalize=0,{loud}")
    return arguments, ";".join(parts)


def integrated_lufs(source: Source) -> float | None:
    """A file's integrated loudness (EBU R128), or None where it cannot be read or is silent."""
    arguments = [FFMPEG, "-nostdin", "-hide_banner", "-nostats", "-max_alloc", ALLOC] + input_args(source, seconds=EDIT_SECONDS) + [
        "-vn", "-af", "ebur128", "-f", "null", "-",
    ]
    try:
        measured = subprocess.run(arguments, capture_output=True, text=True, timeout=600)
    except subprocess.TimeoutExpired:
        return None
    found = re.findall(r"I:\s+(-?\d+(?:\.\d+)?) LUFS", measured.stderr or "")
    if measured.returncode != 0 or not found:
        return None
    value = float(found[-1])
    return value if math.isfinite(value) and value > -70 else None


def levels_under(
    voice: Source | None, *, music: Source | None, ambience: list[Source] = (), effects: list[tuple[Source, float]] = (),
) -> dict[Path, float]:
    """The gain, in dB, that sets each sound its own distance under the voice (SNY1); none with no voice."""
    if voice is None:
        return {}
    spoken = integrated_lufs(voice)
    gains: dict[Path, float] = {}
    for source, kind in [(music, "bed")] + [(clip, "ambience") for clip in ambience] + [(clip, "effect") for clip, _ in effects]:
        if source is None:
            continue
        own = integrated_lufs(source) if spoken is not None else None
        gains[source.path] = UNMEASURED_DB if own is None else max(-40.0, min(6.0, spoken - UNDER_VOICE[kind] - own))
    return gains


def bed_command(voice: Source, music: Source, output: Path, *, seconds: float, gains: dict[Path, float] | None = None) -> list[str]:
    """A narration with a soft bed under it, as one MP3: the slideshow's own duck and loudness."""
    arguments, graph = sound_mix(0, seconds=seconds, voice=voice, music=music, gains=gains)
    return base() + arguments + [
        "-filter_complex", graph, "-map", "[a]", "-t", f"{seconds:.3f}", *AUDIO_OUT[".mp3"],
        "-map_metadata", "-1", "-metadata", f"comment={MADE}", str(output),
    ]


def slideshow_command(
    photos: list[Source], output: Path, *, width: int, height: int, seconds: float, fps: int,
    voice: Source | None, music: Source | None, captions: Path | None,
    ambience: list[Source] = (), effects: list[tuple[Source, float]] = (), gains: dict[Path, float] | None = None,
) -> list[str]:
    """Photos with a slow zoom (zoompan), captions, the label, and a voice and sound mixed to -16 LUFS."""
    each = seconds / len(photos)
    frames = math.ceil(each * fps) + 1
    rate = 0.12 / frames
    arguments: list[str] = []
    parts = []
    big_w, big_h = even(width * 1.5), even(height * 1.5)
    for index, photo in enumerate(photos):
        arguments += input_args(photo)
        zoom = f"min(1+{rate:.6f}*on,1.12)" if index % 2 == 0 else f"max(1.12-{rate:.6f}*on,1)"
        parts.append(
            f"[{index}:v]scale={big_w}:{big_h}:force_original_aspect_ratio=increase,crop={big_w}:{big_h},setsar=1,"
            f"zoompan=z='{zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps},"
            f"trim=end_frame={frames - 1},setpts=PTS-STARTPTS[p{index}]"
        )
    joined = "".join(f"[p{i}]" for i in range(len(photos)))
    video = f"{joined}concat=n={len(photos)}:v=1:a=0,setsar=1"
    if captions is not None:
        video += f",{caption_filter(captions, height, height > width)}"
    video += f",{label_filter(height)},format=yuv420p[v]"
    graph = ";".join(parts) + ";" + video
    maps = ["-map", "[v]"]
    if voice is not None or music is not None or ambience or effects:
        sound_arguments, sound_graph = sound_mix(
            len(photos), seconds=seconds, voice=voice, music=music, ambience=list(ambience), effects=list(effects),
            gains=gains,
        )
        arguments += sound_arguments
        graph += ";" + sound_graph
        maps += ["-map", "[a]", "-c:a", "aac", "-b:a", "128k"]
    return base() + arguments + ["-filter_complex", graph, *maps, "-t", f"{seconds:.3f}", *video_out(_bitrate(width, height), MADE), str(output)]


# ---------------------------------------------------------------------------------------------
# Running them


def _run(arguments: list[str], timeout: int = 1800) -> subprocess.CompletedProcess:
    result = subprocess.run(arguments, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        tail = "\n".join((result.stderr or "").strip().splitlines()[-4:])
        finish("failed", error=f"ffmpeg could not make it: {tail[:500]}")
    return result


def _result(output: Path, words: str) -> dict:
    data = _probe_json(output)
    fmt = data.get("format", {})
    video = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), {})
    frames = int(video.get("nb_frames") or 0) or None
    return {
        "output": str(output),
        "seconds": round(float(fmt.get("duration") or 0), 3),
        "mb": round(int(fmt.get("size") or 0) / 1048576, 2),
        "streams": [s.get("codec_name") for s in data.get("streams", [])],
        **({"width": video.get("width"), "height": video.get("height")} if video else {}),
        **({"frames": frames} if frames else {}),
        "label": words,
        "caption": f"{words}." if words == MADE else f"{words}: your own {'footage' if video else 'recording'}, changed as asked.",
    }


def _sources(files: list[Path], folder: Path, want: str) -> list[Source]:
    if not files:
        finish("refused", error="give a clip or at least two photos")
    if len(files) > MAX_PHOTOS:
        finish("too_large", error=f"at most {MAX_PHOTOS} photos")
    sources = [open_source(path, folder, index, want="media") for index, path in enumerate(files)]
    if len(sources) > 1 and not all(s.picture for s in sources):
        finish("refused", error="give one clip, or photos only")
    if len(sources) == 1 and sources[0].picture:
        finish("refused", error="a GIF needs a clip or at least two photos")
    if want == "picture" and not all(s.picture for s in sources):
        finish("refused", error="photos only")
    return sources


def make_gif(files: list[Path], output: Path, start: float, seconds: float, each: float) -> dict:
    with tempfile.TemporaryDirectory(prefix="gif-") as scratch:
        sources = _sources(files, Path(scratch), "media")
        length = _length(sources, start, seconds, each, GIF_SECONDS)
        for fps, width in ((15, 480), (12, 400), (10, 320), (8, 240)):
            width = min(width, GIF_WIDTH, even(sources[0].width))
            _run(gif_command(sources, output, fps=fps, width=width, start=start, seconds=length, each=each))
            if output.stat().st_size <= GIF_BYTES:
                return {**_result(output, MADE), "fps": fps}
        output.unlink(missing_ok=True)
        finish("too_large", error="even at 240 px and 8 frames a second it is over 15 MB: send it as a video")


def make_animation(files: list[Path], output: Path, start: float, seconds: float, each: float) -> dict:
    with tempfile.TemporaryDirectory(prefix="anim-") as scratch:
        sources = _sources(files, Path(scratch), "media")
        length = _length(sources, start, seconds, each, ANIMATION_SECONDS)
        width = min(720, even(sources[0].width))
        _run(animation_command(sources, output, fps=25, width=width, start=start, seconds=length, each=each))
        if output.stat().st_size >= ANIMATION_BYTES:
            output.unlink(missing_ok=True)
            finish("too_large", error="it is over 50 MB")
        return _result(output, MADE)


def _length(sources: list[Source], start: float, seconds: float, each: float, cap: float) -> float:
    if len(sources) > 1:
        each = max(0.2, min(each, 5.0))
        return min(cap, each * len(sources))
    available = max(0.0, sources[0].seconds - start) if sources[0].seconds > 0 else seconds
    length = min(cap, seconds, available or seconds)
    if length <= 0:
        finish("refused", error="the start is past the end of the clip")
    return length


def burn(video_path: Path, captions_path: Path, output: Path) -> dict:
    with tempfile.TemporaryDirectory(prefix="burn-") as scratch:
        folder = Path(scratch)
        video = open_source(video_path, folder, 0, want="video")
        cues = write_captions(captions_path, folder / "captions.srt")
        _run(burn_command(video, folder / "captions.srt", output))
        return {**_result(output, EDITED), "cues": cues, "cut_at_seconds": EDIT_SECONDS if video.seconds > EDIT_SECONDS else None}


def reframe(video_path: Path, output: Path, size: str, mode: str) -> dict:
    width, height = parse_size(size)
    with tempfile.TemporaryDirectory(prefix="reframe-") as scratch:
        video = open_source(video_path, Path(scratch), 0, want="video")
        _run(reframe_command(video, output, width=width, height=height, mode=mode))
        return _result(output, EDITED)


def loudness(path: Path, output: Path, target: float) -> dict:
    if not -30 <= target <= -9:
        finish("refused", error="a loudness target is between -30 and -9 LUFS")
    with tempfile.TemporaryDirectory(prefix="loud-") as scratch:
        source = open_source(path, Path(scratch), 0, want="audio")
        measured = subprocess.run(loudnorm_measure_command(source, target), capture_output=True, text=True, timeout=1800)
        found = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", measured.stderr or "")
        if measured.returncode != 0 or not found:
            finish("unreadable", error="its loudness could not be measured")
        stats = json.loads(found.group(0))
        if not math.isfinite(float(stats["input_i"])):
            finish("unreadable", error="it is silent")
        _run(loudnorm_command(source, output, target, stats))
        return {**_result(output, EDITED), "measured_lufs": float(stats["input_i"]), "target_lufs": target}


def denoise(path: Path, output: Path, strength: float) -> dict:
    strength = max(1.0, min(strength, 40.0))
    with tempfile.TemporaryDirectory(prefix="denoise-") as scratch:
        source = open_source(path, Path(scratch), 0, want="audio")
        _run(denoise_command(source, output, strength))
        return {**_result(output, EDITED), "strength_db": strength}


def parse_effect(text: str) -> tuple[Path, float]:
    """`<file>@<start seconds>`, the start as a plain number our own code wrote."""
    path, at, start = text.rpartition("@")
    if not at or not path or not _EFFECT.fullmatch(start):
        finish("refused", error="an effect is <file>@<start seconds>, such as fx-01.mp3@4.200")
    return Path(path), float(start)


def _sound_inputs(
    folder: Path, *, music: Path | None, ambience: list[Path], effects: list[tuple[Path, float]],
) -> tuple[Source | None, list[Source], list[tuple[Source, float]], list[str]]:
    """Each sound input opened softly: one this cannot read is left out and named, never the job."""
    left_out: list[str] = []

    def opened(path: Path, index: int, kind: str) -> Source | None:
        try:
            return open_source(path, folder, index, want="audio", soft=True)
        except Refused:
            left_out.append(kind)
            return None

    bed = opened(music, 41, "music") if music else None
    loops = [s for s in (opened(path, 50 + n, "ambience") for n, path in enumerate(ambience)) if s is not None]
    hits = [(s, start) for s, start in ((opened(path, 60 + n, "effect"), start) for n, (path, start) in enumerate(effects)) if s is not None]
    return bed, loops, hits, left_out


def slideshow(
    photos: list[Path], output: Path, *, voice: Path | None, music: Path | None, captions: Path | None, size: str, each: float,
    effects: list[str] | None = None, ambience: list[Path] | None = None,
) -> dict:
    width, height = parse_size(size)
    if len(photos) < 1:
        finish("refused", error="give at least one photo")
    if len(photos) > MAX_PHOTOS:
        finish("too_large", error=f"at most {MAX_PHOTOS} photos")
    effects, ambience = effects or [], ambience or []
    if len(effects) + len(ambience) > MAX_EFFECTS:
        finish("refused", error=f"at most {MAX_EFFECTS} sound effects and ambiences")
    timed = [parse_effect(text) for text in effects]
    with tempfile.TemporaryDirectory(prefix="slides-") as scratch:
        folder = Path(scratch)
        sources = [open_source(path, folder, index, want="picture") for index, path in enumerate(photos)]
        spoken = open_source(voice, folder, 40, want="audio") if voice else None
        bed, loops, hits, left_out = _sound_inputs(folder, music=music, ambience=ambience, effects=timed)
        seconds = spoken.seconds if spoken else max(0.5, min(each, 10.0)) * len(sources)
        if seconds > VIDEO_SECONDS:
            finish("too_large", error=f"a slideshow is at most {int(VIDEO_SECONDS)} s; this would be {seconds:.0f} s")
        written = None
        if captions:
            write_captions(captions, folder / "captions.srt")
            written = folder / "captions.srt"
        _run(slideshow_command(
            sources, output, width=width, height=height, seconds=seconds, fps=25, voice=spoken, music=bed,
            captions=written, ambience=loops, effects=hits,
            gains=levels_under(spoken, music=bed, ambience=loops, effects=hits),
        ))
        return {**_result(output, MADE), "photos": len(sources), **({"left_out": left_out} if left_out else {})}


def bed(voice: Path, music: Path, output: Path) -> dict:
    """A narration with a soft bed under it; a bed this cannot read leaves the narration as it was."""
    with tempfile.TemporaryDirectory(prefix="bed-") as scratch:
        folder = Path(scratch)
        spoken = open_source(voice, folder, 0, want="audio")
        if spoken.seconds <= 0 or spoken.seconds > BED_SECONDS:
            finish("too_large", error=f"a narration with a bed is at most {int(BED_SECONDS)} s")
        under, _, _, left_out = _sound_inputs(folder, music=music, ambience=[], effects=[])
        if under is None:
            return {"left_out": left_out}
        _run(bed_command(spoken, under, output, seconds=spoken.seconds, gains=levels_under(spoken, music=under)))
        return _result(output, MADE)


def add_parsers(sub) -> None:
    g = sub.add_parser("gif", help="a GIF from a clip or photos, at most 10 s, 480 px and 15 MB")
    a = sub.add_parser("animation", help="a silent H.264 MP4 that plays as a GIF, at most 50 MB")
    for p in (g, a):
        p.add_argument("inputs", type=Path, nargs="+")
        p.add_argument("--start", type=float, default=0)
        p.add_argument("--seconds", type=float, default=10)
        p.add_argument("--each", type=float, default=1.0, help="seconds each photo shows")
    s = sub.add_parser("srt-burn", help="captions burned into a video")
    s.add_argument("file", type=Path)
    s.add_argument("captions", type=Path)
    s.add_argument("output", type=Path)
    r = sub.add_parser("reframe", help="a video reframed to 9:16 (or another size)")
    r.add_argument("file", type=Path)
    r.add_argument("output", type=Path)
    r.add_argument("--size", default="1080x1920")
    r.add_argument("--mode", choices=("crop", "blur"), default="crop")
    n = sub.add_parser("loudnorm", help="two-pass loudness to -16 LUFS")
    n.add_argument("file", type=Path)
    n.add_argument("output", type=Path)
    n.add_argument("--target", type=float, default=-16)
    d = sub.add_parser("denoise", help="steady background noise taken down (afftdn)")
    d.add_argument("file", type=Path)
    d.add_argument("output", type=Path)
    d.add_argument("--strength", type=float, default=12)
    w = sub.add_parser("slideshow", help="photos with a slow zoom, captions and a voice, at most 60 s")
    w.add_argument("inputs", type=Path, nargs="+")
    w.add_argument("--voice", type=Path)
    w.add_argument("--music", type=Path)
    w.add_argument("--captions", type=Path)
    w.add_argument("--size", default="1080x1920")
    w.add_argument("--each", type=float, default=3.0)
    w.add_argument("--effect", action="append", help="a one-off sound, <file>@<start seconds>")
    w.add_argument("--ambience", type=Path, action="append", help="a sound looped under the whole video")
    b = sub.add_parser("bed", help="a narration with a soft music bed ducked under it, as one MP3")
    b.add_argument("voice", type=Path)
    b.add_argument("music", type=Path)
    b.add_argument("output", type=Path)


COMMANDS = ("gif", "animation", "srt-burn", "reframe", "loudnorm", "denoise", "slideshow", "bed")


def _output(path: Path, suffixes: tuple[str, ...]) -> Path:
    if path.suffix.lower() not in suffixes:
        finish("refused", error=f"the output ends in {' or '.join(suffixes)}")
    path = path.absolute()
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def dispatch(args) -> dict:
    if args.command in ("gif", "animation", "slideshow"):
        *inputs, output = args.inputs
        if args.command == "gif":
            return make_gif(inputs, _output(output, (".gif",)), args.start, args.seconds, args.each)
        if args.command == "animation":
            return make_animation(inputs, _output(output, (".mp4",)), args.start, args.seconds, args.each)
        return slideshow(
            inputs, _output(output, (".mp4",)), voice=args.voice, music=args.music, captions=args.captions, size=args.size,
            each=args.each, effects=args.effect, ambience=args.ambience,
        )
    if args.command == "bed":
        return bed(args.voice, args.music, _output(args.output, (".mp3",)))
    if args.command == "srt-burn":
        return burn(args.file, args.captions, _output(args.output, (".mp4",)))
    if args.command == "reframe":
        return reframe(args.file, _output(args.output, (".mp4",)), args.size, args.mode)
    if args.command == "loudnorm":
        return loudness(args.file, _output(args.output, (".mp3", ".m4a", ".wav", ".mp4")), args.target)
    return denoise(args.file, _output(args.output, (".mp3", ".m4a", ".wav", ".mp4")), args.strength)

