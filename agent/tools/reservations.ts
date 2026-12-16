/**
 * A table's whole life after the person's yes (round two; decisions BKR1 to BKR12, R2X7): book it,
 * prove it, remember it, remind before it, move it, cancel it, with a receipt for each. Every write
 * asks, bound to the place, the day, the time, the party, any deposit, any no-show fee and a late
 * cancel's fee (C3F5), and the desk refuses anything its yes does not cover (`yesCovers`). Only a
 * proof says it happened: an answer that was lost is "unclear", never sent again, and read back
 * before anything else.
 *
 * The place's own AI agent is asked first, where its page's domain serves a card that verifies or a
 * UCP profile naming one (AGR-s2-1): the call is turned to agent_ask, whose one question shows the
 * domain and the exact words; once that agent was asked for this table, sent or failed, a call
 * here goes on to the next route. Then a partner's own interface books where one the market may use knows the place; anywhere
 * else the person gets the place's own link to finish it. `find_table` still finds the options.
 */
import type { SessionContext } from "eve/context";
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import type { BookingYes, DeskResult } from "@core/bookings/desk";
import { bookingLine, changeAsked, findBooking } from "@core/bookings/find";
import type { BookingRecord } from "@core/bookings/model";
import { isLive, isOrderVertical } from "@core/bookings/model";
import { clockWords, dayWords } from "@core/bookings/reading";
import { moneyWords } from "@core/bookings/receipts";
import { routesFor } from "@core/bookings/routes";
import { profileForSite } from "@core/bookings/sites/profiles";
import type { Money, Traveller } from "@core/ports/booking/offers";
import { db } from "@db";
import { DbBookingLedger } from "@db/services/bookings";
import { readConversationForProactive } from "@db/services/proactive";
import { personZone } from "@core/turn/timezone/person";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { spendStops } from "@agent/lib/commerce/limits";
import { bookingDeskFor } from "@agent/lib/bookings/desk";
import { noteFlowPartner } from "@agent/lib/messaging/dataflow";
import { slotApproval } from "@agent/lib/messaging/taint";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import controlPlane from "@config/control-plane";
import type { BookingField } from "@core/conformal/fields";
import {
  proposedFields,
  readBookingFields,
  takeFieldDoubts,
  todayIn,
} from "@agent/lib/decisions/fields";
import { scheduleOwner } from "@agent/lib/schedules/tools";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { businessAgentAt, businessStatusOf } from "@agent/lib/a2a/business";
import { peerTurnOwner } from "@agent/lib/a2a/turn";
import { businessCopy } from "@config/copy";
import { agentProtocols } from "@config/settings";
import { businessWords } from "@core/agent-protocols/business";
import { keepBusinessErrand, tableAskOf } from "@db/services/agent-peers";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const manageTableWords = toolWords("tool/manage-table");
const listBookingsWords = toolWords("tool/list-bookings");

const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u);

const manageSchema = z.object({
  action: z.enum(["book", "change", "cancel"]),
  venue: z.string().trim().min(2).max(120),
  at: localTime.describe(manageTableWords.parameter("at")),
  party_size: z.number().int().min(1).max(20),
  booking_id: z
    .string()
    .max(80)
    .optional()
    .describe(manageTableWords.parameter("booking_id")),
  time_zone: z
    .string()
    .max(64)
    .optional()
    .describe(manageTableWords.parameter("time_zone")),
  venue_page: z.url().max(500).optional(),
  partner: z.string().max(40).optional(),
  partner_venue_id: z.string().max(120).optional(),
  deposit_minor: z.number().int().min(0).optional(),
  no_show_fee_minor: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(manageTableWords.parameter("no_show_fee_minor")),
  accepted_fee_minor: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(manageTableWords.parameter("accepted_fee_minor")),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .optional(),
  guest_given_name: z.string().trim().min(1).max(80).optional(),
  guest_family_name: z.string().trim().min(1).max(80).optional(),
});
type ManageInput = z.infer<typeof manageSchema>;

