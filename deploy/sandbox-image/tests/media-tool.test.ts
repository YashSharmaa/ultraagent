/**
 * `sandbox-media` answers `--help` whatever Python strips: its description is read from its
 * docstring, which is None under `python -OO` (pyright's finding on `media.py`, 2026-11-11). Run on
 * this host's own Python, with nothing of the image's: the module needs only the standard library to
 * describe itself. The image's self-check runs the tool itself under gVisor.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { imageFolder } from "../tools/spec.ts";

const python = spawnSync("python3", ["--version"], { encoding: "utf8" });
const hasPython = python.status === 0;

function help(...flags: string[]) {
  return helpOf("media", ...flags);
}

function helpOf(tool: string, ...flags: string[]) {
  return spawnSync(
    "python3",
    // -B: no bytecode is written into the image's own folder.
    ["-B", ...flags, "-m", `sandbox_tools.${tool}`, "--help"],
    {
      cwd: path.join(imageFolder, "python"),
      encoding: "utf8",
      timeout: 30_000,
    }
  );
}

describe.skipIf(!hasPython)("sandbox-media's help", () => {
  it("names its commands with docstrings stripped (python -OO)", () => {
    const run = help("-OO");
    expect(run.stderr).not.toContain("AttributeError");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      "{probe,chunk,cut,compress,frames,gif,animation,srt-burn,reframe,loudnorm,denoise,slideshow,bed}"
    );
  });

  it("says what it is, from its docstring, when it has one", () => {
    const run = help();
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Audio and video with the LGPL FFmpeg build");
  });
});

/**
 * The same guard in every tool that reads its docstring for its help. `convert` and `recalc` import
 * the image's own packages before they describe themselves, so the image's self-check covers them.
 */
describe.skipIf(!hasPython)(
  "every sandbox tool's help with docstrings stripped",
  () => {
    it.each(["cutout", "ocr", "render", "sbom"])(
      "%s answers under python -OO",
      (tool) => {
        const run = helpOf(tool, "-OO");
        expect(run.stderr).not.toContain("AttributeError");
        expect(run.status).toBe(0);
        expect(run.stdout).toContain("usage:");
      }
    );
  }
);

/**
 * A file name never changes what FFmpeg opens (decision MY3): `concat:` or `subfile,` in a name a
 * zip or a person chose would read as a protocol, so every input and output goes by `file:` and its
 * absolute path, with the file protocol alone allowed. Run with this host's FFmpeg in place of the
 * image's, on sound made here.
 */
const ffmpeg = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
describe.skipIf(!hasPython || ffmpeg.status !== 0)(
  "sandbox-media and a hostile file name",
  () => {
    it("probes the file a name names, never a protocol it spells", () => {
      const folder = realpathSync(
        mkdtempSync(path.join(tmpdir(), "media-name-"))
      );
      const tone = (seconds: number, name: string) =>
        spawnSync(
          "ffmpeg",
          [
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            `sine=d=${String(seconds)}`,
            path.join(folder, name),
          ],
          { encoding: "utf8" }
        );
      tone(1, "a.wav");
      const hostile = "concat:a.wav|a.wav|a.wav|a.wav|a.wav";
      tone(3, hostile);
      const run = spawnSync(
        "python3",
        [
          "-B",
          "-c",
          [
            "import json, shutil, sys",
            `sys.path.insert(0, ${JSON.stringify(path.join(imageFolder, "python"))})`,
            "from pathlib import Path",
            "import sandbox_tools.media as m",
            "m.FFMPEG = shutil.which('ffmpeg'); m.FFPROBE = shutil.which('ffprobe')",
            "pieces = m.chunk(Path(sys.argv[1]), Path('pieces'), 30, 24000000)",
            "cut = m.cut(Path(sys.argv[1]), Path('concat:cut.wav'), '0', '2', False)",
            "print(json.dumps({'probe': m.probe(Path(sys.argv[1]))['seconds'], 'pieces': pieces['pieces'], 'cut': cut['seconds'], 'source': m.input_file(Path('-i x.mp4'))}))",
          ].join("\n"),
          hostile,
        ],
        {
          cwd: folder,
          encoding: "utf8",
          timeout: 60_000,
        }
      );
      expect(run.status).toBe(0);
      const read = z
        .object({
          probe: z.number(),
          pieces: z.number(),
          cut: z.number(),
          source: z.array(z.string()),
        })
        .parse(JSON.parse(run.stdout.trim()));
      expect(read.probe).toBeCloseTo(3, 0);
      expect(read.pieces).toBe(1);
      // An output named like a protocol is written as the file it names, beside the rest.
      expect(read.cut).toBeCloseTo(2, 0);
      expect(read.source).toEqual([
        "-protocol_whitelist",
        "file",
        "-i",
        `file:${path.join(folder, "-i x.mp4")}`,
      ]);
    });
  }
);

