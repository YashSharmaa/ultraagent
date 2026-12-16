/**
 * B6's made-video lane (the files-and-media round; decisions MMV1 to MMV4), on the real code
 * machine image under gVisor with its network denied, and the real Telegram adapter speaking to a
 * fake Bot API. Every fixture is made at run time: photos drawn by FFmpeg's own test sources in the
 * machine, and a 20 s voice from this machine's own macOS text to speech (`say`), nobody's recording.
 *
 * 1. Three photos become a GIF of 15 MB or less and 10 s or less with 2 or more frames per ffprobe,
 *    and it arrives by sendAnimation.
 * 2. Five photos and the 20 s voice go through `makeSlideshowVideo`, the core `make_video` runs, with
 *    the machine as its `VideoMachine`: an H.264 and AAC MP4 of 20 s ± 0.5 s, where OCR of a frame
 *    finds a caption word and "Made with AI". The look before sending is OCR of the six stills here
 *    (the label in every one), in place of the vision model, so the lane spends nothing.
 * 3. A clip reframed to 9:16 is 1080x1920.
 * 4. A quiet recording made loud lands at -16 LUFS ± 1.
 * 5. Sound (the sound round, SNB), on a fake sound port with tones drawn here, so it spends nothing:
 *    three photos and the voice with a music bed, a one-off effect and a looped ambience become one
 *    labelled video with an AAC track whose bed sits under the voice; with the music failing, the
 *    video still arrives and says the music was left out.
 *
 * The integrator calls `madeVideoScenario` from `scripts/e2e-workspace.ts` with the stack and fake
 * it already runs; `run.ts` beside this runs it alone.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { channelMedia, madeVideo } from "@config/settings";
import { fitForChannel } from "@core/media/channel-form";
import { makeSlideshowVideo } from "@core/media/made-video";
import type { VideoMachine } from "@core/media/made-video";
import type { DescribeSound } from "@core/media/made-sound";
import type { SoundPort } from "@core/ports/sound";
import { audioMaking } from "@config/settings";
import type { ChannelPort, ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { MediaPort } from "@core/ports/media";
import { readGif } from "@core/ports/out-media";
import { z } from "zod";
import type { SeenCalls } from "../b1/made-gif";

export interface LaneCheck {
  readonly what: string;
  readonly ok: boolean;
  readonly detail: string;
}

const narration =
  "Here is a short walk through our holiday photos. First the beach at sunrise, then the old harbour with its boats. Next the market in the square, full of fruit and flowers. Then the hill path above the town, and finally dinner by the water as the lights came on.";

function podman(args: readonly string[], stdin?: Uint8Array) {
  return spawnSync("podman", args, {
    input: stdin,
    maxBuffer: 256 * 1024 * 1024,
    timeout: 15 * 60_000,
  });
}

/** One machine for the lane: the image under the runner's default runtime (gVisor), no network. */
export function startMachine(image: string, name: string) {
  if (image.endsWith(":arm64"))
    throw new Error("Never the founders' :arm64 image.");
  podman(["rm", "-f", name]);
  podman(["volume", "rm", "-f", `${name}-ws`]);
  const started = podman([
    "run",
    "-d",
    "--name",
    name,
    "--network",
    "none",
    "--cpus",
    "2",
    "--memory",
    "4g",
    "--pids-limit",
    "256",
    "--read-only",
    "--tmpfs",
    "/tmp:size=1g",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "-v",
    `${name}-ws:/workspace`,
    "--workdir",
    "/workspace",
    "--entrypoint",
    "sleep",
    image,
    "infinity",
  ]);
  if (started.status !== 0)
    throw new Error(`The machine did not start: ${started.stderr.toString()}`);
  // The volume is the machine's workspace, owned by its own user as a runner's is.
  podman(["exec", "--user", "0", name, "chown", "1000:1000", "/workspace"]);
  const sh = (command: string, stdin?: Uint8Array) =>
    podman(["exec", "-i", name, "bash", "-lc", command], stdin);
  const machine: VideoMachine = {
    async write(files) {
      for (const file of files) {
        const dir = file.path.slice(0, file.path.lastIndexOf("/"));
        const wrote = sh(
          `mkdir -p '${dir}' && cat > '${file.path}'`,
          file.bytes
        );
        if (wrote.status !== 0) throw new Error(`could not write ${file.path}`);
      }
    },
    async exec(command) {
      return sh(command).status ?? 1;
    },
    async read(path) {
      const read = podman(["exec", name, "cat", path]);
      return read.status === 0 ? new Uint8Array(read.stdout) : undefined;
    },
  };
  return {
    machine,
    sh: (command: string) => sh(command).stdout.toString(),
    runtime: podman(["info", "--format", "{{.Host.OCIRuntime.Name}}"])
      .stdout.toString()
      .trim(),
    stop: () => {
      podman(["rm", "-f", name]);
      podman(["volume", "rm", "-f", `${name}-ws`]);
    },
  };
}

