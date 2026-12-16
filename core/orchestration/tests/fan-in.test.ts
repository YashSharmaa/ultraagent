/**
 * Beside a page (RV-1, RV-10; acceptance tests 4 and 5): a sources line when they asked for
 * sources, from the kept claims' own evidence addresses and never invented, and the first thing it
 * could not check; the one bubble beside a page may become two for either, inside the cap of two
 * bubbles of 30 words.
 */
import { describe, expect, it } from "vitest";
import { answerAsAsked, bubblesBesidePage, handBackBubbles } from "../fan-in";
import { sourcesOfClaims } from "../report";
import type { EvidenceItem } from "../report";

/** The founders' shape, as `bubbleCap` in the settings gives it (FRS1). */
const bubbleCap = { bubbleWords: 30, bubbles: 2, composeWords: 55 };

const request =
  "Compare the 5 best business bank accounts for a small software company in India that bills US clients. Give me a table with sources and your one pick.";

// A research worker's claims name their pages by evidence id, not as links in their text.
const claims = [
  { text: "Wise Business charges 0.43% FX on USD to INR.", evidence: ["e1"] },
  {
    text: "Brightwire charges up to 2% to withdraw to an Indian bank.",
    evidence: ["e2", "e9"],
  },
  { text: "HDFC's current account costs ₹1,500 a month.", evidence: ["e3"] },
  { text: "ICICI has no FX markup on its startup account.", evidence: ["e4"] },
];

const evidence: EvidenceItem[] = [
  {
    id: "e1",
    kind: "page",
    source: "web_fetch",
    url: "https://wise.com/in/business/pricing#fees",
    text: "Pricing",
  },
  {
    id: "e2",
    kind: "page",
    source: "web_fetch",
    url: "https://www.payoneer.com/fees/",
    text: "Fees",
  },
  { id: "e9", kind: "search", source: "web_search", text: "results" },
  {
    id: "e3",
    kind: "page",
    source: "web_fetch",
    url: "https://www.hdfcbank.com/sme/current-account",
    text: "HDFC",
  },
  {
    id: "e4",
    kind: "page",
    source: "web_fetch",
    url: "https://www.icicibank.com/startup",
    text: "ICICI",
  },
  // Read, but no kept claim stands on it.
  {
    id: "e5",
    kind: "page",
    source: "web_fetch",
    url: "https://axisbank.example/unused",
    text: "Axis",
  },
  // A page no web address names.
  { id: "e6", kind: "page", source: "web_fetch", url: "file:///x", text: "x" },
];

describe("a sources line from the claims' own evidence (RV-1)", () => {
  it("names the pages the kept claims cite, each once, in their order, never one nobody cited", () => {
    expect(sourcesOfClaims(claims, evidence)).toEqual([
      "https://wise.com/in/business/pricing",
      "https://www.payoneer.com/fees/",
      "https://www.hdfcbank.com/sme/current-account",
      "https://www.icicibank.com/startup",
    ]);
    expect(
      sourcesOfClaims(
        [{ text: "x", evidence: ["e5", "e6", "nope"] }],
        evidence.filter(({ id }) => id !== "e5")
      )
    ).toEqual([]);
  });

  it("puts them under the answer when they asked for sources and the claims' text gives none", () => {
    // "for its 0.43%" of a claim's "charges 0.43%": other words ahead of the figure, so the line
    // goes on the reading's clear yes (figr5), as it does here.
    const written = "My pick: Wise Business, for its 0.43% FX on USD to INR.";
    const text = answerAsAsked({
      written,
      stood: [request, ...claims.map(({ text: said }) => said)],
      claims,
      fallback: claims.map(({ text: said }) => said).join("\n"),
      request,
      sources: sourcesOfClaims(claims, evidence),
      read: new Set([written]),
    });
    expect(text).toBe(
      "My pick: Wise Business, for its 0.43% FX on USD to INR.\nSources: https://wise.com/in/business/pricing https://www.payoneer.com/fees/ https://www.hdfcbank.com/sme/current-account"
    );
  });

  it("adds no sources line they did not ask for", () => {
    const asked = "which has the lowest fx?";
    expect(
      answerAsAsked({
        written: "Wise has the lowest FX, at 0.43%.",
        stood: [asked, ...claims.map(({ text: said }) => said)],
        claims,
        fallback: "",
        request: asked,
        sources: sourcesOfClaims(claims, evidence),
        // A rephrase of a kept figure, said on the decision layer's clear yes (OWN186).
        read: new Set(["Wise has the lowest FX, at 0.43%."]),
      })
    ).toBe("Wise has the lowest FX, at 0.43%.");
  });

  it("keeps no pick a model wrote, and adds none, where code said the worker's pick already (RPK5)", () => {
    // A model's words that do not hold, opening on a pick of its own: never put ahead of the lead.
    const text = answerAsAsked({
      written: "My pick: HDFC, at 0.1% FX.\nMore.",
      stood: [request, ...claims.map(({ text: said }) => said)],
      claims,
      fallback: "Brightwire charges up to 2% to withdraw.",
      request,
      pick: "My pick: HDFC.",
      sources: [],
      pickSaid: true,
    });
    expect(text).toBe("Brightwire charges up to 2% to withdraw.");
  });
});