/** The mean level, in dB, of one band over a stretch of a file's sound. */
function band(file: string, from: number, to: number, hz: number) {
  const read = spawnSync(
    "ffmpeg",
    [
      "-nostdin",
      "-hide_banner",
      "-ss",
      String(from),
      "-to",
      String(to),
      "-i",
      file,
      "-af",
      `bandpass=f=${String(hz)}:width_type=q:w=4,volumedetect`,
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" }
  );
  const level = /mean_volume: (-?[\d.]+) dB/u.exec(read.stderr)?.[1];
  if (level === undefined) throw new Error(read.stderr);
  return Number(level);
}

/** A file's sound as mono samples at 48 kHz. */
function samples(file: string) {
  const raw = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-ac", "1", "-ar", "48000", "-f", "f32le", "-"],
    { maxBuffer: 1 << 26 }
  ).stdout;
  return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
}

/**
 * `loop-check.mjs`'s measure (the probes, 2026-11-17): the high-frequency energy (first
 * difference) of a 5 ms window. A click at a join shows as a spike past the clip's own 99th
 * percentile window.
 */
function windows(x: Float32Array) {
  const w = Math.round(0.005 * 48_000);
  const energy = (at: number) => {
    let sum = 0;
    for (let i = at; i < at + w; i += 1) {
      const d = (x[i] ?? 0) - (x[i - 1] ?? 0);
      sum += d * d;
    }
    return Math.sqrt(sum / w);
  };
  const all: number[] = [];
  for (let at = w; at + w < x.length - w; at += w) all.push(energy(at));
  all.sort((a, b) => a - b);
  return {
    p99: all[Math.floor(all.length * 0.99)] ?? 0,
    at: (seconds: number) =>
      energy(Math.round(seconds * 48_000) - Math.floor(w / 2)),
  };
}

/** A file's length as ffprobe reads it, which is what the machine cuts its cycle from. */
function secondsOf(file: string) {
  const read = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
    { encoding: "utf8" }
  );
  return Number(read.stdout.trim());
}

/** A filter graph's picture chain, up to its `[v]`. */
function picture(graph: string) {
  return graph.slice(0, graph.indexOf("[v]") + 3);
}

/**
 * Sound under a made video and a narration (the sound round, SNB; plan 3c), on this host's own
 * Python and FFmpeg. The host's FFmpeg has neither OpenH264 nor drawtext, so a render here swaps the
 * picture's encoder and draws no label: the commands themselves are read whole (the label and the
 * captions are the same with sound as without), and the image's own lane (b6) renders both under
 * gVisor. Every sound here is a sine tone drawn at run time: nobody's voice or music.
 */
