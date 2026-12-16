/**
 * Feedback from the chat (the founder's ask of 2026-11-26, decisions FBK1 to FBK18), on a person's
 * own turn in their own chat. The offer is `offer_next`'s, naming this tool: its draft is scrubbed in
 * code and read by the decision layer before it is kept or shown (`agent/lib/feedback/offer.ts`).
 * `send_feedback` always asks, with the exact words, and stores those words byte for byte, tied to
 * nobody: no account, subject, chat, number, name or trace, and of when only its day (FBK8, FBK18).
 * The same two readings stand before the question, so no words that point at someone are ever put
 * to them as a note to send. Nothing is asked or stored in incognito (FBK17), and once a note is
 * stored its words come off the offer that held them (FBK18).
 *
 * Every word a model reads here is the registry's (`config/prompts/note/feedback-*.md`); the
 * description is registry-ready, as the protocol tools' are, moving in registry batch 4a (FBK14).
 */
import type { ApprovalPolicy } from "eve/tools/approval";
import { defineDynamic, registeredTool } from "@agent/lib/tools/define";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { chatFeedback } from "@config/settings";
import {
  feedbackAreaSchema,
  feedbackHoldsDetail,
  feedbackWordsSchema,
} from "@core/feedback/scrub";
import { db } from "@db";
import { storeFeedback } from "@db/services/feedback";
import { endToolOffers, holdsToolOffer } from "@db/services/offers";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { slotApproval } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import { connectionOwner } from "@agent/lib/google-workspace/client";
import {
  countFeedback,
  draftReading,
  feedbackNoteText,
  feedbackOnFor,
  storedKeyOf,
} from "@agent/lib/feedback/draft";
import { feedbackTool } from "@agent/lib/feedback/offer";
import { holdsAnyOf } from "@agent/lib/tool-scope";
import { resolveModeTools } from "@agent/lib/turn-tools";

const sendSchema = z.object({
  words: feedbackWordsSchema,
  area: feedbackAreaSchema,
});
type SendInput = z.infer<typeof sendSchema>;

/** The turn, where feedback from the chat may be given on it at all. */
function turnFor(auth: Parameters<typeof turnAttributes>[0]) {
  const turn = turnAttributes(auth);
  return turn !== undefined && feedbackOnFor(turn) ? turn : undefined;
}

async function offNote(turn: TurnAttributes | undefined) {
  return feedbackNoteText(turn, "note/feedback-off");
}

async function notNowNote(turn: TurnAttributes) {
  return feedbackNoteText(turn, "note/feedback-not-now");
}

/** The question, built here from the call and never by a model: the fixed line, then the words. */
function sendQuestion(input: SendInput, notes: string) {
  return [notes, controlPlane.copy.feedback.ask, `“${input.words}”`]
    .filter((part) => part !== "")
    .join("\n\n");
}

const sendAsking = slotApproval<SendInput>("send_feedback", {
  always: true,
  ask: sendQuestion,
});

/**
 * It always asks (FBK5). Before it does, the words must read clear, by code and by the decision
 * layer, or nothing is put to them and the model is told to write it again (FBK4). No permission
 * link ever names this call: there is no probe.
 */
const sendRequest: ApprovalPolicy<SendInput> = async (call) => {
  const turn = turnAttributes(call.session.auth);
  // Where it is off, or in a group, nothing is put to anyone; the tool would store nothing either.
  if (turn !== undefined && !feedbackOnFor(turn)) {
    return { type: "denied", reason: await offNote(turn) };
  }
  // In incognito nothing of the chat is kept, a note included (FBK17).
  if (turn?.incognito === true) {
    return { type: "denied", reason: await notNowNote(turn) };
  }
  // Words to read, on a person's turn: they must read clear before they are put to them. Anything
  // else is asked as the slots ask it (always), and the tool itself stores nothing off a turn.
  const words = sendSchema.safeParse(call.toolInput).data?.words;
  if (turn !== undefined && words !== undefined) {
    const reading = await draftReading(turn, words);
    if (reading !== "clear") {
      countFeedback(
        "feedback.refused",
        reading === "unchecked" ? "unchecked" : "detail",
        turn.market
      );
      return {
        type: "denied",
        reason: await feedbackNoteText(turn, "note/feedback-redraft"),
      };
    }
  }
  return sendAsking.request(call);
};

// Its words are its seed's, `config/prompts/tool/send-feedback.md` (FBK14; the registry release's
// merge, PRG297).
const sendFeedback = registeredTool("tool/send-feedback", {
  availableInSubagents: false,
  inputSchema: sendSchema,
  approval: { request: sendRequest, prompt: sendAsking.prompt },
  async execute(input, context) {
    const turn = turnFor(context.session.auth);
    if (turn === undefined) {
      return {
        sent: false,
        note: await offNote(turnAttributes(context.session.auth)),
      };
    }
    // In incognito nothing of the chat is kept, a note included (FBK17).
    if (turn.incognito === true) {
      return { sent: false, note: await notNowNote(turn) };
    }
    // Bound by the yes, and checked again in code, so a call that got here some other way stores
    // nothing that points at someone.
    if (feedbackHoldsDetail(input.words)) {
      return {
        sent: false,
        note: await feedbackNoteText(turn, "note/feedback-redraft"),
      };
    }
    const now = Date.now();
    const stored = await storeFeedback(db, {
      words: input.words,
      area: input.area,
      release: chatFeedback.release,
      market: turn.market,
      channel: turn.channel,
      limitKey: storedKeyOf(turn.subjectHash, now),
      perDay: chatFeedback.storedPerDay,
      keptDays: chatFeedback.keptDays,
      now,
    });
    if (stored === "limit") {
      countFeedback("feedback.refused", "limit", turn.market);
      return {
        sent: false,
        note: await feedbackNoteText(turn, "note/feedback-limit"),
      };
    }
    countFeedback("feedback.stored", input.area, turn.market);
    // Its words off the offer that held them beside their account and chat (FBK18). A failure is
    // logged and leaves them there no longer than the offer's own life.
    // The person, as the offer's holder reads them (`holdsAnyOf`).
    const userId = connectionOwner(context.session.auth);
    if (userId !== undefined && userId !== "") {
      await endToolOffers(db, { userId, tool: feedbackTool, now }).catch(
        (cause: unknown) => {
          logFailure("feedback offer ended", cause);
        }
      );
    }
    return {
      sent: true,
      note: await feedbackNoteText(turn, "note/feedback-stored"),
    };
  },
});

/**
 * Carried only while they hold a note to our team they were offered, open or taken (F2X3): a yes or
 * a correction to it is what this acts on. A read that fails is no, and costs that call the tool,
 * never a turn's room. Asked straight out with nothing offered, the note is offered first, through
 * `offer_next`, so its words are scrubbed and read before they are shown.
 */
export default defineDynamic(async (context) => {
  const holds = await holdsAnyOf(context, "feedback-offer", (userId) =>
    holdsToolOffer(db, { userId, tool: feedbackTool, now: Date.now() })
  );
  return resolveModeTools(context, {
    interactive: holds ? { send_feedback: sendFeedback } : {},
  });
});