describe("the bubbles beside a page (RV-1, RV-10)", () => {
  it("is one bubble, and two when they asked for sources or there is a gap to say", () => {
    expect(
      bubblesBesidePage({ request: "cheapest LLC route?", gap: false })
    ).toBe(1);
    expect(bubblesBesidePage({ request, gap: false })).toBe(2);
    expect(
      bubblesBesidePage({ request: "cheapest LLC route?", gap: true })
    ).toBe(2);
    // Never more than the founders' shape holds.
    expect(bubblesBesidePage({ request, gap: true })).toBeLessThanOrEqual(
      bubbleCap.bubbles
    );
  });

  it("keeps the sources line in the second bubble, inside 30 words each", () => {
    const why =
      "My pick: Wise Business, for its 0.43% FX on USD to INR, the lowest of the five, with no monthly fee and a USD account in your name.\nSources: https://wise.com/in/business/pricing https://www.payoneer.com/fees/ https://www.hdfcbank.com/sme/current-account";
    const { bubbles, overflow } = handBackBubbles({
      why,
      notes: [],
      cap: {
        ...bubbleCap,
        bubbles: bubblesBesidePage({ request, gap: false }),
      },
      answerFirst: false,
    });
    expect(overflow).toBeUndefined();
    expect(bubbles).toHaveLength(2);
    expect(bubbles[1]).toMatch(/^Sources: https:\/\/wise\.com/u);
  });
});

/**
 * Lane P step P2 (decision SXS2-P2-5): the one marker for what nothing read could confirm stays
 * wherever the shape cuts notes, at its own place, the answer cut shorter for it; where even the
 * answer's first piece leaves it no room, that is said, so the caller can take a second bubble.
 */
describe("the marker for what nothing read could confirm is never cut (SXS2-P2-5)", () => {
  const why =
    "Copywriting comes to $750.00 for 10 billable hours at $75.00 an hour, not 12 hours at $85.00, so the printed copywriting line is $270.00 too high.";
  const gap =
    "I couldn't find out: whether the two extra copywriting hours were approved in writing before the work was done, and the supplier's bank details.";
  const marker =
    "I couldn't double-check this a second way, so take it as my best reading.";

  it("keeps the marker ahead of a gap line that will not fit beside it, at its own place", () => {
    const packed = handBackBubbles({
      why,
      notes: [gap, marker],
      cap: bubbleCap,
      answerFirst: false,
      holds: [{ note: marker, cut: true }],
    });
    expect(packed.bubbles.join("\n")).toContain(marker);
    expect(packed.overflow).toContain("the supplier's bank details");
    expect(packed.lost).toBeUndefined();
    // Without it held, the gap line is kept and the marker cut, as the acceptance run's 39 went.
    const before = handBackBubbles({
      why,
      notes: [gap, marker],
      cap: bubbleCap,
      answerFirst: false,
    });
    expect(before.bubbles.join("\n")).not.toContain(marker);
  });

  it("cuts the answer shorter for the marker where nothing holds the rest", () => {
    const longer = `${why} The agreement caps copywriting at 10 hours unless more were approved in writing. The late fee is 1% a month, not 2%.`;
    const packed = handBackBubbles({
      why: longer,
      notes: [marker],
      cap: bubbleCap,
      answerFirst: true,
      holds: [{ note: marker, cut: true }],
    });
    expect(packed.bubbles.join("\n")).toContain(marker);
    expect(packed.bubbles.length).toBeLessThanOrEqual(bubbleCap.bubbles);
    expect(packed.overflow).toContain("The late fee is 1% a month");
  });

  it("says the marker was lost where one bubble cannot hold it beside the answer's first piece", () => {
    const packed = handBackBubbles({
      why,
      notes: [marker],
      cap: { ...bubbleCap, bubbles: 1 },
      answerFirst: false,
      holds: [{ note: marker, cut: true }],
    });
    expect(packed.lost).toBe(true);
    // Two bubbles hold both.
    const widened = handBackBubbles({
      why,
      notes: [marker],
      cap: bubbleCap,
      answerFirst: false,
      holds: [{ note: marker, cut: true }],
    });
    expect(widened.lost).toBeUndefined();
    expect(widened.bubbles.join("\n")).toContain(marker);
  });
});

