/**
 * A GIF as a short silent H.264 MP4, through the same `ffmpeg` binary that converts voice notes
 * (decision MCH3), for a channel with no GIF of its own. The same care as there: the GIF demuxer is
 * named, so a playlist dressed as a GIF is never read; only local files; a cap on what it may hold
 * in memory; a private folder; a time limit; and a cap on the output's size.
 *
 * The H.264 encoder is the first this host's build has, in this order: OpenH264 (what the code
 * machine's sandbox image carries, in its pinned LGPL build, HX11), macOS's own VideoToolbox,
 * then libx264. The server image runs Debian's ffmpeg, a GPL build, as a separate program: it is
 * our private service and never distributed (the founders' answer F19, C3F19). A build without any
 * of them fails as a missing transcoder, which is the host's problem and not the file's.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type {
  AnimationToVideoRequest,
  AnimationVideo,
} from "@core/ports/media";
import { runTranscoder } from "./transcode";
import type { TranscoderHost } from "./transcode";

const encoders = ["libopenh264", "h264_videotoolbox", "libx264"] as const;

function argumentsFor(
  request: AnimationToVideoRequest,
  encoder: string,
  inputPath: string,
  outputPath: string
) {
  const width = Math.max(16, Math.floor(request.maxWidth / 2) * 2);
  return [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-max_alloc",
    "536870912",
    "-protocol_whitelist",
    "file",
    "-f",
    "gif",
    "-i",
    inputPath,
    "-t",
    String(request.maxSeconds),
    "-map",
    "0:v:0",
    "-an",
    "-sn",
    "-dn",
    "-map_metadata",
    "-1",
    // Even sides, as H.264 needs, and never wider than asked.
    "-vf",
    `scale=trunc(min(iw\\,${String(width)})/2)*2:-2,setsar=1,format=yuv420p`,
    "-c:v",
    encoder,
    "-movflags",
    "+faststart",
    "-fs",
    String(request.maxBytes),
    "-f",
    "mp4",
    "-y",
    outputPath,
  ];
}

export async function animationToVideoBytes(
  request: AnimationToVideoRequest,
  host: TranscoderHost,
  ctl: Ctl
): Promise<AnimationVideo> {
  const folder = await mkdtemp(join(tmpdir(), "animation-"));
  try {
    // Neither name comes from the sender. The private folder is the only place they live.
    const inputPath = join(folder, "input");
    const outputPath = join(folder, "output.mp4");
    await writeFile(inputPath, request.bytes, { mode: 0o600 });
    let last: unknown;
    /* oxlint-disable eslint/no-await-in-loop -- One encoder at a time, the first this build has. */
    for (const encoder of encoders) {
      try {
        await runTranscoder(
          host,
          argumentsFor(request, encoder, inputPath, outputPath),
          request.maxMs,
          ctl
        );
        const bytes = await readFile(outputPath);
        if (bytes.length === 0) {
          throw new PortError(
            mediaFailureCodes.unreadable,
            "This GIF came out empty."
          );
        }
        return { bytes: new Uint8Array(bytes), mediaType: "video/mp4" };
      } catch (cause) {
        // A missing binary, a cancel or the time limit is the same for every encoder.
        if (
          cause instanceof PortError &&
          cause.code !== mediaFailureCodes.unreadable
        ) {
          throw cause;
        }
        last = cause;
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    throw last instanceof PortError
      ? last
      : new PortError(
          mediaFailureCodes.unreadable,
          "This GIF could not be converted."
        );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
