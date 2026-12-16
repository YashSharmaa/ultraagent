import type { SessionContext } from "eve/context";
import { z } from "zod";
import { formats } from "@core/ports/formats";

const scheduledReportIdentitySchema = z.object({
  scheduleId: formats.uuid(),
  scheduledReportLeaseToken: formats.uuid(),
  scheduledReportSequence: z.coerce.number().int().positive(),
  scheduledRunId: formats.uuid(),
  scheduledRunSessionId: z.string().min(1).optional(),
});
const scheduledRunIdentitySchema = z.object({
  scheduledRunId: formats.uuid(),
  scheduledRunLeaseToken: formats.uuid(),
});

export function scheduledRunIdentity(auth: SessionContext["session"]["auth"]) {
  const caller =
    auth.current?.authenticator === "scheduled-worker"
      ? auth.current
      : auth.initiator?.authenticator === "scheduled-worker"
        ? auth.initiator
        : undefined;
  if (caller?.authenticator !== "scheduled-worker") return undefined;
  const identity = scheduledRunIdentitySchema.safeParse(caller.attributes);
  return identity.success
    ? {
        leaseToken: identity.data.scheduledRunLeaseToken,
        runId: identity.data.scheduledRunId,
      }
    : undefined;
}

export function scheduledReportIdentity(
  auth: SessionContext["session"]["auth"]
) {
  const caller = auth.current ?? auth.initiator;
  if (caller?.authenticator !== "scheduled-result") return undefined;
  const identity = scheduledReportIdentitySchema.safeParse(caller.attributes);
  return identity.success
    ? {
        scheduleId: identity.data.scheduleId,
        leaseToken: identity.data.scheduledReportLeaseToken,
        runId: identity.data.scheduledRunId,
        sequence: identity.data.scheduledReportSequence,
        workerSessionId: identity.data.scheduledRunSessionId,
      }
    : undefined;
}

/**
 * The start of the key a run's word to a chat goes out under, its question included, so the
 * answer to that question can be found against it (LPZ2).
 */
export function runReportKeyPrefix(runId: string) {
  return `report:${runId}:`;
}
