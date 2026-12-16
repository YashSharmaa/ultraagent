/**
 * A reaction GIF, sent to the person themselves. Made first wherever `madeGifs` is on (the
 * founder's rule: GIFs are made by our own code, and the library stays built but off for later;
 * AF3): their words, an emoji and a mood, drawn as a short loop in the code machine with its
 * network denied (`reaction_gif.py`), checked against 480 px, 3 s and 1 MB and for its "Made with
 * AI" mark, kept as a made file and sent as an animation (PXG1 to PXG6). No GIF vendor is asked, a
 * library key or not, and a made GIF that fails never falls back to the library. `madeGifs` is on
 * for the founders at `internal` and off for testers, with its limits in `config/settings.ts`.
 *
 * Only where `madeGifs` is off is a GIF library asked (decisions MCH6 and MCH7): the coordinator
 * names the reaction in a few words, the search goes with the rating cap their market status
 * allows (`g` for testers, `pg-13` at most for the founders), and the GIF goes by the vendor's own
 * address, which the channel fetches, with the vendor's words under it. Nothing is downloaded,
 * kept or passed on. `reactionGifs` gates the library's port alone (AF3), and the library is
 * unavailable everywhere until a key is set.
 */
import { defineDynamic, type ToolContext } from "eve/tools";
import { z } from "zod";
import { madeGifs, reactionGifs } from "@config/settings";
import { productionComposition } from "@compose/production";
import { aiImageLine } from "@core/brand/mark";
import type { ControlPlane } from "@core/control-plane/types";
import { ownEntry } from "@core/control-plane/decide";
import {
  madeGifLimitsSchema,
  makeReactionGif,
  reactionMoods,
} from "@core/media/made-gif";
import type { MadeGif, MadeGifLimits } from "@core/media/made-gif";
import { gifFormOf } from "@core/turn/eq/modes";
import type { VideoMachine } from "@core/media/made-video";
import {
  chosenReaction,
  reactionQuery,
  reactionRating,
} from "@core/media/reaction-gif";
import type { GifRating } from "@core/ports/gifs";
import { EmptyChainError, PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import { featureOn } from "@agent/lib/commerce/buyer";
import { openRecipeMachine } from "@agent/lib/compute/recipe-machine";
import type { RecipeMachine } from "@agent/lib/compute/recipe-run";
import { recipeMachine } from "@agent/lib/compute/recipe-runs";
import { keepMadeFile, landed, sendMadeFile } from "@agent/lib/documents/files";
import type { KeptFile } from "@agent/lib/documents/files";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { resolveModeTools, withSwitchOn } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const sendReactionGifWords = toolWords("tool/send-reaction-gif");

type Turn = NonNullable<ReturnType<typeof turnAttributes>>;
type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

const inputSchema = z.object({
  reaction: z.string().trim().min(1).max(80),
  words: z
    .string()
    .trim()
    .max(80)
    .optional()
    .describe(sendReactionGifWords.parameter("words")),
  emoji: z.string().trim().max(24).optional(),
  mood: z.enum(reactionMoods).optional(),
});
type Input = z.infer<typeof inputSchema>;

const off = { sent: false, note: "GIFs are not on here. Carry on in words." };
const notNow = { sent: false, note: "No GIF just now. Carry on in words." };

/** A stream read to its end, or undefined past `maxBytes`. */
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

/** The recipe machine's three calls, as the made GIF needs them; nothing past `maxBytes` is read. */
function gifMachineOf(machine: RecipeMachine, maxBytes: number): VideoMachine {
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
      return stream === null ? undefined : bytesOf(stream, maxBytes + 1);
    },
  };
}

/**
 * `madeGifs` from the settings, held to the founder's ceilings: past them there are no limits and
 * nothing is made (fail closed).
 */
function madeGifLimits(): MadeGifLimits | undefined {
  return madeGifLimitsSchema.safeParse(madeGifs).data;
}

