/**
 * The send gate for a reply that started before its burst window closed (`replyAtTriage`).
 * A model's whole answer comes back to the framework through this, so holding it here holds
 * everything a person could see, and the framework has seen no output yet. A message that
 * lands in the window steers the turn: the framework interrupts this call, the reply it held
 * is thrown away unpublished, and the turn goes on with both messages. Nothing of the
 * cancelled reply reaches the session, the transcript or the person. See decision SP1.
 */
import type { EveLanguageModel } from "eve";
import { z } from "zod";
import { earlyReplyHoldMs } from "@core/turn/burst";
import { db } from "@db";
import { newestInboundId } from "@db/services/messaging";
import type { TurnAttributes } from "./attributes";
import { logFailure, recordTag } from "./trace";

const pollMs = 25;

/** The framework's call and result stay opaque to an app. These are the two fields read. */
const callSchema = z.looseObject({
  abortSignal: z.instanceof(AbortSignal).optional(),
});
const streamedSchema = z.looseObject({ stream: z.instanceof(ReadableStream) });

function abortError(signal: AbortSignal | undefined) {
  return signal?.reason instanceof Error
    ? signal.reason
    : new DOMException("The reply was steered.", "AbortError");
}

/** Waits this long, or until the call is stopped, whichever is first. */
function pause(ms: number, signal: AbortSignal | undefined) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, Math.max(0, ms));
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

async function newerThan(turn: TurnAttributes) {
  try {
    return (await newestInboundId(db, turn.conversationId)) > turn.inboundId;
  } catch (cause) {
    // A read that fails holds nothing up: the delivery check reads again before anything goes.
    logFailure("burst hold", cause);
    return false;
  }
}

/**
 * Until the window has closed, and then for as long as a newer message is on its way into
 * this turn, up to a limit. Throws when the framework stops the call, which is the steer.
 */
async function holdForTheBurst(
  turn: TurnAttributes,
  sendAfter: number,
  signal: AbortSignal | undefined
) {
  const giveUpAt = sendAfter + earlyReplyHoldMs;
  await pause(sendAfter - Date.now(), signal);
  const stopped = () => signal?.aborted === true;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  for (;;) {
    if (stopped() || Date.now() >= giveUpAt || !(await newerThan(turn))) break;
    await pause(pollMs, signal);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (stopped()) {
    recordTag(turn.turnKey, "early_reply", "steered");
    throw abortError(signal);
  }
  if (Date.now() >= giveUpAt)
    recordTag(turn.turnKey, "early_reply", "held_out");
}

/**
 * The turn's own model, holding each answer back until its burst window has closed. Only on
 * the person's own turn, near its window: a worker started from it, or a later step, has
 * nothing to wait for.
 */
export function heldForTheBurst(
  model: EveLanguageModel,
  turn: TurnAttributes | undefined,
  ownTurn: boolean
): EveLanguageModel {
  const sendAfter = turn?.sendAfter;
  if (
    !turn ||
    !ownTurn ||
    sendAfter === undefined ||
    Date.now() > sendAfter + earlyReplyHoldMs
  ) {
    return model;
  }
  return {
    ...model,
    doStream: async (options: never) => {
      const signal = callSchema.safeParse(options).data?.abortSignal;
      const result = await model.doStream(options).then(
        (streamed) => streamed,
        (cause: unknown) => {
          // Steered while the model was still writing: nothing came back to hold.
          if (signal?.aborted === true) {
            recordTag(turn.turnKey, "early_reply", "steered");
          }
          throw cause;
        }
      );
      try {
        await holdForTheBurst(turn, sendAfter, signal);
      } catch (cause) {
        await streamedSchema
          .safeParse(result)
          .data?.stream.cancel()
          .catch(() => undefined);
        throw cause;
      }
      return result;
    },
  };
}
