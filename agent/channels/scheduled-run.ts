import { defineChannel, POST } from "eve/channels";
import { localDev, routeAuth } from "eve/channels/auth";
import { SessionNotActiveError } from "eve/sessions";
import {
  APPROVE_OPTION_ID,
  DENY_OPTION_ID,
  type Interaction,
} from "eve/events";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { holdsInternalSecret } from "@agent/lib/internal-secret";
import { dispatchScheduledReport } from "@agent/lib/schedules/report";
import {
  carriedTurn,
  personAnswer,
  respondSession,
  sendFrom,
} from "@agent/lib/registry/eve-words";
import {
  claimScheduledAgentRunInput,
  finishScheduledAgentRunInput,
  restoreScheduledAgentRunInput,
} from "@db/services/scheduled-agent-jobs";

const scheduledRunTargetSchema = z.strictObject({
  restart: z.boolean().optional(),
  runId: formats.uuid(),
  // The run's opening, only as the registry's door made it, carried in the very call that sent it
  // (the fix round's cold check, PRG265).
  carried: carriedTurn,
});
const reportSchema = z.strictObject({ runId: formats.uuid() });
const respondSchema = z.strictObject({
  answer: z.string().trim().min(1).max(8_000),
  leaseToken: formats.uuid(),
  runId: formats.uuid(),
});
const internalRouteAuth = [localDev()];

/** The secret this server holds for itself, or a development server on this machine. */
async function refusedInternally(request: Request) {
  if (holdsInternalSecret(request)) return undefined;
  const auth = await routeAuth(request, internalRouteAuth);
  return auth instanceof Response ? auth : undefined;
}

export default defineChannel({
  audience({ caller }) {
    return caller.type === "principal" && caller.principal.kind === "user"
      ? "private"
      : "unknown";
  },
  async receive(input, { from }) {
    const target = scheduledRunTargetSchema.parse(input.target);
    const source = from(`scheduled-run:${target.runId}`);
    if (target.restart) {
      // Retire the overrunning worker; the next send starts a fresh session.
      await source.end({
        reason: "Scheduled worker exceeded its runtime.",
      });
    }
    return sendFrom(source, target.carried, {
      auth: input.auth,
      title: `Scheduled run ${target.runId}`,
    });
  },
  routes: [
    POST(
      "/internal/scheduled-run/report",
      async (request, { attachSession, waitUntil }) => {
        const refused = await refusedInternally(request);
        if (refused) return refused;
        const parsed = reportSchema.safeParse(await request.json());
        if (parsed.success) {
          waitUntil(
            dispatchScheduledReport({ attachSession }, parsed.data.runId)
          );
        }
        return new Response(null, { status: 202 });
      }
    ),
    POST(
      "/internal/scheduled-run/respond",
      async (request, { attachSession }) => {
        const refused = await refusedInternally(request);
        if (refused) return refused;
        const input = respondSchema.parse(await request.json());
        const claimed = await claimScheduledAgentRunInput(
          input.runId,
          input.leaseToken
        );
        if (
          !claimed?.run.pendingInputRequests ||
          !claimed.run.workerSessionId
        ) {
          return new Response(null, { status: 409 });
        }
        // Only the question their report showed, the first (`reportWords`): one "yes" never
        // answers an approval they were not shown. The rest wait for their own turn (A2B7).
        const [response] = answersFromText(
          input.answer,
          claimed.run.pendingInputRequests.slice(0, 1)
        );
        if (response === undefined) {
          await restoreScheduledAgentRunInput(
            input.runId,
            input.leaseToken,
            "The answer did not match the pending request."
          );
          return new Response(null, { status: 422 });
        }
        try {
          // Their own answer, as they wrote it (registry batch 7b, PRG235).
          await respondSession(
            attachSession(claimed.run.workerSessionId),
            personAnswer(response),
            {
              auth: {
                attributes: {
                  conversationChannel: claimed.job.conversationChannel,
                  conversationId: claimed.job.conversationId,
                  market: claimed.job.market ?? "",
                  scheduleId: claimed.job.id,
                  scheduledRunId: claimed.run.id,
                  workspaceId: claimed.job.workspaceId,
                },
                authenticator: "scheduled-input",
                issuer: "agent",
                principalId: claimed.job.createdByUserId,
                principalType: "user",
              },
            }
          );
          await finishScheduledAgentRunInput(input.runId, input.leaseToken);
          return new Response(null, { status: 202 });
        } catch (error) {
          if (SessionNotActiveError.is(error)) {
            await restoreScheduledAgentRunInput(
              input.runId,
              input.leaseToken,
              "The scheduled session is no longer active."
            );
            return new Response(null, { status: 409 });
          }
          await restoreScheduledAgentRunInput(
            input.runId,
            input.leaseToken,
            error instanceof Error ? error.message : String(error)
          );
          return new Response(null, { status: 502 });
        }
      }
    ),
  ],
});

const approvalAliases = new Map([
  ["approve", APPROVE_OPTION_ID],
  ["approved", APPROVE_OPTION_ID],
  ["yes", APPROVE_OPTION_ID],
  ["deny", DENY_OPTION_ID],
  ["denied", DENY_OPTION_ID],
  ["no", DENY_OPTION_ID],
]);

/** A person's answer to one pending request: the option their words named, or their words. */
type TextAnswer = Parameters<typeof personAnswer>[0];

// Answers the pending requests it is given from the user's text: an option's number, ID,
// or label selects it, and other text answers requests that accept free text.
function answersFromText(
  text: string,
  requests: readonly Interaction[]
): TextAnswer[] {
  const normalized = text.trim().toLowerCase();
  return requests.flatMap(({ interactionId, request }): TextAnswer[] => {
    const options = request.options ?? [];
    if (options.length === 0) return [{ interactionId, text }];
    const byNumber = /^\d+$/.test(normalized)
      ? options[Number(normalized) - 1]
      : undefined;
    const alias =
      request.kind === "approval" ? approvalAliases.get(normalized) : undefined;
    const option =
      byNumber ??
      options.find(
        ({ id, label }) =>
          id.toLowerCase() === normalized ||
          label.toLowerCase() === normalized ||
          id === alias
      );
    if (option) return [{ interactionId, optionId: option.id }];
    return request.allowFreeform ? [{ interactionId, text }] : [];
  });
}
