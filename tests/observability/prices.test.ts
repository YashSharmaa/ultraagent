/**
 * Every price is dated and right, and a stale one is loud (observability plan 3.3.3, R4).
 * Each fixture is priced through the adapter's own `pricing`, as the meter prices a call.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { priceBooks } from "@compose/prices";
import { costs } from "@config/costs";
import { priceReviewDaysLeft } from "@core/control-plane/costs";
import type { CallUsage } from "@core/ports/common";
import {
  openaiDecisionPrice,
  openaiModelPrice,
  openaiPriceBook,
} from "@adapters/llm/openai/prices";
import {
  imageModel,
  openaiImagePrice,
} from "@adapters/image/openai-image/port";

function pricingOf(id: string) {
  const definition = adapterRegistry.find((entry) => entry.id === id);
  if (!definition?.pricing) throw new Error(`${id} has no pricing`);
  return definition.pricing;
}

const terra = (inputTokens: number, extra: Partial<CallUsage> = {}) =>
  ({
    kind: "model",
    model: "gpt-6.1-terra",
    state: "finished",
    inputTokens,
    cachedInputTokens: 0,
    outputTokens: 1000,
    ...extra,
  }) satisfies CallUsage;

describe("the price of every call", () => {
  it("doubles input and cached input and adds half to output past 272K input tokens", () => {
    // $1 in, $0.05 cached, $5 out per million at standard length.
    expect(openaiModelPrice(terra(272_000))).toBe(272_000 * 1 + 1000 * 5);
    const long = terra(272_001, { cachedInputTokens: 100_000 });
    expect(openaiModelPrice(long)).toBe(
      Math.ceil(2 * (172_001 * 1 + 100_000 * 0.05) + 1.5 * 1000 * 5)
    );
  });

  it("charges Flex and Batch at half the standard rate", () => {
    const standard = openaiModelPrice(terra(10_000));
    expect(openaiModelPrice(terra(10_000, { serviceTier: "flex" }))).toBe(
      Math.ceil((standard ?? 0) / 2)
    );
    expect(openaiModelPrice(terra(10_000, { serviceTier: "batch" }))).toBe(
      Math.ceil((standard ?? 0) / 2)
    );
  });

  it("adds 10% on a regional endpoint for a model released on or after 2026-03-05", () => {
    const usage = terra(10_000);
    expect(openaiModelPrice(usage, { regional: true })).toBe(16_500);
    // Every call goes to the global host today, so the uplift is off.
    expect(pricingOf("openai")(usage)).toBe(10_000 + 5000);
  });

  it("charges nothing for Decisions' output", () => {
    expect(
      openaiDecisionPrice({
        inputTokens: 1_000_000,
        cachedInputTokens: 0,
      })
    ).toBe(100_000);
    expect(openaiDecisionPrice({ inputTokens: 1000 })).toBe(100);
  });

  it("prices a photo edit's image input at $8 a million, and a drawing's text at $5", () => {
    const usage = {
      kind: "image",
      model: imageModel,
      state: "finished",
      inputTokens: 1_000_000,
      outputTokens: 0,
    } satisfies CallUsage;
    expect(openaiImagePrice(usage, { imageInputTokens: 1_000_000 })).toBe(
      8_000_000
    );
    expect(openaiImagePrice(usage)).toBe(5_000_000);
  });

  it("prices Jev at $0.042 a million input tokens, with output free", () => {
    expect(
      pricingOf("typesafe")({
        kind: "model",
        state: "finished",
        inputTokens: 1_000_000,
        outputTokens: 5_000_000,
      })
    ).toBe(42_000);
  });

  it("prices Brave at $5 per 1,000, and transcription at $0.0045 a minute", () => {
    expect(
      pricingOf("brave")({ kind: "search", state: "finished", calls: 1000 })
    ).toBe(5_000_000);
    expect(
      pricingOf("openai-transcribe")({
        kind: "transcribe",
        model: "gpt-transcribe",
        state: "finished",
        audioSeconds: 60,
      })
    ).toBe(4500);
  });

  it("prices the in-region stacks no market uses yet, so moving one is never blind", () => {
    const claude = {
      kind: "model",
      state: "finished",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    } as const;
    // Sonnet 5.5 is $2 in and $10 out; Bedrock's Sydney endpoint adds 10%.
    expect(
      pricingOf("bedrock-anthropic-au")({
        ...claude,
        model: "au.anthropic.claude-sonnet-5-5",
      })
    ).toBe(13_200_000);
    expect(
      pricingOf("azure-openai-au")({ ...claude, model: "gpt-5.6-sol" })
    ).toBe(24_000_000);
  });

  it("prices OpenRouter's models at their list, and has no price for one it does not send", () => {
    const claude = {
      kind: "model",
      state: "finished",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    } as const;
    // Sonnet 5.5 on OpenRouter's list is $2 in and $10 out; its answers say what they cost, and
    // the ledger takes that figure where one came (ORA4).
    expect(
      pricingOf("openrouter")({
        ...claude,
        model: "anthropic/claude-sonnet-5.5",
      })
    ).toBe(12_000_000);
    expect(
      pricingOf("openrouter")({ ...claude, model: "openrouter/auto" })
    ).toBeUndefined();
    expect(priceBooks.openrouter.readOn).toBe("2026-11-13");
  });
});

describe("a stale price is loud", () => {
  const read = Date.parse("2026-11-10T12:00:00Z");
  const dayMs = 86_400_000;

  it("counts down to a table's review, and reaches zero once it was read 30 days ago", () => {
    const book = { readOn: "2026-11-10", validUntil: {} };
    expect(priceReviewDaysLeft(book, costs.priceReviewDays, read)).toBe(30);
    expect(
      priceReviewDaysLeft(book, costs.priceReviewDays, read + 31 * dayMs)
    ).toBeLessThanOrEqual(0);
  });

  it("reaches zero for OpenAI's table once Sol 5.6's promotion has ended", () => {
    expect(
      priceReviewDaysLeft(openaiPriceBook, costs.priceReviewDays, read)
    ).toBe(20);
    expect(
      priceReviewDaysLeft(
        openaiPriceBook,
        costs.priceReviewDays,
        Date.parse("2026-12-01T00:00:00Z")
      )
    ).toBeLessThanOrEqual(0);
  });

  // The voice adapter prices each call from its own dated rates, so it is metered (limits-env-4).
  it("meters voice on ElevenLabs from the adapter's own rates", () => {
    expect(costs.adapters["elevenlabs-voice"]?.basis).toBe("metered");
    expect(Object.hasOwn(priceBooks, "elevenlabs-voice")).toBe(true);
  });

  it("dates every table a metered adapter prices from", () => {
    const undated = Object.entries(costs.adapters)
      .filter(([, cost]) => cost.basis === "metered")
      .map(([id]) => id)
      .filter((id) => !Object.hasOwn(priceBooks, id));
    expect(undated).toEqual([]);
  });
});
