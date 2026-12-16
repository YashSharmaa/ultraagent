/**
 * What nothing read could confirm sits under ONE marker in a full answer too (AZ3, DDD3; RPL33).
 * The replay of 3 December, S19 (GST on export invoices): a deep answer's part said each unconfirmed
 * fact with a marker of its own, five "I couldn't double-check this part a second way" lines in a
 * row, where the short answer says several under "I couldn't double-check these parts a second
 * way, so take them as my best reading:". Made-up words; the composer is scripted.
 */
import { describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import type { TaskRow } from "@db/services/tasks";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});
const opener = "Here's what the export rules say for your invoices.";
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      llm: {
        complete: () => Promise.resolve({ finishReason: "stop", text: opener }),
      },
    }),
  },
}));
vi.mock("@agent/lib/registry/call", () => ({
  callPrompts: () => Promise.resolve(seedSnapshot(promptSeeds).view()),
}));
vi.mock("@agent/lib/messaging/group-calls", () => ({
  heldAsGroup: () => Promise.resolve(false),
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { fullWords } = await import("@agent/lib/orchestration/full-answer");

/** A task's row with only the fields the full answer reads set. */
function rowOf(fields: Partial<TaskRow>): TaskRow {
  // SAFETY: only the fields the full answer reads are set; the rest are never read here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial row for an answer.
  return {
    id: "root",
    kind: "research",
    label: "Kyoto weekend and Delaware filing",
    request:
      "Two things: plan a weekend in Kyoto, and find the cheapest way to register a company in Delaware",
    market: "us",
    userId: "user",
    conversationId: "conversation",
    subjectHash: "subject",
    traceId: "0".repeat(32),
    stopReason: null,
    ...fields,
  } as TaskRow;
}

const hedged = [
  "An export of services needs the payment in convertible foreign exchange.",
  "The place of supply is the recipient's location for most software services.",
  "Arranging another party's supply is an intermediary service.",
];

function worker(doubts: readonly string[]) {
  return rowOf({
    id: "rules",
    label: "Export invoice rules",
    judged: {
      kept: [
        {
          text: "A letter of undertaking lets you export without paying IGST.",
          evidence: ["e1"],
        },
      ],
      hedged: doubts.map((text, at) => ({
        text,
        evidence: [`h${String(at)}`],
      })),
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
    },
  });
}

async function said(doubts: readonly string[]) {
  const words = await fullWords({
    plane: controlPlane,
    root: rowOf({}),
    workers: [worker(doubts)],
    planned: false,
    evidence: new Map(),
    gap: undefined,
    notes: [],
    withPage: false,
    partStopped: false,
  });
  return words?.text ?? "";
}

describe("what nothing read could confirm, in a full answer (RPL33)", () => {
  it("says several under one marker, each on a line of its own", async () => {
    const text = await said(hedged);
    expect(text.match(/couldn't double-check/gu)).toHaveLength(1);
    expect(text).toContain(
      "I couldn't double-check these parts a second way, so take them as my best reading:"
    );
    for (const doubt of hedged) expect(text).toContain(`• ${doubt}`);
    expect(text).toContain("A letter of undertaking");
  });

  it("says one on the marker's own line", async () => {
    const [one = ""] = hedged;
    const text = await said([one]);
    expect(text).toContain(
      `I couldn't double-check this part a second way: ${one}`
    );
    expect(text.match(/couldn't double-check/gu)).toHaveLength(1);
  });
});
