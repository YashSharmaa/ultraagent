/**
 * The allow-list, its prices and the cost check (decisions ORA3 and ORA4): every model sent has a
 * price and every price a model, what is refused and why, what a call costs at the list, and how
 * OpenRouter's own figure is taken and counted, from a whole answer or a stream cut anywhere.
 */
import { describe, expect, it } from "vitest";
import type { CallUsage } from "@core/ports/common";
import { chatStream } from "@tests/helpers/fake-openrouter";
import { Charges } from "../charges";
import { allowedModels, modelRefusal } from "../models";
import { hasPrice, openrouterModelPrice } from "../prices";

const usage = (model: string, extra: Partial<CallUsage> = {}): CallUsage => ({
  kind: "model",
  state: "finished",
  model,
  inputTokens: 1_000_000,
  outputTokens: 1_000_000,
  ...extra,
});

describe("the allow-list (ORA3)", () => {
  it("prices every model it may send, and sends every model it prices", () => {
    const allowed = allowedModels();
    expect(allowed.length).toBeGreaterThanOrEqual(12);
    expect(allowed.filter((model) => !hasPrice(model))).toEqual([]);
    expect(
      allowed.filter((model) => modelRefusal(model) !== undefined)
    ).toEqual([]);
  });

  it("covers each family the founders named, at its current best", () => {
    for (const model of [
      "anthropic/claude-opus-5.5",
      "anthropic/claude-sonnet-5.5",
      "anthropic/claude-haiku-5.5",
      // OpenAI's flagship, above Sol (ORA12).
      "openai/gpt-6-astra",
      "openai/gpt-6.1-sol",
      "openai/gpt-6.1-terra",
      "openai/gpt-oss-120b",
      "deepseek/deepseek-v4-pro-0813",
      "moonshotai/kimi-k3.1-pro",
      "z-ai/glm-5.3",
      "qwen/qwen3.8-2.4t-a95b",
    ]) {
      expect(allowedModels()).toContain(model);
    }
  });

  it.each([
    ["anthropic/claude-sonnet-5.5:free", "variant"],
    ["anthropic/claude-sonnet-5.5:online", "variant"],
    ["deepseek/deepseek-v4-pro-0813:nitro", "variant"],
    ["openrouter/auto", "routers"],
    ["openrouter/pareto-code", "routers"],
    ["google/gemini-4-carbon", "Safety Retention"],
    ["anthropic/claude-fable-5.2", "no zero-retention endpoint"],
    ["qwen/qwen3.8-max-prime", "no zero-retention endpoint"],
    ["meta-llama/llama-4-maverick", "not on this adapter's list"],
  ])('refuses "%s", and says why (%s)', (model, why) => {
    expect(modelRefusal(model)).toContain(why);
  });
});