describe.skipIf(!hasPython || ffmpeg.status !== 0)(
  "sound under a made video",
  () => {
    const folder = realpathSync(
      mkdtempSync(path.join(tmpdir(), "made-sound-"))
    );
    const tools = path.join(imageFolder, "python");

    /** A tone from FFmpeg's own expression source, as an MP3. */
    function tone(name: string, expression: string, seconds: number) {
      const made = spawnSync(
        "ffmpeg",
        [
          "-v",
          "error",
          "-y",
          "-f",
          "lavfi",
          "-i",
          `aevalsrc='${expression}':d=${String(seconds)}:s=48000`,
          "-c:a",
          "libmp3lame",
          "-b:a",
          "128k",
          path.join(folder, name),
        ],
        { encoding: "utf8" }
      );
      if (made.status !== 0) throw new Error(made.stderr);
      return path.join(folder, name);
    }

    /** One call into madevideo on the host, its result as JSON (or the job's own refusal). */
    function run(code: string) {
      const ran = spawnSync(
        "python3",
        [
          "-B",
          "-c",
          [
            "import json, shutil, sys",
            `sys.path.insert(0, ${JSON.stringify(tools)})`,
            "from pathlib import Path",
            "import sandbox_tools.madevideo as m",
            "m.FFMPEG = shutil.which('ffmpeg'); m.FFPROBE = shutil.which('ffprobe')",
            "_out = m.video_out",
            // The host has no OpenH264 and no drawtext: its own MPEG-4 encoder, and no label drawn.
            "m.video_out = lambda bitrate, words: ['-c:v', 'mpeg4'] + _out(bitrate, words)[_out(bitrate, words).index('-rc_mode') + 2:]",
            "m.label_filter = lambda height, words=m.MADE: 'null'",
            code,
          ].join("\n"),
        ],
        { cwd: folder, encoding: "utf8", timeout: 120_000 }
      );
      const last = ran.stdout.trim().split("\n").at(-1) ?? "";
      return {
        ...ran,
        result: z.looseObject({}).parse(JSON.parse(last || "{}")),
      };
    }

    const photo = path.join(folder, "p1.png");
    spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x240:rate=1",
      "-frames:v",
      "1",
      photo,
    ]);
    // A "voice" of 1 kHz at the bed's own level from 1 to 3 s, and a "bed" of 220 Hz for 5 s.
    const voice = tone(
      "voice.mp3",
      "if(between(t,1,3),0.25*sin(2*PI*1000*t),0)",
      5
    );
    const bed = tone("bed.mp3", "0.25*sin(2*PI*220*t)", 5);
    const blip = tone("blip.mp3", "0.25*sin(2*PI*1500*t)", 0.5);

    it("ducks the bed under the voice, adds an effect, and keeps the label and the captions as they were", () => {
      const built = spawnSync(
        "python3",
        [
          "-B",
          "-c",
          [
            "import json",
            "from pathlib import Path",
            "from sandbox_tools import madevideo as m",
            "photo = m.Source(Path('/t/in-01'), 'png_pipe', 0.0, 1600, 1200, False, True, True)",
            "voice = m.Source(Path('/t/in-40'), 'mp3', 20.0, 0, 0, True, False, False)",
            "music = m.Source(Path('/t/in-41'), 'mp3', 20.0, 0, 0, True, False, False)",
            "fx = m.Source(Path('/t/in-60'), 'mp3', 3.0, 0, 0, True, False, False)",
            "srt = Path('/t/captions.srt')",
            "plain = m.slideshow_command([photo] * 3, Path('/o/a.mp4'), width=1080, height=1920, seconds=20, fps=25, voice=voice, music=None, captions=srt)",
            "sound = m.slideshow_command([photo] * 3, Path('/o/a.mp4'), width=1080, height=1920, seconds=20, fps=25, voice=voice, music=music, captions=srt, effects=[(fx, 4.2)])",
            "graph = lambda c: c[c.index('-filter_complex') + 1]",
            "print(json.dumps({'plain': graph(plain), 'sound': graph(sound), 'command': sound}))",
          ].join("\n"),
        ],
        { cwd: tools, encoding: "utf8" }
      );
      expect(built.stderr).toBe("");
      const { plain, sound, command } = z
        .object({
          plain: z.string(),
          sound: z.string(),
          command: z.array(z.string()),
        })
        .parse(JSON.parse(built.stdout));
      expect(sound).toContain("sidechaincompress=");
      expect(sound).toContain("adelay=4200|4200");
      expect(sound).toContain("loudnorm=I=-16");
      // The picture's chain, label and captions included, is the same with sound as without.
      expect(picture(sound)).toBe(picture(plain));
      expect(picture(sound)).toMatch(
        /subtitles=filename=\/t\/captions\.srt.*drawtext=.*text='Made with AI'/u
      );
      expect(command.join(" ")).toContain("-metadata comment=Made with AI");
    });

    it("renders a bed at least 10 dB lower under the voice, fading out at the end, with one AAC stream", () => {
      const ran = run(
        `print(json.dumps(m.slideshow([Path(${JSON.stringify(photo)})], Path('duck.mp4').absolute(), voice=Path(${JSON.stringify(voice)}), music=Path(${JSON.stringify(bed)}), captions=None, size='270x480', each=3, effects=[${JSON.stringify(`${blip}@3.500`)}])))`
      );
      expect(ran.status).toBe(0);
      const out = path.join(folder, "duck.mp4");
      const before = band(out, 0.1, 0.9, 220);
      const under = band(out, 1.2, 2.8, 220);
      expect(before - under).toBeGreaterThanOrEqual(10);
      // The fade-out: the bed's last 0.25 s against its middle once the voice has stopped.
      expect(
        band(out, 3.5, 3.95, 220) - band(out, 4.75, 5, 220)
      ).toBeGreaterThanOrEqual(12);
      // The effect lands at its start, not before.
      expect(
        band(out, 3.6, 3.9, 1500) - band(out, 3.1, 3.4, 1500)
      ).toBeGreaterThanOrEqual(10);
      const probe = spawnSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "stream=codec_type,codec_name:format_tags=comment",
          "-of",
          "json",
          out,
        ],
        { encoding: "utf8" }
      );
      const read = z
        .object({
          streams: z.array(
            z.object({ codec_type: z.string(), codec_name: z.string() })
          ),
          format: z.object({ tags: z.object({ comment: z.string() }) }),
        })
        .parse(JSON.parse(probe.stdout));
      expect(
        read.streams
          .filter((s) => s.codec_type === "audio")
          .map((s) => s.codec_name)
      ).toEqual(["aac"]);
      expect(read.format.tags.comment).toBe("Made with AI");
    }, 120_000);

    it("loops an ambience that cannot loop by itself with no click at any join", () => {
      // A 2 s tone that jumps in pitch near its end and stops at the bottom of a wave while it
      // starts at the top: played end to start as it is, it clicks.
      const ambience = tone(
        "ambience.mp3",
        "0.25*cos(2*PI*if(lt(t,1.7),440,660.25)*t)",
        2
      );
      const raw = samples(ambience);
      const twice = new Float32Array(raw.length * 2);
      twice.set(raw, 0);
      twice.set(raw, raw.length);
      const naive = windows(twice);
      expect(naive.at(raw.length / 48_000)).toBeGreaterThan(naive.p99);

      const ran = run(
        `print(json.dumps(m.slideshow([Path(${JSON.stringify(photo)})], Path('ambience.mp4').absolute(), voice=None, music=None, captions=None, size='270x480', each=5, ambience=[Path(${JSON.stringify(ambience)})])))`
      );
      expect(ran.status).toBe(0);
      const looped = windows(samples(path.join(folder, "ambience.mp4")));
      // The cycle is the clip less 0.05 s of slack and one 0.3 s crossfade, in samples.
      const cycle =
        (Math.floor((secondsOf(ambience) - 0.05) * 48_000) - 14_400) / 48_000;
      const joins = [1, 2, 3].map((n) => n * cycle).filter((at) => at < 4.9);
      expect(joins.length).toBeGreaterThanOrEqual(2);
      for (const at of joins) expect(looped.at(at)).toBeLessThan(looped.p99);
    }, 120_000);

    it("still makes the video when the music is not audio, and names it as left out", () => {
      const junk = path.join(folder, "junk.mp3");
      spawnSync("bash", ["-c", `printf 'not a sound' > '${junk}'`]);
      const ran = run(
        `print(json.dumps(m.slideshow([Path(${JSON.stringify(photo)})], Path('junk.mp4').absolute(), voice=Path(${JSON.stringify(voice)}), music=Path(${JSON.stringify(junk)}), captions=None, size='270x480', each=3)))`
      );
      expect(ran.status).toBe(0);
      expect(ran.result.left_out).toEqual(["music"]);
      expect(
        readFileSync(path.join(folder, "junk.mp4")).byteLength
      ).toBeGreaterThan(0);
    }, 120_000);

    it("refuses five effects", () => {
      const ran = spawnSync(
        "python3",
        [
          "-B",
          "-m",
          "sandbox_tools.media",
          "slideshow",
          photo,
          path.join(folder, "five.mp4"),
          ...[1, 2, 3, 4, 5].flatMap((n) => [
            "--effect",
            `${blip}@${String(n)}.000`,
          ]),
        ],
        { cwd: tools, encoding: "utf8" }
      );
      expect(ran.status).toBe(6);
      expect(ran.stdout).toContain('"outcome": "refused"');
    });

    // The verifier (SNY1): a vendor's song is mastered about 10 dB louder than a narration, and at a
    // fixed 0.5 the bed sat level with the voice, louder than it in a tenth of what was said. Here a
    // "voice" that speaks in syllables at a narration's level, over a bed 16 dB louder: what is
    // heard of the voice while it speaks stands at least 12 dB over the bed, in the video and in a
    // narration's bed alike.
    const quiet = tone(
      "quiet-voice.mp3",
      "if(between(t,0.5,4.5)*lt(mod(t,0.25),0.15),0.08*sin(2*PI*1000*t),0)",
      5
    );
    const loud = tone("loud-bed.mp3", "0.5*sin(2*PI*220*t)", 5);

    it("keeps a song mastered louder than the voice well under it while it speaks (SNY1)", () => {
      const ran = run(
        `print(json.dumps(m.slideshow([Path(${JSON.stringify(photo)})], Path('level.mp4').absolute(), voice=Path(${JSON.stringify(quiet)}), music=Path(${JSON.stringify(loud)}), captions=None, size='270x480', each=3)))`
      );
      expect(ran.status).toBe(0);
      const out = path.join(folder, "level.mp4");
      expect(
        band(out, 1, 4, 1000) - band(out, 1, 4, 220)
      ).toBeGreaterThanOrEqual(12);
      const bedded = run(
        `print(json.dumps(m.bed(Path(${JSON.stringify(quiet)}), Path(${JSON.stringify(loud)}), Path('level.mp3').absolute())))`
      );
      expect(bedded.status).toBe(0);
      const track = path.join(folder, "level.mp3");
      expect(
        band(track, 1, 4, 1000) - band(track, 1, 4, 220)
      ).toBeGreaterThanOrEqual(12);
    }, 120_000);

    it("lays a bed under a narration as one 4 s audio file, with the same duck", () => {
      const short = tone(
        "voice4.mp3",
        "if(between(t,1,3),0.25*sin(2*PI*1000*t),0)",
        4
      );
      const under = tone("bed4.mp3", "0.25*sin(2*PI*220*t)", 4);
      const ran = run(
        `print(json.dumps(m.bed(Path(${JSON.stringify(short)}), Path(${JSON.stringify(under)}), Path('bedded.mp3').absolute())))`
      );
      expect(ran.status).toBe(0);
      expect(ran.result.streams).toEqual(["mp3"]);
      expect(Math.abs(Number(ran.result.seconds) - 4)).toBeLessThanOrEqual(0.1);
      const out = path.join(folder, "bedded.mp3");
      expect(
        band(out, 0.1, 0.9, 220) - band(out, 1.2, 2.8, 220)
      ).toBeGreaterThanOrEqual(10);
    }, 120_000);
  }
);
