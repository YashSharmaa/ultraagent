/**
 * A place's forecast through the real gate (acceptance round 2, step S2; decision SXS2-S2-2).
 * Where the market's `speculation` is on, a forecast read ahead of the person at triage is kept with
 * its mark and taken by the first of their own calls that asks the very same thing, so the vendor
 * is asked once; with the switch off, a read ahead is refused before the gate and nothing is kept;
 * a forget drops what was kept; and a read ahead of the weather is refused at any other port's
 * method. A call that finds a read ahead still on its way waits for it no longer than its own signal
 * allows, and reads nothing once that is over (the S2 cold check: a 300 ms call held for 3,952 ms by
 * a 4 s read ahead), for a search as for a forecast. Made-up adapters, places and figures only.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import type { ControlPlaneInput } from "@core/control-plane/types";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelPort } from "@core/ports/channel";
import { defineAdapter, plannedAdapter } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { LlmPort } from "@core/ports/llm";
import type { SearchPort } from "@core/ports/search";
import type { Weather, WeatherPort, WeatherQuery } from "@core/ports/weather";
import { readAheadRefused, readAheadWork } from "@core/speed/speculation/kinds";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";

const placeholders: readonly AnyAdapterDefinition[] = [
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-a", "llm") }),
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-b", "llm") }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-a", "channel"),
  }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-b", "channel"),
  }),
];

const figures = (place: string): Weather => ({
  place,
  zone: "Asia/Kolkata",
  observedAt: "2026-11-27T13:15",
  now: { temperatureC: 26, windKph: 12 },
  source: {
    name: "Made-up Weather",
    url: "https://weather.example/bengaluru",
    attribution: "Made-up data",
  },
  latencyMs: 1,
});

function composed(options: {
  readonly speculation: boolean;
  /** A vendor that answers only once this lands, as a slow one would. */
  readonly slow?: Promise<void> | undefined;
}) {
  const asked: WeatherQuery[] = [];
  const searches: string[] = [];
  const weather = defineAdapter({
    handling: testHandling("weather-a", "weather"),
    create: (): WeatherPort => ({
      async forecast(query) {
        asked.push(query);
        await options.slow;
        return figures(query.place ?? "somewhere");
      },
    }),
  });
  const search = defineAdapter({
    handling: testHandling("search-a", "search"),
    create: (): SearchPort => ({
      async search(query) {
        searches.push(query.text);
        await options.slow;
        return {
          hits: [{ url: "https://a.example/1", title: "A", snippet: "a" }],
          latencyMs: 1,
        };
      },
    }),
  });
  const composition = createComposition({
    file: testPlane((input: ControlPlaneInput) => {
      const main = input.stacks.main;
      if (main) {
        main.weather = ["weather-a"];
        main.search = ["search-a"];
      }
      const us = input.markets.us;
      if (us) {
        us.features = { ...us.features, speculation: options.speculation };
      }
    }),
    registry: [...placeholders, weather, search],
    readEnv: () => undefined,
    refreshMs: 1000,
    production: true,
    now: () => testNow,
    decisionSink: () => Promise.resolve(),
    ledgerWriter: {
      append: () => Promise.resolve(),
      traceRef: (kind, value) => `${kind}:${value}`,
    },
    writeSources: () => Promise.resolve(),
    writeCost: () => Promise.resolve(),
    writeDelivered: () => Promise.resolve(),
    fetch,
  });
  return {
    composition,
    stack: composition.stackFor("us"),
    asked,
    searches,
  };
}

const hex = (seed: string) => seed.repeat(32).slice(0, 32);
const person = "0123456789abcdef";

function turn(turnKey: string): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: person,
    trace: { traceId: hex(turnKey.slice(-1)), turnKey, toolCallId: "call-1" },
  };
}

function ahead(kind = "weather"): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: person,
    trace: {
      traceId: hex("e"),
      turnKey: "turn-1",
      work: readAheadWork,
      ahead: { kind, trigger: "triage" },
    },
  };
}

const bengaluru: WeatherQuery = { place: "Bengaluru", country: "IN" };

