// The videos the media tests read (decision AC3; GAP-35's bar in master plan 10.4: "a scripted
// 20-second video with three planted facts, all three named"). Committed, so a test run needs none of
// this. eSpeak NG (`espeak-ng`, open source) speaks the line, so the recording carries no system
// voice's terms; sharp draws the stills, and ffmpeg (with libx264) puts them together.
//
//   node tests/fixtures/media/generate-video.mjs
//
// video-facts.mp4: 20 s at 640x360. Seen: "PLATFORM 9" (0 to 7 s), then "COACH B4" on green (7 to
// 14 s), then a red STOP sign (14 to 20 s). Heard: "The train to Jaipur leaves at seven fifteen
// tonight." Every word of it is made up and names nobody.
//
// video-note.mp4: a round Telegram video note's shape, 5 s at 384x384, a desk with "NEW DESK" on it
// and the words "What do you think of this?".
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(join(tmpdir(), "video-fixture-"));

/**
 * @param {string} command
 * @param {readonly string[]} args
 */
function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} failed`);
}

/**
 * @param {number} width
 * @param {number} height
 * @param {string} body
 */
const still = (width, height, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}">${body}</svg>`;

/**
 * @param {string} name
 * @param {string} svg
 */
async function png(name, svg) {
  const path = join(work, name);
  await sharp(Buffer.from(svg)).png().toFile(path);
  return path;
}

try {
  const platform = await png(
    "platform.png",
    still(
      640,
      360,
      `<rect width="640" height="360" fill="#0b2545"/><rect x="60" y="110" width="520" height="140" rx="12" fill="#ffffff"/><text x="320" y="210" font-family="Helvetica" font-size="84" font-weight="700" fill="#0b2545" text-anchor="middle">PLATFORM 9</text>`
    )
  );
  const coach = await png(
    "coach.png",
    still(
      640,
      360,
      `<rect width="640" height="360" fill="#2a9d3f"/><text x="320" y="215" font-family="Helvetica" font-size="110" font-weight="700" fill="#000000" text-anchor="middle">COACH B4</text>`
    )
  );
  const stop = await png(
    "stop.png",
    still(
      640,
      360,
      `<rect width="640" height="360" fill="#ffffff"/><polygon points="250,60 390,60 490,160 490,200 390,300 250,300 150,200 150,160" fill="#c1121f"/><text x="320" y="210" font-family="Helvetica" font-size="80" font-weight="700" fill="#ffffff" text-anchor="middle">STOP</text>`
    )
  );
  run("espeak-ng", [
    "-w",
    join(work, "facts.wav"),
    "The train to Jaipur leaves at seven fifteen tonight.",
  ]);
  run("ffmpeg", [
    "-nostdin",
    "-loglevel",
    "error",
    "-y",
    "-loop",
    "1",
    "-t",
    "7",
    "-i",
    platform,
    "-loop",
    "1",
    "-t",
    "7",
    "-i",
    coach,
    "-loop",
    "1",
    "-t",
    "6",
    "-i",
    stop,
    "-i",
    join(work, "facts.wav"),
    "-filter_complex",
    "[0:v][1:v][2:v]concat=n=3:v=1:a=0,fps=15,format=yuv420p[v];[3:a]apad=whole_dur=20[a]",
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-t",
    "20",
    "-c:v",
    "libx264",
    "-preset",
    "veryslow",
    "-crf",
    "30",
    "-c:a",
    "aac",
    "-b:a",
    "32k",
    "-ac",
    "1",
    "-movflags",
    "+faststart",
    join(here, "video-facts.mp4"),
  ]);

  const desk = await png(
    "desk.png",
    still(
      384,
      384,
      `<rect width="384" height="384" fill="#e9d8a6"/><rect x="40" y="170" width="304" height="40" fill="#8b5a2b"/><rect x="60" y="210" width="20" height="120" fill="#8b5a2b"/><rect x="304" y="210" width="20" height="120" fill="#8b5a2b"/><text x="192" y="130" font-family="Helvetica" font-size="52" font-weight="700" fill="#1d3557" text-anchor="middle">NEW DESK</text>`
    )
  );
  run("espeak-ng", [
    "-w",
    join(work, "note.wav"),
    "What do you think of this?",
  ]);
  run("ffmpeg", [
    "-nostdin",
    "-loglevel",
    "error",
    "-y",
    "-loop",
    "1",
    "-t",
    "5",
    "-i",
    desk,
    "-i",
    join(work, "note.wav"),
    "-filter_complex",
    "[0:v]fps=15,format=yuv420p[v];[1:a]apad=whole_dur=5[a]",
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-t",
    "5",
    "-c:v",
    "libx264",
    "-preset",
    "veryslow",
    "-crf",
    "30",
    "-c:a",
    "aac",
    "-b:a",
    "32k",
    "-ac",
    "1",
    "-movflags",
    "+faststart",
    join(here, "video-note.mp4"),
  ]);
} finally {
  rmSync(work, { recursive: true, force: true });
}