describe("the price of a call (ORA4)", () => {
  it("charges input and output at the list, per million tokens", () => {
    expect(openrouterModelPrice(usage("anthropic/claude-sonnet-5.5"))).toBe(
      12_000_000
    );
    // 100K in at $1 and 1M out at $5, under Terra's long-prompt line.
    expect(
      openrouterModelPrice(
        usage("openai/gpt-6.1-terra", { inputTokens: 100_000 })
      )
    ).toBe(5_100_000);
    expect(openrouterModelPrice(usage("moonshotai/kimi-k3.1-pro"))).toBe(
      8_648_900
    );
  });

  it("charges a long prompt at the list's long-prompt rates, throughout (ORA12)", () => {
    const at = (model: string, inputTokens: number) =>
      openrouterModelPrice(usage(model, { inputTokens, outputTokens: 1000 }));
    // Haiku 5.5 from 100,000 prompt tokens: $0.50 in and $2.50 out, five times its base.
    expect(at("anthropic/claude-haiku-5.5", 99_999)).toBe(10_500);
    expect(at("anthropic/claude-haiku-5.5", 100_000)).toBe(52_500);
    // The GPT-6 family from 272,000: Terra $2 in and $7.50 out, Astra $20 and $75.
    expect(at("openai/gpt-6.1-terra", 271_999)).toBe(276_999);
    expect(at("openai/gpt-6.1-terra", 272_000)).toBe(551_500);
    expect(at("openai/gpt-6-astra", 272_000)).toBe(5_515_000);
    // Cached input at the long cached rate: 200K cached at $0.10, 72K plain at $2.
    expect(
      openrouterModelPrice(
        usage("openai/gpt-6.1-terra", {
          inputTokens: 272_000,
          cachedInputTokens: 200_000,
          outputTokens: 0,
        })
      )
    ).toBe(20_000 + 144_000);
    // Claude Sonnet has no long-prompt price on the list.
    expect(at("anthropic/claude-sonnet-5.5", 900_000)).toBe(1_810_000);
  });

  it("charges cached input and cache writes at their own rates, or the input rate where none is listed", () => {
    // 600K plain at $2, 300K cached at $0.10 and 100K written at $2.50, then 1M out at $10.
    expect(
      openrouterModelPrice(
        usage("anthropic/claude-sonnet-5.5", {
          cachedInputTokens: 300_000,
          cacheWriteTokens: 100_000,
        })
      )
    ).toBe(1_200_000 + 30_000 + 250_000 + 10_000_000);
    // GLM 5.3 lists no write price, so a write costs what input does.
    expect(
      openrouterModelPrice(
        usage("z-ai/glm-5.3", { cacheWriteTokens: 1_000_000 })
      )
    ).toBe(84_000 + 3_600_000);
  });

  it("has no price for a model it does not send, or a call that reported nothing", () => {
    expect(openrouterModelPrice(usage("openrouter/auto"))).toBeUndefined();
    expect(
      openrouterModelPrice({
        kind: "model",
        state: "finished",
        model: "anthropic/claude-sonnet-5.5",
      })
    ).toBeUndefined();
  });
});

const answer = (id: string, cost: number) => ({
  id,
  usage: { prompt_tokens: 1000, completion_tokens: 100, cost },
});
const finished = (id: string) =>
  usage("anthropic/claude-sonnet-5.5", {
    inputTokens: 1000,
    outputTokens: 100,
    providerResponseId: id,
  });

describe("OpenRouter's own figure, against the list (ORA4)", () => {
  it("takes the figure charged, and counts each call above, below or at the list", () => {
    const charges = new Charges();
    charges.note(answer("gen-a", 0.003));
    charges.note(answer("gen-b", 0.0033));
    charges.note(answer("gen-c", 0.0015));
    expect(charges.settle(finished("gen-a")).costMicros).toBe(3000);
    expect(charges.settle(finished("gen-b")).costMicros).toBe(3300);
    expect(charges.settle(finished("gen-c")).costMicros).toBe(1500);
    expect(charges.checks()).toEqual({
      compared: 3,
      matched: 1,
      above: 1,
      below: 1,
    });
  });

  it("does not believe a zero for a call that used tokens, and leaves the list price to stand", () => {
    const charges = new Charges();
    charges.note(answer("gen-zero", 0));
    expect(charges.settle(finished("gen-zero")).costMicros).toBeUndefined();
    expect(charges.checks().below).toBe(1);
  });

  it("leaves a call alone that no answer priced, and keeps no more than it must", () => {
    const charges = new Charges();
    for (let index = 0; index < 70; index += 1) {
      charges.note(answer(`gen-${String(index)}`, 0.003));
    }
    // The oldest were let go, and the newest are still there.
    expect(charges.settle(finished("gen-0")).costMicros).toBeUndefined();
    expect(charges.settle(finished("gen-69")).costMicros).toBe(3000);
    expect(charges.settle(finished("gen-unknown")).costMicros).toBeUndefined();
  });

  it("reads a stream's cost as it passes, however its bytes are cut, and passes them on unchanged", async () => {
    const charges = new Charges();
    const text = chatStream("anthropic/claude-sonnet-5.5", "hello", {
      prompt_tokens: 1000,
      completion_tokens: 100,
      cost: 0.0033,
    });
    const bytes = new TextEncoder().encode(text);
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        // Seven bytes at a time, so lines and characters are split across chunks.
        for (let at = 0; at < bytes.length; at += 7) {
          controller.enqueue(bytes.slice(at, at + 7));
        }
        controller.close();
      },
    });
    const passed = await new Response(charges.watch(source)).text();
    expect(passed).toBe(text);
    expect(charges.settle(finished("gen-fake-stream")).costMicros).toBe(3300);
  });
});
