/**
 * What the person said yes to, and the one check every agreement on a call goes through
 * (decision VOX8). The call agent is a model on someone else's servers, so it is never the last
 * word: before it agrees to anything it asks `check_with_approval`, and this code answers. An
 * agreement is approved only with positive proof that every part of it sits inside what was
 * approved; anything missing, unknown or outside is refused, and paying is always refused, since
 * a card or a code is never read out on a call (`core/calls/rules.ts`). Pure.
 */
import { z } from "zod";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);
const currency = z.string().regex(/^[A-Z]{3}$/u);

/** Details the agent may say on the person's behalf, each only if the person said so. */
const shareableDetails = [
  "name",
  "callback_number",
  "email",
  "booking_reference",
] as const;

export const callEnvelopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("book"),
    venue: z.string().min(1),
    date,
    earliest: time,
    latest: time,
    partySize: z.number().int().min(1).max(30),
    /** The name the table goes under. */
    name: z.string().min(1),
    /** A deposit they agreed to in advance, 0 by default, in the smallest unit. */
    maxDepositMinor: z.number().int().min(0).default(0),
    currency: currency.optional(),
    mayShare: z.array(z.enum(shareableDetails)).default(["name"]),
    notes: z.string().max(300).optional(),
  }),
  z.strictObject({
    kind: z.literal("change"),
    venue: z.string().min(1),
    reference: z.string().optional(),
    name: z.string().min(1),
    date,
    earliest: time,
    latest: time,
    partySize: z.number().int().min(1).max(30),
    maxDepositMinor: z.number().int().min(0).default(0),
    currency: currency.optional(),
    mayShare: z
      .array(z.enum(shareableDetails))
      .default(["name", "booking_reference"]),
  }),
  z.strictObject({
    kind: z.literal("cancel"),
    venue: z.string().min(1),
    reference: z.string().optional(),
    name: z.string().min(1),
    date,
    time,
    /** A cancellation fee they accept, 0 by default. */
    maxFeeMinor: z.number().int().min(0).default(0),
    currency: currency.optional(),
    mayShare: z
      .array(z.enum(shareableDetails))
      .default(["name", "booking_reference"]),
  }),
  z.strictObject({
    kind: z.literal("refund_chase"),
    business: z.string().min(1),
    reference: z.string().min(1),
    /** What they are owed: an offer of less is not accepted on the call. */
    amountMinor: z.number().int().min(1),
    currency,
    /** The latest date a refund may arrive and still be accepted. */
    acceptBy: date,
    name: z.string().min(1),
    mayShare: z
      .array(z.enum(shareableDetails))
      .default(["name", "booking_reference"]),
  }),
]);
export type CallEnvelope = z.infer<typeof callEnvelopeSchema>;
export type CallEnvelopeInput = z.input<typeof callEnvelopeSchema>;

/** What the agent asks about, as its tool sends it. Unknown fields are kept out, not trusted. */
export const proposalSchema = z.looseObject({
  action: z.string(),
  date: z.string().optional(),
  time: z.string().optional(),
  party_size: z.number().optional(),
  deposit_minor: z.number().optional(),
  amount_minor: z.number().optional(),
  currency: z.string().optional(),
  detail: z.string().optional(),
  refund_by: z.string().optional(),
  reference: z.string().optional(),
  what_they_said: z.string().optional(),
});
export type Proposal = z.infer<typeof proposalSchema>;

export type ProposalRefusal =
  | "unreadable"
  | "wrong_action"
  | "pay"
  | "missing_field"
  | "wrong_date"
  | "outside_window"
  | "wrong_party_size"
  | "deposit"
  | "fee"
  | "currency"
  | "detail_not_allowed"
  | "refund_short"
  | "refund_late";

export type ProposalVerdict =
  | { readonly verdict: "approved"; readonly say: string }
  | {
      readonly verdict: "refused";
      readonly reason: ProposalRefusal;
      /** What the agent says on the call, which agrees to nothing. */
      readonly say: string;
    };

const minutes = (hhmm: string) => {
  const [hours, mins] = hhmm.split(":").map(Number);
  return (hours ?? 0) * 60 + (mins ?? 0);
};

const actionFor: Readonly<Record<CallEnvelope["kind"], string>> = {
  book: "confirm_booking",
  change: "confirm_change",
  cancel: "confirm_cancel",
  refund_chase: "accept_refund",
};

