/**
 * A forwarded bank alert, bill or price notice, or a photo of one, kept for their money card in
 * code with no model in the turn (bets C1 and F2, MY-01; decisions AC5 and MO2), once their desk is
 * on. A forward's money is read by code; a photo's by the vision model as JSON, each value then
 * checked by code as if it were written (AC2). The turn's one reply is a line that says what was
 * kept, with [Not this one]. Anything that is not money, or a forward that comes with words of
 * their own, goes on as before: to the card of next steps, or to a model.
 */
import { slotFromClock } from "@core/control-plane/registry/slot-text";
import type { SlotText } from "@core/control-plane/registry/slot-text";
import {
  moneyInPhoto,
  moneyInWords,
  photoMoneyAsk,
  photoMoneySchema,
} from "@core/money/read";
import type { MoneyRead, PhotoMoney } from "@core/money/read";
import { isoDayOf } from "@core/money/model";
import { db } from "@db";
import {
  markBurstDispatched,
  openConversationTurn,
  settleConversationTurn,
} from "@db/services/messaging";
import { moneyDeskOf } from "@db/services/money";
import type { CardBurst } from "@agent/lib/messaging/action-cards";
import { jsonIn } from "@agent/lib/messaging/action-cards";
import { sendOwed, sendRiders } from "@agent/lib/messaging/delivery";
import { logFailure } from "@agent/lib/messaging/trace";
import { keepRead } from "./keep";
import { marketZone, moneyDeskOn } from "./place";
import { readsDayFirst } from "@core/actions/values";
import { heldAsGroup } from "@agent/lib/messaging/group-calls";
import { callPrompts } from "@agent/lib/registry/call";

/** Reading a photo's money, while they wait. */
const readPhotoMs = 15_000;

/** Their own words are only a nod at what came in ("?", "this"), not a request of their own. */
function onlyANod(words: string) {
  const trimmed = words.trim();
  return (
    trimmed === "" ||
    (trimmed.length <= 24 &&
      /^(?:\?+|this|see this|look|fyi|pls|please|note|add|add this|track|track this|money|kya karna hai|dekho)[?.!]*$/iu.test(
        trimmed
      ))
  );
}

const marketCurrency = (market: string) =>
  market === "in"
    ? ("INR" as const)
    : market === "au"
      ? ("AUD" as const)
      : ("USD" as const);

async function photoMoney(
  burst: CardBurst,
  photo: NonNullable<CardBurst["photo"]>,
  /** Today where they are, as the clock read it: slot text, made where it was read (PRG210). */
  today: SlotText
): Promise<PhotoMoney | undefined> {
  try {
    const result = await burst.stack.llm.complete(
      {
        route: "vision",
        maxOutputTokens: 400,
        // A group's photo stays on OpenAI alone (BV1, MFV3).
        inGroup: await heldAsGroup(burst.conversationId),
        messages: [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: (await callPrompts(burst.ctl)).text(
                  "system/money-photo",
                  { today }
                ),
              },
            ],
          },
          {
            role: "user",
            content: [
              { type: "text", text: photoMoneyAsk },
              { type: "image", mediaType: photo.mediaType, bytes: photo.bytes },
            ],
          },
        ],
      },
      { ...burst.ctl, signal: AbortSignal.timeout(readPhotoMs) }
    );
    return jsonIn(result.text, photoMoneySchema);
  } catch (cause) {
    logFailure("money photo read", cause);
    return undefined;
  }
}

/**
 * Keeps what came in for their money card and answers in one line, or "not_mine" and nothing said:
 * their desk is off, the market has none, it is not money, or it came with a request of their own.
 */
export async function answerForMoneyDesk(
  burst: CardBurst
): Promise<"answered" | "not_mine"> {
  if (!onlyANod(burst.ownWords)) return "not_mine";
  if (burst.forwarded === undefined && burst.photo === undefined)
    return "not_mine";
  const desk = await moneyDeskOf(burst.userId).catch(() => undefined);
  if (desk?.on !== true || desk.conversationId !== burst.conversationId) {
    return "not_mine";
  }
  if (!(await moneyDeskOn(burst.market))) return "not_mine";
  const zone = burst.zone ?? marketZone(burst.market);
  const now = Date.now();
  const today = isoDayOf(now, zone);
  const options = {
    today,
    currency: marketCurrency(burst.market),
    dayFirst: readsDayFirst(burst.market),
  };
  let read: MoneyRead | undefined;
  let source: "forward" | "photo";
  if (burst.forwarded !== undefined && burst.forwarded.trim() !== "") {
    read = moneyInWords(burst.forwarded.slice(0, 4000), options);
    source = "forward";
  } else if (burst.photo !== undefined) {
    read = moneyInPhoto(
      await photoMoney(burst, burst.photo, slotFromClock(isoDayOf(now, zone))),
      options
    );
    source = "photo";
  } else {
    return "not_mine";
  }
  if (!read) return "not_mine";
  const kept = await keepRead(
    {
      userId: burst.userId,
      conversationId: burst.conversationId,
      market: burst.market,
      subjectHash: burst.subject,
    },
    read,
    { kind: source },
    { today, buttons: true }
  );
  if (!kept) return "not_mine";
  await openConversationTurn(db, {
    turnKey: burst.turnKey,
    conversationId: burst.conversationId,
    market: burst.market,
    stages: burst.stages,
    tags: { route: "card", triage: `money_${read.kind}`, card: source },
  });
  const sent = await sendOwed({
    conversationId: burst.conversationId,
    conversation: burst.conversation,
    market: burst.market,
    subjectHash: burst.subject,
    key: `${burst.turnKey}:money-kept`,
    turnKey: burst.turnKey,
    body: kept.text,
    bubbles: [kept.text],
    buttons: kept.buttons,
    threadTo: burst.threadTo,
  });
  if (sent !== "landed") return "not_mine";
  await markBurstDispatched(db, burst.turnKey);
  await settleConversationTurn(db, {
    turnKey: burst.turnKey,
    conversationId: burst.conversationId,
    outcome: "answered",
    settledAt: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("money turn", cause);
  });
  // What rode this turn while code answered it (a reminder that went off meanwhile) has no answer
  // left to go with, and nothing else ends this turn: it goes now, never dropped (RBC5, LNM3).
  await sendRiders({
    conversationId: burst.conversationId,
    conversation: burst.conversation,
    market: burst.market,
    subjectHash: burst.subject,
  }).catch((cause: unknown) => {
    logFailure("riders", cause);
  });
  return "answered";
}
