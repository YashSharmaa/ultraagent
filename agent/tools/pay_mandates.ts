/**
 * Payments under a mandate (round two; decisions PM1 to PM14, R2X8). The person sets what may be
 * paid in chat, it is read back to them, and only their yes to exactly those terms turns it on,
 * bound to the terms' hash. Each payment asks, by the rule every irreversible tool keeps, bound to
 * the payee, the amount and the purpose; the desk then pays within the mandate, or, outside it, on
 * that same yes for that one payment. Every record is signed and chained; no card number is kept.
 *
 * An offer another AI agent sent is paid here only by its own request id, as exactly that offer,
 * with the question naming its figures as the agent's, and only in test mode (AGR-s2-4).
 *
 * Off everywhere: each tool is behind `features.paymentRails` (BK13), and the desk answers "off"
 * until `payments.enabled` in `config/settings.ts`. Processors run in test mode until a founder
 * turns a live switch on there.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { paymentDeskFor, productionComposition } from "@compose/production";
import { featureOnIn } from "@core/control-plane/decide";
import { sendMandatePage } from "@agent/lib/commerce/mandate-page";
import type { MandateLinkAnswer } from "@agent/lib/commerce/mandate-page";
import {
  mandateQuestion,
  mandateSummary,
  payWords,
} from "@core/pay-mandates/copy";
import type { OutsideReason } from "@core/pay-mandates/evaluate";
import { mandateOverLimits, payAtGate } from "@core/pay-mandates/gate";
import type { GatePayment } from "@core/pay-mandates/gate";
import { limitStopWords } from "@core/commerce/words";
import { formats } from "@core/ports/formats";
import { db } from "@db";
import { readSpendLimits } from "@db/services/purchases";
import { spendLimitStop, spendStops } from "@agent/lib/commerce/limits";
import type { PaymentRequest } from "@core/pay-mandates/types";
import { priceText } from "@core/turn/disclosure";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { slotApproval } from "@agent/lib/messaging/taint";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import {
  offerHolds,
  offerQuestionNote,
  paysAnOffer,
} from "@agent/lib/a2a/offers";
import { registeredTool } from "@agent/lib/registry/define";

const currency = z.string().regex(/^[A-Z]{3}$/u);
const notHere = {
  done: false,
  say: "Payments can't be made from here yet. Nothing was set up or paid.",
};

async function deskOf(
  context: Parameters<typeof turnStack>[0] & {
    readonly abortSignal?: AbortSignal | undefined;
  }
) {
  const buyer = buyerOf(context.session.auth);
  if (!buyer) return undefined;
  const turn = await turnStack(context);
  const ctl = turn.ctl(context.abortSignal);
  const desk = await paymentDeskFor(turn.stack, ctl);
  return desk ? { desk, ctl, personRef: buyer.userId } : undefined;
}

/** Whether this market turns a permission on only on its own page (`ap2Mandates`, AGB-p6-p7-3). */
async function onPage(market: string) {
  const { plane } = await productionComposition.source.effective();
  return featureOnIn(plane, market, "ap2Mandates");
}

/** What the model hears once the page's link has gone, or has not. Never the link itself. */
const pageAnswers = {
  sent: {
    done: false,
    say: "They have a link, in their chat, to a page that shows this permission's limits; it is turned on only if they say yes there. You never see the link. Add a line at most, and don't ask for their yes here.",
  },
  no_address: {
    done: false,
    say: "Nothing was set up: this deployment has no web address their phone can open for the permission's page. Say so plainly.",
  },
  did_not_land: {
    done: false,
    say: "The permission's link did not reach them, so nothing was set up. Say it went wrong.",
  },
  not_here: notHere,
} as const satisfies Record<
  MandateLinkAnswer,
  { readonly done: boolean; readonly say: string }
>;

function pageAnswer(sent: MandateLinkAnswer) {
  return pageAnswers[sent];
}

// Setting one up ---------------------------------------------------------------------------------

