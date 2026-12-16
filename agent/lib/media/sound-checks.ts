/**
 * The check every description of a sound passes before it reaches the vendor (the sound round,
 * SNB; plan 3b, condition 1), shared by `make_sound`, `make_audio`'s bed and `make_video`.
 *
 * - `describeWith`: the kind's own question and `only_describes_a_sound` in one decide call, both
 *   in `questions` and in `oneJudgment`, under the existing `audioMaking.musicCheck.ms`
 *   ([Review R8]). A failed call is undefined, which `describedSound` reads as unchecked.
 * - `recentSaid`: what was said in the conversation's last `descriptionCheck.recentMessages`
 *   messages, whoever said it: the person, a line relayed to them from someone else, a forwarded
 *   message or a photo's caption ([Review R4]). Our own replies are left out, since a description
 *   the model wrote may well echo what it offered.
 * - `videoMachineOf`: the recipe machine's three calls, as a made video and a narration's bed mix
 *   their sound in it.
 * - `reusingSound`: the same sound asked again in a conversation is the one already made (SNY5).
 */
import { audioMaking, madeVideo } from "@config/settings";
import type { DescribeSound } from "@core/media/made-sound";
import { soundCacheKey, soundQuestions } from "@core/media/made-sound";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { ChannelId } from "@core/control-plane/types";
import type { LlmPort } from "@core/ports/llm";
import type { MadeSound, SoundPort } from "@core/ports/sound";
import type { db as Database } from "@db";
import { recentTranscript } from "@db/services/messaging";
import type { VideoMachine } from "@core/media/made-video";
import type { RecipeMachine } from "../compute/recipe-run";
import { logFailure } from "../messaging/trace";

export function describeWith(
  llm: Pick<LlmPort, "decide">,
  channel: ChannelId,
  /** The turn's view of the prompt registry. One that cannot be read leaves the sound unchecked. */
  prompts: () => Promise<RegistryView>
): DescribeSound {
  return async (kind, prompt, ctl) => {
    const signal = AbortSignal.any([
      ctl.signal,
      AbortSignal.timeout(audioMaking.musicCheck.ms),
    ]);
    // Past the limit there is no answer (the verifier, SNY2): a model that answers late, or never,
    // sends nothing and holds nothing up, whether or not it heard the signal.
    const limit = new Promise<undefined>((resolve) => {
      if (signal.aborted) resolve(undefined);
      signal.addEventListener(
        "abort",
        () => {
          resolve(undefined);
        },
        { once: true }
      );
    });
    // The registry is read inside the limit: one this process cannot read leaves it unchecked.
    const asked = prompts()
      .then((view) => {
        const questions = soundQuestions(view, kind);
        return llm.decide(
          {
            route: "triage",
            channel,
            input: [
              { role: "user", content: [{ type: "text", text: prompt }] },
            ],
            questions,
            oneJudgment: questions,
            promptCacheKey: soundCacheKey(view, kind),
          },
          { ...ctl, signal }
        );
      })
      .then((result) => (signal.aborted ? undefined : result.answers))
      .catch((cause: unknown) => {
        logFailure("sound check", cause);
        return undefined;
      });
    return Promise.race([asked, limit]);
  };
}

/**
 * Sound already made in this process, by conversation and exactly what was asked, for
 * `madeVideo.sound.reuseMs` (the verifier, SNY5). The oldest goes first past `reuseEntries`.
 */
const madeLately = new Map<
  string,
  { readonly at: number; readonly made: Promise<MadeSound> }
>();

/**
 * The sound port for one conversation, handing back what it already made for the very same ask
 * (the same checked description, length and loop) instead of asking the vendor again: a made video
 * tried again after its look refused it, or a step the framework runs twice, is not paid for twice
 * and does not leave a second copy at a vendor that cannot delete it (SNY5). A failure is not kept.
 */
export function reusingSound(
  conversationId: string,
  port: Pick<SoundPort, "soundEffect" | "music">,
  now: () => number = Date.now
): Pick<SoundPort, "soundEffect" | "music"> {
  const once = (key: string, make: () => Promise<MadeSound>) => {
    const at = now();
    const id = `${conversationId}\u0000${key}`;
    const kept = madeLately.get(id);
    if (kept !== undefined && at - kept.at <= madeVideo.sound.reuseMs)
      return kept.made;
    madeLately.delete(id);
    const made = make();
    madeLately.set(id, { at, made });
    made.catch(() => {
      if (madeLately.get(id)?.made === made) madeLately.delete(id);
    });
    for (const old of madeLately.keys()) {
      if (madeLately.size <= madeVideo.sound.reuseEntries) break;
      madeLately.delete(old);
    }
    return made;
  };
  return {
    soundEffect: (request, ctl) =>
      once(
        JSON.stringify([
          "effect",
          request.prompt,
          request.seconds,
          request.loop === true,
        ]),
        () => port.soundEffect(request, ctl)
      ),
    music: (request, ctl) =>
      once(JSON.stringify(["music", request.prompt, request.seconds]), () =>
        port.music(request, ctl)
      ),
  };
}

/** The texts a description may not share a run of words with, newest last. */
export async function recentSaid(
  database: typeof Database,
  conversationId: string
): Promise<readonly string[]> {
  const rows = await recentTranscript(
    database,
    conversationId,
    audioMaking.descriptionCheck.recentMessages
  );
  return rows
    .filter((row) => row.direction === "in" || row.fromPerson)
    .map((row) => row.body);
}

async function bytesOf(stream: ReadableStream<Uint8Array>, maxBytes: number) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A stream is read chunk by chunk.
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- It ends the loop: one cancel, then out.
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** The recipe machine's three calls, as the made video needs them. */
export function videoMachineOf(machine: RecipeMachine): VideoMachine {
  return {
    async write(files, ctl) {
      await machine.writeFiles({
        signal: ctl.signal,
        files: files.map((file) => ({ path: file.path, content: file.bytes })),
      });
    },
    async exec(command, ctl) {
      const ran = await machine.run({
        command,
        workingDirectory: "/workspace",
        env: {},
        signal: ctl.signal,
      });
      return ran.exitCode;
    },
    async read(path, ctl) {
      const stream = await machine.readFile({ path, signal: ctl.signal });
      // A video is at most 60 s at about 2.5 Mb/s: 64 MB is far past anything it makes.
      return stream === null ? undefined : bytesOf(stream, 64 * 1024 * 1024);
    },
  };
}
