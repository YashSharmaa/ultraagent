/**
 * Before money or a commitment. Whoever wants to spend or promise something on someone's behalf
 * says what, to whom, for how much and on what terms, and the words they see are built from that
 * here, so none of it can be left out and it ends the way section 13 says. Their yes is what lets
 * this finish, and that is logged with the amount, on the longer tier, outside the chain. A yes
 * we could not put on the record does not finish: the row is the only place the terms are kept,
 * so a tool that says "approved" without one has the model tell someone it is done with nothing
 * to show what they agreed to.
 */
import { createHash } from "node:crypto";
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { commitmentText } from "@core/turn/disclosure";
import { slotApproval } from "@agent/lib/messaging/taint";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { spendLimitStop } from "@agent/lib/commerce/limits";
import { secondYesFor, secondYesNote } from "@agent/lib/circles/approvals";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { registeredTool } from "@agent/lib/registry/define";

const commitmentSchema = z.strictObject({
  what: z.string().trim().min(1).max(200),
  payee: z.string().trim().min(1).max(200),
  amountMinor: z.number().int().nonnegative().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .optional(),
  terms: z.string().trim().min(1).max(300),
});

type CommitmentInput = z.infer<typeof commitmentSchema>;

/** `notes` says where a payee or an amount looks to have come from, ahead of the closing line. */
function promptFor(input: CommitmentInput, notes: string) {
  const closing = controlPlane.copy.notice.commitment;
  return commitmentText(
    {
      what: input.what,
      payee: input.payee,
      terms: input.terms,
      price:
        input.amountMinor !== undefined && input.currency
          ? { amountMinor: input.amountMinor, currency: input.currency }
          : undefined,
    },
    notes === "" ? closing : `${notes} ${closing}`
  );
}

/** Binds a yes to the exact thing it was a yes to, so nothing else can claim it. */
function actionHash(input: CommitmentInput) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export const confirmCommitment = registeredTool("tool/confirm-commitment", {
  availableInSubagents: false,
  inputSchema: commitmentSchema,
  approval: slotApproval<CommitmentInput>("confirm_commitment", {
    always: true,
    ask: (input, notes) => promptFor(input, notes),
  }),
  async execute(input, context) {
    const routing = await resolveTurnRouting(context.session.auth);
    // A spend over a cap they agreed with someone in their circle needs that person's tap too,
    // bound to this payee and this amount, before it counts as their yes (9A, CR10).
    const buyer = buyerOf(context.session.auth);
    if (
      buyer &&
      input.amountMinor !== undefined &&
      input.currency !== undefined
    ) {
      // The browser presses pay on this yes, so their own spend limits hold here, before anyone
      // in their circle is asked to tap, as they do for a booking (cold audit 36, A2V12).
      const stop = await spendLimitStop(buyer.userId, {
        amountMinor: input.amountMinor,
        currency: input.currency,
      });
      if (stop !== undefined) {
        return {
          approved: false,
          message: `${stop}. Nothing was paid. Tell them, and that they can change their limits.`,
        };
      }
      const second = await secondYesFor({
        userId: buyer.userId,
        conversationId: buyer.turn.conversationId,
        payee: input.payee,
        what: input.what,
        amountMinor: input.amountMinor,
        currency: input.currency,
        subjectHash: buyer.turn.subjectHash,
        market: buyer.turn.market,
        now: Date.now(),
      });
      if (second.outcome === "waiting" || second.outcome === "declined") {
        return { approved: false, message: secondYesNote(second) };
      }
    }
    const hash = actionHash(input);
    await productionComposition.ledger.require({
      type: "purchase.intent_created",
      actor: { kind: "user" },
      subject: routing.correlationHash,
      market: routing.market,
      channel: routing.channel,
      traceId: routing.traceId,
      reasonCode: "commitment_approved",
      target: { kind: "commitment", id: hash },
      money: input.amountMinor !== undefined,
      dedupeKey: `commitment:${context.callId}`,
      detail: {
        amountMinor: input.amountMinor,
        currency: input.currency,
        payee: input.payee,
      },
    });
    return { approved: true, actionHash: hash };
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: { confirm_commitment: confirmCommitment },
  })
);
