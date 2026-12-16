/**
 * STY2: a pick asked between options never vanishes from the lead. A hotel ask on v0.33.23
 * said "My pick: ..." in the chat while its made page led with the first fact
 * found and never stated a pick, and the pick flipped from one night to the next: the worker ranked
 * the two hotels, its ranking settled to nothing, so the lead was empty, and the answer's one-line
 * pick (XB6) was a reply model's choice from every claim, which no page, card or file reads. A
 * ranking that settles to nothing is now said as no pick in every form alike, never left out; a
 * ranking that stands is said as before. Made-up hotels.
 */
import { describe, expect, it } from "vitest";
import { aboutKey, jobLeadForMessage, settleLead } from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { leadWordsFor } from "@tests/helpers/lead-words";

const words = leadWordsFor({
  pickLead: "My pick: {{choice}}.",
  pickUnsettled:
    "I haven't named a pick, because nothing I found backs one over the others.",
});

const request =
  "Which of these should I book for two nights in early March, two adults? https://www.lagoonstay-sty.example/goa/cove or https://www.harbourpoint-sty.example/goa/overview Pick one.";

const evidence: readonly EvidenceItem[] = [
  {
    id: "cove",
    kind: "page",
    source: "web_fetch",
    url: "https://www.lagoonstay-sty.example/goa/cove",
    text: "Lagoon Cove Resort\nLagoon Cove Resort is on Benaulim beach and has an outdoor pool.",
  },
  {
    id: "harbour",
    kind: "page",
    source: "web_fetch",
    url: "https://www.harbourpoint-sty.example/goa/overview",
    text: "Harbour Point Hotel\nHarbour Point Hotel is on the Miramar waterfront, 10 minutes from Panaji.",
  },
];

const claims = [
  {
    text: "Lagoon Cove Resort is on Benaulim beach and has an outdoor pool.",
    evidence: ["cove"],
  },
  {
    text: "Harbour Point Hotel is on the Miramar waterfront, 10 minutes from Panaji.",
    evidence: ["harbour"],
  },
];

const ranked: WorkerReport = {
  claims,
  could_not_check: [],
  ranking: {
    items: [
      {
        option: "Lagoon Cove Resort",
        reason: "for its beachfront location and pool",
        rests_on: [0],
      },
      {
        option: "Harbour Point Hotel",
        reason: "for Panaji sightseeing",
        rests_on: [1],
      },
    ],
  },
};

const settle = (about: ReadonlySet<string>) =>
  settleLead({
    report: ranked,
    stood: new Set(claims.map(({ text }) => text)),
    evidence,
    request,
    about,
  });

describe("a ranking that settles to nothing is said as no pick (STY2)", () => {
  it("says no pick in every form, rather than leaving the lead empty for a model to pick after it", () => {
    // The decision layer lent no fact to either option, so no item of the ranking stands.
    const lead = settle(new Set());
    expect(lead?.pick).toBe("unsettled");
    const message = jobLeadForMessage([lead], words, []);
    expect(message.lines[0]).toBe(
      "I haven't named a pick, because nothing I found backs one over the others."
    );
    expect(message.named).toBe(false);
  });

  it("leads with the ranking, as before, where a fact lent its first item stands", () => {
    const about = new Set([
      aboutKey("Lagoon Cove Resort", claims[0]?.text ?? ""),
    ]);
    const lead = settle(about);
    const lines = jobLeadForMessage([lead], words, []).lines.join("\n");
    expect(lines).toContain("Lagoon Cove Resort");
    expect(lines).not.toContain("I haven't named a pick");
  });
});

describe("a pick asked between options compared, and none named, is said as no pick (STY2)", () => {
  const compared: WorkerReport = {
    claims,
    could_not_check: [],
    compared: {
      kind: "stay",
      columns: ["Hotel", "Where"],
      rows: [
        { cells: ["Lagoon Cove Resort", "Benaulim beach"], claim: 0 },
        { cells: ["Harbour Point Hotel", "Miramar waterfront"], claim: 1 },
      ],
    },
  };
  const lead = (request_: string) =>
    settleLead({
      report: compared,
      stood: new Set(claims.map(({ text }) => text)),
      evidence,
      request: request_,
      about: new Set(),
    });

  it("leads with the line that no pick is named, so no model names one after it", () => {
    expect(lead(request)?.pick).toBe("unsettled");
  });

  it("names nothing new where they asked for no pick", () => {
    expect(
      lead("Tell me about these two hotels in Goa: their beaches and pools.")
        ?.pick
    ).toBeUndefined();
  });
});
