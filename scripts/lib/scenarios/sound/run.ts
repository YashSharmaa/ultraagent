/**
 * The sound round's one live final gate (plan, "The integrator", step 3; decision SNX4), about
 * $0.20 at ElevenLabs and a few cents of checks, on made-up words that name nobody:
 *
 * 1. A 30 s made video with soft piano and a rain ambience, through the founders' path: the real
 *    control plane with India at `internal` (the overlay turns sound on there), the gated ports, the
 *    live two-question check (`describeWith`), the vision model's look, and the code machine on the
 *    round's candidate image under gVisor with its network denied. The narration is in the default
 *    stock voice. The file and a still are kept for the founders to watch.
 * 2. One standalone sound effect with loop on v3, its join measured by the probes' `loop-check.mjs`
 *    method (the clip played twice; the join's 5 ms high-frequency energy against the clip's 99th
 *    percentile window).
 * 3. One cleaned recording of a stock-voice line, recorded by its `audio-isolation-id`, then the
 *    clearing job swept until it is deleted and read back as gone (a second delete's 404), within
 *    ten minutes of being made. Speech made here is deleted and read back the same way.
 * 4. The record's report, as `pnpm ctl vendor-items` prints it: sound and music kept, by hand.
 *
 *   ELEVENLABS_VOICE_ID unset, LOCAL_STATE_DIR=<own folder>, LIVE_BUDGET_USD=0.30, \
 *   pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/sound/run.ts --image localhost/sandbox-image:<the round's tag> \
 *     --keep <folder for the founders>
 *
 * It never lists the account and names no id but its own; it prints no id.
 */
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import {
  createVendorItemJobs,
  elevenlabsForgetters,
} from "@compose/vendor-items";
import controlPlane from "@config/control-plane";
import { audioMaking, madeVideo } from "@config/settings";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { cleanRecording, makeSoundEffect } from "@core/media/made-sound";
import { mediaLimits } from "@core/media/limits";
import {
  lookInBatches,
  makeSlideshowVideo,
  stillsQuestion,
} from "@core/media/made-video";
import type { StillsLook } from "@core/media/made-video";
import { makeNarration } from "@core/media/narration";
import type { ClearingLimits } from "@core/vendor-items/clearing";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { describeWith } from "@agent/lib/media/sound-checks";
import { jsonIn } from "@agent/lib/messaging/action-cards";
import { reportLines } from "../../../ctl/vendor-items";
import { startLiveBudget } from "../../live-budget";
import { openVendorItemsRecord } from "../../vendor-items-record";
import { processEnvironment } from "../../../../shared/environment/process.ts";
import { labelText, probe, startMachine } from "../b6/made-video";
import type { LaneCheck } from "../b6/made-video";

const liveBudget = startLiveBudget({
  label: "sound:final-gate",
  estimateUsd: 0.25,
});
const environment = processEnvironment();
const stateDir = environment.LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error("Set LOCAL_STATE_DIR to a folder of this run's own.");
const option = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
};
const image = option("image");
if (image === undefined || image.endsWith(":arm64"))
  throw new Error("--image names the round's candidate, never :arm64.");
const keep = option("keep");
if (keep !== undefined) mkdirSync(keep, { recursive: true });
/** Which parts to make (`--parts video,loop,clean`); the sweep and the report always run. */
const parts = new Set((option("parts") ?? "video,loop,clean").split(","));

/** The vendor's listed prices (probes, section e), for the budget's note. */
const usd = {
  flashPerChar: 0.000_04,
  effectPerSecond: 0.12 / 60,
  musicPerSecond: 0.15 / 60,
  isolationPerSecond: 0.12 / 60,
};

/** About 30 s on Flash: our own words, naming nobody. */
const narration =
  "Here is a quiet look back at a slow weekend. It starts with the morning light coming through the window, soft and grey, while the rain keeps a gentle rhythm on the glass. Then a pot of tea on the table, steam rising, and a book left open at the same page for an hour. In the afternoon the clouds lift a little, and the street outside shines with puddles. Later the lamps come on, one by one, and the room turns warm and gold. Nothing much happens, and that is the point: a weekend for listening to the rain, reading a little, and letting the day go by.";