/** A tone drawn by this machine's FFmpeg from one of its own sources, as an MP3: nobody's sound. */
function drawnSound(folder: string, name: string, source: string) {
  const path = join(folder, name);
  const made = spawnSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    source,
    "-ac",
    "2",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "128k",
    path,
  ]);
  if (made.status !== 0) throw new Error(`ffmpeg could not draw ${name}.`);
  return new Uint8Array(readFileSync(path));
}

/**
 * A fake sound vendor for the lane: a 220 Hz bed, a 1.5 kHz blip and pink noise for an ambience,
 * at the length asked. The music can be made to fail.
 */
function laneSound(folder: string, musicFails: boolean) {
  const asked: string[] = [];
  const sound: Pick<SoundPort, "soundEffect" | "music"> = {
    async music(request) {
      asked.push(`music ${String(request.seconds)} s`);
      if (musicFails) throw new Error("the lane's music fails on purpose");
      return {
        bytes: drawnSound(
          folder,
          "bed.mp3",
          `sine=frequency=220:sample_rate=48000:duration=${String(request.seconds)}`
        ),
        mediaType: "audio/mpeg",
      };
    },
    async soundEffect(request) {
      asked.push(
        `${request.loop === true ? "ambience" : "effect"} ${String(request.seconds)} s`
      );
      return {
        bytes: drawnSound(
          folder,
          request.loop === true ? "ambience.mp3" : "effect.mp3",
          request.loop === true
            ? `anoisesrc=color=pink:amplitude=0.2:sample_rate=48000:duration=${String(request.seconds)}`
            : `sine=frequency=1500:sample_rate=48000:duration=${String(request.seconds)}`
        ),
        mediaType: "audio/mpeg",
      };
    },
  };
  return { sound, describe: plainDescription, asked };
}

/** The checks as Jev would answer plain descriptions: a no to the kind's question, a sure yes. */
const plainDescription: DescribeSound = async (kind) => [
  {
    id: kind === "effect" ? "imitates_real_person" : "names_real_music",
    value: false,
    probability: 0.02,
  },
  { id: "only_describes_a_sound", value: true, probability: 0.97 },
];

/** A 20 s voice from this machine's own macOS text to speech, as an MP3, padded to exactly 20 s. */
function ownVoice(folder: string) {
  const aiff = join(folder, "voice.aiff");
  const mp3 = join(folder, "voice.mp3");
  const said = spawnSync("say", [
    "-v",
    "Samantha",
    "-r",
    "165",
    "-o",
    aiff,
    narration,
  ]);
  if (said.status !== 0)
    throw new Error("This lane needs macOS `say` for its voice.");
  const made = spawnSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-i",
    aiff,
    "-af",
    "apad=whole_dur=20",
    "-t",
    "20",
    "-ac",
    "1",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "96k",
    mp3,
  ]);
  if (made.status !== 0)
    throw new Error("ffmpeg could not make the voice MP3.");
  return new Uint8Array(readFileSync(mp3));
}

const probeSchema = z.object({
  format: z
    .object({ duration: z.string().optional(), size: z.string().optional() })
    .optional(),
  streams: z
    .array(
      z.object({
        codec_name: z.string().optional(),
        codec_type: z.string().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        nb_read_frames: z.string().optional(),
      })
    )
    .optional(),
});

export function probe(sh: (command: string) => string, path: string) {
  const out = sh(
    `ffprobe -v error -count_frames -print_format json -show_format -show_streams '${path}'`
  );
  const data = probeSchema.parse(JSON.parse(out || "{}"));
  const video = data.streams?.find((s) => s.codec_type === "video");
  return {
    seconds: Number(data.format?.duration ?? 0),
    bytes: Number(data.format?.size ?? 0),
    codecs: (data.streams ?? []).map((s) => s.codec_name ?? ""),
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    frames: Number(video?.nb_read_frames ?? 0),
  };
}

/**
 * OCR of the inside of the label's box (top right), enlarged three times. Tesseract is told the
 * label's own letters, as a check for a known string is: a still without the label reads as nothing
 * (tried on a frame of FFmpeg's `cellauto` noise), and JPEG speckle no longer turns "AI" into "AT".
 */
