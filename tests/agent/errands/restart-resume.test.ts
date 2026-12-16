/**
 * Finding 41 (cold audit, 2026-11-18): starting a browser errand again ("try again", "keep going")
 * built its new job from the plan alone. Where the last try may have pressed a commit button, the
 * new job was not told, and could press it again. It now carries `resumeNote`, as a worker taken up
 * after a crash does (NL2). Nothing about when anyone is asked changes.
 */
import { describe, expect, it, vi } from "vitest";
import type { db } from "@db";
import type { createTask } from "@db/services/tasks";
import type * as Errands from "@db/services/errands";
import type { Ctl } from "@core/ports/common";

interface State {
  assignments: string[];
  /** What each new job was vouched for and what its errand's plan leaves out (SCP3). */
  created: {
    vouchedHosts: readonly string[] | undefined;
    leftOut: readonly string[] | undefined;
  }[];
}
const state = vi.hoisted((): State => ({ assignments: [], created: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }), latest: { plane } },
      // The day the meter holds a person to: the market's, for these people (PRG212, PRG214).
      spendFor: (market: string) => plane.markets[market]?.spend,
    },
  };
});
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/errands", async (importOriginal) => ({
  // The store's own reader of a plan's words by their pieces, as it is: pure (registry batch 7b).
  planWordsOf: (await importOriginal<typeof Errands>()).planWordsOf,
  readErrand: async () => ({
    id: "errand-1",
    market: "us",
    conversationId: "conversation-1",
    userId: "user-1",
    channel: "telegram",
    subjectHash: "a".repeat(32),
    originMessageId: null,
    sourceId: "task-1",
    label: "Table for two",
    plan: {
      kind: "browser",
      label: "Table for two",
      request: "Book a table for two on Saturday",
      assignment: "Book a table for two at Sample Bistro on Saturday.",
      // Its words by their pieces, as the job's row kept them (registry batch 7b, PRG238).
      asked: [{ framed: "person", words: "Book a table for two on Saturday" }],
      told: [
        {
          framed: "model",
          words: "Book a table for two at Sample Bistro on Saturday.",
        },
      ],
      vouchedHosts: ["bistro.example"],
    },
  }),
}));
vi.mock("@db/services/tasks", () => ({
  evidenceOfTask: async () => [
    {
      id: "press-1",
      kind: "tool_result",
      source: "browser_act",
      text: 'Pressed "Confirm booking" on bistro.example once, after they said yes. The page showed a total of $20.00.',
    },
  ],
  // What the new job is told, as its row keeps it in plain text (registry batch 7b, PRG238).
  createTask: async (
    _database: typeof db,
    input: Pick<
      Parameters<typeof createTask>[1],
      "prompts" | "told" | "vouchedHosts" | "errand"
    >
  ) => {
    const { piecesText } = await import("@core/orchestration/job-words");
    state.assignments.push(piecesText(input.prompts, input.told));
    state.created.push({
      vouchedHosts: input.vouchedHosts,
      leftOut: input.errand?.plan.leftOut,
    });
    return { outcome: "refused" };
  },
}));

const { restartErrand } = await import("@agent/lib/errands/restart");

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const stack: Parameters<typeof restartErrand>[0]["stack"] =
  // SAFETY: a restart reads only authorize and available of the stack before it creates a task.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the two it reads.
  {
    authorize: async () => ({ outcome: "allow", reasons: [] }),
    available: async () => true,
  } as never;

describe("a browser errand started again", () => {
  it("is told an earlier press may have gone through, and presses nothing that commits", async () => {
    await restartErrand({
      errandId: "errand-1",
      how: "restart",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      stack,
      ctl,
      key: "k",
    });
    expect(state.assignments).toHaveLength(1);
    expect(state.assignments[0]).toContain(
      'It may have pressed "Confirm booking" on bistro.example'
    );
    expect(state.assignments[0]).toContain(
      "Nothing that commits them is pressed in this job again"
    );
  });
});

describe("a held document's remake (SCP3)", () => {
  it("leaves out the site it was asked to, never vouched for, and keeps it on the errand's plan", async () => {
    state.created.length = 0;
    await restartErrand({
      errandId: "errand-1",
      how: "restart",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      stack,
      ctl,
      key: "k-remake",
      leaveOut: ["bistro.example"],
    });
    expect(state.created).toEqual([
      { vouchedHosts: [], leftOut: ["bistro.example"] },
    ]);
  });

  it("leaves nothing out of a plain restart", async () => {
    state.created.length = 0;
    await restartErrand({
      errandId: "errand-1",
      how: "restart",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      stack,
      ctl,
      key: "k-plain",
    });
    expect(state.created).toEqual([
      { vouchedHosts: ["bistro.example"], leftOut: undefined },
    ]);
  });
});
