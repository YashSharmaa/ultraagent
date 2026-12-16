/**
 * A video, as stills and sound (decision AC3, VO-08). The same `ffmpeg` binary that converts voice
 * notes reads it, held to what the transcoder is held to: the demuxer is named from the bytes, it may
 * open local files only, it runs in a private temporary folder, and it dies at a time limit.
 *
 * Stills are spread evenly over what is looked at, each drawn again from decoded pixels into a JPEG
 * that holds nothing else, and its sound comes out as a voice note's does. Nothing is kept.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type {
  ReadVideo,
  ReadVideoRequest,
  VideoContainer,
  VideoFrame,
} from "@core/ports/media";
import { spreadTimes, thinned } from "@core/ports/video-schedule";
import { runTranscoder, transcodeFile } from "./transcode";
import type { TranscoderHost } from "./transcode";

const demuxers: Readonly<Record<VideoContainer, string>> = {
  mp4: "mov",
  matroska: "matroska",
  avi: "avi",
  ogg: "ogg",
};

/** Any quiet longer than a second, below -45 dB, taken out of the sound before it is heard. */
const squeezeSilence =
  "silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_duration=1:stop_threshold=-45dB";

/** Under this, a still a second or two in is as good as two. */
const shortVideoSeconds = 4;

/** What a look at the file says before anything is decoded: its length, and what streams it has. */
interface Probe {
  readonly durationSeconds: number;
  readonly hasVideo: boolean;
  readonly hasAudio: boolean;
}

/** `ffmpeg -i` with no output says what it found on its error stream, and exits 1 by design. */
function probe(
  host: TranscoderHost,
  demuxer: string,
  inputPath: string,
  maxMs: number,
  ctl: Ctl
) {
  return new Promise<Probe>((resolve, reject) => {
    const child = spawn(
      host.binary,
      [
        "-nostdin",
        "-hide_banner",
        "-protocol_whitelist",
        "file",
        "-f",
        demuxer,
        "-i",
        inputPath,
      ],
      {
        stdio: ["ignore", "ignore", "pipe"],
        signal: ctl.signal,
        timeout: maxMs,
        killSignal: "SIGKILL",
        env: { NODE_ENV: "production", PATH: host.searchPath },
      }
    );
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => {
      // What it says about one file is short; anything past this is not about streams.
      if (said.length < 16_384) said += chunk.toString("utf8");
    });
    child.once("error", (cause: NodeJS.ErrnoException) => {
      reject(
        cause.code === "ENOENT" || cause.code === "EACCES"
          ? new PortError(
              mediaFailureCodes.transcoderMissing,
              "No video reader is installed on this host.",
              { retryable: true, cause }
            )
          : new PortError(
              mediaFailureCodes.unreadable,
              "This video could not be opened.",
              { cause }
            )
      );
    });
    child.once("close", (_code, signal) => {
      if (signal === "SIGKILL") {
        reject(
          new PortError(
            mediaFailureCodes.timedOut,
            "Opening this video took too long."
          )
        );
        return;
      }
      const duration = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/u.exec(
        said
      );
      const hasVideo = /Stream #\d+:\d+[^:]*: Video:/u.test(said);
      if (!duration || !hasVideo) {
        reject(
          new PortError(
            mediaFailureCodes.unreadable,
            "This file holds no video that could be read."
          )
        );
        return;
      }
      resolve({
        durationSeconds:
          Number(duration[1]) * 3600 +
          Number(duration[2]) * 60 +
          Number(duration[3]),
        hasVideo,
        hasAudio: /Stream #\d+:\d+[^:]*: Audio:/u.test(said),
      });
    });
  });
}

/** Where each still is taken, half a step in so a fade from black is not one of them. */
export function stillTimes(lookedAt: number, maxFrames: number) {
  if (lookedAt <= 0 || maxFrames <= 0) return [0];
  const wanted =
    lookedAt < shortVideoSeconds
      ? Math.min(2, maxFrames)
      : Math.min(maxFrames, Math.max(2, Math.round(lookedAt / 2.5)));
  const step = lookedAt / wanted;
  return Array.from(
    { length: wanted },
    (_, index) => Math.round((step / 2 + index * step) * 100) / 100
  );
}

/** Stills asked for at set times: inside what is looked at, in order, each once, `most` at most. */
export function chosenTimes(
  at: readonly number[],
  lookedAt: number,
  most: number
) {
  const inside = at
    .filter((time) => Number.isFinite(time) && time >= 0 && time < lookedAt)
    .map((time) => Math.round(time * 100) / 100);
  return [...new Set(inside)]
    .toSorted((a, b) => a - b)
    .slice(0, Math.max(0, most));
}