const setSchema = z.object({
  description: z.string().trim().min(3).max(300),
  payees: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        name: z.string().min(1).max(120),
      })
    )
    .max(10)
    .optional(),
  category: z
    .enum(["food_delivery", "groceries", "restaurants", "rides", "travel"])
    .optional(),
  currency,
  per_payment_max_minor: z.number().int().positive(),
  budget_minor: z.number().int().positive(),
  kind: z.enum(["one_off", "recurring"]),
  frequency: z
    .enum([
      "ON_DEMAND",
      "DAILY",
      "WEEKLY",
      "BIWEEKLY",
      "MONTHLY",
      "QUARTERLY",
      "ANNUALLY",
    ])
    .optional(),
  expires_at: formats.isoDatetime({ offset: true }),
});
type SetInput = z.infer<typeof setSchema>;

export const setPaymentMandate = registeredTool("tool/set-payment-mandate", {
  availableInSubagents: false,
  inputSchema: setSchema,
  approval: slotApproval<SetInput>("set_payment_mandate", {
    ask: (input) => `Draft a payment permission: ${input.description}?`,
  }),
  async execute(input, context) {
    const held = await deskOf(context);
    if (!held) return notHere;
    // Their own spend limits stay the outer limit: no permission may allow more (PY-7).
    const over = mandateOverLimits(await readSpendLimits(db, held.personRef), {
      currency: input.currency,
      perPaymentMaxMinor: input.per_payment_max_minor,
      budgetMinor: input.budget_minor,
      frequency: input.frequency,
    });
    if (over !== undefined) {
      return {
        done: false,
        say: `Nothing was set up: ${limitStopWords(over)}. Offer a smaller permission, or say they can change their limits.`,
      };
    }
    const drafted = await held.desk.proposeMandate({
      personRef: held.personRef,
      proposal: {
        description: input.description,
        payees: input.payees,
        category: input.category,
        currency: input.currency,
        perPaymentMaxMinor: input.per_payment_max_minor,
        budgetMinor: input.budget_minor,
        kind: input.kind,
        frequency: input.frequency,
        expiresAt: input.expires_at,
      },
    });
    if (drafted.kind === "off") return { done: false, say: drafted.text };
    if (drafted.kind === "invalid") {
      return { done: false, problems: drafted.problems };
    }
    // AP2's trusted surface (AGB-p6-p7-3): where the market has it, the permission is turned on
    // only on its own page, whose link code sends them; the model never sees it or says yes.
    if (await onPage(held.ctl.market)) {
      return pageAnswer(
        await sendMandatePage(
          context.session.auth,
          { id: drafted.mandateId, termsHash: drafted.termsHash },
          "drafted"
        )
      );
    }
    return {
      done: false,
      mandate_id: drafted.mandateId,
      terms_hash: drafted.termsHash,
      say: `Send this word for word and wait for their yes: ${drafted.text}`,
    };
  },
});

const confirmSchema = z.object({
  mandate_id: z.string().min(1).max(80),
  terms_hash: z.string().regex(/^[a-f0-9]{64}$/u),
  summary: z.string().min(10).max(1000),
});
type ConfirmInput = z.infer<typeof confirmSchema>;

export const confirmPaymentMandate = registeredTool(
  "tool/confirm-payment-mandate",
  {
    availableInSubagents: false,
    inputSchema: confirmSchema,
    approval: slotApproval<ConfirmInput>("confirm_payment_mandate", {
      always: true,
      ask: (input, notes) =>
        [notes, input.summary, mandateQuestion].filter(Boolean).join("\n"),
    }),
    async execute(input, context) {
      const held = await deskOf(context);
      if (!held) return notHere;
      // The question they said yes to has to be the mandate as it is kept, word for word.
      const kept = (await held.desk.mandatesOf(held.personRef)).find(
        (mandate) => mandate.id === input.mandate_id
      );
      // Where the market has AP2's trusted surface, a yes in chat never turns one on: the page does,
      // so they are sent its link again (AGB-p6-p7-3).
      if (await onPage(held.ctl.market)) {
        if (kept?.status !== "draft") {
          return {
            done: false,
            say: "There's no permission waiting to be turned on.",
          };
        }
        return pageAnswer(
          await sendMandatePage(
            context.session.auth,
            { id: kept.id, termsHash: kept.termsHash },
            "again"
          )
        );
      }
      if (!kept || mandateSummary(kept) !== input.summary) {
        return {
          done: false,
          say: "What they said yes to isn't the permission as drafted, so nothing was set up. Draft it again and send its summary.",
        };
      }
      const confirmed = await held.desk.confirmMandate({
        personRef: held.personRef,
        mandateId: input.mandate_id,
        termsHash: input.terms_hash,
      });
      if (confirmed.kind === "off") return { done: false, say: confirmed.text };
      if (confirmed.kind === "refused") {
        return { done: false, why: confirmed.why, say: "Nothing was set up." };
      }
      return {
        done: true,
        say: "It's set up. Tell them in a line, and that they can stop it any time.",
      };
    },
  }
);

