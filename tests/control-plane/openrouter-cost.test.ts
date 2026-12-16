/**
 * What the founders' best model costs, and where that stops (decision BM6; ORA4, ORA12, TC1, TC2).
 * Every OpenRouter call is priced from the adapter's own table, at Opus 5.5's list rates (the list
 * gives Opus 5.5 and Sonnet 5.5 no long-prompt rate, read 2026-11-14, so a long prompt is priced at
 * the same rates throughout), counts against the founders' $3 daily testing cap and their ceiling,
 * and shows in the cost telemetry by model, as counts and money only. A day's spend stops at the
 * cap with the testing-cap line. An OpenRouter id names its family before a slash, which is no code
 * character, so the ledger and telemetry hold it with a colon (`anthropic:claude-opus-5.5`): before
 * that, Postgres refused every such row, and the cap never counted it. The real composition, gate,
 * adapter and meter against a fake OpenRouter, with the ledger in memory and on real SQL (PGlite
 * with the tree's schema), on the real config with the founders switched on, which the file leaves
 * off by their choice (BM10; `tests/helpers/founders-on-opus.ts`). Made-up keys and a made-up
 * founder.
 */
import { PGlite } from "@electric-sql/pglite";
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { openrouterModelPrice } from "@adapters/llm/openrouter/prices";
import type { CostLedgerRow } from "@compose/metering";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { ModelObservation, RuntimeModel } from "@core/ports/llm";
import type { MetricPoint } from "@core/ports/telemetry";
import { modelCode } from "@core/telemetry/sanitize";
import { spendCeilingText, testingCapOn } from "@core/turn/entry";
import { costLedger, costSpendWindows } from "@db/schema/audit";
import { costDaily } from "@db/schema/costs";
import { readSpendWindow, recordCost } from "@db/services/cost";
import { readEverySignoff } from "@tests/helpers/compliance";
import { chatStream, streamResponse } from "@tests/helpers/fake-openrouter";
import { foundersOnOpus } from "@tests/helpers/founders-on-opus";
import { applyTreeSchema } from "@tests/helpers/living-world";

const opus = "anthropic/claude-opus-5.5";
const sonnet = "anthropic/claude-sonnet-5.5";

/** What a finished call of these tokens costs at the adapter's own table, in micros. */
function price(
  model: string,
  tokens: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens?: number;
    readonly cacheWriteTokens?: number;
  }
) {
  return openrouterModelPrice({
    kind: "model",
    state: "finished",
    model,
    ...tokens,
  });
}

describe("priced from the adapter's table, at Opus 5.5's list rates (BM6, ORA4)", () => {
  it("charges $4 a million in, $20 out, $0.20 read from the cache and $5 written to it", () => {
    expect(price(opus, { inputTokens: 1000, outputTokens: 100 })).toBe(6000);
    expect(
      price(opus, {
        inputTokens: 1000,
        outputTokens: 100,
        cachedInputTokens: 800,
      })
    ).toBe(200 * 4 + 800 * 0.2 + 100 * 20);
    expect(
      price(opus, {
        inputTokens: 1000,
        outputTokens: 100,
        cacheWriteTokens: 1000,
      })
    ).toBe(1000 * 5 + 100 * 20);
    // Sonnet behind it is half: $2 and $10.
    expect(price(sonnet, { inputTokens: 1000, outputTokens: 100 })).toBe(3000);
  });

  it("prices a long prompt at the same rates throughout, since the list gives Opus none of its own", () => {
    expect(price(opus, { inputTokens: 900_000, outputTokens: 1000 })).toBe(
      900_000 * 4 + 1000 * 20
    );
    expect(price(sonnet, { inputTokens: 900_000, outputTokens: 1000 })).toBe(
      900_000 * 2 + 1000 * 10
    );
    // Where the list does have one, it holds from its threshold, for the whole call (ORA12).
    expect(
      price("anthropic/claude-haiku-5.5", {
        inputTokens: 150_000,
        outputTokens: 1000,
      })
    ).toBe(150_000 * 0.5 + 1000 * 2.5);
  });
});