/**
 * The scene changes worth a still of their own (decision MVQ2): in each minute, the first change at
 * least `apartSeconds` from every still already planned, `perMinute` at most, and no more than
 * `room` in all. A change is drawn a moment after it is found, so the still shows the new scene.
 */
export function sceneStills(input: {
  readonly changesAt: readonly number[];
  readonly planned: readonly number[];
  readonly perMinute: number;
  readonly room: number;
  readonly lookedAt: number;
}) {
  const apartSeconds = 1;
  const taken = new Map<number, number>();
  const picked: number[] = [];
  for (const change of input.changesAt) {
    if (picked.length >= input.room) break;
    const at = Math.round((change + sceneSettleSeconds) * 100) / 100;
    if (at >= input.lookedAt) continue;
    const minute = Math.floor(change / 60);
    if ((taken.get(minute) ?? 0) >= input.perMinute) continue;
    if (
      [...input.planned, ...picked].some(
        (time) => Math.abs(time - at) < apartSeconds
      )
    ) {
      continue;
    }
    taken.set(minute, (taken.get(minute) ?? 0) + 1);
    picked.push(at);
  }
  return picked;
}

/** How late after a found change its still is drawn, past a seek's rounding to the frame before. */
const sceneSettleSeconds = 0.2;

/** Scene changes are looked for in frames this many a second, this wide: a cut, not a detail. */
const sceneSampling = { fps: 4, width: 160 } as const;

/** No film needs more than this many changes listed; past it the rest are not read. */
const mostSceneChanges = 2000;

/**
 * Where the picture changes, by FFmpeg's own scene score on small frames a few a second (MVQ2).
 * Nothing but `pts_time` is read from what it says. A failure here costs only the scene stills.
 */
function sceneChanges(input: {
  readonly host: TranscoderHost;
  readonly demuxer: string;
  readonly inputPath: string;
  readonly lookedAt: number;
  readonly threshold: number;
  readonly maxMs: number;
  readonly ctl: Ctl;
}) {
  return new Promise<readonly number[]>((resolve) => {
    if (input.maxMs <= 0) {
      resolve([]);
      return;
    }
    const threshold = Math.min(0.95, Math.max(0.05, input.threshold));
    const child = spawn(
      input.host.binary,
      [
        "-nostdin",
        "-hide_banner",
        "-nostats",
        "-loglevel",
        "info",
        "-max_alloc",
        "536870912",
        "-protocol_whitelist",
        "file",
        "-f",
        input.demuxer,
        "-i",
        input.inputPath,
        "-t",
        input.lookedAt.toFixed(2),
        "-map",
        "0:v:0",
        "-an",
        "-sn",
        "-dn",
        "-vf",
        `fps=${String(sceneSampling.fps)},scale=${String(sceneSampling.width)}:-2,select='gt(scene,${threshold.toFixed(2)})',showinfo`,
        "-f",
        "null",
        "-",
      ],
      {
        stdio: ["ignore", "ignore", "pipe"],
        signal: input.ctl.signal,
        timeout: input.maxMs,
        killSignal: "SIGKILL",
        env: { NODE_ENV: "production", PATH: input.host.searchPath },
      }
    );
    const found: number[] = [];
    let rest = "";
    child.stderr.on("data", (chunk: Buffer) => {
      const lines = (rest + chunk.toString("utf8")).split("\n");
      rest = (lines.pop() ?? "").slice(-4096);
      for (const line of lines) {
        if (found.length >= mostSceneChanges) return;
        if (!line.includes("Parsed_showinfo")) continue;
        const time = /\bpts_time:\s*(\d+(?:\.\d+)?)/u.exec(line)?.[1];
        if (time !== undefined) found.push(Number(time));
      }
    });
    child.once("error", () => {
      resolve([]);
    });
    child.once("close", () => {
      resolve(found.toSorted((a, b) => a - b));
    });
  });
}

async function loadSharp() {
  try {
    return (await import("sharp")).default;
  } catch (cause) {
    throw new PortError(
      mediaFailureCodes.decoderMissing,
      "The image library would not load on this host.",
      { retryable: true, cause }
    );
  }
}