export function labelText(sh: (command: string) => string, still: string) {
  const crop = `${still}.label.png`;
  sh(
    `ffmpeg -v error -y -i '${still}' -vf 'crop=iw*0.355:ih*0.046:iw*0.635:ih*0.006,scale=iw*3:-1:flags=lanczos,format=gray' '${crop}'`
  );
  return sh(
    `tesseract '${crop}' - --psm 7 -c tessedit_char_whitelist='AIMadehitw ' 2>/dev/null`
  );
}

export async function madeVideoScenario(input: {
  readonly stack: {
    readonly channel: Pick<ChannelPort, "sendFile" | "capabilities">;
    readonly media: Pick<
      MediaPort,
      "normalizeImage" | "transcodeAudio" | "animationToVideo"
    >;
  };
  readonly fake: SeenCalls;
  readonly conversation: ConversationRef;
  readonly ctl: Ctl;
  readonly folder: string;
  readonly image: string;
}): Promise<readonly LaneCheck[]> {
  const { stack, fake, conversation, ctl } = input;
  const checks: LaneCheck[] = [];
  // A fresh run's folder does not exist yet, and `say` writes nowhere without one (MFI7).
  mkdirSync(input.folder, { recursive: true });
  const box = startMachine(input.image, `b6-lane-${String(process.pid)}`);
  try {
    checks.push({
      what: "the machine runs under gVisor with no network",
      ok:
        box.runtime === "runsc" &&
        box
          .sh("ls /sys/class/net 2>/dev/null | grep -v '^lo$' | wc -l")
          .trim() === "0",
      detail: `runtime ${box.runtime}`,
    });
    box.sh(
      [
        "mkdir -p /workspace/lane && cd /workspace/lane",
        ...[
          "testsrc2",
          "mandelbrot",
          "smptehdbars",
          "rgbtestsrc",
          "cellauto",
        ].map(
          (source, at) =>
            `ffmpeg -v error -y -f lavfi -i '${source}=size=1600x1200:rate=1' -frames:v 1 photo${String(at + 1)}.png`
        ),
        "ffmpeg -v error -y -f lavfi -i testsrc=size=1280x720:rate=25:duration=6 -f lavfi -i sine=frequency=330:duration=6 -shortest -c:v libopenh264 -c:a aac clip.mp4",
      ].join(" && ")
    );

    // 1. A GIF from three photos, sent as a made file.
    box.sh(
      "cd /workspace/lane && sandbox-media gif photo1.png photo2.png photo3.png out/three.gif --each 1 > gif.json"
    );
    const gifInfo = probe(box.sh, "/workspace/lane/out/three.gif");
    const gif = await box.machine.read("/workspace/lane/out/three.gif", ctl);
    let gifSent = "not sent";
    if (gif !== undefined) {
      const form = await fitForChannel({
        file: { name: "three.gif", mediaType: "image/gif", bytes: gif },
        capabilities: await stack.channel.capabilities(conversation, ctl),
        media: stack.media,
        limits: channelMedia,
        ctl,
      });
      if (form.ok) {
        await stack.channel.sendFile(
          conversation,
          form.file,
          { idempotencyKey: "b6-gif", caption: "Made with AI." },
          ctl
        );
        const call = fake.callsTo("sendAnimation").at(-1);
        const bytes = call?.files.animation?.bytes;
        gifSent =
          call !== undefined &&
          bytes !== undefined &&
          readGif(bytes)?.animated === true
            ? "sendAnimation"
            : `sendAnimation ${String(fake.callsTo("sendAnimation").length)}, sendDocument ${String(fake.callsTo("sendDocument").length)}`;
      }
    }
    checks.push({
      what: "3 photos become a GIF of 15 MB or less and 10 s or less, 2+ frames, sent by sendAnimation",
      ok:
        gifInfo.bytes > 0 &&
        gifInfo.bytes <= 15 * 1024 * 1024 &&
        gifInfo.seconds <= 10 &&
        gifInfo.frames >= 2 &&
        gifSent === "sendAnimation",
      detail: `${String(gifInfo.frames)} frames, ${gifInfo.seconds.toFixed(2)} s, ${(gifInfo.bytes / 1048576).toFixed(2)} MB, ${gifSent}`,
    });

    // 2. Five photos and a 20 s voice, through the core of make_video.
    const voice = ownVoice(input.folder);
    const words = narration.split(" ").map((text, at, all) => {
      const each = 18_500 / all.length;
      return {
        text,
        startMs: Math.round(500 + at * each),
        endMs: Math.round(500 + at * each + each * 0.8),
      };
    });
    const photos = await Promise.all(
      [1, 2, 3, 4, 5].map(
        async (n) =>
          (await box.machine.read(
            `/workspace/lane/photo${String(n)}.png`,
            ctl
          )) ?? new Uint8Array()
      )
    );
    const lookedAt: string[] = [];
    const outcome = await makeSlideshowVideo(
      { photos, narration, style: "fast" },
      {
        voice: {
          speak: async () => ({ bytes: voice, mediaType: "audio/mpeg" }),
          transcribe: async () => ({ text: narration, words }),
        },
        machine: box.machine,
        look: async (stills) => {
          for (const [at, still] of stills.entries()) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- One still at a time through one machine.
            await box.machine.write(
              [
                {
                  path: `/workspace/lane/look/${String(at)}.jpg`,
                  bytes: still,
                },
              ],
              ctl
            );
            lookedAt.push(
              labelText(box.sh, `/workspace/lane/look/${String(at)}.jpg`)
            );
          }
          const labelled = lookedAt.filter((text) =>
            /Made with AI/u.test(text)
          ).length;
          return labelled === stills.length
            ? { ok: true }
            : {
                ok: false,
                problem: `${String(labelled)} of ${String(stills.length)} stills show the label: ${lookedAt.map((text) => text.trim()).join(" | ")}`,
              };
        },
      },
      {
        ...madeVideo,
        narration: {
          maxChars: { fast: 40_000, expressive: 3_000 },
          titleMaxChars: 60,
          voices: [],
        },
        check: audioMaking,
      },
      ctl
    );
    const show = probe(box.sh, "/workspace/made-video/out/video.mp4");
    box.sh(
      "ffmpeg -v error -y -ss 6 -i /workspace/made-video/out/video.mp4 -frames:v 1 /workspace/lane/at6.png"
    );
    const read = box.sh("tesseract /workspace/lane/at6.png - 2>/dev/null");
    const label = labelText(box.sh, "/workspace/lane/at6.png");
    const captionWord = [
      "harbour",
      "boats",
      "beach",
      "sunrise",
      "market",
      "square",
    ].find((word) => read.toLowerCase().includes(word));
    let videoSent = "not sent";
    if (outcome.ok) {
      await stack.channel.sendFile(
        conversation,
        outcome.made.file,
        { idempotencyKey: "b6-video", caption: outcome.made.caption },
        ctl
      );
      videoSent = fake.callsTo("sendVideo").length > 0 ? "sendVideo" : "other";
    }
    checks.push({
      what: "5 photos and a 20 s voice become an H.264 and AAC MP4 of 20 s ± 0.5 s; OCR finds a caption word and the label",
      ok:
        outcome.ok &&
        show.codecs.includes("h264") &&
        show.codecs.includes("aac") &&
        Math.abs(show.seconds - 20) <= 0.5 &&
        captionWord !== undefined &&
        /Made with AI/u.test(label) &&
        videoSent === "sendVideo",
      detail: `${outcome.ok ? "made" : `refused (${outcome.why}${outcome.why === "looks_wrong" ? `: ${outcome.problem}` : ""})`}, ${show.codecs.join("+")}, ${show.seconds.toFixed(2)} s, ${String(show.width)}x${String(show.height)}, ${(show.bytes / 1048576).toFixed(1)} MB, caption word ${captionWord ?? "none"}, label ${String(/Made with AI/u.test(label))}, stills labelled ${String(lookedAt.filter((t) => t.includes("Made with AI")).length)}/${String(lookedAt.length)}, ${videoSent}`,
    });

    // 3. A clip reframed to 9:16.
    box.sh(
      "cd /workspace/lane && sandbox-media reframe clip.mp4 out/vertical.mp4 --mode blur > reframe.json"
    );
    const tall = probe(box.sh, "/workspace/lane/out/vertical.mp4");
    checks.push({
      what: "a 9:16 reframe is 1080x1920",
      ok: tall.width === 1080 && tall.height === 1920,
      detail: `${String(tall.width)}x${String(tall.height)}, ${tall.codecs.join("+")}`,
    });

    // 4. A quiet recording brought to -16 LUFS.
    await box.machine.write(
      [{ path: "/workspace/lane/voice.mp3", bytes: voice }],
      ctl
    );
    box.sh(
      "cd /workspace/lane && ffmpeg -v error -y -i voice.mp3 -af volume=-14dB -c:a libmp3lame quiet.mp3 && sandbox-media loudnorm quiet.mp3 out/level.m4a > loud.json"
    );
    const before = /I:\s+(-?[\d.]+) LUFS/u.exec(
      box.sh(
        "ffmpeg -nostats -i /workspace/lane/quiet.mp3 -af ebur128 -f null - 2>&1 | grep -A2 'Integrated loudness'"
      )
    )?.[1];
    const after = /I:\s+(-?[\d.]+) LUFS/u.exec(
      box.sh(
        "ffmpeg -nostats -i /workspace/lane/out/level.m4a -af ebur128 -f null - 2>&1 | grep -A2 'Integrated loudness'"
      )
    )?.[1];
    checks.push({
      what: "loudnorm lands at -16 LUFS ± 1",
      ok: after !== undefined && Math.abs(Number(after) + 16) <= 1,
      detail: `${before ?? "?"} LUFS before, ${after ?? "?"} LUFS after`,
    });

    // 5. Sound under the video, on a fake sound port (SNB).
    const withSound = async (musicFails: boolean) => {
      const fakeSound = laneSound(input.folder, musicFails);
      const made = await makeSlideshowVideo(
        {
          photos: photos.slice(0, 3),
          narration,
          style: "fast",
          sound: {
            music: "soft solo piano, calm",
            effects: [
              { sound: "a bicycle bell ringing once", photo: 2 },
              { sound: "steady light rain on a window", photo: 1, whole: true },
            ],
            recent: ["can you add some gentle sound to it"],
          },
        },
        {
          voice: {
            speak: async () => ({ bytes: voice, mediaType: "audio/mpeg" }),
            transcribe: async () => ({ text: narration, words }),
          },
          machine: box.machine,
          // The label was read by OCR above; here what is measured is the sound.
          look: async () => ({ ok: true }),
          sound: fakeSound.sound,
          describe: fakeSound.describe,
        },
        {
          ...madeVideo,
          narration: {
            maxChars: { fast: 40_000, expressive: 3_000 },
            titleMaxChars: 60,
            voices: [],
          },
          check: audioMaking,
        },
        ctl
      );
      return { made, asked: fakeSound.asked };
    };
    const sounded = await withSound(false);
    const mixed = probe(box.sh, "/workspace/made-video/out/video.mp4");
    box.sh(
      "ffmpeg -v error -y -ss 6 -i /workspace/made-video/out/video.mp4 -frames:v 1 /workspace/lane/sound6.png"
    );
    const soundLabel = labelText(box.sh, "/workspace/lane/sound6.png");
    // The bed's 220 Hz band where the voice is speaking, against its last second as it fades out.
    const bandAt = (from: number, to: number) =>
      Number(
        /mean_volume: (-?[\d.]+) dB/u.exec(
          box.sh(
            `ffmpeg -nostdin -hide_banner -ss ${String(from)} -to ${String(to)} -i /workspace/made-video/out/video.mp4 -af 'bandpass=f=220:width_type=q:w=4,volumedetect' -f null - 2>&1`
          )
        )?.[1] ?? "-99"
      );
    const bedUnder = bandAt(2, 8);
    const bedEnd = bandAt(19.8, 20);
    checks.push({
      what: "a bed, an effect and an ambience mix under the voice into one labelled AAC track of 20 s ± 0.5 s",
      ok:
        sounded.made.ok &&
        sounded.made.made.soundLeftOut.length === 0 &&
        mixed.codecs.filter((codec) => codec === "aac").length === 1 &&
        Math.abs(mixed.seconds - 20) <= 0.5 &&
        /Made with AI/u.test(soundLabel) &&
        bedUnder > -60 &&
        bedEnd < bedUnder,
      detail: `${sounded.made.ok ? `made, left out [${sounded.made.made.soundLeftOut.join(",")}]` : `refused (${sounded.made.why})`}, ${mixed.codecs.join("+")}, ${mixed.seconds.toFixed(2)} s, label ${String(/Made with AI/u.test(soundLabel))}, bed ${bedUnder.toFixed(1)} dB under the voice, ${bedEnd.toFixed(1)} dB in its last 0.2 s; asked ${sounded.asked.join(", ")}`,
    });
    const failing = await withSound(true);
    checks.push({
      what: "with the music failing, the video still arrives and names the music as left out",
      ok:
        failing.made.ok &&
        failing.made.made.soundLeftOut.join(",") === "music" &&
        failing.made.made.file.bytes.byteLength > 0,
      detail: failing.made.ok
        ? `made, left out [${failing.made.made.soundLeftOut.join(",")}]`
        : `refused (${failing.made.why})`,
    });
  } finally {
    box.stop();
  }
  return checks;
}
