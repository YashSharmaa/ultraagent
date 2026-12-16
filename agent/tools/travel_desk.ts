/**
 * A partner's flight or stay after it is booked (round 3b, W5; BT item 5, decisions WTP3 and WTP4):
 * pay a hold, change the dates, cancel, or show the receipt. Every act asks with the partner's own
 * terms in the question (what a change costs, what a cancel gives back, the hold's lapse), built by
 * the travel desk at approval time and kept under the call's id, and acts only on the yes to that
 * exact subject. A hold at or past its lapse is never paid. Each step is proved from the partner's
 * own record, joins "my bookings", and sets or takes back its reminders.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import type { TravelChange } from "@core/ports/travel-partner";
import type { DeskDone, DeskResult } from "@core/travel-partners/lifecycle";
import { db } from "@db";
import { recordPurchase } from "@db/services/purchases";
import { travelBookingsBook } from "@compose/production";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { spendStops } from "@agent/lib/commerce/limits";
import { slotApproval } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import {
  afterTripStep,
  askedTrip,
  dropTripReminders,
  lookAgainAt,
  refusalWords,
  takeQuestion,
  travelTurn,
  yesKey,
} from "@agent/lib/travel/trips";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const manageTripWords = toolWords("tool/manage-trip");

const day = formats.isoDate();

const tripSchema = z.object({
  action: z.enum(["pay_hold", "change", "cancel", "receipt"]),
  booking: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe(manageTripWords.parameter("booking")),
  depart_on: day.optional(),
  return_on: day.optional(),
  check_in: day.optional(),
  check_out: day.optional(),
});
type TripInput = z.infer<typeof tripSchema>;

function changeOf(input: TripInput): TravelChange {
  return {
    departOn: input.depart_on,
    returnOn: input.return_on,
    checkIn: input.check_in,
    checkOut: input.check_out,
  };
}

/** What the desk asked for this call, set only while its prompt is built (synchronous). */
let deskQuestion: string | undefined;

const asking = slotApproval<TripInput>("manage_trip", {
  always: true,
  ask: (input, notes) =>
    [
      notes,
      deskQuestion ??
        // A call whose terms could not be read from the partner: its act finds no ask and does nothing.
        `${input.action === "cancel" ? "Cancel" : input.action === "change" ? "Change" : "Pay for"} that booking? I'll check its terms with the airline or hotel first.`,
    ]
      .filter(Boolean)
      .join(" "),
});

const approval: typeof asking = {
  async request(context) {
    const input = tripSchema.safeParse(context.toolInput);
    // Showing a receipt moves nothing, so it asks nothing.
    if (input.success && input.data.action === "receipt")
      return "not-applicable";
    const verdict = await asking.request(context);
    if (verdict !== "user-approval" || !input.success) return verdict;
    const { action, booking } = input.data;
    return askedTrip(context, async (turn) => {
      const { desk, ownerRef, ctl } = turn;
      // A booking left unclear is read again first, so what is asked stands on its record now.
      await lookAgainAt(turn, booking);
      const refused = async (
        asked: Extract<DeskResult<unknown>, { ok: false }>
      ) => {
        // A hold found lapsed while asking is marked so, and its reminders go with it.
        if (asked.refusal === "hold_expired" && asked.booking) {
          await dropTripReminders(turn.store, asked.booking).catch(
            () => undefined
          );
        }
        return { refused: refusalWords(asked) };
      };
      if (action === "pay_hold") {
        const asked = await desk.askToPayHold(booking, ownerRef, ctl);
        return asked.ok
          ? { ask: { kind: "pay_hold", ask: asked.value } }
          : refused(asked);
      }
      if (action === "change") {
        const asked = await desk.askToChange(
          booking,
          ownerRef,
          changeOf(input.data),
          ctl
        );
        return asked.ok
          ? { ask: { kind: "change", ask: asked.value } }
          : refused(asked);
      }
      const asked = await desk.askToCancel(booking, ownerRef, ctl);
      return asked.ok
        ? { ask: { kind: "cancel", ask: asked.value } }
        : refused(asked);
    });
  },
  prompt(context) {
    deskQuestion = takeQuestion(context.callId);
    try {
      return asking.prompt(context);
    } finally {
      deskQuestion = undefined;
    }
  },
};

/**
 * A step sent whose outcome is not known, its answer lost or its record silent: it may have gone
 * through, where to look, and that nothing tries it again unless they ask (ONP11).
 */
const mayHaveGone = {
  pay_hold:
    "Say: I couldn't confirm the payment went through, so it may have. They should check the airline's or hotel's own page or their email before paying anywhere else. Never say it is paid or that nothing was paid, and never try it again unless they ask.",
  change:
    "Say: I couldn't confirm the change went through, so it may have. They should check the airline's or hotel's own page or their email before changing it anywhere else. Never say it is changed or that nothing was done, and never try it again unless they ask.",
  cancel:
    "Say: I couldn't confirm the cancellation went through, so it may have. They should check the airline's or hotel's own page or their email before booking anything in its place. Never say it is cancelled or that nothing was done, and never try it again unless they ask.",
} as const;

