/**
 * A video's index and its close look on the real decoder (B3, decisions MVQ1 to MVQ3): every still
 * shows the moment its label says, a cut is found and gets a still of its own, and the sound that
 * keeps its times never goes through the silence squeeze. Every film here is made at run time.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { videoMoments } from "@config/settings";
import type { Ctl } from "@core/ports/common";
import { localMediaDefinition } from "@adapters/media/local-media/definition";
import { chosenTimes, sceneStills } from "@adapters/media/local-media/video";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- What compose would hand this adapter on a real host.
const searchPath = process.env.PATH;
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const folder = mkdtempSync(join(tmpdir(), "b3-video-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

function ffmpeg(args: readonly string[]) {
  const ran = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], {
    encoding: "utf8",
  });
  if (ran.status !== 0) throw new Error(ran.stderr);
}

const port = (env: Record<string, string | undefined>) =>
  localMediaDefinition.create({
    env,
    fetch: () => Promise.reject(new Error("no network here")),
    now: Date.now,
    routeFor: () => ({ model: "none" }),
  });

/**
 * A minute whose brightness says the time: video level 16 at 0 s and 3.5 more a second, which a
 * still's full-range grey reads back as about 4.08 a second (`secondsOfGrey`), ten
 * frames a second, with a quiet stretch in its sound from 10 s to 40 s and a tone either side.
 */
function clockFilm() {
  const path = join(folder, "clock.mp4");
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "nullsrc=s=320x180:r=10:d=60,geq=lum='16+3.5*T':cb=128:cr=128",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=16000:duration=60,volume='if(between(t,10,40),0,1)':eval=frame",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-g",
    "10",
    "-c:a",
    "aac",
    "-shortest",
    path,
  ]);
  return new Uint8Array(readFileSync(path));
}

/** Five minutes of grey with a red card from 3:42.0 to 3:44.5: one cut in, one out. */
function cardFilm() {
  const path = join(folder, "card.mp4");
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=c=gray:s=320x180:r=10:d=300",
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=320x180:r=10:d=300",
    "-filter_complex",
    "[0][1]overlay=enable='between(t,222,224.5)'",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    path,
  ]);
  return new Uint8Array(readFileSync(path));
}

/** A still's grey back to the second it shows: video levels 16 to 235 are 0 to 255 in a JPEG. */
const secondsOfGrey = (grey: number) => (grey * 219) / 255 / 3.5;

async function meanGrey(bytes: Uint8Array) {
  const stats = await sharp(bytes).greyscale().stats();
  return stats.channels[0]?.mean ?? -1;
}

describe("times chosen and scene stills (MVQ1, MVQ2)", () => {
  it("keeps chosen times inside the film, in order, each once", () => {
    expect(chosenTimes([30, 5, 5, 90, -1, Number.NaN], 60, 12)).toEqual([
      5, 30,
    ]);
    expect(chosenTimes([1, 2, 3], 60, 2)).toEqual([1, 2]);
  });

  it("takes the first change a minute that is clear of a planned still", () => {
    expect(
      sceneStills({
        changesAt: [10, 20, 65, 222, 224.5],
        planned: [10.1],
        perMinute: 1,
        room: 3,
        lookedAt: 300,
      })
    ).toEqual([20.2, 65.2, 222.2]);
  });
});

