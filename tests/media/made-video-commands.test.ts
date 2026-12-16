/**
 * The code machine's made-video commands, as the argument lists they run (the files-and-media
 * round, B6; decisions MMV1 to MMV5). Read on this host's own Python with nothing of the image's:
 * the builders are pure and need only the standard library. What each FFmpeg run makes is proven
 * in the image under gVisor by `scripts/lib/scenarios/b6`.
 *
 * - Every command that writes a picture burns the AI label in (VS3), and every sound-only one puts
 *   it in the comment tag.
 * - The HyperFrames driver's command is a frames-only render and nothing else: none of the CLI's
 *   hosted or account commands, its telemetry and update checks off, and our encode labels it.
 * - A caption file and a project are read as untrusted.
 */
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { slideshowCommands } from "@core/media/made-video";
import { pythonForSuite } from "../helpers/python";

const hasPython = pythonForSuite("made video commands");
const tools = path.resolve("deploy/sandbox-image/python");

function py(code: string, ...args: string[]) {
  const run = spawnSync("python3", ["-B", "-c", code, ...args], {
    cwd: tools,
    encoding: "utf8",
    timeout: 30_000,
  });
  // With no python3 the run never started and has no output, and a skipped suite's body still
  // runs to collect.
  const out = run.error === undefined ? run.stdout : "";
  const last = out.trim().split("\n").at(-1) ?? "";
  return {
    ...run,
    parse: <T>(schema: z.ZodType<T>) =>
      schema.parse(JSON.parse(last === "" ? "null" : last)),
  };
}

const commandList = z.array(z.string());
const builtSchema = z.object({
  video: z.record(z.string(), commandList),
  sound: z.record(z.string(), commandList),
});
const outcomeSchema = z.looseObject({ outcome: z.string() });

const commands = `
import json
from pathlib import Path
from sandbox_tools import madevideo as m, hyperframes as h
clip = m.Source(Path("/t/in-00"), "mov", 30.0, 1280, 720, True, True, False)
photo = m.Source(Path("/t/in-01"), "png_pipe", 0.0, 1600, 1200, False, True, True)
voice = m.Source(Path("/t/in-40"), "mp3", 20.0, 0, 0, True, False, False)
srt = Path("/t/captions.srt")
measured = {"input_i": "-23", "input_tp": "-4", "input_lra": "6", "input_thresh": "-33", "target_offset": "0.2"}
video = {
  "gif from a clip": m.gif_command([clip], Path("/o/a.gif"), fps=15, width=480, start=0, seconds=5, each=1),
  "gif from photos": m.gif_command([photo, photo, photo], Path("/o/b.gif"), fps=15, width=480, start=0, seconds=3, each=1),
  "animation": m.animation_command([photo, photo], Path("/o/c.mp4"), fps=25, width=720, start=0, seconds=2, each=1),
  "captions burned in": m.burn_command(clip, srt, Path("/o/d.mp4")),
  "reframe, crop": m.reframe_command(clip, Path("/o/e.mp4"), width=1080, height=1920, mode="crop"),
  "reframe, blur": m.reframe_command(clip, Path("/o/f.mp4"), width=1080, height=1920, mode="blur"),
  "loudness of a video": m.loudnorm_command(clip, Path("/o/g.mp4"), -16, measured),
  "noise of a video": m.denoise_command(clip, Path("/o/h.mp4"), 12),
  "slideshow": m.slideshow_command([photo] * 5, Path("/o/i.mp4"), width=1080, height=1920, seconds=20, fps=25, voice=voice, music=None, captions=srt),
  "slideshow, music only": m.slideshow_command([photo] * 2, Path("/o/j.mp4"), width=1080, height=1920, seconds=6, fps=25, voice=None, music=voice, captions=None),
  "HyperFrames encode": h.encode_command(Path("/w/frames"), "png", Path("/o/k.mp4"), fps=30, width=1080, height=1920, voice=Path("/w/v.mp3")),
}
sound = {
  "loudness of a recording": m.loudnorm_command(voice, Path("/o/l.mp3"), -16, measured),
  "noise of a recording": m.denoise_command(voice, Path("/o/m.m4a"), 12),
}
print(json.dumps({"video": video, "sound": sound}))
`;

function graphOf(command: readonly string[]) {
  const at = command.findIndex(
    (word) => word === "-filter_complex" || word === "-vf"
  );
  return at === -1 ? "" : (command[at + 1] ?? "");
}

