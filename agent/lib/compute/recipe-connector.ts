/**
 * A recipe's connector input, brought for its run the way `bring_connector_data` brings it to a
 * code job (AD9, HX-E; 9B, decision MO13): Stripe's payouts for the days before the run, each with
 * its figures, written for the run's code as JSON lines, read with the person's own restricted key
 * through the market's gated port and never with a key in the machine. A request this does not
 * know (mail, a calendar) is still refused, and the run says so, as before.
 */
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { onConnectedAccount } from "@agent/lib/google-workspace/client";
import { logFailure } from "@agent/lib/messaging/trace";
import type { ConnectorBring } from "./recipe-inputs";

const dayMs = 86_400_000;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

/** A payouts request, as the code agent kept it with the recipe: a window of days before the run. */
const payoutsRequestSchema = z.looseObject({
  source: z.literal("payouts"),
  account: z.literal("stripe"),
  days: z.number().int().min(1).max(92).optional(),
  since: day.optional(),
  until: day.optional(),
});

/** The window a run reads: the days before its own day, or the dates the recipe was kept with. */
function payoutsWindow(
  request: z.infer<typeof payoutsRequestSchema>,
  now: number
) {
  const today = new Date(now).toISOString().slice(0, 10);
  if (request.days === undefined && request.since !== undefined) {
    return { from: request.since, to: request.until ?? today };
  }
  const days = request.days ?? 7;
  return {
    from: new Date(Date.parse(`${today}T00:00:00Z`) - days * dayMs)
      .toISOString()
      .slice(0, 10),
    to: today,
  };
}

export const bringForRecipe: ConnectorBring = async ({
  request,
  conversationId,
  ctl,
}) => {
  const asked = payoutsRequestSchema.safeParse(request);
  if (!asked.success) return { outcome: "refused" };
  const conversation = await readConversationForProactive(db, conversationId);
  if (!conversation) return { outcome: "refused" };
  const window = payoutsWindow(asked.data, Date.now());
  try {
    const payouts = await onConnectedAccount({
      userId: conversation.userId,
      provider: "stripe",
      stack: productionComposition.stackFor(conversation.market),
      ability: "payouts.read",
      ctl: () => ctl,
      execute: (gated, access, callCtl) =>
        gated.payouts.listPayouts({ access, ...window }, callCtl),
    });
    const lines = payouts.map((payout) =>
      JSON.stringify({
        id: payout.id,
        arrival: payout.arrival,
        status: payout.status,
        currency: payout.currency,
        gross_minor: payout.grossMinor,
        fees_minor: payout.feesMinor,
        refunds_minor: payout.refundsMinor,
        disputes_minor: payout.disputesMinor,
        net_minor: payout.netMinor,
        disputes: payout.disputes,
        failure: payout.failure ?? null,
      })
    );
    return {
      outcome: "brought",
      bytes: new TextEncoder().encode(
        lines.length === 0 ? "" : `${lines.join("\n")}\n`
      ),
    };
  } catch (cause) {
    logFailure("recipe connector", cause);
    return { outcome: "refused" };
  }
};
