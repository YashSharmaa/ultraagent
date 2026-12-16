/**
 * Tickets from chat (field round 2, builder C2; requests TX-5 and TX-7, decisions TAT1, TAT2, TAT4
 * and TAT5). `hold_tickets` goes as far as the press that pays on the seller's own site and stops,
 * and says the seats, every fee, the total and what the seller allows afterwards; `buy_tickets` asks
 * that once, built from its own call, and buys only if the checkout still shows exactly that; the
 * tickets then go into the chat with a reminder planned. `cancel_tickets` asks with the seller's
 * own rules, and cancels only where the seller lets a person do it on its order page. BookMyShow,
 * the walled cinemas and the sellers that sell only under their own terms get their page and why.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { clockWords, dayWords } from "@core/bookings/reading";
import type { BuyResult, HoldResult, TicketShow } from "@core/tickets/desk";
import { ticketQuestion } from "@core/tickets/desk";
import {
  afterSaleLines,
  sellerById,
  ticketSellers,
} from "@core/tickets/sellers";
import { ticketCount } from "@core/tickets/words";
import { db } from "@db";
import { DbBookingLedger } from "@db/services/bookings";
import { recordPurchase } from "@db/services/purchases";
import { holdsAnyOf } from "@agent/lib/tool-scope";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { spendStops } from "@agent/lib/commerce/limits";
import { ticketDeskFor, ticketHandsHere } from "@agent/lib/bookings/verticals";
import { noteFlowPartner } from "@agent/lib/messaging/dataflow";
import { logFailure } from "@agent/lib/messaging/trace";
import { slotApproval } from "@agent/lib/messaging/taint";
import { scheduleOwner } from "@agent/lib/schedules/tools";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const holdTicketsWords = toolWords("tool/hold-tickets");
const cancelTicketsWords = toolWords("tool/cancel-tickets");

const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u);
const currency = z.string().regex(/^[A-Z]{3}$/u);
const minor = z.number().int().min(0);
const sellerIds = new Set(ticketSellers.map((seller) => seller.id));
const sellerId = z
  .string()
  .refine((id) => sellerIds.has(id), "Not a ticket seller we know.")
  .describe(holdTicketsWords.parameter("seller"));

const showFields = {
  seller: sellerId,
  page: z.url().max(500).describe(holdTicketsWords.parameter("page")),
  title: z.string().trim().min(2).max(160),
  venue: z.string().trim().min(2).max(160),
  at: localTime.describe(holdTicketsWords.parameter("at")),
  count: z.number().int().min(1).max(10),
  time_zone: z.string().max(64),
  address: z.string().trim().max(200).optional(),
};

function showOf(input: {
  readonly seller: string;
  readonly page: string;
  readonly title: string;
  readonly venue: string;
  readonly at: string;
  readonly count: number;
  readonly time_zone: string;
  readonly address?: string | undefined;
}): TicketShow {
  return {
    seller: input.seller,
    page: input.page,
    title: input.title,
    venueName: input.venue,
    at: input.at,
    count: input.count,
    timeZone: input.time_zone,
    address: input.address,
  };
}

function holdReply(result: HoldResult) {
  switch (result.kind) {
    case "held":
      return {
        done: "held",
        lines: result.lines,
        buy_with: {
          seats: result.yes.seats,
          tickets_minor: result.yes.tickets?.amountMinor,
          fees: result.yes.fees.map((fee) => ({
            label: fee.label,
            amount_minor: fee.amount.amountMinor,
          })),
          total_minor: result.yes.total.amountMinor,
          currency: result.yes.total.currency,
        },
        say: "Nothing is bought yet. Call buy_tickets with buy_with exactly: its question shows them these lines, and it buys only on their yes.",
      };
    case "link":
      return {
        done: "link",
        link: result.link,
        why: result.why,
        say: "It can't be bought from here: say why in one line and give them the page to finish it. Never say it is bought.",
      };
    default:
      return {
        done: "not_held",
        why: result.reason,
        lines: result.lines,
        other_times: result.alternatives,
        say: "Nothing was held or bought. Say why in one line, and offer the other times if there are any.",
      };
  }
}

export const holdTickets = registeredTool(
  // Until a browser drives a seller's checkout from here, nothing is held, so the description
  // never says it is (cold audit 204): the seed that says it holds is for when one does.
  ticketHandsHere() ? "tool/hold-tickets.held-here" : "tool/hold-tickets",
  {
    availableInSubagents: false,
    inputSchema: z.object({
      ...showFields,
      rule: z
        .string()
        .trim()
        .max(120)
        .optional()
        .describe(holdTicketsWords.parameter("rule")),
      named: z
        .string()
        .trim()
        .max(80)
        .optional()
        .describe(holdTicketsWords.parameter("named")),
    }),
    async execute(input, context) {
      const turn = await turnStack(context);
      const desk = ticketDeskFor({ turn, owner: scheduleOwner(context) });
      return holdReply(
        await desk.hold(
          { ...showOf(input), rule: input.rule, named: input.named },
          turn.ctl(context.abortSignal)
        )
      );
    },
  }
);

const buySchema = z.object({
  ...showFields,
  seats: z.array(z.string().max(8)).max(10).default([]),
  tickets_minor: minor.optional(),
  fees: z
    .array(z.object({ label: z.string().max(60), amount_minor: minor }))
    .max(8)
    .default([]),
  total_minor: minor,
  currency,
});
type BuyInput = z.infer<typeof buySchema>;

function yesOf(input: BuyInput) {
  return {
    seats: input.seats,
    tickets:
      input.tickets_minor === undefined
        ? undefined
        : { amountMinor: input.tickets_minor, currency: input.currency },
    fees: input.fees.map((fee) => ({
      label: fee.label,
      amount: { amountMinor: fee.amount_minor, currency: input.currency },
    })),
    total: { amountMinor: input.total_minor, currency: input.currency },
  };
}

function buyReply(result: BuyResult) {
  switch (result.kind) {
    case "bought":
      return {
        done: "bought",
        booking_id: result.record.id,
        tickets: result.lines,
        reminders_planned: result.reminders,
        calendar: result.calendar
          ? "Offer once to put it on their calendar; never add it unasked."
          : undefined,
        say: "Send them the tickets' lines as they are.",
      };
    case "already":
      return {
        done: "already",
        booking_id: result.recordId,
        say: "That yes was already acted on. Say what list_bookings shows, and never buy again.",
      };
    case "ask_again":
      return {
        done: "not_yet",
        now_shows: result.lines,
        say: "The checkout no longer shows what they said yes to. Nothing was paid. Tell them what it shows now and ask again with exactly that.",
      };
    case "unclear":
      return {
        done: "unclear",
        booking_id: result.record?.id,
        say: "Say: I pressed it and couldn't see a confirmation, so I can't say it's bought. They should check with the seller before buying anywhere else. Never say it is bought, and never try it again.",
      };
    default:
      return holdReply(result);
  }
}

export const buyTickets = registeredTool("tool/buy-tickets", {
  availableInSubagents: false,
  inputSchema: buySchema,
  approval: slotApproval<BuyInput>("buy_tickets", {
    always: true,
    ask: (input, notes) => {
      const seller = sellerById(input.seller);
      const asked = seller
        ? ticketQuestion({
            show: {
              title: input.title,
              venueName: input.venue,
              at: input.at,
              count: input.count,
            },
            seller,
            yes: yesOf(input),
          }).join(" ")
        : "Okay to buy these tickets? I couldn't read which seller it is.";
      return notes === "" ? asked : `${notes} ${asked}`;
    },
  }),
  async execute(input, context) {
    const buyer = buyerOf(context.session.auth);
    if (!buyer) {
      return {
        done: "not_done",
        say: "This only works in a conversation with the person themselves.",
      };
    }
    // Tickets are a purchase: their own spend limits hold before anything is pressed, as for an
    // order, a booking and a paid hold (cold audit 36 and its sibling; A2V12), and so does a
    // circle's cap, which waits for the other person's tap (C3F4).
    const total = { amountMinor: input.total_minor, currency: input.currency };
    const stop = await spendStops({
      buyer,
      payee: sellerById(input.seller)?.name ?? input.seller,
      what: `${ticketCount(input.count)} for ${input.title}`,
      amount: total,
      nothing: "Nothing was bought.",
    });
    if (stop !== undefined) return { done: "not_done", say: stop.say };
    const turn = await turnStack(context);
    const desk = ticketDeskFor({ turn, owner: scheduleOwner(context) });
    const result = await desk.buy(
      {
        ownerRef: buyer.userId,
        show: showOf(input),
        // The framework ran this only on their yes to this call, so its id is the yes's id.
        yes: { ...yesOf(input), approvalId: context.callId },
      },
      turn.ctl(context.abortSignal)
    );
    if (result.kind === "bought") {
      // What it cost counts against their limits, once per yes.
      await recordPurchase(db, {
        id: crypto.randomUUID(),
        userId: buyer.userId,
        market: buyer.turn.market,
        kind: "booking",
        // Bought by a browser on the seller's own site, as a browser's booking is recorded.
        rail: "browser",
        mode: "on_the_site",
        merchantOrigin: `tickets:${input.seller}`,
        merchantName: sellerById(input.seller)?.name ?? input.seller,
        items: [
          {
            name: input.title.slice(0, 200),
            quantity: input.count,
            unitMinor: Math.round(input.total_minor / input.count),
          },
        ],
        amountMinor: input.total_minor,
        currency: input.currency,
        approvalHash: `tickets:${context.callId}`,
        status: "booked",
        reference: result.record.confirmationCode ?? null,
      }).catch((cause: unknown) => {
        logFailure("tickets purchase row", cause);
      });
      await noteFlowPartner(context.session.auth, [
        result.record.id,
        result.record.confirmationCode ?? "",
      ]);
    }
    return buyReply(result);
  },
});

const cancelSchema = z.object({
  booking_id: z
    .string()
    .max(80)
    .describe(cancelTicketsWords.parameter("booking_id")),
  seller: sellerId,
  title: z.string().trim().min(2).max(160),
  at: localTime,
  count: z.number().int().min(1).max(10),
});
type CancelInput = z.infer<typeof cancelSchema>;

export const cancelTickets = registeredTool("tool/cancel-tickets", {
  availableInSubagents: false,
  inputSchema: cancelSchema,
  approval: slotApproval<CancelInput>("cancel_tickets", {
    always: true,
    ask: (input, notes) => {
      const seller = sellerById(input.seller);
      const asked = [
        `Cancel your ${ticketCount(input.count)} for ${input.title}, ${dayWords(input.at)}, ${clockWords(input.at)}?`,
        ...(seller ? afterSaleLines(seller) : []),
      ].join(" ");
      return notes === "" ? asked : `${notes} ${asked}`;
    },
  }),
  async execute(input, context) {
    const buyer = buyerOf(context.session.auth);
    const record = buyer
      ? await new DbBookingLedger(db).record(input.booking_id)
      : undefined;
    if (
      !buyer ||
      record?.ownerRef !== buyer.userId ||
      record.vertical !== "event" ||
      record.at !== input.at ||
      record.via !== input.seller
    ) {
      return {
        done: "not_done",
        say: "That isn't an order of theirs that matches. Call list_bookings and ask which one they mean.",
      };
    }
    const turn = await turnStack(context);
    const desk = ticketDeskFor({ turn, owner: scheduleOwner(context) });
    const result = await desk.cancel(
      { record, approvalId: context.callId },
      turn.ctl(context.abortSignal)
    );
    switch (result.kind) {
      case "cancelled":
        return {
          done: "cancelled",
          receipt: result.lines,
          say: "Send them the receipt's lines as they are.",
        };
      case "after_sale":
        return {
          done: "not_here",
          lines: result.answer.lines,
          link: result.answer.link,
          say: "Nothing was cancelled. Send these lines, with the link if there is one.",
        };
      case "unclear":
        return {
          done: "unclear",
          say: "Say: I pressed it and couldn't see the cancel confirmed, so I can't say it's cancelled. They should check with the seller. Never press it again.",
        };
      default:
        return {
          done: "not_done",
          why: result.reason,
          say: "Nothing was cancelled. Say why in one line.",
        };
    }
  },
});

/**
 * A buy only where a browser can drive the seller's checkout (`ticketHandsHere`), and a cancel only
 * once they hold tickets bought here, so a turn carries what can work for them (F2X3).
 */
export default defineDynamic(async (context) => {
  const any = await holdsAnyOf(context, "tickets", async (userId) =>
    (await new DbBookingLedger(db).recordsOf(userId)).some(
      (record) => record.vertical === "event"
    )
  );
  const hold = { hold_tickets: holdTickets };
  const buy = ticketHandsHere() ? { ...hold, buy_tickets: buyTickets } : hold;
  return resolveModeTools(context, {
    interactive: any ? { ...buy, cancel_tickets: cancelTickets } : buy,
  });
});
