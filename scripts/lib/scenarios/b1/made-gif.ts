/**
 * The rich-delivery lane (the files-and-media round, B1; decisions MCH1 to MCH6), on the real stack
 * in one process: the composition at `internal` with its gate, the real Telegram adapter speaking to
 * a fake Bot API (nobody has agreed to get a message), the real media adapter (ffmpeg), and the core's
 * channel form. Three checks, each by the Bot API method name the fake saw:
 *
 * - a GIF drawn here by FFmpeg's own test source (nobody's picture), sent as a made file, arrives by
 *   sendAnimation and not as a document, its bytes a moving GIF;
 * - a silent MP4 made the same way arrives by sendAnimation, and one with a tone by sendVideo;
 * - a reaction GIF's address goes by sendAnimation unchanged, with no upload, and "Powered By GIPHY"
 *   under it.
 *
 * The integrator calls `madeGifScenario` from `scripts/e2e-telegram.ts`, which gives it the stack
 * and the fake it already runs; `run.ts` beside this runs it alone.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { channelMedia } from "@config/settings";
import type { JsonObject } from "@core/control-plane/types";
import { fitForChannel } from "@core/media/channel-form";
import type { ChannelPort, ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { MediaPort } from "@core/ports/media";
import { readGif, readMp4 } from "@core/ports/out-media";

/** What this lane reads from the fake Bot API: each call by method, with its fields and files. */
export interface SeenCalls {
  callsTo(method: string): readonly {
    readonly params: JsonObject;
    readonly files: Readonly<
      Record<
        string,
        { readonly name: string; readonly bytes: Uint8Array } | undefined
      >
    >;
  }[];
}

export interface LaneCheck {
  readonly what: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** A clip or GIF from FFmpeg's own test source, into this run's own folder. */
function drawn(folder: string, name: string, args: readonly string[]) {
  const path = join(folder, name);
  const made = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-y", ...args, path],
    { stdio: "ignore" }
  );
  if (made.status !== 0) throw new Error(`ffmpeg could not draw ${name}.`);
  return new Uint8Array(readFileSync(path));
}

export async function madeGifScenario(input: {
  readonly stack: {
    readonly channel: Pick<
      ChannelPort,
      "sendFile" | "sendAnimationLink" | "capabilities"
    >;
    readonly media: Pick<
      MediaPort,
      "normalizeImage" | "transcodeAudio" | "animationToVideo"
    >;
  };
  readonly fake: SeenCalls;
  readonly conversation: ConversationRef;
  readonly ctl: Ctl;
  readonly folder: string;
}): Promise<readonly LaneCheck[]> {
  const { stack, fake, conversation, ctl } = input;
  mkdirSync(input.folder, { recursive: true });
  const checks: LaneCheck[] = [];
  const capabilities = await stack.channel.capabilities(conversation, ctl);

  // 1. A made GIF, through the core's channel form, as a made file goes.
  const gif = drawn(input.folder, "made.gif", [
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=320x240:rate=10:duration=2",
  ]);
  const form = await fitForChannel({
    file: { name: "made.gif", mediaType: "image/gif", bytes: gif },
    capabilities,
    media: stack.media,
    limits: channelMedia,
    ctl,
  });
  if (!form.ok)
    throw new Error(`The GIF could not be put in Telegram's form: ${form.why}`);
  const sentGif = await stack.channel.sendFile(
    conversation,
    form.file,
    { idempotencyKey: "b1-made-gif", caption: "Made with AI" },
    ctl
  );
  const animation = fake.callsTo("sendAnimation")[0];
  const uploaded = animation?.files.animation?.bytes;
  checks.push({
    what: "a made GIF arrives by sendAnimation, moving, never as a document",
    ok:
      sentGif.mode === "native" &&
      animation !== undefined &&
      fake.callsTo("sendDocument").length === 0 &&
      uploaded !== undefined &&
      readGif(uploaded)?.animated === true &&
      animation.params.caption === "Made with AI",
    detail: `outcome ${sentGif.mode}, sendAnimation ${String(fake.callsTo("sendAnimation").length)}, sendDocument ${String(fake.callsTo("sendDocument").length)}`,
  });

  // 2. A silent clip loops inline; one with sound stays a video.
  const silent = drawn(input.folder, "silent.mp4", [
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=320x180:rate=10:duration=2",
    "-pix_fmt",
    "yuv420p",
  ]);
  const loud = drawn(input.folder, "loud.mp4", [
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
  ]);
  await stack.channel.sendFile(
    conversation,
    { name: "silent.mp4", mediaType: "video/mp4", bytes: silent },
    { idempotencyKey: "b1-silent" },
    ctl
  );
  await stack.channel.sendFile(
    conversation,
    { name: "loud.mp4", mediaType: "video/mp4", bytes: loud },
    { idempotencyKey: "b1-loud" },
    ctl
  );
  checks.push({
    what: "a silent MP4 arrives by sendAnimation, one with sound by sendVideo",
    ok:
      readMp4(silent)?.hasAudio === false &&
      readMp4(loud)?.hasAudio === true &&
      fake.callsTo("sendAnimation").length === 2 &&
      fake.callsTo("sendVideo").length === 1,
    detail: `sendAnimation ${String(fake.callsTo("sendAnimation").length)}, sendVideo ${String(fake.callsTo("sendVideo").length)}`,
  });

  // 3. A reaction GIF goes by its address, which Telegram fetches, never an upload of ours.
  const address =
    "https://media0.giphy.com/media/v1.laneHappyDance/giphy-downsized.gif?cid=fake&rid=giphy-downsized.gif&ct=g";
  const linked = await stack.channel.sendAnimationLink?.(
    conversation,
    address,
    { idempotencyKey: "b1-reaction", caption: "Powered By GIPHY" },
    ctl
  );
  const byLink = fake.callsTo("sendAnimation")[2];
  checks.push({
    what: "a reaction GIF goes by sendAnimation as its address, unchanged, with the vendor's words",
    ok:
      linked?.mode === "native" &&
      byLink?.params.animation === address &&
      byLink.params.caption === "Powered By GIPHY" &&
      Object.keys(byLink.files).length === 0,
    detail: `outcome ${linked?.mode ?? "none"}`,
  });
  return checks;
}
