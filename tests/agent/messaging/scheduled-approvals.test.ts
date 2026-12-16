/**
 * A routine's question is answered one at a time (finding 196; decision A2B7): with two approvals
 * waiting, the report shows the first, so one "yes" answers that one and no other. The second
 * stays for its own question. Made-up runs; the database and the session are the boundaries faked.
 */
import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import type { Answer, Interaction } from "eve/events";
import type { RouteHandlerArgs } from "eve/channels";
import { describe, expect, it, vi } from "vitest";

interface Seen {
  readonly responded: (readonly Answer[])[];
}
const seen = vi.hoisted((): Seen => ({ responded: [] }));

const approval = (interactionId: string, prompt: string): Interaction => ({
  interactionId,
  turnId: "turn-1",
  stepIndex: 0,
  status: "open",
  request: {
    kind: "approval",
    prompt,
    options: [
      { id: APPROVE_OPTION_ID, label: "Approve" },
      { id: DENY_OPTION_ID, label: "Deny" },
    ],
  },
});

vi.mock("@agent/lib/internal-secret", () => ({
  holdsInternalSecret: () => true,
}));
vi.mock("@db/services/scheduled-agent-jobs", () => ({
  claimScheduledAgentRunInput: async () => ({
    run: {
      workerSessionId: "worker-session",
      // The report showed the first of these, and only the first (`reportWords`).
      pendingInputRequests: [
        approval("first", "Send the weekly summary to the team?"),
        approval("second", "Pay the invoice from Acme?"),
      ],
    },
    job: {
      id: "job-1",
      conversationChannel: "telegram",
      conversationId: "conversation-1",
      market: "us",
      workspaceId: "workspace-1",
      createdByUserId: "better-auth:user-1",
    },
  }),
  finishScheduledAgentRunInput: async () => undefined,
  restoreScheduledAgentRunInput: async () => undefined,
}));

const { default: channel } = await import("@agent/channels/scheduled-run");

describe("one yes to a routine's question (finding 196)", () => {
  it("answers only the approval that was shown", async () => {
    const route = channel.routes.find(
      (candidate) =>
        candidate.transport !== "websocket" &&
        candidate.path === "/internal/scheduled-run/respond"
    );
    if (!route || route.transport === "websocket") {
      throw new Error("The respond route is unavailable.");
    }
    const context = {
      attachSession: () => ({
        respond: async (responses: readonly Answer[]) => {
          seen.responded.push(responses);
        },
      }),
    };
    const response = await route.handler(
      new Request("https://assistant.example/internal/scheduled-run/respond", {
        method: "POST",
        body: JSON.stringify({
          answer: "yes",
          leaseToken: "00000000-0000-4000-8000-000000000002",
          runId: "00000000-0000-4000-8000-000000000001",
        }),
      }),
      // SAFETY: the respond route reads `attachSession` alone, which is given here.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The one part the route reads.
      context as unknown as RouteHandlerArgs
    );
    expect(response.status).toBe(202);
    expect(JSON.stringify(seen.responded)).toContain("first");
    expect(JSON.stringify(seen.responded)).not.toContain("second");
  });
});
