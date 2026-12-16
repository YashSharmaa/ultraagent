import { describe, expect, it, vi } from "vitest";
import { LiveBudgetReached, startLiveBudget, usageIn } from "../live-budget";

const quiet = { print: () => undefined };

function usage(input: number, output: number) {
  return JSON.stringify({
    usage: {
      input_tokens: input,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: output,
    },
  });
}

const urlOf = (target: Parameters<typeof fetch>[0]) =>
  target instanceof Request ? target.url : target.toString();

async function settled() {
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
}

describe("what a live run may spend", () => {
  it("refuses to start a run that expects to go over", () => {
    expect(() =>
      startLiveBudget({
        label: "too dear",
        estimateUsd: 4,
        env: {},
        ...quiet,
      })
    ).toThrow(LiveBudgetReached);
  });

  it("takes its limit from the env, and $3 with nothing set or nothing readable", () => {
    const of = (value: string | undefined) =>
      startLiveBudget({
        label: "limit",
        estimateUsd: 0,
        env: { LIVE_BUDGET_USD: value },
        ...quiet,
      }).limitUsd;
    expect(of(undefined)).toBe(3);
    expect(of("words")).toBe(3);
    expect(of("")).toBe(3);
    expect(of("0.5")).toBe(0.5);
    expect(of("0")).toBe(0);
  });

  // Decision BX5: LIVE_BUDGET_USD=0 had read as the $3 default, so a run told to spend nothing
  // made two live calls.
  it("makes no call at all when told to spend nothing", async () => {
    const budget = startLiveBudget({
      label: "nothing",
      estimateUsd: 0,
      env: { LIVE_BUDGET_USD: "0" },
      ...quiet,
    });
    const send = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(usage(1000, 100)))
    );
    await expect(
      budget.guard(send)("https://api.test/v1/decisions", {
        body: JSON.stringify({ model: "gpt-6-luna" }),
      })
    ).rejects.toThrow(LiveBudgetReached);
    expect(send).not.toHaveBeenCalled();
    expect(() =>
      startLiveBudget({
        label: "a cent",
        estimateUsd: 0.01,
        env: { LIVE_BUDGET_USD: "0" },
        ...quiet,
      })
    ).toThrow(LiveBudgetReached);
  });

  it("counts what a vendor said a call used, and sends nothing past the limit", async () => {
    const budget = startLiveBudget({
      label: "counting",
      estimateUsd: 0,
      env: { LIVE_BUDGET_USD: "0.0002" },
      ...quiet,
    });
    const send = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(usage(1000, 100)))
    );
    const guarded = budget.guard(send);
    const body = JSON.stringify({ model: "gpt-6-luna" });
    await guarded("https://api.test/v1/decisions", { body });
    await settled();
    // A thousand in at 0.10 and a hundred out at 0.50, per million.
    expect(budget.spentUsd()).toBeCloseTo(0.00015, 6);
    expect(budget.reached()).toBe(false);
    await guarded("https://api.test/v1/decisions", { body });
    await settled();
    expect(budget.reached()).toBe(true);
    await expect(
      guarded("https://api.test/v1/decisions", { body })
    ).rejects.toThrow(LiveBudgetReached);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("charges a model nobody can price at the dearest", () => {
    const budget = startLiveBudget({
      label: "unknown",
      estimateUsd: 0,
      env: {},
      ...quiet,
    });
    budget.note({ model: "not-a-model", inputTokens: 1000, outputTokens: 0 });
    expect(budget.spentUsd()).toBeCloseTo(0.01, 6);
  });

  it("stops at once when the vendor says the credit is gone", async () => {
    const budget = startLiveBudget({
      label: "quota",
      estimateUsd: 0,
      env: {},
      ...quiet,
    });
    const guarded = budget.guard(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: "insufficient_quota" } }),
          {
            status: 429,
          }
        )
      )
    );
    await guarded("https://api.test/v1/responses", {});
    await settled();
    expect(budget.reached()).toBe(true);
    expect(budget.spentUsd()).toBe(0);
  });

  it("says a refused key is a key problem, and stops only that vendor (OpenAI)", async () => {
    const lines: string[] = [];
    const budget = startLiveBudget({
      label: "refused",
      estimateUsd: 0,
      env: {},
      print: (line) => lines.push(line),
    });
    const send = vi.fn<typeof fetch>((target) =>
      Promise.resolve(
        urlOf(target).includes("api.openai.test")
          ? new Response(
              JSON.stringify({ error: { code: "invalid_api_key" } }),
              { status: 401 }
            )
          : new Response(usage(10, 1))
      )
    );
    const proxied = budget.asVendor(send);
    const body = JSON.stringify({ model: "gpt-6-luna" });
    await proxied("https://api.openai.test/v1/responses", { body });
    await settled();
    expect(budget.reached()).toBe(false);
    expect(budget.refusedKeys().get("api.openai.test")).toBe("invalid_api_key");
    expect(lines.join("\n")).toContain(
      "key refused by api.openai.test (401 invalid_api_key)"
    );
    expect(lines.join("\n")).not.toContain("credit is gone");
    // The next call to the refusing vendor hears its refusal, not a made-up quota error.
    const again = await proxied("https://api.openai.test/v1/responses", {
      body,
    });
    expect(again.status).toBe(401);
    const answer = await again.text();
    expect(answer).toContain("invalid_api_key");
    expect(answer).not.toContain("insufficient_quota");
    expect(send).toHaveBeenCalledTimes(1);
    // Another vendor carries on.
    await proxied("https://api.typesafe.test/v1/decide", { body });
    expect(send).toHaveBeenCalledTimes(2);
    expect(budget.summary()).toContain("key was refused by api.openai.test");
    expect(budget.summary()).not.toContain("credit is gone");
  });

  it("says a refused key is a key problem, and stops only that vendor (Jev)", async () => {
    const lines: string[] = [];
    const budget = startLiveBudget({
      label: "refused jev",
      estimateUsd: 0,
      env: {},
      print: (line) => lines.push(line),
    });
    const send = vi.fn<typeof fetch>((target) =>
      Promise.resolve(
        urlOf(target).includes("api.typesafe.test")
          ? new Response(JSON.stringify({ error: "unauthorized" }), {
              status: 401,
            })
          : new Response(usage(10, 1))
      )
    );
    const guarded = budget.guard(send);
    await guarded("https://api.typesafe.test/v1/decide", {
      body: JSON.stringify({ model: "jev-1" }),
    });
    await settled();
    expect(lines.join("\n")).toContain(
      "key refused by api.typesafe.test (401 unauthorized)"
    );
    expect(budget.reached()).toBe(false);
    const again = await guarded("https://api.typesafe.test/v1/decide", {});
    expect(again.status).toBe(401);
    expect(send).toHaveBeenCalledTimes(1);
    // OpenAI calls still go out, and are not answered as if the credit were gone.
    const openai = await guarded("https://api.openai.test/v1/responses", {
      body: JSON.stringify({ model: "gpt-6-luna" }),
    });
    expect(openai.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("reads a chat completion's usage and the cost OpenRouter says it charged, and counts the dearer", async () => {
    expect(
      usageIn(
        'data: {"id":"gen-1","choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":100,"prompt_tokens_details":{"cached_tokens":0},"cost":0.0033}}'
      )
    ).toEqual({
      inputTokens: 1000,
      cachedTokens: 0,
      outputTokens: 100,
      reportedUsd: 0.0033,
    });
    const budget = startLiveBudget({
      label: "openrouter",
      estimateUsd: 0,
      env: {},
      ...quiet,
    });
    // Sonnet 5.5 at OpenRouter's list is $0.0030 for these tokens; the charge said $0.0033.
    budget.note({
      model: "anthropic/claude-sonnet-5.5",
      inputTokens: 1000,
      outputTokens: 100,
      reportedUsd: 0.0033,
    });
    expect(budget.spentUsd()).toBeCloseTo(0.0033, 6);
    budget.note({
      model: "anthropic/claude-sonnet-5.5",
      inputTokens: 1000,
      outputTokens: 100,
    });
    expect(budget.spentUsd()).toBeCloseTo(0.0063, 6);
  });

  it("reads usage from a stream's last bytes", () => {
    expect(
      usageIn(
        'data: {"type":"response.completed","response":{"usage":{"input_tokens":12,"input_tokens_details":{"cached_tokens":4},"output_tokens":3}}}'
      )
    ).toEqual({ inputTokens: 12, cachedTokens: 4, outputTokens: 3 });
  });

  it("reads the tokens a call wrote to the cache, as the vendor reports them (H-1)", () => {
    expect(
      usageIn(
        'data: {"type":"response.completed","response":{"usage":{"input_tokens":6944,"input_tokens_details":{"cached_tokens":1652,"cache_write_tokens":5292},"output_tokens":40}}}'
      )
    ).toMatchObject({
      inputTokens: 6944,
      cachedTokens: 1652,
      cacheWriteTokens: 5292,
      outputTokens: 40,
    });
  });

  it("prices cache writes at the write rate, as the ledger does, not at the input rate (H-1)", () => {
    const budget = startLiveBudget({
      label: "cache writes",
      estimateUsd: 0,
      env: {},
      ...quiet,
    });
    // Terra: $1 input, $0.05 cached, $1.25 written, $5 output, a million tokens. 3,000 plain, 1,000
    // cached and 6,000 written, with 100 out: $0.003 + $0.00005 + $0.0075 + $0.0005.
    budget.note({
      model: "gpt-6.1-terra",
      inputTokens: 10_000,
      cachedTokens: 1000,
      cacheWriteTokens: 6000,
      outputTokens: 100,
    });
    expect(budget.spentUsd()).toBeCloseTo(0.01105, 6);
  });
});
