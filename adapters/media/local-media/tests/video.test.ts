import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { localMediaDefinition } from "../definition";
import { stillTimes } from "../video";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const fixture = (name: string) =>
  new Uint8Array(readFileSync(`tests/fixtures/media/${name}`));
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- What compose would hand this adapter on a real host.
const searchPath = process.env.PATH;
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

const port = localMediaDefinition.create({
  env: { PATH: searchPath },
  fetch: () => Promise.reject(new Error("no network here")),
  now: Date.now,
  routeFor: () => ({ model: "none" }),
});

describe("stills spread over a video (decision AC3)", () => {
  it("takes one every two and a half seconds, half a step in, eight at most", () => {
    expect(stillTimes(20, 8)).toEqual([
      1.25, 3.75, 6.25, 8.75, 11.25, 13.75, 16.25, 18.75,
    ]);
    expect(stillTimes(5, 8)).toEqual([1.25, 3.75]);
    expect(stillTimes(3, 8)).toEqual([0.75, 2.25]);
    expect(stillTimes(600, 8)).toHaveLength(8);
    expect(stillTimes(20, 0)).toEqual([0]);
  });
});

describe.runIf(hasFfmpeg)("a real video, through ffmpeg (VO-08)", () => {
  it("comes out as its stills, fresh JPEGs no larger than it was, and its sound", async () => {
    const read = await port.readVideo?.(
      {
        bytes: fixture("video-facts.mp4"),
        container: "mp4",
        maxFrames: 8,
        maxSidePx: 1024,
        maxSeconds: 600,
        maxMs: 30_000,
      },
      ctl
    );
    expect(read?.durationSeconds).toBe(20);
    expect(read?.truncated).toBe(false);
    expect(read?.frames.map(({ atSeconds }) => atSeconds)).toEqual([
      1.25, 3.75, 6.25, 8.75, 11.25, 13.75, 16.25, 18.75,
    ]);
    const metas = await Promise.all(
      (read?.frames ?? []).map((frame) => sharp(frame.bytes).metadata())
    );
    // Fresh JPEGs of 640 by 360, never drawn larger than they were, with nothing else in them.
    expect(
      metas.map(({ format, width, height, exif }) => [
        format,
        width,
        height,
        exif,
      ])
    ).toEqual(metas.map(() => ["jpeg", 640, 360, undefined]));
    // The green still is the middle one: COACH B4 between 7 and 14 seconds.
    const middle = read?.frames[3];
    const { dominant } = await sharp(middle?.bytes).stats();
    expect(dominant.g).toBeGreaterThan(dominant.r);
    expect(read?.audio?.mediaType).toBe("audio/mp4");
    expect(read?.audio?.bytes.byteLength).toBeGreaterThan(1000);
    // The same eight as one picture, two to a row, each marked with its time (S4 sends 3 files).
    expect(read?.sheet).toMatchObject({
      columns: 2,
      width: 1288,
      height: 1464,
    });
    expect((await sharp(read?.sheet?.bytes).metadata()).format).toBe("jpeg");
  });

  it("looks only at the start of a long one, and says so", async () => {
    const read = await port.readVideo?.(
      {
        bytes: fixture("video-facts.mp4"),
        container: "mp4",
        maxFrames: 4,
        maxSidePx: 256,
        maxSeconds: 10,
        maxMs: 30_000,
      },
      ctl
    );
    expect(read?.truncated).toBe(true);
    expect(read?.frames.every(({ atSeconds }) => atSeconds < 10)).toBe(true);
    expect(read?.frames[0]?.width).toBeLessThanOrEqual(256);
  });

  it("refuses bytes that are no video, and a voice note is no film", async () => {
    await expect(
      port.readVideo?.(
        {
          bytes: new TextEncoder().encode("not a video at all"),
          container: "mp4",
          maxFrames: 4,
          maxSidePx: 256,
          maxSeconds: 10,
          maxMs: 10_000,
        },
        ctl
      )
    ).rejects.toMatchObject({ code: "media.unreadable" });
    await expect(
      port.readVideo?.(
        {
          bytes: fixture("voice.m4a"),
          container: "mp4",
          maxFrames: 4,
          maxSidePx: 256,
          maxSeconds: 10,
          maxMs: 10_000,
        },
        ctl
      )
    ).rejects.toMatchObject({ code: "media.unreadable" });
  });
});