/** Each still on its own seek, so the times are exactly the ones asked for. */
async function drawStills(input: {
  readonly host: TranscoderHost;
  readonly demuxer: string;
  readonly folder: string;
  readonly inputPath: string;
  readonly times: readonly number[];
  /** Which of the times were found as scene changes. */
  readonly scenes?: ReadonlySet<number> | undefined;
  readonly maxSidePx: number;
  readonly deadline: number;
  readonly ctl: Ctl;
}): Promise<readonly VideoFrame[]> {
  const sharp = await loadSharp();
  const side = Math.max(64, Math.floor(input.maxSidePx));
  const frames: VideoFrame[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One decoder at a time keeps a host's memory flat. */
  for (const [index, at] of input.times.entries()) {
    const left = input.deadline - Date.now();
    if (left <= 0) break;
    const name = `still-${String(index).padStart(2, "0")}.jpg`;
    await runTranscoder(
      input.host,
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-max_alloc",
        "536870912",
        "-protocol_whitelist",
        "file",
        "-ss",
        at.toFixed(2),
        "-f",
        input.demuxer,
        "-i",
        input.inputPath,
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-an",
        "-sn",
        "-dn",
        "-map_metadata",
        "-1",
        "-vf",
        // Fitted inside the side, and never drawn larger than it was.
        `scale=w='min(iw,${String(side)})':h='min(ih,${String(side)})':force_original_aspect_ratio=decrease`,
        "-q:v",
        "3",
        "-f",
        "image2",
        "-y",
        join(input.folder, name),
      ],
      left,
      input.ctl
    ).catch((cause: unknown) => {
      // A seek past the last frame draws nothing, which only means one still fewer.
      if (
        cause instanceof PortError &&
        cause.code === mediaFailureCodes.timedOut
      ) {
        throw cause;
      }
    });
    const written = await readFile(join(input.folder, name)).catch(
      () => undefined
    );
    if (written === undefined || written.length === 0) continue;
    // Drawn again from its pixels, so what goes on holds nothing of the file but what it shows.
    const { data, info } = await sharp(written, { failOn: "error" })
      .rotate()
      .jpeg({ quality: 80, mozjpeg: false })
      .toBuffer({ resolveWithObject: true })
      .catch((cause: unknown) => {
        throw new PortError(
          mediaFailureCodes.unreadable,
          "A still from this video could not be drawn.",
          { cause }
        );
      });
    frames.push({
      atSeconds: at,
      scene: input.scenes?.has(at) === true ? true : undefined,
      bytes: new Uint8Array(data),
      mediaType: "image/jpeg",
      width: info.width,
      height: info.height,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return frames;
}

/** "1:05", as the stills are marked. */
function clockOf(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, "0")}`;
}

/** The most a sheet may be on its longer side, under the 2,560 a photo is held to here. */
const sheetMaxSide = 2560;

/**
 * The stills as one picture in a grid, each with its time drawn in its corner in our own words.
 * Undefined when there is nothing to draw, which leaves the stills to go on their own.
 */
async function sheetOf(frames: readonly VideoFrame[]) {
  if (frames.length === 0) return undefined;
  const sharp = await loadSharp();
  const cellWidth = Math.max(...frames.map(({ width }) => width));
  const cellHeight = Math.max(...frames.map(({ height }) => height));
  // Up to eight as before; an index of more is laid out near square, so no still is a sliver
  // once the sheet is held to its longest side (MVQ2).
  const columns =
    frames.length === 1
      ? 1
      : frames.length > 8
        ? Math.ceil(Math.sqrt((frames.length * cellHeight) / cellWidth))
        : cellWidth >= cellHeight
          ? 2
          : Math.min(4, frames.length);
  const rows = Math.ceil(frames.length / columns);
  const gap = 8;
  const width = columns * cellWidth + (columns - 1) * gap;
  const height = rows * cellHeight + (rows - 1) * gap;
  const label = Math.max(18, Math.round(cellHeight / 14));
  const marks = frames
    .map((frame, at) => {
      const x = (at % columns) * (cellWidth + gap);
      const y = Math.floor(at / columns) * (cellHeight + gap);
      const text = clockOf(frame.atSeconds);
      const boxWidth = Math.round(label * (0.62 * text.length + 0.9));
      return `<rect x="${String(x + 6)}" y="${String(y + 6)}" width="${String(boxWidth)}" height="${String(Math.round(label * 1.5))}" rx="6" fill="#000000" fill-opacity="0.72"/><text x="${String(x + 6 + Math.round(label * 0.45))}" y="${String(y + 6 + Math.round(label * 1.1))}" font-family="Helvetica, Arial, sans-serif" font-size="${String(label)}" font-weight="700" fill="#ffffff">${text}</text>`;
    })
    .join("");
  const overlay = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}">${marks}</svg>`
  );
  const drawn = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 24, g: 24, b: 24 },
    },
  })
    .composite([
      ...frames.map((frame, at) => ({
        input: Buffer.from(frame.bytes),
        left: (at % columns) * (cellWidth + gap),
        top: Math.floor(at / columns) * (cellHeight + gap),
      })),
      { input: overlay, left: 0, top: 0 },
    ])
    .jpeg({ quality: 80 })
    .toBuffer();
  // Held to a photo's longest side, so it never goes larger than one could.
  const fitted =
    Math.max(width, height) <= sheetMaxSide
      ? { data: drawn, width, height }
      : await sharp(drawn)
          .resize({ width: sheetMaxSide, height: sheetMaxSide, fit: "inside" })
          .jpeg({ quality: 80 })
          .toBuffer({ resolveWithObject: true })
          .then(({ data, info }) => ({
            data,
            width: info.width,
            height: info.height,
          }));
  return {
    bytes: new Uint8Array(fitted.data),
    mediaType: "image/jpeg" as const,
    width: fitted.width,
    height: fitted.height,
    columns,
  };
}