type SessionAuth = SessionContext["session"]["auth"];

function moneyIn(input: ManageInput, amount: number | undefined) {
  return amount === undefined || input.currency === undefined
    ? undefined
    : ({ amountMinor: amount, currency: input.currency } satisfies Money);
}

function depositOf(input: ManageInput): Money | undefined {
  return moneyIn(input, input.deposit_minor);
}

/** A card guarantee's no-show or late-cancel fee the question named (C3F5, finding 187). */
const noShowFeeOf = (input: ManageInput) =>
  moneyIn(input, input.no_show_fee_minor);

/** The fee a late cancel, or a move that cancels the old booking, costs: their yes to it. */
const acceptedFeeOf = (input: ManageInput) =>
  moneyIn(input, input.accepted_fee_minor);

/**
 * What this yes moves now, for the circle cap (C3F4): a deposit, taken at booking (a move books
 * anew). A no-show fee alone is charged only if they do not come, so it is named in the question
 * and not counted. Nor is a late cancel's accepted fee (C3V2): a cancel the cap or their limits
 * held back would leave the booking standing, and the same fee would fall due at the no-show.
 */
function chargedNow(input: ManageInput): Money | undefined {
  const deposit = input.action === "cancel" ? undefined : depositOf(input);
  return (deposit?.amountMinor ?? 0) > 0 ? deposit : undefined;
}

function siteProfile(page: string | undefined) {
  if (page === undefined || !URL.canParse(page)) return undefined;
  return profileForSite(new URL(page).hostname);
}

/** Whether a name is a time zone this runtime knows. */
function isZoneName(zone: string) {
  try {
    return (
      new Intl.DateTimeFormat(undefined, { timeZone: zone }).resolvedOptions()
        .timeZone !== ""
    );
  } catch {
    return false;
  }
}

/**
 * The zone a table's time is read in: the venue's, as the call names it, else the person's own,
 * which is where they almost always book. Undefined when neither is known, or the one named is no
 * zone, so the time is never read as UTC by default (cold audit 79).
 */
async function venueZoneOf(input: ManageInput, conversationId: string) {
  if (input.time_zone !== undefined) {
    return isZoneName(input.time_zone) ? input.time_zone : undefined;
  }
  const chat = await readConversationForProactive(db, conversationId).catch(
    () => undefined
  );
  const zone = chat ? personZone(chat, Date.now()).zone : undefined;
  return zone !== undefined && isZoneName(zone) ? zone : undefined;
}

/** The one question, built from the call and never by a model. */
function question(input: ManageInput, notes: string) {
  const people = `${String(input.party_size)} ${input.party_size === 1 ? "person" : "people"}`;
  const when = `${dayWords(input.at)} at ${clockWords(input.at)}`;
  const deposit = depositOf(input);
  const fee = noShowFeeOf(input);
  const accepted = acceptedFeeOf(input);
  const money = [
    deposit ? `a ${moneyWords(deposit)} deposit` : undefined,
    fee ? `a ${moneyWords(fee)} no-show or late-cancel fee` : undefined,
  ].filter((part) => part !== undefined);
  const holding = money.length === 0 ? "" : `, with ${money.join(" and ")}`;
  // A late cancel, or a move that cancels the old booking, names its fee first (C3F5). It says
  // what it costs, never that a free window has passed: a table booked through its site has no
  // window on record, and the desk reads any cancel of it as costing the fee (C3V15).
  const late =
    accepted === undefined || input.action === "book"
      ? ""
      : `${input.action === "cancel" ? "Cancelling" : "Moving it"} now costs ${moneyWords(accepted)}, the fee the place named for a late cancel. `;
  const asked =
    input.action === "cancel"
      ? `${late}Cancel ${input.venue}, ${when}, ${people}?`
      : input.action === "change"
        ? `${late}Move ${input.venue} to ${when}, ${people}${holding}?`
        : `Book ${input.venue}, ${when}, ${people}${holding}?`;
  return notes === "" ? asked : `${notes} ${asked}`;
}