/** About a long chat's reply on Opus: 50,000 tokens in and 2,500 out, $0.25 at the list. */
const turnUsage = { prompt_tokens: 50_000, completion_tokens: 2_500 };
const perTurnMicros = 50_000 * 4 + 2_500 * 20;
const capMicros = 3_000_000;
const founder = "made-up-founder";

const sentSchema = z.looseObject({ model: z.string() });

function driven(model: RuntimeModel) {
  // SAFETY: A composed stack's handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

describe("a founders' day stops at the $3 testing cap (BM6, TC1, TC2)", () => {
  it("counts each call at the table's price, by model, and stops the next call at the cap with the testing line", async () => {
    const sent: string[] = [];
    const rows: CostLedgerRow[] = [];
    const points: MetricPoint[] = [];
    const attested = foundersOnOpus({
      "attestations.openrouter-no-logging": {
        checked: "OpenRouter settings, Observability",
        value: "Off",
        by: "This test",
        at: "2026-11-14",
      },
    });
    const composition = createComposition({
      file: attested,
      registry: adapterRegistry,
      production: false,
      now: Date.now,
      readEnv: (name) =>
        name === "OPENROUTER_API_KEY" ? "made-up-openrouter-key" : undefined,
      readSignoffs: readEverySignoff,
      // The founders' market at `internal`, and their $3 day as TC1's row sets it.
      readDbOverrides: () =>
        Promise.resolve([
          { path: "markets.us.status", value: "internal" },
          { path: "markets.us.spend.internalCeilingMicros", value: capMicros },
        ]),
      // OpenRouter says no cost here, so what is counted is the table's price.
      fetch: (input, init) => {
        const body = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
        sent.push(body.model);
        return Promise.resolve(
          streamResponse(chatStream(body.model, "a reply", turnUsage))
        );
      },
      writeCost: (row) => {
        rows.push(row);
        return Promise.resolve();
      },
      readSpend: ({ subjectRef, market, windowStart }) => {
        const counted = rows.filter(
          (row) =>
            row.subjectRef === subjectRef &&
            row.market === market &&
            row.at >= windowStart
        );
        return Promise.resolve({
          knownMicros: counted.reduce(
            (sum, row) => sum + (row.costMicros ?? 0),
            0
          ),
          unknownCalls: counted.filter((row) => row.costMicros === undefined)
            .length,
        });
      },
      telemetrySink: {
        writeSpans: () => Promise.resolve(),
        writeMetrics: (written) => {
          points.push(...written);
          return Promise.resolve();
        },
      },
    });
    const llm = composition.stackFor("us", { asDeployment: true }).llm;
    const ctl = {
      market: "us",
      signal: new AbortController().signal,
      correlationHash: founder,
    };
    const replyOnce = async () => {
      const observations: ModelObservation[] = [];
      const binding = await llm.runtimeModel(
        {
          route: "reply",
          observe: (observation) => observations.push(observation),
        },
        ctl
      );
      let error: unknown;
      const result = streamText({
        model: driven(binding.model),
        prompt: "hi",
        maxRetries: 0,
        onError: ({ error: cause }) => {
          error = cause;
        },
      });
      const text = await Promise.resolve(result.text).then(
        (said) => said,
        () => undefined
      );
      return { text, error, observations };
    };

    const turns = capMicros / perTurnMicros;
    expect(turns).toBe(12);
    /* oxlint-disable eslint/no-await-in-loop -- A founder's turns come one after another. */
    for (let turn = 0; turn < turns; turn += 1) {
      const { text } = await replyOnce();
      expect(text).toBe("a reply");
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await composition.meter.flush();
    expect(sent).toEqual(Array.from({ length: turns }, () => opus));
    // Each call on the ledger at the table's price, on the founder, by adapter and model.
    expect(
      rows.map((row) => [row.adapter, row.model, row.route, row.costMicros])
    ).toEqual(
      Array.from({ length: turns }, () => [
        "openrouter",
        opus,
        "reply",
        perTurnMicros,
      ])
    );
    expect(rows.every((row) => row.subjectRef === founder)).toBe(true);
    expect(await composition.meter.spendState("us", founder)).toBe("ceiling");

    // The thirteenth asks nothing of OpenRouter, or of OpenAI behind it.
    const stopped = await replyOnce();
    expect(stopped.text).toBeUndefined();
    expect(stopped.error).toMatchObject({ reason: "spend_ceiling" });
    expect(
      stopped.observations.some(
        (observation) =>
          observation.type === "refused_by_policy" &&
          observation.feature === "spend_ceiling"
      )
    ).toBe(true);
    expect(sent).toHaveLength(turns);

    // What the founder hears is the testing cap's own line (TC1), from the plane as it runs.
    const { plane } = await composition.world();
    const us = plane.markets.us;
    expect(us?.spend?.ceilingMicros).toBe(capMicros);
    expect(testingCapOn(us, true)).toBe(true);
    expect(
      spendCeilingText(plane, {
        now: Date.parse("2026-11-14T20:00:00Z"),
        window: "day",
        grave: false,
        testing: testingCapOn(us, true),
      })
    ).toBe(
      "Testing spend cap reached, so I've paused to save costs until about 4 hours from now."
    );

    // The cost telemetry by model: counts and money only, the model's label kept as its code, and
    // nothing the hub took for words (which would page AL8 on every call).
    await composition.flushObservability();
    const spend = points.filter((point) => point.name === "cost.spend_micros");
    expect(spend).toHaveLength(turns);
    for (const point of spend) {
      expect(point.value).toBe(perTurnMicros);
      expect(point.labels).toMatchObject({
        market: "us",
        adapter: "openrouter",
        model: "anthropic:claude-opus-5.5",
        route: "reply",
      });
    }
    expect(
      points.filter(
        (point) =>
          point.name === "telemetry.content_canary" ||
          point.name === "telemetry.unknown_attribute"
      )
    ).toEqual([]);
  });
});

describe("the ledger holds an OpenRouter call, so the founders' day counts it (BM6)", () => {
  it("reads a slash as a colon, one id for one model", () => {
    expect(modelCode(opus)).toBe("anthropic:claude-opus-5.5");
    expect(modelCode("gpt-6.1-terra")).toBe("gpt-6.1-terra");
  });

  it("writes the row, its day and the founder's spend window, where Postgres refused it before", async () => {
    const pglite = new PGlite();
    const database = drizzle(pglite);
    await applyTreeSchema(pglite, database);
    const at = Date.parse("2026-11-14T10:00:00Z");
    const subject = "a".repeat(64);
    const windowStart = Date.UTC(2026, 10, 14);
    await recordCost(database, {
      at,
      market: "us",
      port: "llm",
      adapter: "openrouter",
      kind: "model",
      model: opus,
      route: "reply",
      inputTokens: turnUsage.prompt_tokens,
      outputTokens: turnUsage.completion_tokens,
      costMicros: perTurnMicros,
      subjectRef: subject,
      windowStarts: [windowStart, Date.UTC(2026, 10, 1)],
    });
    const ledger = await database
      .select({ model: costLedger.model, cost: costLedger.costMicros })
      .from(costLedger);
    expect(ledger).toEqual([
      { model: "anthropic:claude-opus-5.5", cost: perTurnMicros },
    ]);
    const daily = await database
      .select({ model: costDaily.model })
      .from(costDaily)
      .where(eq(costDaily.adapter, "openrouter"));
    expect(daily).toEqual([{ model: "anthropic:claude-opus-5.5" }]);
    expect(
      await readSpendWindow(database, {
        subjectRef: subject,
        market: "us",
        windowStart,
      })
    ).toMatchObject({ knownMicros: perTurnMicros });
    const windows = await database.select().from(costSpendWindows);
    expect(windows.length).toBeGreaterThan(0);
    await pglite.close();
  }, 120_000);
});
