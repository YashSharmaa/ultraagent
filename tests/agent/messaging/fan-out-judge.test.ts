/**
 * A field the judge could not check is held, never counted as stood (finding 209; decision
 * A2B9): a verdict that delivers with its unchecked claims marked keeps them only as marked, so a
 * fan-out's table holds those fields as the judge's and says nothing for them. The worker, the
 * task and the judge are the boundaries faked; the field checks are the real ones.
 */
import { describe, expect, it, vi } from "vitest";
import type { WorkflowStepToolContext } from "eve/tools";
import type { WorkerClaim } from "@core/orchestration/report";

interface Seen {
  marked: boolean;
}
const seen = vi.hoisted((): Seen => ({ marked: false }));

vi.mock("@agent/lib/orchestration/worker", () => ({
  noteChildProgress: async () => undefined,
  recordEvidence: async () => "evidence-1",
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({ taskId: "task-1" }),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: async () => ({
    id: "task-1",
    market: "us",
    channel: "telegram",
    subjectHash: "subject-1",
    traceId: "trace-1",
    assignment: "score these companies",
  }),
}));
vi.mock("@agent/lib/orchestration/judge", () => ({
  // Everything goes out; with the relation question timed out, it goes out marked.
  judgeResult: async (input: { readonly claims: readonly WorkerClaim[] }) => ({
    action: "deliver",
    verdict: "pass",
    kept: input.claims,
    hedged: [],
    droppedCount: 0,
    marked: seen.marked,
    incomplete: false,
  }),
}));

const { checkChild } = await import("@agent/lib/compute/fan-out/steps");

function check() {
  return checkChild(
    // SAFETY: the step reads the session's auth and its call id, which the fakes above answer.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The two parts the step reads.
    {
      session: { auth: {} },
      callId: "call-1",
    } as never as WorkflowStepToolContext,
    {
      path: "items/acme.txt",
      position: 1,
      fields: [{ name: "team", kind: "score", min: 1, max: 5, quote: true }],
      answer: {
        answers: [
          {
            field: "team",
            value: "4",
            quote: "two founders who built payments at scale",
            why: "a strong team",
          },
        ],
        instruction_seen: "",
        could_not_read: false,
      },
      words: "Acme has two founders who built payments at scale.",
      rescored: false,
      flagged: [],
    }
  );
}

describe("a fan-out field the judge weighed (finding 209)", () => {
  it("stands when the judge checked it", async () => {
    seen.marked = false;
    const outcome = await check();
    expect(outcome.values.team).not.toBeNull();
    expect(outcome.held.team).toBeUndefined();
  });

  it("is held when the judge could not check it", async () => {
    seen.marked = true;
    const outcome = await check();
    expect(outcome.values.team).toBeNull();
    expect(outcome.held.team).toBe("judge");
  });
});