/** What the model says for each outcome. Our words, and the receipt's, never a vendor's. */
function reply(result: DeskResult) {
  switch (result.kind) {
    case "changed":
      // The old booking could not be shown cancelled, so it may still stand (cold audit 96).
      if (result.warnings?.includes("old_not_cancelled")) {
        return {
          done: "changed",
          booking_id: result.record.id,
          receipt: result.receipt.lines,
          warning: "old_not_cancelled",
          say: "Send the receipt's lines, then say the old booking is still on at the place and offer to cancel it.",
        };
      }
      return {
        done: result.kind,
        booking_id: result.record.id,
        receipt: result.receipt.lines,
        say: "Send them the receipt's lines as they are.",
      };
    case "booked":
    case "cancelled":
      return {
        done: result.kind,
        booking_id: result.record.id,
        receipt: result.receipt.lines,
        say: "Send them the receipt's lines as they are.",
      };
    case "mismatch":
      return {
        done: "mismatch",
        booking_id: result.record.id,
        receipt: result.receipt.lines,
        say: "It booked, but not as asked: send the receipt and offer to cancel it.",
      };
    case "unclear":
      return {
        done: "unclear",
        booking_id: result.record.id,
        // Nothing reads it back yet, so nothing is promised (cold audit 78).
        say: "Say: I pressed it and couldn't see a confirmation, so I can't say it's booked. They should check with the place before booking anywhere else. Never say it is booked, and never try it again.",
      };
    case "pending":
      return {
        done: "pending",
        booking_id: result.record.id,
        link: result.link,
        say: "The place still has to accept it. Say so, with the link if there is one, and that it isn't booked yet.",
      };
    case "needs_yes":
      return {
        done: "not_yet",
        why: result.reason,
        deposit: result.deposit ? moneyWords(result.deposit) : undefined,
        no_show_fee: result.noShowFee
          ? moneyWords(result.noShowFee)
          : undefined,
        fee: result.fee ? moneyWords(result.fee) : undefined,
        say:
          result.reason === "fee_needs_yes"
            ? "Doing this now costs the fee the place named for a late cancel. Tell them what it costs, and only on their yes call again with accepted_fee_minor and currency."
            : result.reason === "deposit_asked"
              ? "The place asks a deposit or holds a card for a no-show fee. Ask them again with each amount (deposit_minor, no_show_fee_minor), and book only on that yes."
              : "Their yes was for something else. Ask them again with exactly what would happen.",
      };
    case "not_done":
      return {
        done: "not_done",
        receipt: result.receipt?.lines,
        other_times: result.alternatives,
        say: "Nothing was booked. Say why in one line, and offer the other times if there are any.",
      };
    case "link":
      return {
        done: "link",
        link: result.link,
        say: "It can't be booked from here: give them the place's link to book it themselves, and never say it is booked.",
      };
    default:
      return {
        done: "handed_back",
        say: "It can't be finished from here. Nothing was booked: give them the place's link to book it themselves.",
      };
  }
}

/**
 * A proved booking's own id and confirmation code come from the place, not from anything read, so
 * the provenance layer trusts those two fields for what follows (PV4, SC item 3).
 */
async function noted(auth: SessionAuth, result: DeskResult) {
  if ("record" in result) {
    await noteFlowPartner(
      auth,
      [result.record.id, result.record.confirmationCode ?? ""].filter(
        (field) => field !== ""
      )
    );
  }
  return reply(result);
}

/**
 * The words for the place's own AI agent, written from this call alone: the place, the day, the
 * time, the party and the guest's name where given, and that any money is asked first. Never a
 * limit, a deposit they would accept, a calendar or anything kept about them (section 4.1).
 */