/** What a person might have said asking for it, made up, as the recent window holds it. */
const asked =
  "Can you make a short video of these photos, with some soft piano and a bit of rain?";
const cleanLine =
  "This is a short made-up line for a cleaning test. The weather is mild, the kettle is warm, and the garden is quiet.";

/**
 * Five photos of scenery with nobody in them: macOS's own desktop pictures, converted by `sips`.
 * FFmpeg's test patterns will not do, since the look rightly calls colour bars garbled.
 */
function photos(folder: string) {
  const pictures = "/System/Library/Desktop Pictures/.thumbnails";
  const names = [
    "Big Sur Coastline",
    "Big Sur Mountains",
    "Big Sur Road",
    "Catalina Clouds",
    "Catalina Sunset",
  ];
  return names.map((name, at) => {
    const path = join(folder, `photo-${String(at + 1)}.jpg`);
    const made = spawnSync("sips", [
      "-s",
      "format",
      "jpeg",
      join(pictures, `${name}.heic`),
      "--out",
      path,
    ]);
    if (made.status !== 0) throw new Error(`sips could not convert ${name}`);
    return new Uint8Array(readFileSync(path));
  });
}

/** The probes' join measure (`.sound-state/loop-check.mjs`), on a local file. */
function loopJoin(path: string) {
  const rate = 44_100;
  const raw = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      path,
      "-ac",
      "1",
      "-ar",
      String(rate),
      "-f",
      "f32le",
      "-",
    ],
    { maxBuffer: 1 << 26 }
  );
  const x = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  const y = new Float32Array(x.length * 2);
  y.set(x, 0);
  y.set(x, x.length);
  const w = Math.round(0.005 * rate);
  const energy = (at: number) => {
    let sum = 0;
    for (let i = at; i < at + w; i += 1) {
      const d = (y[i] ?? 0) - (y[i - 1] ?? 0);
      sum += d * d;
    }
    return Math.sqrt(sum / w);
  };
  const windows: number[] = [];
  for (let at = w; at + w < x.length - w; at += w) windows.push(energy(at));
  windows.sort((a, b) => a - b);
  const median = windows[Math.floor(windows.length / 2)] ?? 1;
  const p99 = windows[Math.floor(windows.length * 0.99)] ?? 1;
  const atJoin = energy(x.length - Math.floor(w / 2));
  return {
    seconds: x.length / rate,
    joinOverMedian: atJoin / median,
    p99OverMedian: p99 / median,
  };
}

/** Integrated loudness and how loud the audio is in a stretch, by this machine's FFmpeg. */
function loudness(path: string) {
  const out = spawnSync("ffmpeg", [
    "-v",
    "info",
    "-i",
    path,
    "-vn",
    "-af",
    "ebur128",
    "-f",
    "null",
    "-",
  ]).stderr.toString();
  const integrated = /I:\s+(-?[\d.]+) LUFS\s*\n\s*Threshold/u.exec(
    out.slice(out.lastIndexOf("Summary"))
  );
  return Number(integrated?.[1] ?? "NaN");
}

function metadataComment(path: string) {
  const out = spawnSync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format_tags=comment",
    "-of",
    "default=noprint_wrappers=1",
    path,
  ]).stdout.toString();
  return /TAG:comment=(.*)/u.exec(out)?.[1] ?? "";
}

const checks: LaneCheck[] = [];

const lookSchema = z.object({
  ok: z.boolean(),
  problem: z.string().max(200).optional(),
});

