import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import { readMp4 } from "@core/ports/out-media";
import { animationToVideoBytes } from "../animation";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- What compose would hand this adapter on a real host.
const searchPath = process.env.PATH;
const host = { binary: "ffmpeg", searchPath };
const hasFfmpeg =
  spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const folder = mkdtempSync(join(tmpdir(), "animation-test-"));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** A moving GIF drawn by FFmpeg's own test source: nobody's picture. */
function drawnGif(size: string, seconds: number) {
  const path = join(folder, `${size}-${String(seconds)}.gif`);
  spawnSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `testsrc=size=${size}:rate=10:duration=${String(seconds)}`,
    path,
  ]);
  return new Uint8Array(readFileSync(path));
}

describe.skipIf(!hasFfmpeg)("a GIF as a silent MP4 (MCH3)", () => {
  it("makes an H.264 MP4 with no sound, its sides even and no wider than asked", async () => {
    const made = await animationToVideoBytes(
      {
        bytes: drawnGif("641x321", 2),
        maxSeconds: 10,
        maxBytes: 16 * 1024 * 1024,
        maxWidth: 480,
        maxMs: 20_000,
      },
      host,
      ctl
    );
    expect(made.mediaType).toBe("video/mp4");
    const facts = readMp4(made.bytes);
    expect(facts).toMatchObject({
      hasVideo: true,
      hasAudio: false,
      width: 480,
    });
    expect((facts?.height ?? 1) % 2).toBe(0);
    expect(facts?.durationSeconds).toBeCloseTo(2, 0);
  }, 30_000);

  it("cuts a long GIF at the limit", async () => {
    const made = await animationToVideoBytes(
      {
        bytes: drawnGif("160x120", 6),
        maxSeconds: 2,
        maxBytes: 16 * 1024 * 1024,
        maxWidth: 480,
        maxMs: 20_000,
      },
      host,
      ctl
    );
    expect(readMp4(made.bytes)?.durationSeconds ?? 99).toBeLessThanOrEqual(2.2);
  }, 30_000);

  it("refuses bytes that are not a GIF, and never reads them as anything else", async () => {
    const playlist = new TextEncoder().encode(
      "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\nfile:///etc/passwd\n"
    );
    await expect(
      animationToVideoBytes(
        {
          bytes: playlist,
          maxSeconds: 2,
          maxBytes: 1024 * 1024,
          maxWidth: 480,
          maxMs: 10_000,
        },
        host,
        ctl
      )
    ).rejects.toMatchObject({ code: mediaFailureCodes.unreadable });
  }, 30_000);

  it("says the host has no transcoder when there is none", async () => {
    const missing = animationToVideoBytes(
      {
        bytes: drawnGif("32x32", 1),
        maxSeconds: 2,
        maxBytes: 1024 * 1024,
        maxWidth: 480,
        maxMs: 10_000,
      },
      { binary: join(folder, "no-ffmpeg-here"), searchPath },
      ctl
    );
    await expect(missing).rejects.toBeInstanceOf(PortError);
    await expect(missing).rejects.toMatchObject({
      code: mediaFailureCodes.transcoderMissing,
    });
  });
});
