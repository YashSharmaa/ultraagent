/**
 * The made reaction GIF's lane (people messaging, builder "gifs"; decisions PXG1 to PXG6), on the
 * real stack in one process: the composition at `internal` with its gate and no GIF library key,
 * the code machine's image under gVisor with its network denied, and the real Telegram adapter
 * speaking to a fake Bot API (nobody has agreed to get a message; every chat is made up).
 *
 * 1. The machine is gVisor with no network, and the GIF library's port has nothing to offer.
 * 2. `makeReactionGif`, the core the `send_reaction_gif` tool runs, makes a GIF from made-up words
 *    with `reaction_gif.py`: within 480 px, 3 s and 1 MB, looping forever, marked in its comment.
 * 3. It goes as the tool's made file goes (the channel's form, then `sendFile` as an animation) and
 *    arrives by sendAnimation, never as a document, and "Made with AI" is read by OCR in every frame
 *    of what arrived.
 * 4. The same made file goes to a second made-up chat, as the relay builder carries it to another
 *    person, and arrives there by sendAnimation too.
 * 5. Nothing left this process but the fake Bot API: no GIF vendor, nor anything else, was asked.
 *
 * The integrator calls `madeReactionGifScenario` from an e2e script with the stack and fake it
 * already runs. Run alone:
 *
 *   LOCAL_STATE_DIR=<own folder> pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/people/gifs.ts [--market au] [--image localhost/sandbox-image:people-gifs]
 *
 * It spends nothing and sends nothing to anyone.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { channelMedia, madeGifs } from "@config/settings";
import { aiImageLine } from "@core/brand/mark";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { fitForChannel } from "@core/media/channel-form";
import {
  gifFacts,
  madeGifLimitsSchema,
  madeGifPaths,
  makeReactionGif,
} from "@core/media/made-gif";
import type { MadeGifLimits } from "@core/media/made-gif";
import type { VideoMachine } from "@core/media/made-video";
import type { ChannelPort, ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { MediaPort } from "@core/ports/media";
import type { SeenCalls } from "../b1/made-gif";

export interface LaneCheck {
  readonly what: string;
  readonly ok: boolean;
  readonly detail: string;
}

function podman(args: readonly string[], stdin?: Uint8Array) {
  return spawnSync("podman", args, {
    input: stdin,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10 * 60_000,
  });
}

/** One machine for the lane: the image under the runner's default runtime (gVisor), no network. */
function startMachine(image: string, name: string) {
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
    "2g",
    "--pids-limit",
    "256",
    "--read-only",
    "--tmpfs",
    "/tmp:size=512m",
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

/** Each frame of a GIF that arrived, its mark's corner read by OCR on this machine (tesseract). */
function markInEveryFrame(
  gif: Uint8Array,
  box: readonly number[],
  folder: string
) {
  const [left = 0, top = 0, right = 0, bottom = 0] = box;
  const frames = join(folder, "frames");
  mkdirSync(frames, { recursive: true });
  writeFileSync(join(folder, "arrived.gif"), gif);
  const cut = spawnSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-i",
    join(folder, "arrived.gif"),
    "-vf",
    `crop=${String(right - left)}:${String(bottom - top)}:${String(left)}:${String(top)},scale=iw*4:ih*4,negate,format=gray`,
    "-fps_mode",
    "passthrough",
    join(frames, "mark-%03d.png"),
  ]);
  if (cut.status !== 0) return { frames: 0, read: 0 };
  const names = readdirSync(frames).filter((name) => name.endsWith(".png"));
  const read = names.filter((name) => {
    const text = spawnSync(
      "tesseract",
      [join(frames, name), "-", "--psm", "7"],
      { encoding: "utf8" }
    ).stdout;
    return text.split(/\s+/u).join(" ").includes("Made with AI");
  }).length;
  return { frames: names.length, read };
}

/** The chat a call went to, as our conversation ids write it. */
const chatIdSchema = z.union([z.string(), z.number()]).transform(String);
function chatOf(value: JsonValue | undefined) {
  return chatIdSchema.safeParse(value).data;
}

const madeSchema = z.object({
  outcome: z.literal("ok"),
  mark_box: z.array(z.number()).length(4),
});