async function main() {
  const folder = join(stateDir ?? ".", "sound-gate");
  mkdirSync(folder, { recursive: true });
  const record = await openVendorItemsRecord(stateDir ?? ".");
  const guarded = liveBudget.guard(fetch);
  const market = "in";
  // The founders' path: India at `internal`, where the overlay turns every declared switch on but
  // the few it is not for, and the gate decides each call as it does for them.
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    `markets.${market}.status`,
    "internal"
  );
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  const composition = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: guarded,
    vendorItems: record.sink,
  });
  const stack = composition.stackFor(market, { asDeployment: true });
  const ctl = { market, signal: AbortSignal.timeout(15 * 60_000) };
  const soundOn = await stack.available("sound", ctl);
  checks.push({
    what: "the founders' path: the sound port is open at internal with the round's attestation",
    ok: soundOn,
    detail: soundOn ? "available" : "denied",
  });
  if (!soundOn) return finish(record);
  const describe = describeWith(stack.llm, "telegram", () =>
    Promise.resolve(seedSnapshot(promptSeeds).view())
  );
  const look: StillsLook = async (stills, lookCtl) => {
    const answer = await stack.llm
      .complete(
        {
          route: "coordinator",
          maxOutputTokens: madeVideo.lookMaxOutputTokens,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: stillsQuestion },
                ...stills.map((bytes) => ({
                  type: "image" as const,
                  mediaType: "image/jpeg",
                  bytes,
                  detail: "low" as const,
                })),
              ],
            },
          ],
        },
        lookCtl
      )
      .catch(() => undefined);
    const read =
      answer === undefined ? undefined : jsonIn(answer.text, lookSchema);
    return read ?? { ok: false, problem: "the stills could not be checked" };
  };

  // 1. The made video.
  if (parts.has("video")) {
    const box = startMachine(image ?? "", "sound-final-gate");
    try {
      checks.push({
        what: "the code machine runs under gVisor",
        ok: box.runtime === "runsc",
        detail: box.runtime,
      });
      const started = Date.now();
      const video = await makeSlideshowVideo(
        {
          photos: photos(folder),
          narration,
          title: "A slow weekend",
          style: "fast",
          sound: {
            music: "soft solo piano, calm",
            effects: [
              { sound: "steady light rain on a window", photo: 1, whole: true },
            ],
            recent: [asked],
          },
        },
        {
          voice: stack.voice,
          machine: box.machine,
          // As make_video looks: no call carries more than three files (SNX5).
          look: lookInBatches(look, mediaLimits.filesKeptOnACall),
          sound: stack.sound,
          describe,
        },
        {
          ...madeVideo,
          narration: {
            maxChars: audioMaking.narration.maxChars,
            titleMaxChars: audioMaking.narration.titleMaxChars,
            voices: audioMaking.narration.voices,
          },
          check: audioMaking,
        },
        ctl
      );
      const took = (Date.now() - started) / 1000;
      if (video.ok) {
        const seconds = video.made.seconds;
        liveBudget.noteUsd(
          narration.length * usd.flashPerChar +
            Math.max(3, Math.ceil(seconds)) * usd.musicPerSecond +
            madeVideo.sound.ambienceSeconds * usd.effectPerSecond
        );
        const path = join(folder, "video.mp4");
        writeFileSync(path, video.made.file.bytes);
        const still = join(folder, "still.jpg");
        spawnSync("ffmpeg", [
          "-v",
          "error",
          "-y",
          "-ss",
          "8",
          "-i",
          path,
          "-frames:v",
          "1",
          "-q:v",
          "2",
          still,
        ]);
        // The label and a caption, read inside the machine, where the lane's OCR runs.
        await box.machine.write(
          [
            {
              path: "/workspace/gate/still.jpg",
              bytes: new Uint8Array(readFileSync(still)),
            },
          ],
          ctl
        );
        const label = labelText(box.sh, "/workspace/gate/still.jpg");
        await box.machine.write(
          [{ path: "/workspace/gate/video.mp4", bytes: video.made.file.bytes }],
          ctl
        );
        const read = probe(box.sh, "/workspace/gate/video.mp4");
        const lufs = loudness(path);
        checks.push({
          what: "a 30 s made video with soft piano and rain arrives with nothing left out",
          ok:
            video.made.soundLeftOut.length === 0 &&
            seconds > 25 &&
            seconds < 40 &&
            read.codecs.includes("aac") &&
            read.codecs.includes("h264"),
          detail: `${seconds.toFixed(2)} s spoken, ${read.seconds.toFixed(2)} s by ffprobe, codecs ${read.codecs.join("+")}, ${String(read.width)}x${String(read.height)}, left out: ${video.made.soundLeftOut.join(",") || "none"}, made in ${took.toFixed(1)} s`,
        });
        checks.push({
          what: "the video carries the AI label, drawn and in its metadata, and captions",
          ok:
            /Made with AI/u.test(label) &&
            metadataComment(path) === "Made with AI" &&
            video.made.captioned,
          detail: `OCR "${label.trim()}", comment "${metadataComment(path)}", captioned ${String(video.made.captioned)}`,
        });
        checks.push({
          what: "the mix is brought to -16 LUFS (within 1.5)",
          ok: Math.abs(lufs + 16) <= 1.5,
          detail: `${lufs.toFixed(1)} LUFS integrated`,
        });
        if (keep !== undefined) {
          mkdirSync(keep, { recursive: true });
          copyFileSync(path, join(keep, "video.mp4"));
          copyFileSync(still, join(keep, "still.jpg"));
        }
      } else {
        checks.push({
          what: "a 30 s made video with soft piano and rain",
          ok: false,
          detail: JSON.stringify(video),
        });
      }
    } finally {
      box.stop();
    }
  }

  // 2. A standalone effect with loop, its join measured.
  if (parts.has("loop")) {
    const effect = await makeSoundEffect(
      {
        prompt: "steady light rain on a window, continuous",
        seconds: 6,
        loop: true,
        recent: [],
      },
      { sound: stack.sound, describe },
      { ...audioMaking, titleMaxChars: audioMaking.narration.titleMaxChars },
      ctl
    );
    liveBudget.noteUsd(6 * usd.effectPerSecond);
    if (effect.ok) {
      const path = join(folder, "loop.mp3");
      writeFileSync(path, effect.made.file.bytes);
      const measured = loopJoin(path);
      if (keep !== undefined) copyFileSync(path, join(keep, "loop.mp3"));
      checks.push({
        what: "a looped v3 effect joins to itself below its own 99th-percentile window",
        ok: measured.joinOverMedian < measured.p99OverMedian,
        detail: `${measured.seconds.toFixed(2)} s, join ${measured.joinOverMedian.toFixed(2)} x median, p99 ${measured.p99OverMedian.toFixed(2)}`,
      });
    } else {
      checks.push({
        what: "a looped v3 effect",
        ok: false,
        detail: JSON.stringify(effect),
      });
    }
  }

  // 3. A cleaned recording, cleared by the job within ten minutes.
  let isolatedAt: number | undefined;
  if (parts.has("clean")) {
    const spoken = await makeNarration(
      { text: cleanLine, title: "Cleaning test", style: "fast" },
      stack.voice,
      audioMaking.narration,
      ctl
    );
    liveBudget.noteUsd(cleanLine.length * usd.flashPerChar);
    if (spoken.ok) {
      const cleaned = await cleanRecording(
        {
          bytes: spoken.made.file.bytes,
          container: "mp3",
          name: "cleaning-test.mp3",
        },
        { media: stack.media, sound: stack.sound },
        { ...audioMaking, titleMaxChars: audioMaking.narration.titleMaxChars },
        ctl
      );
      isolatedAt = Date.now();
      liveBudget.noteUsd(
        (spoken.made.durationSeconds ?? 8) * usd.isolationPerSecond
      );
      checks.push({
        what: "a stock-voice line is cleaned",
        ok: cleaned.ok,
        detail: cleaned.ok
          ? `${(cleaned.made.durationSeconds ?? 0).toFixed(2)} s back`
          : JSON.stringify(cleaned),
      });
    } else {
      checks.push({
        what: "a stock-voice line for cleaning",
        ok: false,
        detail: JSON.stringify(spoken),
      });
    }
  }
  await record.sink.settled();
  const before = await jobsFor(record).report();
  checks.push({
    what: "the record holds one isolation by its id, and the sound and music by hand",
    ok:
      before.byKind.isolation === (parts.has("clean") ? 1 : 0) &&
      before.byHand.kept >= 3 &&
      before.withoutId === before.byHand.kept - before.byKind.music,
    detail: `${String(before.byKind.isolation)} isolation, ${String(before.byKind.speech)} speech, ${String(before.byKind.transcript)} transcripts, ${String(before.byKind.sound)} sound, ${String(before.byKind.music)} music; ${String(before.withoutId)} with no id`,
  });
  const jobs = jobsFor(record);
  const sweepStarted = Date.now();
  const tenMinutes = 10 * 60_000;
  /* oxlint-disable eslint/no-await-in-loop -- One sweep after another until nothing is left. */
  for (;;) {
    await jobs.sweep(AbortSignal.timeout(60_000));
    const now = await jobs.report();
    if (now.byJob.kept === 0) break;
    if (Date.now() - (isolatedAt ?? sweepStarted) > tenMinutes) break;
    await new Promise((resolve) => {
      setTimeout(resolve, 5_000);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const after = await jobs.report();
  const clearedIn = (Date.now() - (isolatedAt ?? sweepStarted)) / 1000;
  checks.push({
    what: "the job deletes the isolation and the speech by id and reads each back as gone, within ten minutes",
    ok:
      after.byKind.isolation === 0 &&
      after.byJob.kept === 0 &&
      clearedIn * 1000 <= tenMinutes,
    detail: `${String(after.byKind.isolation)} isolations and ${String(after.byJob.kept)} job items left, ${clearedIn.toFixed(0)} s after the isolation was made`,
  });
  console.log("pnpm ctl vendor-items, on this run's record:");
  for (const line of reportLines("elevenlabs", after, Date.now()))
    console.log(`  ${line}`);
  checks.push({
    what: "the report shows the sound and music kept, by hand",
    ok: after.byHand.kept === before.byHand.kept && after.byHand.kept >= 3,
    detail: `${String(after.byHand.kept)} by hand`,
  });
  return finish(record);
}

function jobsFor(record: Awaited<ReturnType<typeof openVendorItemsRecord>>) {
  const laneLimits: ClearingLimits = {
    settleMs: 5_000,
    absentAfterMs: 120_000,
    batch: 100,
    retryBaseMs: 5_000,
    retryMostMs: 20_000,
    keepClearedMs: 7 * 24 * 60 * 60_000,
  };
  return createVendorItemJobs({
    queries: record.queries,
    forgetters: {
      elevenlabs: elevenlabsForgetters({
        readEnv: readEnvironmentVariable,
        fetch: liveBudget.guard(fetch),
        now: Date.now,
      }),
    },
    limits: () => laneLimits,
    now: Date.now,
  });
}

async function finish(
  record: Awaited<ReturnType<typeof openVendorItemsRecord>>
) {
  await record.close();
  for (const check of checks)
    console.log(
      `${check.ok ? "PASS" : "FAIL"}  ${check.what}  (${check.detail})`
    );
  if (checks.some((check) => !check.ok)) process.exitCode = 1;
  console.log(liveBudget.summary());
}

await main().catch((cause: unknown) => {
  checks.push({
    what: "the gate ran to its end",
    ok: false,
    detail: cause instanceof Error ? cause.message : String(cause),
  });
  for (const check of checks)
    console.log(
      `${check.ok ? "PASS" : "FAIL"}  ${check.what}  (${check.detail})`
    );
  process.exitCode = 1;
  console.log(liveBudget.summary());
});
