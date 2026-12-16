import { describe, expect, it } from "vitest";
import {
  changedCriteria,
  fitOf,
  thesisChangeSchema,
  thesisCriteriaSchema,
  thesisSaid,
} from "../thesis";

const thesis = thesisCriteriaSchema.parse({
  stages: ["pre-seed", "seed"],
  sectors: ["b2b saas", "fintech"],
  geographies: ["india", "australia"],
  chequeMin: 100_000,
  chequeMax: 250_000,
  exclude: ["crypto"],
});

const deck = (over: Partial<Parameters<typeof fitOf>[1]>) => ({
  stage: "seed" as const,
  sectors: ["saas"],
  geography: "Bengaluru",
  roundSize: 1_500_000,
  roundCurrency: "USD",
  oneLine: "Invoicing for Indian SMEs",
  ...over,
});

describe("a thesis", () => {
  it("is said back in fixed words from what was kept", () => {
    expect(thesisSaid(thesis)).toBe(
      "Pre-seed and seed; B2B SaaS and fintech; in India and Australia; cheques of $100k to $250k; never crypto."
    );
  });

  it("changes by exactly what was added and dropped", () => {
    const next = changedCriteria(
      thesis,
      thesisChangeSchema.parse({
        addSectors: ["Climate"],
        dropSectors: ["fintech"],
      })
    );
    expect(next.sectors).toEqual(["b2b saas", "climate"]);
    expect(next.stages).toEqual(thesis.stages);
    expect(thesisSaid(next)).toContain("B2B SaaS and climate");
  });
});

describe("a deck against it", () => {
  it("fits when its stage, sector, place and round are all in", () => {
    expect(fitOf(thesis, deck({}))).toEqual(
      expect.objectContaining({
        fit: "fits",
        reason: "seed, SaaS, in Bengaluru and a $1.5M round",
      })
    );
  });

  it("fits partly with one miss, or where the deck does not say", () => {
    expect(fitOf(thesis, deck({ geography: "London" })).fit).toBe("partly");
    expect(fitOf(thesis, deck({ geography: undefined })).reason).toBe(
      "seed, SaaS and a $1.5M round; the deck doesn't say where it is"
    );
  });

  it("is outside with two misses, and outside whatever else when it is something they never do", () => {
    expect(
      fitOf(thesis, deck({ stage: "series-b", geography: "London" })).fit
    ).toBe("outside");
    expect(
      fitOf(thesis, deck({ sectors: ["web3"], oneLine: "A DeFi wallet" }))
    ).toEqual(
      expect.objectContaining({
        fit: "outside",
        reason: "it's crypto, which you never do",
      })
    );
  });

  it("says a round too big for their cheque is a miss", () => {
    expect(fitOf(thesis, deck({ roundSize: 25_000_000 })).reason).toContain(
      "but a $25M round"
    );
  });
});