export async function madeReactionGifScenario(input: {
  readonly stack: {
    readonly channel: Pick<ChannelPort, "sendFile" | "capabilities">;
    readonly media: Pick<
      MediaPort,
      "normalizeImage" | "transcodeAudio" | "animationToVideo"
    >;
    available(port: "gifs", ctl: Ctl): Promise<boolean>;
  };
  readonly plane: ControlPlane;
  readonly fake: SeenCalls;
  /** The person's own chat, and a second made-up person's for the relayed copy. */
  readonly conversation: ConversationRef;
  readonly other: ConversationRef;
  readonly ctl: Ctl;
  readonly folder: string;
  readonly image: string;
  readonly limits: MadeGifLimits;
  /** Every host this process reached, as its fetch saw them. */
  readonly reached: () => readonly string[];
}): Promise<readonly LaneCheck[]> {
  const { stack, fake, ctl, limits } = input;
  const checks: LaneCheck[] = [];
  mkdirSync(input.folder, { recursive: true });
  const box = startMachine(
    input.image,
    `people-gifs-lane-${String(process.pid)}`
  );
  try {
    const library = await stack.available("gifs", ctl).catch(() => false);
    checks.push({
      what: "the machine runs under gVisor with no network, and no GIF library is on",
      ok:
        box.runtime === "runsc" &&
        box
          .sh("ls /sys/class/net 2>/dev/null | grep -v '^lo$' | wc -l")
          .trim() === "0" &&
        !library,
      detail: `runtime ${box.runtime}, library ${String(library)}`,
    });

    const outcome = await makeReactionGif(
      { words: "Congrats Dhruv, you did it!", emoji: "🎉", mood: "party" },
      box.machine,
      limits,
      ctl
    );
    const said = await box.machine.read(madeGifPaths.made, ctl);
    const made = said
      ? madeSchema.safeParse(JSON.parse(new TextDecoder().decode(said))).data
      : undefined;
    const facts = outcome.ok ? gifFacts(outcome.made.file.bytes) : undefined;
    checks.push({
      what: "reaction_gif.py makes a looping GIF within 480 px, 3 s and 1 MB, marked in its comment",
      ok:
        outcome.ok &&
        facts !== undefined &&
        facts.width <= 480 &&
        facts.seconds <= 3 &&
        outcome.made.file.bytes.byteLength <= 1024 * 1024 &&
        facts.frames >= 2 &&
        facts.loops === 0 &&
        facts.comments.some((comment) => comment.includes("Made with AI")),
      detail: outcome.ok
        ? `${String(facts?.width)}x${String(facts?.height)}, ${String(facts?.frames)} frames, ${String(facts?.seconds)} s, ${String(outcome.made.file.bytes.byteLength)} bytes, loops ${String(facts?.loops)}`
        : `refused: ${outcome.why}`,
    });
    if (!outcome.ok || made === undefined) return checks;

    // 3. As the tool's made file goes: the channel's form, then sendFile as an animation.
    const send = async (to: ConversationRef, key: string) => {
      const form = await fitForChannel({
        file: outcome.made.file,
        capabilities: await stack.channel.capabilities(to, ctl),
        media: stack.media,
        limits: channelMedia,
        ctl,
      });
      if (!form.ok) return "no channel form";
      const sent = await stack.channel.sendFile(
        to,
        form.file,
        {
          idempotencyKey: key,
          caption: aiImageLine(input.plane),
          as: "animation",
          width: outcome.made.width,
          height: outcome.made.height,
          durationSeconds: Math.ceil(outcome.made.seconds),
        },
        ctl
      );
      return sent.mode;
    };
    const mode = await send(input.conversation, "people-gifs-own");
    const animation = fake.callsTo("sendAnimation").at(-1);
    const arrived = animation?.files.animation?.bytes;
    const read =
      arrived === undefined
        ? { frames: 0, read: 0 }
        : markInEveryFrame(arrived, made.mark_box, input.folder);
    checks.push({
      what: "it arrives by sendAnimation, never as a document, with the mark read in every frame",
      ok:
        mode === "native" &&
        animation !== undefined &&
        chatOf(animation.params.chat_id) ===
          input.conversation.conversationId &&
        fake.callsTo("sendDocument").length === 0 &&
        read.frames === facts?.frames &&
        read.read === read.frames,
      detail: `outcome ${mode}, sendAnimation ${String(fake.callsTo("sendAnimation").length)}, sendDocument ${String(fake.callsTo("sendDocument").length)}, mark read in ${String(read.read)} of ${String(read.frames)} frames`,
    });

    // 4. The same made file to a second made-up person, as the relay carries it.
    const relayed = await send(input.other, "people-gifs-relayed");
    const there = fake.callsTo("sendAnimation").at(-1);
    checks.push({
      what: "the same made file reaches another person's chat as an animation",
      ok:
        relayed === "native" &&
        chatOf(there?.params.chat_id) === input.other.conversationId &&
        there?.files.animation?.bytes.byteLength ===
          outcome.made.file.bytes.byteLength,
      detail: `outcome ${relayed}`,
    });

    const hosts = [...new Set(input.reached())];
    checks.push({
      what: "nothing left this process but the fake Bot API: no GIF vendor was asked",
      ok: hosts.every((host) => host === "api.telegram.org"),
      detail: `hosts reached: ${hosts.join(", ") || "none"}`,
    });
    return checks;
  } finally {
    box.stop();
  }
}

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

