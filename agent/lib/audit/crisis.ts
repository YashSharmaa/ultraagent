/**
 * Call this once for each crisis referral this product gives someone, from wherever it is
 * decided that one was given. The annual reports California, Colorado, Washington and Oregon
 * ask for are counts by state, so that is all this keeps: a state, a day and a number, with
 * no person, no conversation and no words. This is a research reading for counsel to confirm,
 * not a legal conclusion.
 *
 * It never throws and is never awaited by anyone in trouble: the referral goes out whatever
 * happens here. A count that could not be kept says so loudly, because the legal total is
 * then short by one.
 */
import type { ChannelId } from "@core/control-plane/types";
import { crisisStateKey } from "@core/telemetry/crisis";
import { db } from "@db";
import { countCrisisReferral } from "@db/services/telemetry";
import { auditLater, logFailure, traceMetric } from "../messaging/trace";

export async function recordCrisisReferral(input: {
  readonly market: string;
  /** Two letters or `US-CA`. Left out or unrecognised, it counts as `unknown`, not as nothing. */
  readonly state?: string | undefined;
  readonly channel?: ChannelId | undefined;
}) {
  const state = crisisStateKey(input.state);
  auditLater({
    type: "crisis.referral_issued",
    actor: { kind: "agent" },
    market: input.market,
    subnational: state,
    channel: input.channel,
  });
  traceMetric("crisis.referral", 1, { state, market: input.market });
  try {
    await countCrisisReferral(db, {
      state,
      market: input.market,
      at: Date.now(),
    });
  } catch (cause) {
    logFailure("crisis referral count", cause);
  }
}