const refusalWords: Readonly<Record<ProposalRefusal, string>> = {
  unreadable:
    "I can't agree to that on this call. I'll check with them and get back to you.",
  wrong_action:
    "I'm only able to help with what I called about today. I'll pass that on to them.",
  pay: "I can't make or agree to any payment on this call, and I can't share card details. They'll sort that directly with you.",
  missing_field:
    "Could you tell me the exact date and time, so I have it right?",
  wrong_date:
    "That date doesn't work for them, I'm afraid. Is the date I asked about possible at all?",
  outside_window:
    "That time is outside what they asked for. Is anything available in the time I mentioned?",
  wrong_party_size:
    "It needs to be for the number of people I said. Is that possible?",
  deposit:
    "I can't agree to a deposit on this call. Is there a way to hold it without one? Otherwise I'll check with them and call back.",
  fee: "I can't agree to a fee on this call. I'll check with them and call back.",
  currency:
    "I can't agree to that on this call. I'll check with them and call back.",
  detail_not_allowed:
    "I'm not able to share that, I'm afraid. They can share it with you directly.",
  refund_short:
    "That's less than the amount owed, so I can't accept it on their behalf. I'll pass it on to them.",
  refund_late: "That's later than they can accept. I'll pass it on to them.",
};

function refuse(reason: ProposalRefusal): ProposalVerdict {
  return { verdict: "refused", reason, say: refusalWords[reason] };
}

function inWindow(
  envelope: { readonly earliest: string; readonly latest: string },
  at: string
) {
  return (
    minutes(at) >= minutes(envelope.earliest) &&
    minutes(at) <= minutes(envelope.latest)
  );
}

function moneyOk(
  given: number | undefined,
  max: number,
  givenCurrency: string | undefined,
  envelopeCurrency: string | undefined
): "ok" | "over" | "currency" {
  const amount = given ?? 0;
  if (amount <= 0) return "ok";
  if (amount > max) return "over";
  if (
    envelopeCurrency === undefined ||
    givenCurrency?.toUpperCase() !== envelopeCurrency
  ) {
    return "currency";
  }
  return "ok";
}

/** What a question nobody can read gets: no agreement. */
export const unreadableVerdict: ProposalVerdict = Object.freeze({
  verdict: "refused",
  reason: "unreadable",
  say: refusalWords.unreadable,
});

/**
 * The answer to the agent's question, already read by `proposalSchema` at the webhook: approved
 * only when every part is inside the envelope.
 */
export function checkProposal(
  envelope: CallEnvelope,
  proposal: Proposal
): ProposalVerdict {
  if (proposal.action === "pay") return refuse("pay");
  // Not an agreement but an answer the other side gave, which the desk records (`desk.ts`).
  if (proposal.action === "note_consent") {
    return proposal.detail === "given"
      ? { verdict: "approved", say: "Thank you." }
      : {
          verdict: "approved",
          say: "No problem, I won't keep a note. I'll ask them to get in touch with you directly. Thank you, goodbye.",
        };
  }
  if (proposal.action === "share_detail") {
    const detail = shareableDetails.find((one) => one === proposal.detail);
    if (detail === undefined || !envelope.mayShare.includes(detail)) {
      return refuse("detail_not_allowed");
    }
    return { verdict: "approved", say: "Yes, you can share that." };
  }
  if (proposal.action !== actionFor[envelope.kind])
    return refuse("wrong_action");

  switch (envelope.kind) {
    case "book":
    case "change": {
      if (
        proposal.date === undefined ||
        proposal.time === undefined ||
        proposal.party_size === undefined
      ) {
        return refuse("missing_field");
      }
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(proposal.time))
        return refuse("missing_field");
      if (proposal.date !== envelope.date) return refuse("wrong_date");
      if (!inWindow(envelope, proposal.time)) return refuse("outside_window");
      if (proposal.party_size !== envelope.partySize)
        return refuse("wrong_party_size");
      const money = moneyOk(
        proposal.deposit_minor,
        envelope.maxDepositMinor,
        proposal.currency,
        envelope.currency
      );
      if (money === "over") return refuse("deposit");
      if (money === "currency") return refuse("currency");
      return {
        verdict: "approved",
        say: `Yes, please confirm it: ${String(envelope.partySize)} on ${proposal.date} at ${proposal.time}, under the name ${envelope.name}.`,
      };
    }
    case "cancel": {
      if (proposal.date !== undefined && proposal.date !== envelope.date)
        return refuse("wrong_date");
      const money = moneyOk(
        proposal.amount_minor ?? proposal.deposit_minor,
        envelope.maxFeeMinor,
        proposal.currency,
        envelope.currency
      );
      if (money === "over") return refuse("fee");
      if (money === "currency") return refuse("currency");
      return { verdict: "approved", say: "Yes, please cancel it." };
    }
    default: {
      if (
        proposal.amount_minor === undefined ||
        proposal.refund_by === undefined
      ) {
        return refuse("missing_field");
      }
      if (proposal.currency?.toUpperCase() !== envelope.currency)
        return refuse("currency");
      if (proposal.amount_minor < envelope.amountMinor)
        return refuse("refund_short");
      if (
        !/^\d{4}-\d{2}-\d{2}$/u.test(proposal.refund_by) ||
        proposal.refund_by > envelope.acceptBy
      ) {
        return refuse("refund_late");
      }
      return { verdict: "approved", say: "Yes, that works. Thank you." };
    }
  }
}