export async function readVideoBytes(
  request: ReadVideoRequest,
  host: TranscoderHost,
  ctl: Ctl
): Promise<ReadVideo> {
  const folder = await mkdtemp(join(tmpdir(), "video-"));
  const deadline = Date.now() + request.maxMs;
  try {
    // Neither name comes from the sender. The private folder is the only place they live.
    const inputPath = join(folder, "input");
    await writeFile(inputPath, request.bytes, { mode: 0o600 });
    const demuxer = demuxers[request.container];
    const found = await probe(
      host,
      demuxer,
      inputPath,
      Math.min(request.maxMs, 15_000),
      ctl
    );
    const lookedAt = Math.min(found.durationSeconds, request.maxSeconds);
    const spread =
      request.at === undefined && request.spread !== undefined
        ? spreadTimes(lookedAt, request.spread)
        : undefined;
    const planned =
      request.at !== undefined
        ? chosenTimes(request.at, lookedAt, request.maxFrames)
        : spread !== undefined
          ? thinned(
              spread.evenAt,
              request.maxFrames -
                // Room kept for the scene stills, a third of the stills at most.
                Math.min(
                  Math.ceil(lookedAt / 60) * spread.scenesPerMinute,
                  Math.floor(request.maxFrames / 3)
                )
            )
          : stillTimes(lookedAt, request.maxFrames);
    // Scene changes get at most a fifth of what is left of the time, so the stills still come.
    const changesAt =
      spread === undefined ||
      request.spread === undefined ||
      spread.scenesPerMinute <= 0 ||
      planned.length >= request.maxFrames
        ? undefined
        : await sceneChanges({
            host,
            demuxer,
            inputPath,
            lookedAt,
            threshold: request.spread.sceneThreshold,
            maxMs: Math.floor((deadline - Date.now()) / 5),
            ctl,
          });
    const scenesAt =
      changesAt === undefined || spread === undefined
        ? []
        : sceneStills({
            changesAt,
            planned,
            perMinute: spread.scenesPerMinute,
            room: request.maxFrames - planned.length,
            lookedAt,
          });
    const frames = await drawStills({
      host,
      demuxer,
      folder,
      inputPath,
      times: [...planned, ...scenesAt].toSorted((a, b) => a - b),
      scenes: new Set(scenesAt),
      maxSidePx: request.maxSidePx,
      deadline,
      ctl,
    });
    const sound = request.sound ?? "squeezed";
    const audio =
      found.hasAudio && sound !== "none"
        ? await transcodeFile(
            {
              to: "m4a",
              profile: "speech",
              maxSeconds: request.maxSeconds,
              maxMs: Math.max(1000, deadline - Date.now()),
            },
            demuxer,
            { folder, inputPath },
            host,
            ctl,
            // A film's long quiet stretches are squeezed out: a transcriber reads a few words in a
            // mostly quiet minute as a guess, and is paid by the second.
            squeezeSilence
          ).catch((cause: unknown) => {
            // A video whose sound will not convert is still worth its pictures.
            if (
              cause instanceof PortError &&
              cause.code === mediaFailureCodes.transcoderMissing
            ) {
              throw cause;
            }
            return undefined;
          })
        : undefined;
    // The same sound with nothing taken out, so a word's time is the film's (MVQ3). Never squeezed.
    const timedAudio =
      found.hasAudio && sound === "timed" && audio !== undefined
        ? await transcodeFile(
            {
              to: "m4a",
              profile: "speech",
              maxSeconds: request.maxSeconds,
              maxMs: Math.max(1000, deadline - Date.now()),
            },
            demuxer,
            { folder, inputPath },
            host,
            ctl
          ).catch(() => undefined)
        : undefined;
    if (frames.length === 0 && audio === undefined) {
      throw new PortError(
        mediaFailureCodes.unreadable,
        "Nothing in this video could be drawn or heard."
      );
    }
    return {
      durationSeconds: Math.round(found.durationSeconds * 10) / 10,
      frames,
      sheet: await sheetOf(frames),
      audio,
      timedAudio,
      sceneChangesAt: changesAt,
      truncated: found.durationSeconds > request.maxSeconds + 0.5,
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
