/**
 * A part they stopped is not said again (RPL4, the replay of 3 December, S06): "Two things: plan a
 * Tokyo trip ... and find the cheapest way to set up a US LLC", then "cancel the Tokyo one". The
 * Tokyo part stopped and its findings were left out, but the answer's opener is composed from their
 * whole message, so it still began "Here's a four-day Tokyo plan and ...". With a part stopped at
 * their word, the message goes without the composed opener: what stood speaks for itself. Made-up
 * words; the composer is scripted.
 */
import { describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import type { TaskRow } from "@db/services/tasks";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});
const opener = "Here's a weekend in Kyoto and the cheapest Delaware filing.";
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

const filing = rowOf({
  id: "filing",
  label: "Delaware filing",
  judged: {
    kept: [
      {
        text: "The cheapest Delaware filing is the state's own form, at the state fee.",
        evidence: ["e1"],
      },
    ],
    hedged: [],
    marked: false,
    incomplete: false,
    couldNotCheck: [],
    honest: false,
  },
});

async function said(partStopped: boolean) {
  const words = await fullWords({
    plane: controlPlane,
    root: rowOf({}),
    workers: [filing],
    planned: false,
    evidence: new Map(),
    gap: undefined,
    notes: [],
    withPage: false,
    partStopped,
  });
  return words?.text ?? "";
}

describe("a part they stopped is not said again (RPL4)", () => {
  it("opens with the composed line while every part stands", async () => {
    expect(await said(false)).toContain(opener);
  });

  it("goes without the composed opener once a part was stopped at their word", async () => {
    const text = await said(true);
    expect(text).not.toContain("Kyoto");
    expect(text).toContain("The cheapest Delaware filing");
  });
});