describe.skipIf(!hasPython)("made video: every command is labelled", () => {
  const run = py(commands);
  const built = run.status === 0 ? run.parse(builtSchema) : undefined;
  const video = Object.entries(built?.video ?? {});

  it("builds every command", () => {
    expect(run.stderr).toBe("");
    expect(Object.keys(built?.video ?? {})).toHaveLength(11);
  });

  it("burns the label into every picture it writes, and tags the file", () => {
    const label =
      /drawtext=fontfile=[^:]+:text='(Made|Edited) with AI':expansion=none/u;
    expect(
      video
        .filter(([, command]) => !label.test(graphOf(command)))
        .map(([what]) => what)
    ).toEqual([]);
    // The label is drawn after everything else that draws, so nothing covers it.
    const covered = video.filter(([, command]) => {
      const graph = graphOf(command);
      return (
        graph.lastIndexOf("drawtext") <
        Math.max(graph.lastIndexOf("subtitles="), graph.lastIndexOf("overlay="))
      );
    });
    expect(covered.map(([what]) => what)).toEqual([]);
    const untagged = video.filter(
      ([, command]) =>
        !command.at(-1)?.endsWith(".gif") &&
        !/-metadata comment=(Made|Edited) with AI/u.test(command.join(" "))
    );
    expect(untagged.map(([what]) => what)).toEqual([]);
  });

  it("says made for what we made, and edited for their own footage", () => {
    const words = (what: string) =>
      /text='([^']+)'/.exec(graphOf(built?.video[what] ?? []))?.[1];
    expect(words("slideshow")).toBe("Made with AI");
    expect(words("gif from a clip")).toBe("Made with AI");
    expect(words("HyperFrames encode")).toBe("Made with AI");
    expect(words("captions burned in")).toBe("Edited with AI");
    expect(words("reframe, crop")).toBe("Edited with AI");
  });

  it("tags sound it changes, which has no picture to draw on", () => {
    const sound = Object.entries(built?.sound ?? {});
    expect(sound).toHaveLength(2);
    const wrong = sound.filter(
      ([, command]) =>
        !command.includes("-vn") ||
        !command.join(" ").includes("-metadata comment=Edited with AI")
    );
    expect(wrong.map(([what]) => what)).toEqual([]);
  });

  it("reads only local files, by the demuxer the probe found, under a fixed name", () => {
    const ours = Object.entries({ ...built?.video, ...built?.sound }).filter(
      ([what]) => what !== "HyperFrames encode"
    );
    const inputs = ours.flatMap(([what, command]) =>
      command.flatMap((word, at) =>
        word === "-i"
          ? [`${what}: ${command[at - 2] ?? ""} ${command[at + 1] ?? ""}`]
          : []
      )
    );
    expect(inputs.length).toBeGreaterThan(20);
    expect(
      inputs.filter((input) => !/: -f \/t\/in-\d\d$/u.test(input))
    ).toEqual([]);
    const unguarded = ours.filter(
      ([, command]) =>
        command.filter((word) => word === "-protocol_whitelist").length !==
        command.filter((word) => word === "-i").length
    );
    expect(unguarded.map(([what]) => what)).toEqual([]);
  });

  it("never encodes with libx264 or a GPL part, and keeps H.264 to OpenH264", () => {
    expect(
      video
        .filter(([, command]) =>
          /libx264|libx265|x264/u.test(command.join(" "))
        )
        .map(([what]) => what)
    ).toEqual([]);
    const mp4 = video.filter(
      ([, command]) => command.at(-1)?.endsWith(".mp4") === true
    );
    expect(mp4.length).toBeGreaterThan(5);
    expect(
      mp4
        .filter(([, command]) => !command.includes("libopenh264"))
        .map(([what]) => what)
    ).toEqual([]);
  });

  it("refuses a label that is not ours", () => {
    const refused = py(
      `from sandbox_tools import madevideo as m\nm.label_filter(720, "Totally real")`
    );
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("the label is one of ours");
  });
});

