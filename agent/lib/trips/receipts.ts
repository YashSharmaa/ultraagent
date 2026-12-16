/**
 * Receipts on a trip (decision TR8). While a trip of theirs is under way (from the day before its
 * first flight to two days after its last), a photo that comes with nothing of theirs but a nod and
 * reads as a receipt is the trip's: its picture kept as a made file of theirs for the album and the
 * workbook, and its merchant, total and day read by the vision model and checked in code. It is
 * said in one line with [Not for the trip], and the itinerary's expenses line changes in place. A
 * photo that is no receipt goes on to 8C's card as before.
 */
import { productionComposition } from "@compose/production";
import { callPrompts } from "@agent/lib/registry/call";
import { tripIsOpen, tripLimits } from "@core/trips/model";
import {
  expenseLine,
  receiptMessages,
  receiptOf,
  roomForReceipt,
} from "@core/trips/expenses";
import { tripKey } from "@core/trips/itinerary";
import { fillTrip, receiptsWords, tripWords } from "@core/trips/words";
import { db } from "@db";
import {
  markBurstDispatched,
  openConversationTurn,
  settleConversationTurn,
} from "@db/services/messaging";
import { addTripExpense, tripsOfUser } from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import { keepMadeFile } from "../documents/files";
import type { CardBurst } from "../messaging/action-cards";
import { sendOwed, sendRiders } from "../messaging/delivery";
import { logFailure, traceMetric } from "../messaging/trace";
import { tripsOn } from "./context";
import { expensesOf, showTrip } from "./pinned";
import { heldAsGroup } from "@agent/lib/messaging/group-calls";

const dayMs = 24 * 60 * 60_000;
const readingMs = 20_000;

/** The trip a receipt today belongs to: one under way, the soonest to end first. */
async function tripUnderWay(userId: string, now: number) {
  const open = await tripsOfUser(db, { userId, open: true });
  return open
    .filter(
      (trip) =>
        trip.status === "active" &&
        tripIsOpen(trip.status) &&
        trip.startsAt.getTime() - tripLimits.receiptDaysBefore * dayMs <= now &&
        now <= trip.endsAt.getTime() + tripLimits.receiptDaysAfter * dayMs
    )
    .toSorted((one, other) => one.endsAt.getTime() - other.endsAt.getTime())[0];
}

/**
 * Keep a receipt's picture and what code could read off it on a trip, and say so. The line it
 * gives back is the caller's to send.
 */
async function keepReceipt(input: {
  readonly trip: TripRow;
  readonly photo: { readonly bytes: Uint8Array; readonly mediaType: string };
  readonly read: Parameters<typeof expenseLine>[0];
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  readonly now: number;
}) {
  const stack = productionComposition.stackFor(input.market);
  const ctl = {
    market: input.market,
    signal: AbortSignal.timeout(20_000),
    correlationHash: input.trip.subjectHash,
  };
  const before = await expensesOf(input.trip.id);
  if (!roomForReceipt(before.rows.length)) return undefined;
  const number = before.rows.length + 1;
  const extension = input.photo.mediaType === "image/png" ? "png" : "jpg";
  const kept = await keepMadeFile({
    stack,
    ctl,
    conversationId: input.conversationId,
    userId: input.userId,
    market: input.market,
    kind: "image",
    file: {
      name: `receipt-${String(number)}.${extension}`,
      mediaType: input.photo.mediaType,
      bytes: input.photo.bytes,
      format: extension,
    },
    title: `Receipt ${String(number)}, ${input.trip.title}`,
  });
  const row = await addTripExpense(db, {
    tripId: input.trip.id,
    conversationId: input.conversationId,
    madeFileId: kept?.row.id,
    expense: input.read,
    now: input.now,
  });
  const after = await expensesOf(input.trip.id);
  traceMetric("trip.said", 1, { kind: "expense", outcome: "kept" });
  void showTrip(input.trip.id, { now: input.now });
  return {
    row,
    line: fillTrip(tripWords.expenseAdded, {
      title: input.trip.title,
      line: expenseLine(input.read),
      count: receiptsWords(after.rows.length),
      totals: after.totals === undefined ? "" : `: ${after.totals}`,
    }),
  };
}

/** A photo alone, while a trip is under way: a receipt of the trip's, or not ours. */
export async function answerTripReceipt(
  input: CardBurst & {
    readonly photo: { readonly bytes: Uint8Array; readonly mediaType: string };
  }
): Promise<"answered" | "not_mine"> {
  if (!(await tripsOn(input.market))) return "not_mine";
  const now = Date.now();
  const trip = await tripUnderWay(input.userId, now);
  if (!trip) return "not_mine";
  // A group's photo stays on OpenAI alone (BV1, MFV3).
  const inGroup = await heldAsGroup(input.conversationId);
  const read = await callPrompts(input.ctl)
    .then((prompts) =>
      input.stack.llm.complete(
        {
          route: "vision",
          messages: receiptMessages(prompts, input.photo),
          inGroup,
          maxOutputTokens: 300,
        },
        { ...input.ctl, signal: AbortSignal.timeout(readingMs) }
      )
    )
    .then(({ text }) => receiptOf(text))
    .catch((cause: unknown) => {
      logFailure("trip receipt", cause);
      return undefined;
    });
  if (!read) return "not_mine";
  await openConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: input.market,
    stages: input.stages,
    tags: { route: "card", triage: "trip_receipt", card: "photo" },
  });
  const kept = await keepReceipt({
    trip,
    photo: input.photo,
    read,
    conversationId: input.conversationId,
    userId: input.userId,
    market: input.market,
    now,
  });
  if (!kept) return "not_mine";
  await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
    key: `trip:receipt:${input.turnKey}`,
    turnKey: input.turnKey,
    inboundId: input.inboundId,
    body: kept.line,
    bubbles: [kept.line],
    threadTo: input.threadTo,
    buttons: [
      [
        {
          kind: "callback",
          label: tripWords.expenseUndoButton,
          value: tripKey(kept.row.id, "notExpense"),
        },
      ],
    ],
  });
  await markBurstDispatched(db, input.turnKey);
  await settleConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    outcome: "answered",
    settledAt: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("trip receipt turn", cause);
  });
  // What rode this turn while code answered it (a reminder that went off meanwhile) has no answer
  // left to go with, and nothing else ends this turn: it goes now, never dropped (RBC5, LNM3).
  await sendRiders({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
  }).catch((cause: unknown) => {
    logFailure("riders", cause);
  });
  return "answered";
}