describe("a forecast read ahead at triage (S2)", () => {
  it("is kept and taken by their own call of the very same request, so the vendor is asked once", async () => {
    const held = composed({ speculation: true });
    await held.stack.weather.forecast(bengaluru, ahead());
    expect(held.asked).toHaveLength(1);
    const own = await held.stack.weather.forecast(bengaluru, turn("turn-1"));
    expect(own.place).toBe("Bengaluru");
    expect(held.asked).toHaveLength(1);
    // Another place is another request, read for itself.
    await held.stack.weather.forecast(
      { place: "Mysuru", country: "IN" },
      turn("turn-1")
    );
    expect(held.asked).toHaveLength(2);
  });

  it("is refused before the gate where reading ahead is off, and nothing is kept", async () => {
    const off = composed({ speculation: false });
    await expect(
      off.stack.weather.forecast(bengaluru, ahead())
    ).rejects.toMatchObject({ code: readAheadRefused });
    expect(off.asked).toEqual([]);
    await off.stack.weather.forecast(bengaluru, turn("turn-1"));
    await off.stack.weather.forecast(bengaluru, turn("turn-1"));
    expect(off.asked).toHaveLength(2);
  });

  it("goes with a forget, so the next call reads again", async () => {
    const held = composed({ speculation: true });
    await held.stack.weather.forecast(bengaluru, ahead());
    held.composition.forgetResearchOf(person, "forget");
    await held.stack.weather.forecast(bengaluru, turn("turn-1"));
    expect(held.asked).toHaveLength(2);
  });

  it("is refused at any other port's read, and a forecast refuses another kind's read ahead", async () => {
    const held = composed({ speculation: true });
    await expect(
      held.stack.search.search({ text: "weather in bengaluru" }, ahead())
    ).rejects.toMatchObject({ code: readAheadRefused });
    await expect(
      held.stack.weather.forecast(bengaluru, ahead("public_lookup"))
    ).rejects.toMatchObject({ code: readAheadRefused });
    expect(held.asked).toEqual([]);
    expect(held.searches).toEqual([]);
  });
});

/** How long a promise took to settle, whichever way it went. */
async function timed(promise: Promise<unknown>) {
  const startedAt = Date.now();
  const outcome = await promise.then(
    () => "landed" as const,
    () => "refused" as const
  );
  return { outcome, ms: Date.now() - startedAt };
}

describe("a call that finds a read ahead still on its way", () => {
  const ownWithin = (turnKey: string, ms: number): Ctl => ({
    ...turn(turnKey),
    signal: AbortSignal.timeout(ms),
  });

  it("waits for it no longer than its own signal allows, and reads nothing after", async () => {
    const slow = Promise.withResolvers<undefined>();
    const held = composed({ speculation: true, slow: slow.promise });
    const early = held.stack.weather.forecast(bengaluru, ahead());
    early.catch(() => undefined);
    // The read ahead is with the vendor, and will be for seconds.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(held.asked).toHaveLength(1);
    const own = await timed(
      held.stack.weather.forecast(bengaluru, ownWithin("turn-1", 300))
    );
    expect(own.outcome).toBe("refused");
    expect(own.ms).toBeLessThan(1500);
    // Nothing was read again on a signal already over.
    expect(held.asked).toHaveLength(1);
    slow.resolve(undefined);
    await early;
    // What the read ahead brought is still kept for a call of theirs with time to take it.
    await held.stack.weather.forecast(bengaluru, turn("turn-1"));
    expect(held.asked).toHaveLength(1);
  });

  it("is a search's limit too, as the plain search's lookup gives it", async () => {
    const slow = Promise.withResolvers<undefined>();
    const held = composed({ speculation: true, slow: slow.promise });
    const query = { text: "ipl final score", maxResults: 6 };
    const early = held.stack.search.search(query, {
      ...ahead("public_lookup"),
    });
    early.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(held.searches).toHaveLength(1);
    const own = await timed(
      held.stack.search.search(query, ownWithin("turn-1", 300))
    );
    expect(own.outcome).toBe("refused");
    expect(own.ms).toBeLessThan(1500);
    expect(held.searches).toHaveLength(1);
    slow.resolve(undefined);
    await early;
  });
});