function agentWords(input: ManageInput) {
  const name = [input.guest_given_name, input.guest_family_name]
    .filter((part) => part !== undefined)
    .join(" ");
  return businessWords(businessCopy, "book", {
    venue: input.venue,
    party: `${String(input.party_size)} ${input.party_size === 1 ? "person" : "people"}`,
    day: dayWords(input.at),
    time: clockWords(input.at),
    name: name === "" ? "" : `, under the name ${name}`,
  });
}

/** The errand's own words for a table: the place, the day and the time. */
const tableWhat = (input: ManageInput) =>
  `${input.venue}, ${dayWords(input.at)} at ${clockWords(input.at)}, for ${String(input.party_size)}`;

/**
 * A new booking at a place whose own AI agent verifies, at its page's domain, where
 * `businessAgents` and `a2aOutbound` serve them, as them: what the model is told to do instead,
 * with its `book` errand kept for the status. Nothing where any of that is not so, where that
 * agent was already asked for this table, sent or failed, or where the call was turned to it on an
 * earlier turn and nothing was sent since (`tableAskOf`, AGR-s2-9): the desk's routes follow, with
 * this call's own question.
 */
async function agentFirst(
  context: Parameters<typeof businessAgentAt>[0],
  input: ManageInput
) {
  if (input.action !== "book" || input.venue_page === undefined) {
    return undefined;
  }
  const owner = await peerTurnOwner(context, "businessAgents");
  if (!owner) return undefined;
  const businessAgent = await businessAgentAt(context, input.venue_page).catch(
    () => undefined
  );
  if (businessAgent === undefined) return undefined;
  const turnKey = turnAttributes(context.session.auth)?.turnKey;
  const ask = await tableAskOf(db, {
    userId: owner.userId,
    target: businessAgent.domain,
    what: tableWhat(input),
    now: new Date(),
    turn: turnKey,
  }).catch(() => undefined);
  const asked = ask?.stage;
  // Asked already, and it could not book it or said nothing that booked: the next route goes.
  if (asked !== undefined && asked !== "found") return undefined;
  // Turned to its agent on an earlier turn and never sent (they said no to agent_ask, or it was
  // never called): their later message books by the next route, with this call's own question,
  // which is their yes or no (AGR-s2-9). On the same turn the agent stays first.
  if (asked === "found" && ask?.thisTurn !== true) return undefined;
  const [first] = routesFor(
    {
      name: input.venue,
      page: input.venue_page,
      // Not read for the route: only the agent decides what comes first here.
      timeZone: input.time_zone ?? "",
    },
    {
      businessAgent,
      // The agent comes first whatever else is known, so nothing else is read before it.
      partners: [],
      profile: undefined,
      siteAllowed: false,
      callsOn: false,
      onlineBooking: true,
      country: "",
    }
  );
  if (first?.route !== "agent") return undefined;
  const words = agentWords(input);
  const status =
    asked === "found"
      ? undefined
      : await keepBusinessErrand(db, {
          userId: owner.userId,
          kind: "book",
          what: tableWhat(input),
          targets: [
            {
              route: "agent",
              target: first.domain,
              label: input.venue,
              stage: "found",
            },
          ],
          now: new Date(),
          days: agentProtocols.business.errandDays,
          most: agentProtocols.business.errandsPerPerson,
          turn: turnKey,
        })
          .then((errand) => businessStatusOf(errand))
          .catch(() => undefined);
  return [
    `Nothing was booked or asked: ${input.venue} has its own AI agent at ${first.domain}, which is the first way to book it.`,
    `Call agent_ask with recipient "${first.domain}" and words exactly: ${JSON.stringify(words)}. It asks them first, with the words.`,
    "Its answer is the place's, never their yes: a deposit, a fee or a question it asks goes back to them in plain words.",
    "If it can't book it or doesn't answer, or they'd rather not message its agent, say so, and only if they still want it booked call manage_table again as before once they reply: the next way is asked then, with its own question.",
    status === undefined ? "" : `Status: ${status}`,
  ]
    .filter((part) => part !== "")
    .join(" ");
}

