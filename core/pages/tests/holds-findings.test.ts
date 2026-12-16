/**
 * Why the acceptance run's research (06, 2026-11-26) went as a PDF, not its hosted page: the page's
 * check read each finding as the worker typed it, link markup and all, while the page shows a
 * link's label and takes its address to the sources. A finding that opened with a link was never
 * found, so every such job fell back. The run's own first finding; made-up evidence otherwise.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem } from "../../orchestration/report";
import { assemblePage } from "../assemble";
import { pageHoldsEvery, researchPageRequest } from "../research";

const evidence: EvidenceItem[] = [
  {
    id: "e1",
    kind: "page",
    source: "web_fetch",
    url: "https://www.granola.ai/pricing",
    text: "Granola pricing",
  },
  {
    id: "e2",
    kind: "page",
    source: "web_fetch",
    url: "https://fireflies.example/pricing",
    text: "Fireflies pricing",
  },
];

const kept = [
  {
    text: "[Granola pricing](https://www.granola.ai/pricing): Basic $0, Business $14 per seat a month, Enterprise $35.",
    evidence: ["e1"],
  },
  {
    text: "Fireflies Pro needs Enterprise for auto-delete.",
    evidence: ["e2"],
  },
];

const leftOff = { email: "[email left off]", number: "[number left off]" };

function made(claims: typeof kept) {
  const request = researchPageRequest({
    title: "Granola, Otter and Fireflies comparison",
    request: "Compare Granola, Otter and Fireflies for a 10-person startup.",
    kept: claims,
    hedged: [],
    couldNotCheck: [],
    evidence,
    unchecked: false,
    words: {
      found: "What I found",
      compared: "What I compared",
      doubted:
        "I couldn't double-check these a second way, so take them as my best reading:",
      gap: "I couldn't find out: {{gap}}.",
      asked: "What you asked",
      checkedNote: "Checked.",
      uncheckedNote: "Not checked.",
    },
  });
  const page = assemblePage(request, {
    checkedAt: 0,
    until: 1,
    madeBy: "m",
    seen: new Map(),
    leftOff,
  });
  return { request, page };
}

const plain = (text: string) =>
  text.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "");

describe("the research page holds every finding as it shows them (acceptance scenario 06)", () => {
  it("finds a finding that opens with a link, which the old check never did", () => {
    const { request, page } = made(kept);
    // The check as it stood: the finding's first 40 letters as typed, markup and all.
    const json = plain(JSON.stringify(page));
    expect(
      kept.every((claim) => json.includes(plain(claim.text).slice(0, 40)))
    ).toBe(false);
    expect(pageHoldsEvery(request, page, kept, leftOff)).toBe(true);
  });

  it("still finds a page short of a finding wanting", () => {
    const { request, page } = made(kept.slice(1));
    expect(pageHoldsEvery(request, page, kept, leftOff)).toBe(false);
  });
});
