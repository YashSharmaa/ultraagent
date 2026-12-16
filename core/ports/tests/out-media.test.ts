import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gifOf, mp4Of, webpOf } from "@tests/helpers/out-media-fixtures";
import { readGif, readMp4, readWebp } from "../out-media";

/** FFmpeg's own test sources, drawn in code: nobody's picture or voice. */
function run(args: readonly string[]) {
  return spawnSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    ...args,
  ]);
}

describe("reading what an outbound clip holds (MCH2)", () => {
  it("tells a silent clip from one with sound, with its length and size", () => {
    expect(readMp4(mp4Of({ width: 480, height: 270, seconds: 4 }))).toEqual({
      hasVideo: true,
      hasAudio: false,
      durationSeconds: 4,
      width: 480,
      height: 270,
    });
    expect(readMp4(mp4Of({ audio: true }))).toMatchObject({
      hasVideo: true,
      hasAudio: true,
    });
    expect(readMp4(mp4Of({ video: false, audio: true }))).toMatchObject({
      hasVideo: false,
      hasAudio: true,
    });
  });

  it("knows nothing of a file that is not an MP4, and guesses nothing", () => {
    expect(readMp4(new Uint8Array(4))).toBeUndefined();
    expect(readMp4(gifOf(2))).toBeUndefined();
  });

  it("stops at a box that claims more than the file holds, a size below its header, or a zero loop", () => {
    const clip = mp4Of({ audio: true });
    // The moov box says it is a gigabyte long.
    const lying = clip.slice();
    const moovAt = 16;
    lying.set([0x40, 0, 0, 0], moovAt);
    expect(readMp4(lying)).toBeUndefined();
    // A box of size 4, below its own header.
    const tiny = clip.slice();
    tiny.set([0, 0, 0, 4], moovAt);
    expect(readMp4(tiny)).toBeUndefined();
    // Cut short in the middle of a track: what was read stands, the rest is unknown.
    expect(() => readMp4(clip.subarray(0, clip.length - 30))).not.toThrow();
  });

  it("reads a GIF's frames, and a WebP's size and movement", () => {
    expect(readGif(gifOf(1, 320, 240))).toEqual({
      width: 320,
      height: 240,
      animated: false,
    });
    expect(readGif(gifOf(3))?.animated).toBe(true);
    expect(readWebp(webpOf(512, 300))).toEqual({
      width: 512,
      height: 300,
      animated: false,
    });
    expect(readWebp(webpOf(512, 512, true))?.animated).toBe(true);
    expect(readGif(webpOf(10, 10))).toBeUndefined();
    expect(readWebp(gifOf(2))).toBeUndefined();
  });

  it("survives a GIF whose blocks run off the end", () => {
    const cut = gifOf(3).subarray(0, 40);
    expect(() => readGif(cut)).not.toThrow();
    expect(readGif(cut)?.animated).toBe(false);
  });

  const ffmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
  it.skipIf(ffmpeg.status !== 0)(
    "agrees with what FFmpeg itself writes, sound or none (drawn in code)",
    () => {
      const folder = mkdtempSync(join(tmpdir(), "out-media-"));
      try {
        const silent = join(folder, "silent.mp4");
        const loud = join(folder, "loud.mp4");
        const gif = join(folder, "made.gif");
        run([
          "-f",
          "lavfi",
          "-i",
          "testsrc=size=320x320:rate=10:duration=2",
          "-pix_fmt",
          "yuv420p",
          silent,
        ]);
        run([
          "-f",
          "lavfi",
          "-i",
          "testsrc=size=320x180:rate=10:duration=2",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440:duration=2",
          "-shortest",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          loud,
        ]);
        run(["-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=1", gif]);
        expect(readMp4(readFileSync(silent))).toMatchObject({
          hasVideo: true,
          hasAudio: false,
          width: 320,
          height: 320,
        });
        expect(readMp4(readFileSync(silent))?.durationSeconds).toBeCloseTo(
          2,
          0
        );
        expect(readMp4(readFileSync(loud))).toMatchObject({
          hasVideo: true,
          hasAudio: true,
          width: 320,
          height: 180,
        });
        expect(readGif(readFileSync(gif))).toEqual({
          width: 64,
          height: 48,
          animated: true,
        });
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
    20_000
  );
});
