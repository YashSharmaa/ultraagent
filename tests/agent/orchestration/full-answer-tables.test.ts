/**
 * A compared lead's tables in the full answer's message (decision CNX5): every item's table or
 * none, alike. Since DDD2 every planned comparison goes the full way, and the message showed the
 * first item's table as rows and never the others'. The rows a lead's file says for its tables
 * (`jobLeadLines`) are the rows the message says, each table under what it compares. Made-up
 * products and figures; no database and no model: the opener's composer fails, so code's lines
 * are the whole message.
 */
import { describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { SettledLead } from "@core/orchestration/pick";
import type { TaskRow } from "@db/services/tasks";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => {
      throw new Error("no composer here");
    },
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { fullWords } = await import("@agent/lib/orchestration/full-answer");

const lead: SettledLead = {
  compared: true,
  table: {
    caption: "Price",
    columns: ["Option", "Price"],
    rows: [
      ["Granola", "$14 a user a month"],
      ["Fireflies", "$10 a seat a month"],
    ],
  },
  moreTables: [
    {
      caption: "Slack",
      columns: ["Option", "Slack"],
      rows: [
        ["Granola", "Yes"],
        ["Fireflies", "Not found"],
      ],
    },
  ],
};

/** A task's row with only the fields the full answer reads set. */
function rowOf(fields: Partial<TaskRow>): TaskRow {
  // SAFETY: only the fields the full answer reads are set; the rest are never read here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial row for an answer.
  return {
    id: "root",
    kind: "research",
    label: "Granola or Fireflies",
    request: "compare Granola and Fireflies on price and Slack",
    market: "us",
    userId: "user",
    conversationId: "conversation",
    subjectHash: "subject",
    traceId: "0".repeat(32),
    ...fields,
  } as TaskRow;
}

/** A finished job's rows: its root, and one worker whose lead is this. */
function rowsOf(judgedLead: SettledLead) {
  return {
    root: rowOf({}),
    workers: [
      rowOf({
        id: "worker",
        judged: {
          lead: judgedLead,
          kept: [{ text: "Granola connects to Slack.", evidence: ["e1"] }],
          hedged: [],
          marked: false,
          incomplete: false,
          couldNotCheck: [],
          honest: false,
        },
      }),
    ],
  };
}

describe("a compared lead's tables in the message (CNX5)", () => {
  it("says every item's table, each under what it compares, never the first alone", async () => {
    const { root, workers } = rowsOf(lead);
    const said = await fullWords({
      plane: controlPlane,
      root,
      workers,
      planned: false,
      evidence: new Map(),
      gap: undefined,
      notes: [],
      withPage: false,
    });
    const text = said?.text ?? "";
    expect(text).toContain("• Granola · $14 a user a month");
    expect(text).toContain("• Fireflies · Not found");
    expect(text).toContain("Slack:");
  });
});