/** Why no made GIF came back, as the tool's note to the model. */
interface MadeGifRefusal {
  readonly ok: false;
  readonly note: string;
}

function refused(note: string): MadeGifRefusal {
  return { ok: false, note };
}

/**
 * A reaction GIF made in the code machine and kept as a made file of this conversation, not yet
 * sent anywhere: the made path's own step, which `send_reaction_gif` sends to the person and the
 * people tools carry to someone else. Its own switch, its settings and a
 * machine all have to be there, or nothing is made (fail closed). `kept` is undefined only where
 * the store was down: the file can still be sent, with no link and nothing kept.
 */
export async function makeReactionGifFile(input: {
  readonly asked: {
    readonly words: string;
    readonly emoji?: string | undefined;
    readonly mood?: string | undefined;
  };
  readonly market: string;
  readonly conversationId: string;
  readonly stack: Pick<Stack, "blob">;
  readonly ctl: Ctl;
  /** Unique to the call that asks, as a turn key and a call id are. */
  readonly runKey: string;
}): Promise<
  | {
      readonly ok: true;
      readonly file: MadeGif["file"];
      readonly kept: KeptFile | undefined;
      /** How it goes on any channel: as a looping animation, its size and length given. */
      readonly delivery: {
        readonly as: "animation";
        readonly width: number;
        readonly height: number;
        readonly durationSeconds: number;
      };
    }
  | MadeGifRefusal
> {
  if (!featureOn(input.market, "madeGifs")) return refused(off.note);
  const limits = madeGifLimits();
  const machineSpec = recipeMachine(input.market);
  if (limits === undefined || machineSpec === undefined)
    return refused(off.note);
  const userId = await conversationUserId(db, input.conversationId).catch(
    () => undefined
  );
  if (!userId) return refused(notNow.note);
  const job: Ctl = {
    ...input.ctl,
    signal: AbortSignal.any([
      input.ctl.signal,
      AbortSignal.timeout(limits.machineMs),
    ]),
  };
  const opened = await openRecipeMachine({
    compute: machineSpec.compute,
    template: machineSpec.template,
    limits: machineSpec.limits,
    runKey: input.runKey,
    ctl: job,
  });
  if (opened.outcome !== "open") {
    return refused(
      opened.outcome === "queued"
        ? "The GIF maker is busy. Carry on in words."
        : off.note
    );
  }
  try {
    const made = await makeReactionGif(
      input.asked,
      gifMachineOf(opened.machine, limits.maxBytes),
      limits,
      job
    );
    if (!made.ok) {
      if (made.why === "too_long")
        return refused(
          `At most ${String(limits.wordsMaxChars)} characters on a GIF. Offer fewer words.`
        );
      if (made.why === "not_fit") logFailure("made reaction gif", made.problem);
      return refused(notNow.note);
    }
    const { file } = made.made;
    const kept = await keepMadeFile({
      stack: input.stack,
      ctl: input.ctl,
      conversationId: input.conversationId,
      userId,
      market: input.market,
      kind: "image",
      file: { ...file, format: "gif" },
      title: "Reaction GIF",
    });
    return {
      ok: true,
      file,
      kept,
      delivery: {
        as: "animation",
        width: made.made.width,
        height: made.made.height,
        durationSeconds: Math.ceil(made.made.seconds),
      },
    };
  } catch (cause) {
    logFailure("made reaction gif", cause);
    return refused(notNow.note);
  } finally {
    await opened.close();
  }
}