function done(result: DeskResult<DeskDone>, step: keyof typeof mayHaveGone) {
  if (!result.ok) {
    return { done: false, why: result.refusal, say: refusalWords(result) };
  }
  const { booking } = result.value;
  const unclear = booking.status === "unclear";
  return {
    done: !unclear,
    booking_id: booking.id,
    status: booking.status,
    reference: booking.reference,
    receipt: result.value.receipt ?? booking.receipts.at(-1)?.text,
    say: unclear ? mayHaveGone[step] : "Send the receipt as it is.",
  };
}

export const manageTrip = registeredTool("tool/manage-trip", {
  availableInSubagents: false,
  inputSchema: tripSchema,
  approval,
  async execute(input, context) {
    const turn = await travelTurn(context);
    if (turn === undefined) {
      return {
        done: false,
        say: "Trips booked through a partner can't be managed from here. Nothing was done.",
      };
    }
    if (input.action === "receipt") {
      await lookAgainAt(turn, input.booking);
      const receipt = await turn.desk.receiptOf(input.booking, turn.ownerRef);
      return receipt === undefined
        ? { done: false, say: "There's no receipt for that booking of theirs." }
        : { done: true, receipt, say: "Send the receipt as it is." };
    }
    const held = await turn.store.ask(
      turn.conversationId,
      context.callId,
      Date.now()
    );
    if (
      held === undefined ||
      held.kind === "book" ||
      held.kind !== input.action
    ) {
      return {
        done: false,
        say: "That couldn't be asked with the airline's or hotel's own terms, so nothing was done. Ask them again.",
      };
    }
    // Paying a hold is a purchase: their own spend limits hold before it is paid (finding 36), and
    // so does a cap they agreed with someone in their circle, which waits for that person's tap
    // (CR10; the founders' answer F4, C3F4).
    const holdTotal =
      held.kind === "pay_hold" ? held.ask.approval.amount : undefined;
    // A change whose new fare costs more pays the difference, from balance where that is on: it
    // is held the same way (C3V21).
    const moved =
      holdTotal ??
      (held.kind === "change" && held.ask.quote.difference.amountMinor > 0
        ? held.ask.quote.difference
        : undefined);
    const buyer = buyerOf(context.session.auth);
    if (moved !== undefined) {
      if (buyer === undefined) {
        return {
          done: false,
          say: "Trips booked through a partner can't be managed from here. Nothing was done.",
        };
      }
      const booking = await travelBookingsBook()
        .then((book) => book.get(held.ask.bookingId))
        .catch((cause: unknown) => {
          logFailure("held trip read", cause);
          return undefined;
        });
      const stop = await spendStops({
        buyer,
        // Where the money goes, as the question named it: the airline or hotel.
        payee: booking?.supplier ?? input.booking,
        what: booking?.title ?? "a held trip",
        amount: moved,
        nothing: "Nothing was paid.",
      });
      if (stop !== undefined) {
        return { done: false, why: stop.why, say: stop.say };
      }
    }
    const common = {
      // The framework runs this only on their yes to this call, whose question was this ask's.
      yes: { subject: held.ask.approval.subject },
      ownerRef: turn.ownerRef,
      idempotencyKey: yesKey(turn.ownerRef, context.callId, held),
    };
    const result =
      held.kind === "pay_hold"
        ? await turn.desk.payHold({ ...common, ask: held.ask }, turn.ctl)
        : held.kind === "change"
          ? await turn.desk.change({ ...common, ask: held.ask }, turn.ctl)
          : await turn.desk.cancel({ ...common, ask: held.ask }, turn.ctl);
    if (result.ok) {
      await afterTripStep(turn, result.value);
      const paid = result.value.booking;
      if (holdTotal !== undefined && paid.status === "confirmed") {
        // What it cost counts against their limits, once per yes, as a booking paid now does.
        await recordPurchase(db, {
          id: crypto.randomUUID(),
          userId: turn.ownerRef,
          market: turn.market,
          kind: "booking",
          rail: paid.vertical === "flight" ? "flights" : "stays",
          mode: "partner",
          merchantOrigin: `booking:${paid.supplier}`,
          merchantName: paid.supplier,
          items: [
            { name: paid.title, quantity: 1, unitMinor: holdTotal.amountMinor },
          ],
          amountMinor: holdTotal.amountMinor,
          currency: holdTotal.currency,
          approvalHash: common.idempotencyKey,
          status: "paid",
          reference: paid.reference,
        }).catch((cause: unknown) => {
          logFailure("paid hold purchase row", cause);
        });
      }
    } else if (result.refusal === "hold_expired" && result.booking) {
      await dropTripReminders(turn.store, result.booking).catch(
        () => undefined
      );
    }
    return done(result, held.kind);
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, { interactive: { manage_trip: manageTrip } })
);