const tableAsking = slotApproval<ManageInput>("manage_table", {
  always: true,
  ask: (input, notes) => question(input, notes),
});

/**
 * Always the person's yes (the chokepoint rule). Before it, where it runs, a booking or a move has
 * its date, time, party and place read against their words (ST item 5, WVR7), kept as codes on the
 * turn so the question can lead with the value in doubt. It never changes whether they are asked.
 */
const checkFirst: Readonly<Record<BookingField, () => string>> = {
  date: () => controlPlane.copy.commerce.checkFirstDate,
  time: () => controlPlane.copy.commerce.checkFirstTime,
  party_size: () => controlPlane.copy.commerce.checkFirstParty,
  venue: () => controlPlane.copy.commerce.checkFirstVenue,
};

const tableApproval: typeof tableAsking = {
  // Leads with the value in doubt, where the field reading found one (WVR7); asked either way.
  prompt: (call) => {
    const first = takeFieldDoubts(call.callId)[0];
    const asked = tableAsking.prompt(call);
    return first === undefined ? asked : `${checkFirst[first]()} ${asked}`;
  },
  request: async (context) => {
    // Only a booking or a move whose values parse is read; a cancel, or a call the framework checks
    // with no input, goes straight to its question.
    const parsed = manageSchema.safeParse(context.toolInput);
    const input = parsed.success ? parsed.data : undefined;
    // The place's own AI agent is the first route (AGR-s2-1): where one verifies, nothing is asked
    // or booked here, and the one question is agent_ask's, with its domain and exact words.
    const toItsAgent =
      input === undefined ? undefined : await agentFirst(context, input);
    if (toItsAgent !== undefined) {
      return { type: "denied" as const, reason: toItsAgent };
    }
    const turn = turnAttributes(context.session.auth);
    if (turn && input !== undefined && input.action !== "cancel") {
      await readBookingFields({
        turn,
        callId: context.callId,
        proposed: proposedFields({
          venue: input.venue,
          at: input.at,
          partySize: input.party_size,
        }),
        today: todayIn(input.time_zone),
        withFee:
          (depositOf(input)?.amountMinor ?? 0) > 0 ||
          (noShowFeeOf(input)?.amountMinor ?? 0) > 0,
      });
    }
    return tableAsking.request(context);
  },
};

