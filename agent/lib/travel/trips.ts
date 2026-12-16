/**
 * Travel through a partner's own interface, as a turn holds it (round 3b, W5; decisions WTP1 to
 * WTP5). The desk is built per call from what the market's chains let through now
 * (`travelDeskFor`); a search keeps each partner offer it showed in the conversation's offer store;
 * an approval asks the desk, keeps its ask under the call's id and shows the desk's own question,
 * every term in it; and the act runs only on the yes to that call, bound to that ask's subject.
 * After each step the booking joins "my bookings" (the bridge to BK's ledger), its reminders are
 * set or taken back in the person's own schedules, and its conversation is kept for the hold sweep.
 */
import type { ApprovalContext, ApprovalStatus } from "eve/tools/approval";
import { createHash } from "node:crypto";
import { z } from "zod";
import { travelDeskFor } from "@compose/production";
import { asBookingRecord } from "@core/travel-partners/bridge";
import type { DeskDone, DeskResult } from "@core/travel-partners/lifecycle";
import {
  isTravelOffer,
  tripReminderKey,
  tripReminderKeys,
  tripUntil,
} from "@core/travel-partners/offers";
import type { TravelOfferStore, TripAsk } from "@core/travel-partners/offers";
import type { Offer } from "@core/ports/booking/offers";
import type { TravelBooking } from "@core/travel-partners/record";
import type { TravelReminder } from "@core/travel-partners/reminders";
import { db } from "@db";
import { scheduleConversationChannels } from "@db/schema/schedules";
import { DbBookingLedger } from "@db/services/bookings";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { DbTravelOffers } from "@db/services/travel-offers";
import { bookingReminders } from "@agent/lib/bookings/desk";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { logFailure } from "@agent/lib/messaging/trace";
import { scheduleOwner } from "@agent/lib/schedules/tools";
import { turnStack } from "@agent/lib/turn-stack";

type Owner = ReturnType<typeof scheduleOwner>;
type TravelDesk = NonNullable<Awaited<ReturnType<typeof travelDeskFor>>>;

/** The conversation's offer store, its rows sealed under the deployment's key. */
export async function tripStore(): Promise<TravelOfferStore> {
  const { secretEncryptionKey } = await getInstallationSecrets();
  return new DbTravelOffers(db, secretEncryptionKey);
}

/** Everything a travel step needs on this call, or undefined where the desk is off or nobody is. */
export async function travelTurn(
  context: Parameters<typeof turnStack>[0] & {
    readonly abortSignal?: AbortSignal | undefined;
    readonly session: Parameters<typeof scheduleOwner>[0]["session"];
  }
) {
  const buyer = buyerOf(context.session.auth);
  if (!buyer) return undefined;
  const turn = await turnStack(context);
  const ctl = turn.ctl(context.abortSignal);
  const built = await travelDeskFor({ stack: turn.stack, ctl });
  if (built === undefined) return undefined;
  return {
    ...built,
    store: await tripStore(),
    ctl,
    market: turn.routing.market,
    ownerRef: buyer.userId,
    conversationId: buyer.turn.conversationId,
    owner: () => scheduleOwner(context),
  };
}
export type TravelTurn = NonNullable<Awaited<ReturnType<typeof travelTurn>>>;

/** A search's partner offers, kept so a yes books the offer the partner gave (WTP1). */
export async function keepShownOffers(
  context: Parameters<typeof travelTurn>[0],
  offers: readonly Offer[]
) {
  const partnerOffers = offers.filter((offer) => isTravelOffer(offer));
  if (partnerOffers.length === 0) return 0;
  const buyer = buyerOf(context.session.auth);
  if (!buyer) return 0;
  const store = await tripStore();
  await store.keepOffers({
    conversationId: buyer.turn.conversationId,
    ownerRef: buyer.userId,
    offers: partnerOffers,
    now: Date.now(),
  });
  return partnerOffers.length;
}