describe.skipIf(!hasPython)("made video: the HyperFrames driver", () => {
  const forbidden = [
    "feedback",
    "cloud",
    "lambda",
    "cloudrun",
    "publish",
    "auth",
  ];

  it("renders frames with one worker, and nothing else", () => {
    const run = py(`
import json
from pathlib import Path
from sandbox_tools import hyperframes as h
print(json.dumps([h.render_command(Path("/w/p"), Path("/w/f"), fps=30, kind=k) for k in ("png", "webm")]))`);
    expect(run.stderr).toBe("");
    const built = run.parse(z.array(commandList));
    expect(built).toHaveLength(2);
    expect(built.map((command) => command[2])).toEqual(["render", "render"]);
    expect(
      built.map((command) => command[command.indexOf("--workers") + 1])
    ).toEqual(["1", "1"]);
    expect(
      built.map((command) => command[command.indexOf("--format") + 1])
    ).toEqual(["png-sequence", "webm"]);
    const named = built.flatMap((command) =>
      command.filter((word) => [...forbidden, "mp4", "--docker"].includes(word))
    );
    expect(named).toEqual([]);
  });

  it("refuses any command that is not a frames-only render", () => {
    const run = py(`
import json
from sandbox_tools import hyperframes as h
out = {}
for words in [["cloud", "render"], ["render", "p", "--format", "mp4"], ["render", "p", "--docker"], *[["render", "p", w] for w in ${JSON.stringify(forbidden)}], ["feedback"], ["auth", "login"]]:
    try:
        h.guard(["node", "cli.mjs", *words]); out[" ".join(words)] = "ran"
    except ValueError:
        out[" ".join(words)] = "refused"
print(json.dumps(out))`);
    expect(run.stderr).toBe("");
    const outcomes = run.parse(z.record(z.string(), z.string()));
    expect(Object.keys(outcomes)).toHaveLength(11);
    expect(
      Object.entries(outcomes).filter(([, outcome]) => outcome !== "refused")
    ).toEqual([]);
  });

  it("switches off telemetry, update checks and installs, and passes no secret on", () => {
    const run = py(
      `
import json, os
from pathlib import Path
from sandbox_tools import hyperframes as h
os.environ["SOME_API_KEY"] = "x"
print(json.dumps(h.render_env(Path("/w/home"))))`
    );
    const env = run.parse(z.record(z.string(), z.string()));
    const quiet = [
      "HYPERFRAMES_NO_TELEMETRY",
      "DO_NOT_TRACK",
      "HYPERFRAMES_NO_UPDATE_CHECK",
      "HYPERFRAMES_SKIP_SKILLS",
      "HYPERFRAMES_NO_AUTO_INSTALL",
    ];
    expect(quiet.map((name) => env[name])).toEqual(["1", "1", "1", "1", "1"]);
    expect(env.HYPERFRAMES_FFMPEG_PATH).toBe("/opt/ffmpeg/bin/ffmpeg");
    expect(env.SOME_API_KEY).toBeUndefined();
    expect(env.HOME).toBe("/w/home");
  });
});

