/**
 * Voice containers the transcriber refuses, through the `ffmpeg` binary. The binary is
 * what works everywhere this runs, a Mac and a Linux server image alike, and what the
 * host must provide is stated in `definition.ts`.
 *
 * `ffmpeg` is a large parser pointed at a file from a stranger, so it gets exactly what
 * it needs. The caller names the demuxer from the bytes, so a playlist or a concat script
 * dressed as audio is never interpreted. It may open local files only, it runs in a
 * private temporary folder, and it dies at a time limit.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type {
  AudioContainer,
  AudioProfile,
  AudioTarget,
  TranscodedAudio,
  TranscodeRequest,
} from "@core/ports/media";

const demuxers: Readonly<Record<AudioContainer, string>> = {
  caf: "caf",
  aac: "aac",
  ogg: "ogg",
  amr: "amr",
  m4a: "mov",
  "3gp": "mov",
  mp3: "mp3",
  wav: "wav",
  aiff: "aiff",
  webm: "matroska",
  flac: "flac",
};

const qualityOf: Readonly<
  Record<AudioProfile, { readonly rate: string; readonly bitrate: string }>
> = {
  speech: { rate: "16000", bitrate: "32k" },
  listening: { rate: "24000", bitrate: "64k" },
};

const encodings: Readonly<
  Record<
    AudioTarget,
    {
      readonly codec: readonly string[];
      readonly muxer: string;
      readonly mediaType: string;
      readonly extension: string;
    }
  >
> = {
  m4a: {
    codec: ["-c:a", "aac", "-movflags", "+faststart"],
    muxer: "ipod",
    mediaType: "audio/mp4",
    extension: "m4a",
  },
  "ogg-opus": {
    codec: ["-c:a", "libopus", "-application", "voip"],
    muxer: "ogg",
    mediaType: "audio/ogg",
    extension: "ogg",
  },
};

/** More than a long note at these bitrates, and well under what a host can hold. */
const maxOutputBytes = 64 * 1024 * 1024;

function argumentsFor(
  request: Omit<TranscodeRequest, "bytes" | "container">,
  demuxer: string,
  inputPath: string,
  outputPath: string,
  /** An audio filter of our own, such as squeezing out a film's silences. Never from the file. */
  filter?: string
) {
  const encoding = encodings[request.to];
  const quality = qualityOf[request.profile];
  return [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-progress",
    "pipe:1",
    "-max_alloc",
    "536870912",
    "-protocol_whitelist",
    "file",
    // Seeking on the input decodes from just before the point and drops what comes before it, so
    // a piece starts where it was asked to, to the sample (decision MTH2).
    ...(request.fromSeconds !== undefined &&
    Number.isFinite(request.fromSeconds) &&
    request.fromSeconds > 0
      ? ["-ss", request.fromSeconds.toFixed(3)]
      : []),
    "-f",
    demuxer,
    "-i",
    inputPath,
    "-t",
    String(request.maxSeconds),
    "-map",
    "0:a:0",
    "-vn",
    "-sn",
    "-dn",
    "-map_metadata",
    "-1",
    ...(filter === undefined ? [] : ["-af", filter]),
    "-ac",
    "1",
    "-ar",
    quality.rate,
    "-b:a",
    quality.bitrate,
    ...encoding.codec,
    "-fs",
    String(maxOutputBytes),
    "-f",
    encoding.muxer,
    "-y",
    outputPath,
  ];
}

/** Where the binary is. The search path goes with it, and no secret of ours does. */
export interface TranscoderHost {
  readonly binary: string;
  readonly searchPath: string | undefined;
}

export function runTranscoder(
  host: TranscoderHost,
  args: readonly string[],
  maxMs: number,
  ctl: Ctl
) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(host.binary, [...args], {
      stdio: ["ignore", "pipe", "ignore"],
      signal: ctl.signal,
      timeout: maxMs,
      killSignal: "SIGKILL",
      env: { NODE_ENV: "production", PATH: host.searchPath },
    });
    let progress = "";
    child.stdout.on("data", (chunk: Buffer) => {
      // Only the last report matters, and a report is short.
      progress = (progress + chunk.toString("utf8")).slice(-2048);
    });
    child.once("error", (cause: NodeJS.ErrnoException) => {
      if (ctl.signal.aborted) {
        reject(new PortError("media.cancelled", "This work was cancelled."));
        return;
      }
      if (cause.code === "ENOENT" || cause.code === "EACCES") {
        reject(
          new PortError(
            mediaFailureCodes.transcoderMissing,
            "No audio transcoder is installed on this host.",
            { retryable: true, cause }
          )
        );
        return;
      }
      reject(
        new PortError(
          mediaFailureCodes.unreadable,
          "This audio could not be transcoded.",
          { cause }
        )
      );
    });
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolve(progress);
        return;
      }
      // The time limit is what sends this signal, and nothing else here does.
      reject(
        signal === "SIGKILL"
          ? new PortError(
              mediaFailureCodes.timedOut,
              "Transcoding this audio took too long."
            )
          : new PortError(
              mediaFailureCodes.unreadable,
              "This audio could not be transcoded."
            )
      );
    });
  });
}

/** Whether the output reached the cut, which is the only way to know more was left. */
function reachedTheCut(progress: string, maxSeconds: number) {
  const reports = [...progress.matchAll(/out_time_us=(\d+)/gu)];
  const lastMicroseconds = Number(reports.at(-1)?.[1] ?? "0");
  return lastMicroseconds >= (maxSeconds - 0.05) * 1_000_000;
}

export async function transcodeAudioBytes(
  request: TranscodeRequest,
  host: TranscoderHost,
  ctl: Ctl
): Promise<TranscodedAudio> {
  const folder = await mkdtemp(join(tmpdir(), "voice-"));
  try {
    // Neither name comes from the sender. The private folder is the only place they live.
    const inputPath = join(folder, "input");
    await writeFile(inputPath, request.bytes, { mode: 0o600 });
    return await transcodeFile(
      request,
      demuxers[request.container],
      { folder, inputPath },
      host,
      ctl
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * The sound of a file already in a private folder, through the demuxer its bytes named. A video's
 * sound comes out the same way a voice note's does (decision AC3).
 */
export async function transcodeFile(
  request: Omit<TranscodeRequest, "bytes" | "container">,
  demuxer: string,
  at: { readonly folder: string; readonly inputPath: string },
  host: TranscoderHost,
  ctl: Ctl,
  filter?: string
): Promise<TranscodedAudio> {
  const encoding = encodings[request.to];
  const outputPath = join(at.folder, `output.${encoding.extension}`);
  const progress = await runTranscoder(
    host,
    argumentsFor(request, demuxer, at.inputPath, outputPath, filter),
    request.maxMs,
    ctl
  );
  const bytes = await readFile(outputPath);
  if (bytes.length === 0) {
    throw new PortError(
      mediaFailureCodes.unreadable,
      "This audio came out empty."
    );
  }
  return {
    bytes: new Uint8Array(bytes),
    mediaType: encoding.mediaType,
    truncated: reachedTheCut(progress, request.maxSeconds),
  };
}