const revokeSchema = z.object({ mandate_id: z.string().min(1).max(80) });

export const revokePaymentMandate = registeredTool(
  "tool/revoke-payment-mandate",
  {
    availableInSubagents: false,
    inputSchema: revokeSchema,
    approval: slotApproval<z.infer<typeof revokeSchema>>(
      "revoke_payment_mandate",
      { ask: () => "Stop that payment permission?" }
    ),
    async execute(input, context) {
      const held = await deskOf(context);
      if (!held) return notHere;
      const revoked = await held.desk.revokeMandate(
        { personRef: held.personRef, mandateId: input.mandate_id },
        held.ctl
      );
      if (revoked.kind !== "revoked")
        return { done: false, say: "There's no such permission of theirs." };
      // "Nothing more is paid" only once the processor took the stop too (cold audit 116).
      return revoked.stopped
        ? { done: true, say: "Stopped. Nothing more is paid under it." }
        : {
            done: true,
            say: "Stopped here, so nothing new is paid under it. The payment service didn't confirm the stop, so a payment already scheduled under it may still go through: tell them to check their bank or UPI app.",
          };
    },
  }
);

export const listPaymentMandates = registeredTool(
  "tool/list-payment-mandates",
  {
    availableInSubagents: false,
    inputSchema: z.object({}),
    async execute(_input, context) {
      const held = await deskOf(context);
      if (!held) return { mandates: [] };
      const mandates = await held.desk.mandatesOf(held.personRef);
      return {
        mandates: mandates.map((mandate) => ({
          mandate_id: mandate.id,
          status: mandate.status,
          summary: mandateSummary(mandate),
        })),
      };
    },
  }
);

// Paying -----------------------------------------------------------------------------------------

const paySchema = z.object({
  payee_id: z.string().min(1).max(200),
  payee_name: z.string().min(1).max(120),
  amount_minor: z.number().int().positive(),
  currency,
  purpose: z.string().trim().min(3).max(200),
  request_id: z.string().min(4).max(80),
});
type PayInput = z.infer<typeof paySchema>;

function paymentOf(input: PayInput, personRef: string): PaymentRequest {
  return {
    personRef,
    payee: { id: input.payee_id, name: input.payee_name },
    amount: { amountMinor: input.amount_minor, currency: input.currency },
    purpose: input.purpose,
    requestId: input.request_id,
  };
}

/**
 * What the desk said of a call's payment when it was asked, from the policy to the prompt and on
 * to `execute` (the founders' answer F11, C3F11): its question, and the reasons it named, empty
 * for a payment inside a mandate. In this process only, kept a little longer than the desk's yes
 * is good for. A yes whose entry is gone (another process, or past this) is not shown to match:
 * a payment outside a mandate then pays nothing and is asked again.
 */
const askedPayments = new Map<
  string,
  {
    readonly question: string | undefined;
    readonly reasons: readonly OutsideReason[];
    readonly at: number;
    /**
     * The question was built from these (C3V7): the framework runs the policy once more just
     * before the yes is acted on, with no question shown, and that read never stands in for
     * what the person was asked.
     */
    readonly shown: boolean;
  }
>();
const askedKeptMs = 20 * 60_000;

function noteAsked(
  callId: string,
  asked: {
    readonly question?: string;
    readonly reasons: readonly OutsideReason[];
  }
) {
  const now = Date.now();
  for (const [id, kept] of askedPayments) {
    if (now - kept.at > askedKeptMs) askedPayments.delete(id);
  }
  // What was shown stays what was asked: a later read of the same call does not replace it.
  if (askedPayments.get(callId)?.shown === true) return;
  askedPayments.set(callId, {
    question: asked.question,
    reasons: asked.reasons,
    at: now,
    shown: false,
  });
}

