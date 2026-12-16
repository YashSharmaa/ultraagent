/**
 * OWN199: a web address in what they asked is no list of alternatives. The rebuilt facts rule
 * refuses, before any question, a fact that mentions an alternative of their request, read broadly;
 * it read "https://lumiere-11.example/rooms" as "lumiere-11 example or rooms" and "…/menu or
 * https://tavo-18.example/menu" as "menu or https", so "Hotel Lumiere has rooms from €120 a night"
 * and "Rangi Rangi's menu has a vegetarian tasting thali" were refused under their own pick, nothing
 * was asked, and the job said "I haven't named a pick" (e2e-async's 18 and SXS2-P2-11 on the final
 * gate). A fact names a name in its own words, never by a link alone (`mentions`), so a request's
 * links set nothing against an option either. A rival they name in words is still one, links or
 * not. Made-up places and prices.
 */
import { describe, expect, it } from "vitest";
import { factsToAskAbout } from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { carefulReader, settleCarefully } from "./careful-reader";

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

function picked(choice: string, facts: readonly string[]): WorkerReport {
  return {
    claims: facts.map((text, at) => ({ text, evidence: [`r${String(at)}`] })),
    could_not_check: [],
    pick: { choice, reason: "Best fit.", rests_on: [0] },
  };
}

function settle(report: WorkerReport, request: string) {
  const facts = report.claims.map(({ text }) => text);
  const evidence = facts.map((text, at) => page(`r${String(at)}`, text));
  return settleCarefully({
    report,
    stood: new Set(facts),
    unconfirmed: new Set(),
    evidence,
    request,
    about: carefulReader(report, request, evidence),
  })?.pick;
}

const rangi =
  "Rangi Rangi's menu has a vegetarian tasting thali at ₹1,150 for two.";
const tavo = "Tavo's kitchen serves a vegetarian thali at ₹1,400 for two.";
const lumiere = "Hotel Lumiere has rooms from €120 a night.";

describe("a web address in their request sets no alternative against an option (OWN199)", () => {
  it("asks about, and lends, the pick's own fact where they linked two pages with 'or'", () => {
    const request =
      "A vegetarian dinner for two in Indiranagar under ₹2,000: which one should we book? https://rangi-18.example/menu or https://tavo-18.example/menu";
    const report = picked("Rangi Rangi - Indiranagar", [rangi, tavo]);
    expect(
      factsToAskAbout({ report, request }).map(({ fact }) => fact)
    ).toEqual([rangi]);
    const pick = settle(report, request);
    expect(pick).not.toBe("unsettled");
    expect(pick === "unsettled" ? undefined : pick?.choice).toBe("Rangi Rangi");
    expect(pick === "unsettled" ? undefined : pick?.reason).toContain("₹1,150");
  });

  it("asks about, and lends, a fact whose words a link's path also has", () => {
    const request =
      "Which hotel near the Louvre should I book for two nights? https://lumiere-11.example/rooms";
    const report = picked("Hotel Lumiere – Deluxe King", [lumiere]);
    expect(
      factsToAskAbout({ report, request }).map(({ fact }) => fact)
    ).toEqual([lumiere]);
    const pick = settle(report, request);
    expect(pick === "unsettled" ? undefined : pick?.choice).toBe(
      "Hotel Lumiere"
    );
  });

  it.each([
    "Should we book Tavo or Rangi Rangi? https://tavo-18.example/menu",
    "Tavo or Rangi Rangi (https://rangi-18.example/menu), which one?",
  ])(
    "still refuses a fact naming a rival they named in words: %s",
    (request) => {
      const report: WorkerReport = {
        ...picked("Rangi Rangi", [tavo]),
        pick: { choice: "Rangi Rangi", reason: "Best fit.", rests_on: [0] },
      };
      expect(factsToAskAbout({ report, request })).toEqual([]);
      expect(settle(report, request)).toBe("unsettled");
    }
  );
});