/** What the person reads when the desk refused, in our words and never a partner's. */
export function refusalWords(
  result: Extract<DeskResult<unknown>, { ok: false }>,
  link?: string
) {
  // A booking whose last step may have gone through, and whose partner's record still does not say.
  if (
    (result.refusal === "not_found" || result.refusal === "not_held") &&
    result.booking?.status === "unclear"
  ) {
    return "That booking's last step may already have gone through, and the airline's or hotel's own record doesn't say yet, so nothing was done. They should check its own page or their email.";
  }
  switch (result.refusal) {
    case "price_changed":
    case "terms_changed":
      return "The price or the terms changed since they said yes, so nothing was done. Search again and ask them about the offer as it is now.";
    case "hold_expired":
      return "The hold lapsed, so nothing was booked or paid. Search again if they still want it.";
    case "offer_expired":
      return "That offer has lapsed, so nothing was booked. Search again for one that holds now.";
    case "yes_lapsed":
    case "not_approved":
      return "Their yes has lapsed or was for something else, so nothing was done. Ask them again.";
    case "needs_payment":
      return link === undefined
        ? "This one has to be paid on the spot, which can't be done from here. Nothing was booked. Give them the seller's own page to book it themselves."
        : `This one has to be paid on the spot, which can't be done from here. Nothing was booked. Give them this page to book it themselves: ${link}`;
    case "travellers":
      return "The travellers don't match the offer. Nothing was booked. Check who is travelling and ask again.";
    case "not_found":
    case "not_held":
      return "That isn't one of their bookings that can do this. Nothing was done. Call list_bookings and ask which one they mean.";
    case "not_supported":
      return "The airline or hotel doesn't let that be done from here. Nothing was done. Give them its own page or number.";
    case "partner_off":
      return "Booking through that partner isn't on here. Nothing was done.";
    default:
      return "It didn't go through, and nothing was done. Say so plainly.";
  }
}

/** One yes acts once: the call's id and the exact subject it was given to (BT item 5). */
export function yesKey(ownerRef: string, callId: string, ask: TripAsk) {
  return createHash("sha256")
    .update(
      `travel-yes-v1\n${ownerRef}\n${callId}\n${ask.kind}\n${ask.ask.approval.subject}`
    )
    .digest("hex");
}

// Questions between the policy and the prompt ----------------------------------------------------

/**
 * The desk's question for a call, from its policy to its prompt. The framework asks the policy and
 * then, at once and in this process, the prompt, which cannot wait on the desk itself. What the
 * yes binds is the ask kept in the store, never this.
 */
const questions = new Map<
  string,
  { readonly text: string; readonly at: number }
>();
const questionKeptMs = 5 * 60_000;

function noteQuestion(callId: string, text: string) {
  const now = Date.now();
  for (const [id, kept] of questions) {
    if (now - kept.at > questionKeptMs) questions.delete(id);
  }
  questions.set(callId, { text, at: now });
}

export function takeQuestion(callId: string) {
  const kept = questions.get(callId);
  questions.delete(callId);
  return kept?.text;
}

/**
 * Ask the desk at approval time and keep its ask under this call's id. A refusal does not ask: it
 * is the call's answer, in our words. A call this cannot read asks anyway, and its act finds no ask
 * and does nothing, so the rule that every irreversible call asks holds whatever it is given.
 */
export async function askedTrip(
  context: ApprovalContext<unknown>,
  build: (
    turn: TravelTurn
  ) => Promise<
    { readonly ask: TripAsk } | { readonly refused: string } | undefined
  >
): Promise<ApprovalStatus> {
  const turn = await travelTurn(context).catch((cause: unknown) => {
    logFailure("travel desk", cause);
    return undefined;
  });
  if (turn === undefined) return "user-approval";
  const built = await build(turn);
  if (built === undefined) return "user-approval";
  if ("refused" in built) return { type: "denied", reason: built.refused };
  await turn.store.keepAsk({
    conversationId: turn.conversationId,
    ownerRef: turn.ownerRef,
    callId: context.callId,
    ask: built.ask,
  });
  noteQuestion(context.callId, built.ask.ask.approval.question);
  return "user-approval";
}