/** The made path for the tool: made, kept, then sent to the person as an animation. */
async function madeReactionGif(input: {
  readonly asked: Input;
  readonly turn: Turn;
  readonly stack: Stack;
  readonly call: Ctl;
  readonly callId: string;
  readonly plane: ControlPlane;
}) {
  const { asked, turn, stack, call } = input;
  const made = await makeReactionGifFile({
    asked: {
      words: asked.words ?? asked.reaction,
      emoji: asked.emoji,
      mood: asked.mood,
    },
    market: turn.market,
    conversationId: turn.conversationId,
    stack,
    ctl: call,
    runKey: `${turn.turnKey}:send_reaction_gif:${input.callId}`,
  });
  if (!made.ok) return { sent: false, note: made.note };
  try {
    const sent = await sendMadeFile({
      stack,
      ctl: call,
      conversation: turn.conversation,
      file: made.file,
      kept: made.kept,
      // The visible half of the label, under it every time, as under any picture we draw (VS3).
      caption: aiImageLine(input.plane),
      idempotencyKey: `${turn.turnKey}:gif:${input.callId}`,
      toStore: false,
      delivery: made.delivery,
    });
    return landed(sent)
      ? { sent: true, note: "Sent. Add nothing about it." }
      : { sent: false, note: "The GIF did not go. Carry on in words." };
  } catch (cause) {
    logFailure("made reaction gif", cause);
    return notNow;
  }
}

/** What one GIF is, once the form of the turn has had its say. */
interface GifAsked {
  /** The words the library is searched with; never anything about them. */
  readonly reaction: string;
  /** What a made GIF says, its emoji and its mood. */
  readonly made: Input;
  /** A cap below the market's, where the form needs one: the gentlest, on a hard moment. */
  readonly rating?: GifRating | undefined;
  /** What the model is told once it has gone. */
  readonly sentNote: string;
}

const sentNote = "Sent. Add nothing about it.";

/** The made path wherever `madeGifs` is on (AF3), else the library where one may be used. */
async function sendGif(asked: GifAsked, context: ToolContext) {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return { sent: false, note: "No GIF here. Carry on in words." };
  const query = reactionQuery(asked.reaction, reactionGifs.queryMaxChars);
  if (query === "") {
    return {
      sent: false,
      note: "Name the reaction in plain words, then try once more.",
    };
  }
  const { stack, ctl } = await turnStack(context);
  const { plane } = await productionComposition.source.effective();
  const made = async () => {
    const answer = await madeReactionGif({
      asked: asked.made,
      turn,
      stack,
      call: ctl(context.abortSignal),
      callId: context.callId,
      plane,
    });
    return answer.sent ? { ...answer, note: asked.sentNote } : answer;
  };
  // Made first, a library key or not, and a failed one is not sent from the library (AF3).
  if (featureOn(turn.market, "madeGifs")) return made();
  // No library this market may use: the made path answers, and its own switch refuses (PXG2).
  const library = await stack
    .available("gifs", ctl(context.abortSignal))
    .catch(() => false);
  if (!library) return made();
  const internal = ownEntry(plane.markets, turn.market)?.status === "internal";
  try {
    const result = await stack.gifs.search(
      {
        query,
        rating: asked.rating ?? reactionRating(internal, reactionGifs.rating),
        limit: reactionGifs.results,
      },
      ctl(context.abortSignal)
    );
    const chosen = chosenReaction(result);
    if (!chosen) {
      return { sent: false, note: "No GIF fits. Carry on in words." };
    }
    if (!stack.channel.sendAnimationLink) {
      return {
        sent: false,
        note: "This chat cannot show a GIF. Carry on in words.",
      };
    }
    const outcome = await stack.channel.sendAnimationLink(
      turn.conversation,
      chosen.gif.url,
      {
        idempotencyKey: `${turn.turnKey}:gif:${context.callId}`,
        // The vendor's own words go under every GIF of theirs.
        caption: chosen.caption,
      },
      ctl(context.abortSignal)
    );
    return outcome.mode === "native" || outcome.mode === "degraded"
      ? { sent: true, note: asked.sentNote }
      : { sent: false, note: "The GIF did not go. Carry on in words." };
  } catch (cause) {
    if (
      cause instanceof EmptyChainError ||
      (cause instanceof PortError &&
        (cause.code.startsWith("toggle.") ||
          cause.code === "adapter.unsupported"))
    ) {
      // The library went off between the look and the call: the made path answers, and with
      // `madeGifs` off (the only way here) its own switch says no.
      return made();
    }
    logFailure("reaction gif", cause);
    return notNow;
  }
}