// Real FFmpeg makes and reads each film, which takes seconds alone and longer beside the whole
// suite, so each case has the decoder's own cap and not the 5 s default (MFI).
describe.runIf(hasFfmpeg)(
  "a made film through the real decoder (MVQ1 to MVQ3)",
  { timeout: 120_000 },
  () => {
    it("draws each still at the time its label says", async () => {
      const read = await port({ PATH: searchPath }).readVideo?.(
        {
          bytes: clockFilm(),
          container: "mp4",
          maxFrames: 12,
          maxSidePx: 512,
          maxSeconds: 600,
          maxMs: 60_000,
          at: [7.5, 31.2, 52],
          sound: "none",
        },
        ctl
      );
      expect(read?.frames.map((frame) => frame.atSeconds)).toEqual([
        7.5, 31.2, 52,
      ]);
      expect(read?.audio).toBeUndefined();
      const off = await Promise.all(
        (read?.frames ?? []).map(async (frame) =>
          Math.abs(secondsOfGrey(await meanGrey(frame.bytes)) - frame.atSeconds)
        )
      );
      // About 4 grey levels a second: within half a second of the label, on a JPEG.
      expect(off.every((seconds) => seconds < 0.5)).toBe(true);
    });

    it("follows the table for a minute's film: 24 stills, 2.5 s apart, each true to its label", async () => {
      const read = await port({ PATH: searchPath }).readVideo?.(
        {
          bytes: clockFilm(),
          container: "mp4",
          maxFrames: videoMoments.indexMostStills,
          maxSidePx: 512,
          maxSeconds: 600,
          maxMs: 60_000,
          spread: videoMoments.spread,
          sound: "none",
        },
        ctl
      );
      const times = read?.frames.map((frame) => frame.atSeconds) ?? [];
      expect(times).toHaveLength(24);
      expect(times[0]).toBe(1.25);
      expect(times.at(-1)).toBe(58.75);
      const greys = await Promise.all(
        (read?.frames ?? []).map((frame) => meanGrey(frame.bytes))
      );
      const off = greys.map((grey, at) =>
        Math.abs(secondsOfGrey(grey) - (times[at] ?? Number.NaN))
      );
      expect(off.every((seconds) => seconds < 0.5)).toBe(true);
      // One picture of all 24, near square, under a photo's longest side.
      expect(read?.sheet?.columns).toBe(4);
      expect(
        Math.max(read?.sheet?.width ?? 0, read?.sheet?.height ?? 0)
      ).toBeLessThanOrEqual(2560);
    });

    it("finds the cut at 3:42 and gives it a still that shows the card", async () => {
      const read = await port({ PATH: searchPath }).readVideo?.(
        {
          bytes: cardFilm(),
          container: "mp4",
          maxFrames: videoMoments.indexMostStills,
          maxSidePx: 512,
          maxSeconds: 600,
          maxMs: 90_000,
          spread: videoMoments.spread,
          sound: "none",
        },
        ctl
      );
      expect(
        read?.sceneChangesAt?.some((at) => Math.abs(at - 222) <= 0.5)
      ).toBe(true);
      const scene = read?.frames.find((frame) => frame.scene === true);
      expect(scene).toBeDefined();
      expect(Math.abs((scene?.atSeconds ?? 0) - 222)).toBeLessThan(1);
      const { channels } = await sharp(scene?.bytes).stats();
      // Red, not grey: the card is what the still shows.
      expect(
        (channels[0]?.mean ?? 0) - (channels[1]?.mean ?? 0)
      ).toBeGreaterThan(100);
      // 30 even stills, and the stills on the even spread never show the card.
      expect(read?.frames.filter((frame) => frame.scene !== true)).toHaveLength(
        30
      );
    });

    it("hands over the timed sound whole, and never through the silence squeeze", async () => {
      // A wrapper that writes down every command line before running the real binary.
      const log = join(folder, "commands.log");
      const wrapper = join(folder, "ffmpeg-logged");
      writeFileSync(
        wrapper,
        `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nexec ffmpeg "$@"\n`
      );
      chmodSync(wrapper, 0o755);
      const logged = port({ PATH: searchPath, FFMPEG_PATH: wrapper });
      const read = await logged.readVideo?.(
        {
          bytes: clockFilm(),
          container: "mp4",
          maxFrames: 2,
          maxSidePx: 256,
          maxSeconds: 600,
          maxMs: 60_000,
          sound: "timed",
        },
        ctl
      );
      const commands = readFileSync(log, "utf8").trim().split("\n");
      const audioRuns = commands.filter((line) => line.includes("-map 0:a:0"));
      // The squeezed sound for an untimed transcriber, and the timed one with nothing taken out.
      expect(audioRuns).toHaveLength(2);
      expect(
        audioRuns.filter((line) => line.includes("silenceremove"))
      ).toHaveLength(1);
      const durationOf = (bytes: Uint8Array | undefined) => {
        const path = join(
          folder,
          `sound-${String(Math.random()).slice(2)}.m4a`
        );
        writeFileSync(path, bytes ?? new Uint8Array());
        const probed = spawnSync(
          "ffprobe",
          [
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            path,
          ],
          { encoding: "utf8" }
        );
        return Number(probed.stdout.trim());
      };
      // The timed sound runs the film's whole minute; the squeezed one lost its 30 quiet seconds.
      expect(Math.abs(durationOf(read?.timedAudio?.bytes) - 60)).toBeLessThan(
        0.5
      );
      expect(durationOf(read?.audio?.bytes)).toBeLessThan(40);
    });
  }
);