/** What the person was shown for this call, if this process showed it. */
function shownFor(callId: string) {
  const kept = askedPayments.get(callId);
  return kept?.shown === true ? kept : undefined;
}

function sameReasons(
  asked: readonly OutsideReason[] | undefined,
  now: readonly OutsideReason[]
) {
  if (asked === undefined) return false;
  const was = new Set(asked);
  return (
    was.size === new Set(now).size && now.every((reason) => was.has(reason))
  );
}

/**
 * A charge the bank must authenticate itself is never put to them as a question: a yes in chat is
 * not that step, and no rail here can hand them to it (ruling R1).
 */
const ownAuthentication = `Say exactly this and nothing else, and offer nothing: "${payWords.ownAuthentication}"`;

/** What the desk's question was for this call while its prompt is built (synchronous). */
let deskQuestion: string | undefined;

const payAsking = slotApproval<PayInput>("pay_under_mandate", {
  always: true,
  ask: (input, notes) =>
    [
      notes,
      // An agent's offer says first whose figures these are (AGR-s2-4).
      paysAnOffer(input.request_id) ? offerQuestionNote(input.payee_id) : "",
      deskQuestion ??
        `Pay ${priceText({ amountMinor: input.amount_minor, currency: input.currency })} to ${input.payee_name} for ${input.purpose}?`,
    ]
      .filter(Boolean)
      .join(" "),
});

/**
 * The one question for a payment: inside a mandate, as before; outside every mandate, the desk's
 * own, with its reasons (PM4). The desk is only read here, and a desk that cannot be read asks the
 * plain question, which pays only inside a mandate (`execute`).
 */
const payApproval: typeof payAsking = {
  async request(context) {
    const verdict = await payAsking.request(context);
    if (verdict !== "user-approval") return verdict;
    const input = paySchema.safeParse(context.toolInput);
    if (!input.success) return verdict;
    // An agent's offer is asked about only as exactly that offer, still open, in test mode: any
    // other call that names one is refused before they are asked (AGR-s2-4).
    if (paysAnOffer(input.data.request_id)) {
      const offer = await offerHolds(context, input.data);
      if (!offer.ok) return { type: "denied", reason: offer.say };
    }
    const held = await deskOf(context).catch(() => undefined);
    if (!held) return verdict;
    const assessed = await held.desk
      .assess(paymentOf(input.data, held.personRef))
      .catch(() => undefined);
    if (assessed?.kind === "outside") {
      if (assessed.reasons.includes("needs_own_authentication")) {
        return { type: "denied", reason: ownAuthentication };
      }
      noteAsked(context.callId, {
        question: assessed.question,
        reasons: assessed.reasons,
      });
    } else if (assessed?.kind === "inside") {
      noteAsked(context.callId, { reasons: [] });
    }
    return verdict;
  },
  prompt(context) {
    const kept = askedPayments.get(context.callId);
    if (kept) askedPayments.set(context.callId, { ...kept, shown: true });
    deskQuestion = kept?.question;
    try {
      return payAsking.prompt(context);
    } finally {
      deskQuestion = undefined;
    }
  },
};