const sendReactionGif = registeredTool("tool/send-reaction-gif", {
  inputSchema,
  execute: (input, context) =>
    sendGif({ reaction: input.reaction, made: input, sentNote }, context),
});

/**
 * The calm, kind GIFs a hard moment may have when they ask for one (the founder's decision of
 * 2026-11-17 on the persona plan's open question 1; decision PSA3): a closed set of ours, never a
 * word of the model's on it, searched under the gentlest rating or made in our own code with the
 * `calm` mood. Never funny, never about them.
 */
const gentleNames = [
  "gentle hug",
  "soft light",
  "quiet heart",
  "warm tea",
] as const;
export const gentleReactions: Readonly<
  Record<
    (typeof gentleNames)[number],
    { readonly search: string; readonly words: string; readonly emoji: string }
  >
> = {
  "gentle hug": { search: "gentle hug", words: "A gentle hug", emoji: "🫂" },
  "soft light": { search: "soft sunrise", words: "A soft light", emoji: "🌤️" },
  "quiet heart": { search: "soft heart", words: "A quiet heart", emoji: "🤍" },
  "warm tea": { search: "cozy tea", words: "A warm cup of tea", emoji: "🍵" },
};

/** The words the model has once a calm GIF has gone: one plain line of care, nothing playful. */
export const gentleSentNote =
  "Sent. Now one plain, kind line of care in words: no joke, no emoji, nothing playful, nothing about the GIF.";

const sendGentleGif = registeredTool("tool/send-reaction-gif.gentle", {
  inputSchema: z.object({ reaction: z.enum(gentleNames) }),
  execute: (input, context) => {
    const gentle = gentleReactions[input.reaction];
    return sendGif(
      {
        reaction: gentle.search,
        made: {
          reaction: gentle.search,
          words: gentle.words,
          emoji: gentle.emoji,
          mood: "calm",
        },
        rating: "g",
        sentNote: gentleSentNote,
      },
      context
    );
  },
});

export default defineDynamic(async (context) => {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return null;
  // What a GIF may be on this turn (R1 as amended, PSA3): only a calm one they asked for on a
  // hard moment, none there unasked, and none on a crisis turn. Unknown reads as hard.
  const form = gifFormOf({
    eqMode: turn.eqMode,
    crisis: turn.crisis,
    warmthHeld: turn.warmthHeld,
    health: turn.health,
    // Carried on the turn from the read and their words; missing is no.
    light: turn.light,
    gifAsked: turn.gifAsked,
  });
  if (form === "none") return resolveModeTools(context, { interactive: {} });
  // Offered only where it can answer: the made path's own switch, or a library this market may use
  // (AF3; `reactionGifs` gates the library's port alone, so it never drops the tool by itself).
  // With neither, a tester never holds a GIF tool that could only say no (PXG4).
  const answers =
    featureOn(turn.market, "madeGifs") ||
    (await context.memo(
      ["send_reaction_gif", "library", context.turn?.id ?? null],
      async () => {
        const routing = await resolveTurnRouting(context.session.auth);
        return productionComposition
          .stackFor(routing.market, { asDeployment: routing.asDeployment })
          .available("gifs", {
            market: routing.market,
            signal: AbortSignal.timeout(2000),
            correlationHash: routing.correlationHash,
          })
          .catch(() => false);
      }
    ));
  return resolveModeTools(context, {
    interactive: answers
      ? withSwitchOn(turn.market, {
          send_reaction_gif:
            form === "gentle" ? sendGentleGif : sendReactionGif,
        })
      : {},
  });
});
