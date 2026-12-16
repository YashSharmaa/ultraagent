import { describe, expect, it } from "vitest";
import { answerBlocks } from "../long-answer";
import { sourcesOfClaims } from "../../orchestration/report";
import type { EvidenceItem } from "../../orchestration/report";
import { researchReport, wantsAResultFile } from "../report";

/** The plane's own copy for what nothing read could confirm, as the page says it (JN5). */
const unconfirmed = {
  doubted:
    "I couldn't double-check these a second way, so take them as my best reading:",
  gap: "I couldn't find out: {{gap}}.",
};

describe("what is made for someone", () => {
  it("puts only what the judge kept in a report, with the sources the system recorded", () => {
    const { spec, sources } = researchReport({
      title: "Banks",
      request: "compare fees at two banks",
      kept: [{ text: "Bank A charges 5 a month.", evidence: ["e1"] }],
      hedged: [{ text: "Bank B may waive it.", evidence: ["e2"] }],
      couldNotCheck: ["Bank B's overdraft rate"],
      evidence: [
        {
          id: "e1",
          kind: "page",
          source: "web_fetch",
          url: "https://a.example/fees",
          text: "Fees\nA: 5",
        },
        {
          id: "e2",
          kind: "page",
          source: "web_fetch",
          url: "https://b.example",
          text: "B",
        },
        {
          id: "e3",
          kind: "page",
          source: "web_fetch",
          url: "https://never-cited.example",
          text: "x",
        },
      ],
      checkedAt: 0,
      unchecked: false,
      unconfirmed,
    });
    // Each as every form shows a source (PCM19): a bare host is its front page's address.
    expect(sources.map((source) => source.url)).toEqual([
      "https://a.example/fees",
      "https://b.example/",
    ]);
    expect(JSON.stringify(spec)).toContain("Bank A charges 5 a month. [1]");
    expect(JSON.stringify(spec)).not.toContain("never-cited");
    expect(wantsAResultFile([{ text: "short", evidence: [] }])).toBe(false);
    expect(
      wantsAResultFile(
        [
          { text: "a", evidence: [] },
          { text: "b", evidence: [] },
        ],
        2
      )
    ).toBe(true);
  });

  it("turns a long reply into paragraphs and lists, word for word", () => {
    expect(
      answerBlocks("Here it is.\n• one\n• two\n\n1. three\nLast line.")
    ).toEqual([
      { type: "paragraph", text: "Here it is." },
      { type: "bullets", items: ["one", "two"] },
      { type: "bullets", items: ["three"] },
      { type: "paragraph", text: "Last line." },
    ]);
  });
});

// The connections check of 2026-12-02 (PCM19): the made page listed a booking engine's page, whose
// address holds someone's email, by its site's front page, while the document and its PDF listed
// the address whole and the chat's sources line left the site out.
describe("every form lists a source the same way (PCM19)", () => {
  const read: EvidenceItem[] = [
    {
      id: "m1",
      kind: "page",
      source: "web_fetch",
      url: "https://www.tidewell.example/hotels/gtw/overview",
      text: "Goa Tidewell Resort & Spa",
    },
    {
      id: "t1",
      kind: "page",
      source: "browser_snapshot",
      url: "https://www.kaistay.example/booking/asha.rao@example.com/dates",
      text: "Kai Lumiera Resort & Spa, Goa",
    },
  ];
  const kept = [
    { text: "The Tidewell is on the Miramar waterfront.", evidence: ["m1"] },
    { text: "Kai Lumiera lists an outdoor pool.", evidence: ["t1"] },
  ];

  it("the document lists the site's front page, numbered under its claim, and never the address", () => {
    const { spec, sources } = researchReport({
      title: "Goa hotel for two",
      request: "which of these two hotels",
      kept,
      hedged: [],
      couldNotCheck: [],
      evidence: read,
      checkedAt: 0,
      unchecked: false,
      unconfirmed,
    });
    expect(sources).toEqual([
      {
        url: "https://www.tidewell.example/hotels/gtw/overview",
        title: "Goa Tidewell Resort & Spa",
      },
      { url: "https://www.kaistay.example/", title: "kaistay.example" },
    ]);
    expect(JSON.stringify(spec)).toContain(
      "Kai Lumiera lists an outdoor pool. [2]"
    );
    expect(JSON.stringify(spec)).not.toContain("asha");
  });

  it("the chat's sources line lists the same two, in the same form", () => {
    expect(sourcesOfClaims(kept, read)).toEqual([
      "https://www.tidewell.example/hotels/gtw/overview",
      "https://www.kaistay.example/",
    ]);
  });
});
