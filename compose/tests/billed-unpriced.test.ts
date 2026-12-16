/**
 * A call billed on our key is an unknown when nobody reported what it used, never free, by what
 * `config/costs.ts` says of its adapter and not by a fixed list of ports (cold audit 89). An
 * adapter whose vendor has no published price yet (`unpriced`, basis "unknown") is one: Open-Meteo
 * on the weather port wrote no row at all, so its calls counted as nothing against a ceiling and
 * on the month. A call that reached no vendor still writes nothing.
 */
import { describe, expect, it } from "vitest";
import { costs } from "@config/costs";
import { createComposition } from "@compose/stack";
import { billedToUs } from "@compose/metering";
import type { CostLedgerRow } from "@compose/metering";
import type { AdapterFor } from "@core/ports/catalog";
import type { LlmPort } from "@core/ports/llm";
import type { ChannelPort } from "@core/ports/channel";
import { defineAdapter, plannedAdapter } from "@core/ports/common";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";

function forecastBy(id: string, reachVendor: boolean): AdapterFor<"weather"> {
  return defineAdapter({
    handling: testHandling(id, "weather"),
    requiredEnv: [],
    create: (deps) => ({
      async forecast(_query, callCtl) {
        if (reachVendor) {
          await deps.fetch("https://forecast.example/v1", {
            signal: callCtl.signal,
          });
        }
        return {
          place: "Sydney, New South Wales, Australia",
          zone: "Australia/Sydney",
          observedAt: "2026-11-19T09:00:00+11:00",
          now: { temperatureC: 21, conditions: "clear" },
          source: {
            name: "Forecasts",
            url: "https://forecast.example/sydney",
            attribution: "Weather data",
          },
          latencyMs: 1,
        };
      },
    }),
  });
}

async function forecastRows(id: string, reachVendor = true) {
  const rows: CostLedgerRow[] = [];
  const composition = createComposition({
    file: testPlane((input) => {
      const stack = input.stacks.main;
      if (stack) stack.weather = [id];
    }),
    registry: [
      plannedAdapter<"llm", LlmPort>({
        handling: testHandling("llm-a", "llm"),
      }),
      plannedAdapter<"llm", LlmPort>({
        handling: testHandling("llm-b", "llm"),
      }),
      plannedAdapter<"channel", ChannelPort>({
        handling: testHandling("chat-a", "channel"),
      }),
      plannedAdapter<"channel", ChannelPort>({
        handling: testHandling("chat-b", "channel"),
      }),
      forecastBy(id, reachVendor),
    ],
    readEnv: () => undefined,
    production: false,
    now: () => testNow,
    fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
    decisionSink: () => Promise.resolve(),
    writeCost: (row) => {
      rows.push(row);
      return Promise.resolve();
    },
  });
  await composition.stackFor("us").weather.forecast(
    { place: "Sydney" },
    {
      market: "us",
      signal: new AbortController().signal,
      correlationHash: "c".repeat(32),
    }
  );
  await composition.flushObservability();
  return rows;
}

describe("a call on our key that nobody reported (cold audit 89)", () => {
  it("is an unknown for an adapter whose vendor has no price yet", async () => {
    expect(costs.adapters["open-meteo"]).toMatchObject({
      basis: "unknown",
      credential: "deployment",
    });
    const rows = await forecastRows("open-meteo");
    expect(
      rows.map((row) => ({
        adapter: row.adapter,
        port: row.port,
        costMicros: row.costMicros,
        reason: row.unknownReason,
      })),
      "an unpriced vendor's call wrote no row, so it counted as free"
    ).toEqual([
      {
        adapter: "open-meteo",
        port: "weather",
        costMicros: undefined,
        reason: "usage_not_reported",
      },
    ]);
  });

  it("writes nothing for a call that reached no vendor", async () => {
    expect(await forecastRows("open-meteo", false)).toEqual([]);
  });
});

describe("a code machine's own report (cold audit 89, B2V14)", () => {
  it("is never guessed at as an unknown here, though its row says metered on our key", () => {
    // A machine reports what it held on each answer and writes its own unknown when one is lost
    // (HX36): counted here too, an unreported held machine would be charged twice.
    expect(costs.adapters["compute-pod"]).toMatchObject({
      basis: "metered",
      credential: "deployment",
    });
    expect(
      billedToUs("compute", "compute-pod", "third-party"),
      "a code machine's call was counted as an unknown here as well as by its own report, so twice"
    ).toBe(false);
    expect(billedToUs("weather", "compute-pod", "third-party")).toBe(true);
  });
});
