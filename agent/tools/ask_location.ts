import { z } from "zod";
import { productionComposition } from "@compose/production";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { sendOwed } from "@agent/lib/messaging/delivery";
import {
  heardWordsOfBody,
  ownWordsOfBody,
  sharedALocation,
} from "@core/turn/inbound-body";
import { db } from "@db";
import { recentTranscript } from "@db/services/messaging";
import { registeredTool } from "@agent/lib/registry/define";
import { areaGuess } from "@agent/lib/memory/kept-area";

/** How long a location they shared, or our ask for one, still stands for this ask (PW2). */
const askStandsMs = 10 * 60_000;
/** Enough of the chat to hold a moment ago. */
const rowsRead = 40;

/**
 * What the chat already holds about where they are, a moment ago (PW2): a location they shared,
 * newest first, or our ask still standing, and whether they have written anything since (PW11).
 * A button asked twice is a location sent twice: Telegram's keyboard sends one message a tap, so two
 * asks were two taps. A read that fails is nothing known, and the ask goes as before. Whether a
 * location came is read from its note alone, never the place in it (V333-4): a sent place is read
 * only for a parking spot or a time zone, as the privacy page says.
 */
async function standingAsk(conversationId: string, now: number) {
  const rows = await recentTranscript(db, conversationId, rowsRead).catch(
    () => []
  );
  const recent = rows.filter(
    (row) => now - new Date(row.createdAt).getTime() <= askStandsMs
  );
  const shared = recent.findLastIndex(
    (row) => row.direction === "in" && sharedALocation(row.body)
  );
  const asked = recent.findLastIndex(
    (row) =>
      row.direction === "out" &&
      row.idempotencyKey?.includes(":ask:location:") === true
  );
  if (shared !== -1 && shared > asked) return { state: "shared" } as const;
  if (asked === -1) return undefined;
  // Their own words since our ask, typed or spoken, which may be the answer ("Indiranagar").
  const answered = recent
    .slice(asked + 1)
    .some(
      (row) =>
        row.direction === "in" &&
        !("fromPerson" in row && row.fromPerson) &&
        `${ownWordsOfBody(row.body)}${heardWordsOfBody(row.body)}`.trim() !== ""
    );
  return { state: "asked", answered } as const;
}

/**
 * What the model is told of an ask still standing (PW11), true for the channel it went on: the
 * button where the chat has one, the question in words where it has none, and their words since
 * where they have written since. Before, it always said the button was in the chat.
 */
function standingNote(button: boolean, answered: boolean) {
  const asked = button
    ? "The Share location button is in the chat already, from a moment ago"
    : "You asked them in words where they are a moment ago";
  const since = answered
    ? ", and they have written since. If what they wrote says where they are, use that. Otherwise do not ask again or repeat it:"
    : ". Do not ask again or repeat it:";
  return `${asked}${since} wait for their ${button ? "location" : "answer"}.`;
}

/**
 * Asking where they are with the chat's own button (decision BD7, GAP-34's button, LC-01): Telegram's
 * [Share location] in a private chat, which sends their location as their next message; elsewhere one
 * line asking for it in words. Fixed words, sent to them alone, and nothing is kept past the turn
 * that reads it unless they ask.
 */
export default registeredTool("tool/ask-location", {
  inputSchema: z.object({}),
  async execute(_input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn || turn.inGroup === true) {
      return {
        asked: false,
        note: "There is no chat of theirs to ask in. Ask them in words which area they mean.",
      };
    }
    // Never the same question twice (PW2): a location they shared a moment ago is the answer, and
    // a button still waiting is the question already asked.
    const standing = await standingAsk(turn.conversationId, Date.now());
    if (standing?.state === "shared") {
      return {
        asked: false,
        note: "They shared their location a moment ago: it is in the chat above. Use that, and do not ask again.",
      };
    }
    const stack = productionComposition.stackFor(turn.market);
    const capabilities = await stack.channel
      .capabilities(turn.conversation, {
        market: turn.market,
        signal: context.abortSignal,
        correlationHash: turn.subjectHash,
      })
      .catch(() => undefined);
    const button = capabilities?.location.request === "native";
    if (standing?.state === "asked") {
      return { asked: true, note: standingNote(button, standing.answered) };
    }
    const { plane } = await productionComposition.source.effective();
    const copy = plane.copy.touches;
    const area = await areaGuess(context.session.auth.current?.principalId);
    // The best guess first, said as one, then the ask (W31): never a bare button.
    const asked = button ? copy.locationAsk : copy.locationInWords;
    const text =
      area === undefined
        ? asked
        : `${plane.copy.tasks.locationGuess.replaceAll("{{area}}", area)} ${asked}`;
    const sent = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      turnKey: turn.turnKey,
      // A question they answer with their location, keyed as one (XJ8).
      key: `${turn.turnKey}:ask:location:${context.callId}`,
      body: text,
      bubbles: [text],
      options: button
        ? [{ id: "location", label: copy.locationButton, requests: "location" }]
        : undefined,
    });
    // Where it went with an area, the answer is for that area now; the city a location shows is
    // kept once it comes, as R12 allows, on the memory page and forgettable like anything kept.
    const keepCity =
      ' When their location comes, keep only the city it is in with profile__save_memory as "Usually around <city>", unless you already hold that.';
    const guessed =
      area === undefined
        ? keepCity
        : ` The line before it says you are going with ${area} for now: answer for ${area} now, as a best guess, and say so in a few words.${keepCity}`;
    return sent === "landed"
      ? {
          asked: true,
          note: button
            ? `A Share location button is in the chat now. Do not ask again or repeat it.${area === undefined ? " Wait for their location." : ""}${guessed}`
            : `They were asked in words where they are.${area === undefined ? " Wait for their answer." : ""}${guessed}`,
        }
      : {
          asked: false,
          note: "The question did not go. Ask them in a few words which area they mean.",
        };
  },
});
