/**
 * A finding with a source that was read is judged against that source (QC5). A research worker's
 * claim that writes the address of a page it read, while citing only a search listing or nothing,
 * was read against the listing's snippet, or against the first six records of the job, and went
 * on the page under "What I couldn't confirm" though the page said it. A page it names by its
 * address, and read, now backs it; one that cites nothing is shown the records that hold its names
 * and numbers first. Only the order and the pages read change: nothing unread ever backs a claim.
 * Made-up sites, in several languages and subjects.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerClaim } from "../../orchestration/report";
import { backingOf, claimInput, evidenceShown } from "../questions";

const search = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "search",
  source: "web_search",
  text,
});
const page = (id: string, url: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url,
  text,
});

const noise = Array.from({ length: 8 }, (_, at) =>
  search(
    `s${String(at)}`,
    `Results for a nearby question, number ${String(at)}: listings and snippets.`
  )
);
const vatPage = page(
  "p-vat",
  "https://agencia.example.es/iva/tipos",
  "Tipos de IVA en España. El tipo general es del 21 %. El tipo reducido es del 10 %."
);
const penaltyPage = page(
  "p-penalty",
  "https://www.revenue.example.gov/instructions/form-88",
  "Penalties. A penalty of 12,500 applies for each late or incomplete Form 88."
);
const visaPage = page(
  "p-visa",
  "https://immigration.example.jp/en/visa/business",
  "Short-term business visitors may stay up to 90 days."
);
const evidence = [...noise, vatPage, penaltyPage, visaPage];

const claim = (text: string, ...cites: string[]): WorkerClaim => ({
  text,
  evidence: cites,
});

describe("what backs a claim (QC5)", () => {
  it("adds a read page the claim names by its address to what it cites", () => {
    const backing = backingOf(
      claim(
        "The late filing penalty is 12,500 per form: https://revenue.example.gov/instructions/form-88.",
        "s2"
      ),
      evidence
    );
    expect(backing.map(({ id }) => id)).toEqual(["s2", "p-penalty"]);
  });

  it("never adds an address that was not read", () => {
    const backing = backingOf(
      claim(
        "Visitors may stay 90 days: https://immigration.example.jp/en/visa/transit",
        "s1"
      ),
      evidence
    );
    expect(backing.map(({ id }) => id)).toEqual(["s1"]);
  });

  it("shows a claim that cites nothing the records that hold its names and numbers, first", () => {
    const shown = evidenceShown(
      claim("En España el IVA general es del 21 %."),
      evidence
    ).map(({ item }) => item.id);
    expect(shown).toHaveLength(6);
    expect(shown[0]).toBe("p-vat");
    const named = evidenceShown(
      claim(
        "Business visitors can stay up to 90 days (https://immigration.example.jp/en/visa/business)."
      ),
      evidence
    ).map(({ item }) => item.id);
    expect(named[0]).toBe("p-visa");
  });

  it("puts that page in what the judge is asked about", () => {
    const [, asked] = claimInput(seedPrompts, {
      request: "What is the VAT rate in Spain?",
      claim: claim("En España el IVA general es del 21 %."),
      evidence,
    });
    expect(JSON.stringify(asked)).toContain("El tipo general es del 21 %");
  });

  it("keeps a claim that cites a page and names none exactly as it was", () => {
    expect(
      backingOf(claim("The reduced rate is 10 %.", "p-vat"), evidence).map(
        ({ id }) => id
      )
    ).toEqual(["p-vat"]);
    // Everything is still everything for one that cites nothing: only its order changes.
    expect(backingOf(claim("Something else entirely."), evidence)).toHaveLength(
      evidence.length
    );
  });
});
