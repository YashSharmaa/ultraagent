/**
 * Two rounds' send-backs meeting in one hand-back (the release tree of v0.33.26): a pick they asked
 * for, with the options read and none named, is owed once (STY24, `choiceOwed` of STY29), and a code
 * job owes its run's reply, from a run on its machine, before it may finish (RPL30, RPL31). Each is
 * read in its own rule, by the job's kind: a code job is never sent back for a pick, whatever its
 * hand-back holds, and any other job is never sent back for a run. Made-up hotels and pages.
 */
import { describe, expect, it } from "vitest";
import { codeRunStartedId, codeSendBack, pickOwedBack } from "../hand-back";
import { codeKind, workerKinds } from "../kinds";
import type { EvidenceItem, WorkerReport } from "../report";

const request =
  "Which of these should I book for two nights in early March? https://www.harbourview.example/goa or https://www.palmgrove.example/stay Pick one.";

const read: readonly EvidenceItem[] = [
  {
    id: "harbour-page",
    kind: "page",
    source: "browser",
    url: "https://www.harbourview.example/goa",
    text: "Harbour View Goa stands on the waterfront, 0.8 km from the beach.",
  },
  {
    id: "palm-page",
    kind: "page",
    source: "browser",
    url: "https://www.palmgrove.example/stay",
    text: "Palm Grove sits on the beach, with a pool and a spa.",
  },
];

/** Both read, set side by side, and no pick named. */
const report: WorkerReport = {
  claims: [
    {
      text: "Harbour View Goa stands on the waterfront, 0.8 km from the beach.",
      evidence: ["harbour-page"],
    },
    {
      text: "Palm Grove sits on the beach, with a pool and a spa.",
      evidence: ["palm-page"],
    },
  ],
  could_not_check: [],
  compared: {
    kind: "stay",
    columns: ["Hotel", "Where"],
    rows: [
      { cells: ["Harbour View Goa", "Waterfront"], claim: 0 },
      { cells: ["Palm Grove", "On the beach"], claim: 1 },
    ],
  },
};

const room = {
  stepLimit: 16,
  stepsUsed: 6,
  budgetMicros: 400_000,
  spentMicros: 100_000,
};

describe("a pick owed and a run owed, one rule each by the job's kind (STY24 with RPL30)", () => {
  it("sends a job that read both options back for the pick, and never for a run", () => {
    expect(
      pickOwedBack({ kind: "browser", evidence: read, report, request, room })
    ).toBe(true);
    expect(
      codeSendBack({
        kind: "browser",
        granted: workerKinds.code.tools,
        evidence: read,
        room,
      })
    ).toBeUndefined();
  });

  it("sends a code job with the same hand-back back for its run, and never for the pick", () => {
    const granted = workerKinds.code.tools;
    expect(
      pickOwedBack({ kind: codeKind, evidence: read, report, request, room })
    ).toBe(false);
    expect(
      codeSendBack({ kind: codeKind, granted, evidence: read, room })
    ).toBe("start");
    const started: EvidenceItem = {
      id: codeRunStartedId,
      kind: "tool_result",
      source: "run_code",
      text: "run_code was called for this job.",
    };
    expect(
      codeSendBack({
        kind: codeKind,
        granted,
        evidence: [...read, started],
        room,
      })
    ).toBe("wait");
    // Its reply came back and nothing ran on its machine: a run is owed, and still no pick.
    expect(
      codeSendBack({
        kind: codeKind,
        granted,
        evidence: read,
        settled: { ownStop: false },
        room,
      })
    ).toBe("run");
    expect(
      pickOwedBack({
        kind: codeKind,
        evidence: [...read, started],
        report,
        request,
        room,
      })
    ).toBe(false);
  });
});