describe.skipIf(!hasPython)("made video: untrusted inputs", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "b6-inputs-"));
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("writes captions again as plain text, dropping tags that would restyle or move them", () => {
    const srt = [
      "1",
      "00:00:01,000 --> 00:00:03,500",
      "{\\an8}{\\fs400}Hello <font color=red>there</font>‮",
      "",
      "2",
      "00:00:05,000 --> 00:00:04,000",
      "Ends before it starts",
      "",
      "3",
      "99:00:00,000 --> 99:00:01,000",
      "Past six hours",
      "",
      "WEBVTT style",
      "00:00:06.000 --> 00:00:07.250",
      "A --> B",
    ].join("\n");
    const run = py(
      `
import json, sys
from sandbox_tools import madevideo as m
print(json.dumps(m.parse_captions(sys.argv[1])))`,
      srt
    );
    expect(
      run.parse(z.array(z.tuple([z.number(), z.number(), z.string()])))
    ).toEqual([
      [1000, 3500, "Hello there"],
      [6000, 7250, "A -> B"],
    ]);
  });

  it("refuses a project that would load anything from elsewhere, or GSAP, or a link out of it", () => {
    const project = (name: string, html: string, link = false) => {
      const at = path.join(folder, name);
      mkdirSync(at, { recursive: true });
      writeFileSync(
        path.join(at, "index.html"),
        `<div data-composition-id="main" data-width="1080" data-height="1920" data-duration="10">${html}</div>`
      );
      if (link) symlinkSync("/etc/hosts", path.join(at, "hosts.txt"));
      return at;
    };
    const check = (at: string) =>
      py(
        `import sys\nfrom pathlib import Path\nfrom sandbox_tools import hyperframes as h\nfrom sandbox_tools.common import finish\nfinish("ok", **h.check_project(Path(sys.argv[1])))`,
        at
      );
    const svg = check(
      project(
        "ok",
        `<svg xmlns="http://www.w3.org/2000/svg"></svg><p style="animation: a 1s">hi</p>`
      )
    );
    expect(svg.parse(outcomeSchema)).toMatchObject({
      outcome: "ok",
      width: 1080,
      height: 1920,
      seconds: 10,
    });
    const refusals = [
      [
        "font",
        `<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">`,
      ],
      ["script", `<script src="//cdn.example.com/x.js"></script>`],
      ["gsap", `<script src="./gsap.min.js"></script>`],
    ].map(([name = "", html = ""]) => {
      const refused = check(project(name, html));
      return `${name}: ${String(refused.status)} ${refused.parse(outcomeSchema).outcome}`;
    });
    expect(refusals).toEqual([
      "font: 6 refused",
      "script: 6 refused",
      "gsap: 6 refused",
    ]);
    expect(check(project("link", "", true)).status).toBe(6);
    const tooLong = project("too-long", "");
    writeFileSync(
      path.join(tooLong, "index.html"),
      `<div data-width="1080" data-height="1920" data-duration="90"></div>`
    );
    expect(check(tooLong).parse(outcomeSchema).outcome).toBe("too_large");
  });

  it("opens an input under a fixed name, so a name cannot be an option, a protocol or a pattern", () => {
    const run = py(
      `
import json, sys
from pathlib import Path
from sandbox_tools import madevideo as m
m._probe_json = lambda path, demuxer=None, **_: {"format": {"format_name": "png_pipe", "duration": "0"}, "streams": [{"codec_type": "video", "width": 10, "height": 10}]}
odd = Path(sys.argv[1]) / "-i concat:x%03d|http:.png"
odd.write_bytes(b"x")
out = Path(sys.argv[1]) / "staged"
out.mkdir()
s = m.open_source(odd, out, 3, want="picture")
print(json.dumps({"path": str(s.path), "demuxer": s.demuxer}))`,
      folder
    );
    expect(run.stderr).toBe("");
    expect(
      run.parse(z.object({ path: z.string(), demuxer: z.string() }))
    ).toEqual({
      path: path.join(folder, "staged", "in-03"),
      demuxer: "png_pipe",
    });
  });

  it("refuses a picture past 50 million pixels before anything decodes it", () => {
    const run = py(
      `
import sys
from pathlib import Path
from sandbox_tools import madevideo as m
m._probe_json = lambda path, demuxer=None, **_: {"format": {"format_name": "png_pipe"}, "streams": [{"codec_type": "video", "width": 20000, "height": 20000}]}
bomb = Path(sys.argv[1]) / "bomb.png"
bomb.write_bytes(b"x")
(Path(sys.argv[1]) / "b").mkdir()
m.open_source(bomb, Path(sys.argv[1]) / "b", 0, want="picture")`,
      folder
    );
    expect(run.status).toBe(4);
    expect(run.stdout).toContain("too_large");
  });

  it("refuses a demuxer that is not on its list, such as a playlist", () => {
    const run = py(
      `
import sys
from pathlib import Path
from sandbox_tools import madevideo as m
m._probe_json = lambda path, demuxer=None, **_: {"format": {"format_name": "hls"}, "streams": []}
p = Path(sys.argv[1]) / "list.m3u8"
p.write_bytes(b"x")
(Path(sys.argv[1]) / "c").mkdir()
m.open_source(p, Path(sys.argv[1]) / "c", 0, want="media")`,
      folder
    );
    expect(run.status).toBe(3);
    expect(run.stdout).toContain("unsupported");
  });
});

/**
 * Sound under a made video (the sound round, SNB): the core's own line for the machine names the
 * music, each one-off effect with its start written by code to 3 decimals, and each ambience, all
 * under our own names.
 */
describe("made video: the sound in its command", () => {
  it("puts music, an effect at its photo's start and an ambience in the command, every word made by code", () => {
    const { make } = slideshowCommands({
      photos: 3,
      captions: true,
      size: "1080x1920",
      every: 1.33,
      stills: 6,
      music: true,
      effects: [{ at: 4.2 }],
      ambience: true,
    });
    expect(make).toContain("--music /workspace/made-video/music.mp3");
    expect(make).toContain("--effect /workspace/made-video/fx-01.mp3@4.200");
    expect(make).toContain("--ambience /workspace/made-video/fx-02.mp3");
    for (const word of make.split(" ")) {
      expect(word).toMatch(
        /^(sandbox-media|slideshow|--[a-z]+|>|1080x1920|\/workspace\/made-video\/[a-z0-9/._-]+(@\d+\.\d{3})?)$/u
      );
    }
  });
});