// After each step --------------------------------------------------------------------------------

const homeSchema = z.object({
  conversationId: z.string(),
  market: z.string(),
  owner: z.object({
    conversation: z.object({
      conversationChannel: z.enum(scheduleConversationChannels),
      conversationId: z.string(),
    }),
    scope: z.object({ userId: z.string(), workspaceId: z.string() }),
  }),
});

function planned(reminder: TravelReminder) {
  return {
    key: tripReminderKey(reminder.bookingId, reminder.kind),
    bookingId: reminder.bookingId,
    kind:
      reminder.kind === "free_cancel_ends"
        ? ("cancel_by" as const)
        : ("before" as const),
    dueAt: Date.parse(reminder.at),
    lines: [reminder.text],
  };
}

/** Take back a booking's reminders, wherever they were set: a cancel, a lapse (BT item 4). */
export async function dropTripReminders(
  store: TravelOfferStore,
  booking: Pick<TravelBooking, "id">
) {
  const home = homeSchema.safeParse(await store.trip(booking.id));
  if (!home.success) return;
  await bookingReminders(
    home.data.owner,
    home.data.market
  )({ drop: tripReminderKeys(booking.id), add: [] });
}

/**
 * What every step that moved a booking leaves: the booking in "my bookings", its reminders set
 * again from its record (a change replaces them, a cancel takes them back), and its home kept for
 * the sweep. None of this ever undoes a step that happened.
 */
export async function afterTripStep(
  turn: Pick<
    TravelTurn,
    "store" | "market" | "owner" | "ownerRef" | "conversationId" | "partners"
  >,
  done: DeskDone
) {
  const { booking } = done;
  const port = [...turn.partners.flights, ...turn.partners.stays].find(
    (partner) => partner.partner === booking.partner
  );
  const owner: Owner = turn.owner();
  await Promise.all([
    new DbBookingLedger(db).keep(
      asBookingRecord(booking, port?.can.change ?? false)
    ),
    turn.store.keepTrip({
      bookingId: booking.id,
      ownerRef: turn.ownerRef,
      home: { conversationId: turn.conversationId, market: turn.market, owner },
      until: tripUntil(booking, Date.now()),
    }),
    bookingReminders(
      owner,
      turn.market
    )({
      drop: tripReminderKeys(booking.id),
      add: done.reminders.map(planned),
    }),
  ]).catch((cause: unknown) => {
    logFailure("travel follow-ups", cause);
  });
}

/**
 * An unclear booking of theirs read again from the partner's own record before it is asked about or
 * shown, and what settles it kept as every step's is (ONP11). It sends nothing.
 */
export async function lookAgainAt(turn: TravelTurn, bookingId: string) {
  const settled = await turn.desk
    .lookAgain(bookingId, turn.ownerRef, turn.ctl)
    .catch((cause: unknown) => {
      logFailure("travel look again", cause);
      return undefined;
    });
  if (settled !== undefined) await afterTripStep(turn, settled);
}

/** The hold sweep (BT item 4): lapsed holds marked so, never paid or booked, their reminders gone. */
export async function sweepTravelHolds(
  desk: TravelDesk["desk"] | undefined,
  store: TravelOfferStore,
  now = Date.now()
) {
  if (desk === undefined) return { lapsed: 0, gone: 0 };
  const lapsed = await desk.lapseHolds();
  await Promise.all(
    lapsed.map(async (booking) => {
      await new DbBookingLedger(db)
        .keep(asBookingRecord(booking, false))
        .catch((cause: unknown) => {
          logFailure("travel sweep ledger", cause);
        });
      await dropTripReminders(store, booking).catch((cause: unknown) => {
        logFailure("travel sweep reminders", cause);
      });
    })
  );
  return { lapsed: lapsed.length, gone: await store.sweep(now) };
}

/** A shown offer the store holds for this conversation, or undefined. */
export function storedOffer(turn: TravelTurn, offerId: string) {
  return turn.store.offer(turn.conversationId, offerId, Date.now());
}