/**
 * The step's cold check (decision SXS2-P2-10): held ahead of every note, the marker sent a press
 * nothing confirmed to the overflow, which nothing beside a card sends, against TF1. The lines code
 * says whatever else is stay first, in their order, then the marker, ahead of the gap, and the
 * answer is cut shorter for a press as for the marker.
 */
describe("the lines code says whatever else is stay ahead of the marker (SXS2-P2-10)", () => {
  const press =
    'I pressed "Confirm booking" but couldn\'t confirm it went through; it says "Pending". Please check before trying again.';
  const marker =
    "I couldn't double-check this a second way, so take it as my best reading.";
  const pick = "Flight 1, Qantas QF1 at A$1,420, leaves Sydney at 9:05.";
  const lands = "It lands in Singapore at 15:20 local time.";
  const fare =
    "The fare includes one checked bag and a meal, and seats can be chosen for free when you check in online.";
  const gap = "I couldn't find out: whether the fare includes lounge access.";
  const both = [
    { note: press, cut: true as const },
    { note: marker, cut: true as const },
  ];

  for (const answerFirst of [false, true]) {
    it(`says a press nothing confirmed and the marker, the answer cut shorter for both (${answerFirst ? "nothing holds the rest" : "beside a card"})`, () => {
      const why = answerFirst
        ? `${pick}\n${lands}\n${fare}`
        : `${pick}\n${lands}`;
      const packed = handBackBubbles({
        why,
        notes: [press, marker],
        cap: bubbleCap,
        answerFirst,
        holds: both,
      });
      expect(packed.bubbles).toEqual([`${pick}\n${press}`, marker]);
      expect(packed.overflow).toBe(answerFirst ? `${lands} ${fare}` : lands);
      expect(packed.lost).toBeUndefined();
      // Held ahead of every note, as the step had it, the press went to the overflow.
      const markerFirst = handBackBubbles({
        why,
        notes: [press, marker],
        cap: bubbleCap,
        answerFirst,
        holds: [{ note: marker, cut: true }],
      });
      expect(markerFirst.bubbles.join("\n")).toContain(marker);
      expect(markerFirst.overflow).toContain(press);
    });
  }

  it("keeps the press where the answer's first piece leaves no room for the marker too, and says the marker was lost", () => {
    const long =
      "Flight 1 is the Qantas QF1 from Sydney at 9:05 tomorrow morning, A$1,420 in economy with one bag.";
    const packed = handBackBubbles({
      why: `${long}\n${lands}`,
      notes: [press, marker],
      cap: bubbleCap,
      answerFirst: false,
      holds: both,
    });
    expect(packed.bubbles.join("\n")).toContain(press);
    expect(packed.bubbles.join("\n")).not.toContain(marker);
    expect(packed.lost).toBe(true);
  });

  it("keeps the marker ahead of a gap line, each at its own place after the press", () => {
    const packed = handBackBubbles({
      why: `${pick}\n${lands}`,
      notes: [press, gap, marker],
      cap: bubbleCap,
      answerFirst: false,
      holds: both,
    });
    expect(packed.bubbles).toEqual([`${pick}\n${press}`, `${gap} ${marker}`]);
    expect(packed.overflow).toBe(lands);
  });

  it("cuts a long answer shorter for a press nothing confirmed with no marker beside it, where it went behind the rest (TF1)", () => {
    const why = `${pick}\n${lands}\n${fare}`;
    const packed = handBackBubbles({
      why,
      notes: [press],
      cap: bubbleCap,
      answerFirst: true,
      holds: [{ note: press, cut: true }],
    });
    expect(packed.bubbles).toEqual([`${pick}\n${lands}`, press]);
    expect(packed.overflow).toBe(fare);
    // With nothing held, the answer was kept whole and the press went to the overflow.
    const unheld = handBackBubbles({
      why,
      notes: [press],
      cap: bubbleCap,
      answerFirst: true,
    });
    expect(unheld.overflow).toBe(press);
  });
});