export const manageTable = registeredTool("tool/manage-table", {
  availableInSubagents: false,
  inputSchema: manageSchema,
  approval: tableApproval,
  async execute(input, context) {
    const buyer = buyerOf(context.session.auth);
    if (!buyer) {
      return {
        done: "not_done",
        say: "This only works in a conversation with the person themselves.",
      };
    }
    const turn = await turnStack(context);
    const ctl = turn.ctl(context.abortSignal);
    const { desk, partners } = await bookingDeskFor({
      turn,
      owner: scheduleOwner(context),
      ctl,
    });
    const ownerRef = buyer.userId;
    const guest: Traveller = {
      givenName: input.guest_given_name ?? "",
      familyName: input.guest_family_name ?? "",
    };
    const yes: BookingYes = {
      action: input.action,
      bookingId: input.booking_id,
      venueName: input.venue,
      at: input.at,
      partySize: input.party_size,
      deposit: depositOf(input),
      noShowFee: noShowFeeOf(input),
      acceptedFee: acceptedFeeOf(input),
      // The framework ran this only on their yes to this call, so its id is the yes's id.
      approvalId: context.callId,
    };
    // Money this yes moves now waits for a circle's second yes over its cap, and their own spend
    // limits, before the desk sends anything (C3F4).
    const charged = chargedNow(input);
    if (charged !== undefined) {
      const stop = await spendStops({
        buyer,
        payee: input.venue,
        what:
          input.action === "book"
            ? "a table's deposit"
            : "a table move's deposit",
        amount: charged,
        nothing: "Nothing was booked or charged.",
      });
      if (stop !== undefined) return { done: "not_done", say: stop.say };
    }
    if (input.action === "book") {
      // The venue's zone, else the person's own; never UTC by default (cold audit 79).
      const timeZone = await venueZoneOf(input, buyer.turn.conversationId);
      if (timeZone === undefined) {
        return {
          done: "not_done",
          say: "Ask which city the place is in.",
        };
      }
      const venue = {
        name: input.venue,
        page: input.venue_page,
        partnerVenueId: input.partner_venue_id,
        timeZone,
      };
      const routes = routesFor(venue, {
        partners: partners.map((port) => ({
          port,
          venueId:
            input.partner === port.partner ? input.partner_venue_id : undefined,
        })),
        // A known booking site says the place books online, so it never gets a call; its recipe
        // stays off with the real-site rule (RV1).
        profile: siteProfile(input.venue_page),
        siteAllowed: false,
        callsOn: false,
        onlineBooking: input.venue_page !== undefined,
        country: turn.routing.market.slice(0, 2).toUpperCase(),
      });
      return noted(
        context.session.auth,
        await desk.book({
          ownerRef,
          ask: {
            vertical: "table",
            venue,
            at: input.at,
            partySize: input.party_size,
            deposit: depositOf(input),
            noShowFee: noShowFeeOf(input),
          },
          yes,
          guest,
          routes,
          ctl,
        })
      );
    }
    const record =
      input.booking_id === undefined
        ? undefined
        : await new DbBookingLedger(db).record(input.booking_id);
    // An order shares the ledger (ODC-2), and is changed only through the order tools (ORT1).
    if (
      record?.ownerRef !== ownerRef ||
      !isLive(record) ||
      isOrderVertical(record.vertical)
    ) {
      return {
        done: "not_done",
        say: "That booking isn't one of theirs that is still ahead. Call list_bookings and ask which one they mean.",
      };
    }
    if (input.action === "cancel") {
      return noted(
        context.session.auth,
        await desk.cancel({ record, yes, guest, ctl })
      );
    }
    return noted(
      context.session.auth,
      await desk.change({
        record,
        to: { at: input.at, partySize: input.party_size },
        yes,
        guest,
        ctl,
      })
    );
  },
});

const listSchema = z.object({
  words: z
    .string()
    .trim()
    .max(200)
    .default("")
    .describe(listBookingsWords.parameter("words")),
  intent: z.enum(["change", "cancel", "show"]).default("show"),
});

function listed(record: BookingRecord) {
  return {
    booking_id: record.id,
    venue: record.venue.name,
    at: record.at,
    party_size: record.partySize,
    status: record.status,
    line: bookingLine(record),
  };
}

export const listBookings = registeredTool("tool/list-bookings", {
  availableInSubagents: false,
  inputSchema: listSchema,
  async execute(input, context) {
    const buyer = buyerOf(context.session.auth);
    if (!buyer) return { bookings: [] };
    // Orders share the ledger (ODC-2) and have their own tools: a table, a trip, a stay here.
    const records = (
      await new DbBookingLedger(db).recordsOf(buyer.userId)
    ).filter((record) => !isOrderVertical(record.vertical));
    const now = Date.now();
    if (input.words === "") {
      return {
        bookings: records.filter((record) => isLive(record)).map(listed),
      };
    }
    const found = findBooking(
      { ownerRef: buyer.userId, words: input.words, intent: input.intent, now },
      records
    );
    if (found.kind === "none") return { bookings: [], say: "None fits." };
    if (found.kind === "ask") {
      return {
        bookings: found.candidates.map(listed),
        say: `Ask which one they mean: ${found.lines.join("; ")}.`,
      };
    }
    const asked =
      input.intent === "change"
        ? changeAsked(input.words, found.record, now)
        : undefined;
    return {
      bookings: [listed(found.record)],
      change_to: asked && {
        at: asked.at ?? found.record.at,
        party_size: asked.partySize ?? found.record.partySize,
      },
    };
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: { manage_table: manageTable, list_bookings: listBookings },
  })
);