export const payUnderMandate = registeredTool("tool/pay-under-mandate", {
  availableInSubagents: false,
  inputSchema: paySchema,
  approval: payApproval,
  async execute(input, context) {
    // An agent's offer is read again before anything moves: exactly it, still open, in test mode.
    if (paysAnOffer(input.request_id)) {
      const offer = await offerHolds(context, input);
      if (!offer.ok)
        return { done: false, why: "offer_differs", say: offer.say };
    }
    const held = await deskOf(context);
    if (!held) return notHere;
    const request = paymentOf(input, held.personRef);
    const asked = shownFor(context.callId);
    // Read again before anything moves: what the yes was to has to be what would happen now.
    const now = await held.desk.assess(request);
    if (now.kind === "outside") {
      if (now.reasons.includes("needs_own_authentication")) {
        return {
          done: false,
          why: "needs_own_authentication",
          say: ownAuthentication,
        };
      }
      if (!sameReasons(asked?.reasons, now.reasons)) {
        return {
          done: false,
          why: "asked_otherwise",
          say: `Nothing was paid: it no longer stands as they were asked. Ask them again with pay_under_mandate, whose question will be: ${now.question}`,
        };
      }
    }
    // Their own spend limits, then a cap they agreed with someone in their circle, before any rail
    // hears of it (PY-7, CR10; the founders' answer F4, C3F4). A request already on the book was
    // held by both on its first call, so it keeps today's limit check alone and asks nobody again.
    const buyer = buyerOf(context.session.auth);
    if (now.kind === "known" || !buyer) {
      const overLimit = await spendLimitStop(held.personRef, request.amount);
      if (overLimit !== undefined)
        return atGate({ kind: "stopped", text: overLimit, why: "spend_limit" });
    } else {
      const stop = await spendStops({
        buyer,
        payee: input.payee_name,
        what: input.purpose,
        amount: request.amount,
        nothing: "Nothing was paid.",
      });
      if (stop !== undefined)
        return { done: false, why: stop.why, say: stop.say };
    }
    const first = await payAtGate(held.desk, { request }, held.ctl);
    if (first.kind !== "ask") return atGate(first);
    // Outside the mandate: their yes was to the desk's question with these reasons, so it is the
    // one-time yes the desk binds by its own hash, within its 15 minutes (PM5). A reason that
    // appeared since pays nothing.
    if (first.reasons.includes("needs_own_authentication")) {
      return {
        done: false,
        why: "needs_own_authentication",
        say: ownAuthentication,
      };
    }
    if (!sameReasons(asked?.reasons, first.reasons)) {
      return {
        done: false,
        why: "asked_otherwise",
        say: `Nothing was paid: it no longer stands as they were asked. Ask them again with pay_under_mandate, whose question will be: ${first.question}`,
      };
    }
    return atGate(
      await payAtGate(held.desk, { request, yes: first.pending }, held.ctl)
    );
  },
});

/** What the model says for each step of a payment at the gate (PY-6). */
function atGate(outcome: GatePayment) {
  switch (outcome.kind) {
    // The payment's own key, which refund_payment takes, so a payment made here can be refunded
    // (finding 77).
    case "paid":
      return {
        done: true,
        receipt: outcome.text,
        payment_key: outcome.idempotencyKey,
        say: "Send the receipt as it is.",
      };
    case "settling":
      return {
        done: false,
        status: "settling",
        payment_key: outcome.idempotencyKey,
        say: `${outcome.text} Never pay it again; it is checked until it is final.`,
        link: outcome.url,
      };
    case "ask":
      return { done: false, say: outcome.question };
    default:
      return { done: false, why: outcome.why, say: outcome.text };
  }
}

const refundSchema = z.object({
  payment_key: z.string().min(8).max(128),
  amount_minor: z.number().int().positive().optional(),
  currency,
  request_id: z.string().min(4).max(80),
});
type RefundInput = z.infer<typeof refundSchema>;

export const refundPayment = registeredTool("tool/refund-payment", {
  availableInSubagents: false,
  inputSchema: refundSchema,
  approval: slotApproval<RefundInput>("refund_payment", {
    always: true,
    ask: (input, notes) =>
      [
        notes,
        input.amount_minor === undefined
          ? "Refund that payment in full?"
          : `Refund ${priceText({ amountMinor: input.amount_minor, currency: input.currency })} of that payment?`,
      ]
        .filter(Boolean)
        .join(" "),
  }),
  async execute(input, context) {
    const held = await deskOf(context);
    if (!held) return notHere;
    const refunded = await held.desk.refund(
      {
        personRef: held.personRef,
        paymentKey: input.payment_key,
        amountMinor: input.amount_minor,
        // The currency the question named, which must be the payment's own (finding 249).
        currency: input.currency,
        requestId: input.request_id,
      },
      held.ctl
    );
    return refunded.kind === "refused"
      ? {
          done: false,
          why: refunded.why,
          say:
            refunded.why === "currency"
              ? "That payment was in another currency, so nothing was refunded. Ask again in its own currency."
              : "Nothing was refunded.",
        }
      : { done: refunded.kind === "refunded", say: refunded.text };
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: {
      set_payment_mandate: setPaymentMandate,
      confirm_payment_mandate: confirmPaymentMandate,
      revoke_payment_mandate: revokePaymentMandate,
      list_payment_mandates: listPaymentMandates,
      pay_under_mandate: payUnderMandate,
      refund_payment: refundPayment,
    },
  })
);