/** Run alone: the composition at `internal`, the real Telegram adapter, a fake Bot API. */
async function main() {
  const { adapterRegistry } = await import("@compose/registry");
  const { createComposition } = await import("@compose/stack");
  const { default: controlPlane } = await import("@config/control-plane");
  const { validateControlPlane } = await import("@core/control-plane/define");
  const { controlPlaneTree, setAtPath } =
    await import("@core/control-plane/overrides");
  const { readEnvironmentVariable } =
    await import("@shared/environment/env/control-plane");
  const { readEverySignoff } = await import("@tests/helpers/compliance");
  const { startFakeTelegram } = await import("@tests/helpers/fake-telegram");
  const { startLiveBudget } = await import("../../live-budget");
  const { processEnvironment } =
    await import("../../../../shared/environment/process.ts");
  const market = option("market") ?? "au";
  const liveBudget = startLiveBudget({
    label: "people:gifs",
    estimateUsd: 0,
  });
  const stateDir = processEnvironment().LOCAL_STATE_DIR;
  if (!stateDir)
    throw new Error("Set LOCAL_STATE_DIR to a folder of this run's own.");
  const limits = madeGifLimitsSchema.parse(madeGifs);
  /** A made-up token the fake alone ever sees. */
  const fakeToken = `123456:${"x".repeat(30)}`;
  const fake = await startFakeTelegram(fakeToken);
  const reached: string[] = [];
  try {
    const tree = setAtPath(
      controlPlaneTree(controlPlane),
      `markets.${market}.status`,
      "internal"
    );
    const validated = validateControlPlane(tree);
    if (!validated.ok) throw new Error(validated.issues.join("\n"));
    const stack = createComposition({
      file: validated.plane,
      registry: adapterRegistry,
      readEnv: (name) => {
        if (name === "TELEGRAM_BOT_TOKEN") return fakeToken;
        if (name === "TELEGRAM_WEBHOOK_SECRET_TOKEN")
          return "people-gifs-lane-secret";
        // No GIF library key, whatever this machine's env holds (the founder's direction).
        if (name === "GIPHY_API_KEY") return undefined;
        return readEnvironmentVariable(name);
      },
      production: false,
      // The fake Bot API answers Telegram's host; anything else is refused and counted.
      fetch: (request, init) => {
        const url = request instanceof Request ? request.url : String(request);
        const host = new URL(url).hostname;
        reached.push(host);
        return host === "api.telegram.org"
          ? fake.fetch(request, init)
          : Promise.reject(
              new Error(`This lane reaches nothing but the fake: ${host}`)
            );
      },
      readSignoffs: readEverySignoff,
    }).stackFor(market, { asDeployment: true });
    const checks = await madeReactionGifScenario({
      stack,
      plane: validated.plane,
      fake,
      conversation: { channel: "telegram", conversationId: "4242" },
      other: { channel: "telegram", conversationId: "5151" },
      ctl: { market, signal: AbortSignal.timeout(10 * 60_000) },
      folder: join(stateDir, "people-gifs-lane"),
      image:
        option("image") ??
        processEnvironment().SANDBOX_TAG ??
        "localhost/sandbox-image:people-gifs",
      limits,
      reached: () => reached,
    });
    for (const check of checks) {
      console.log(
        `${check.ok ? "PASS" : "FAIL"}  ${check.what}  (${check.detail})`
      );
    }
    if (checks.length < 5 || checks.some((check) => !check.ok))
      process.exitCode = 1;
  } finally {
    await fake.close();
    console.log(liveBudget.summary());
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
