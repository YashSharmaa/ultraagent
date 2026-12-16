/**
 * The weather tool on the coordinator (SXS2-7). The acceptance run of 2026-11-26 (scenario 02): "What's
 * the weather in Bengaluru right now, and should I carry an umbrella this evening?" failed the fast
 * plain-search path's gate, being two asks, and the coordinator had no weather tool, so it searched,
 * read a forecast page and said "I couldn't verify live conditions" after 26 seconds. Now it asks
 * the weather source itself: the place as they named it, their country to tell two of one name
 * apart, and the figures back in code's words, the rain line for the evening among them. Nothing of
 * the person goes to the source. Made-up figures.
 */
import type * as EveTools from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as Attributes from "@agent/lib/messaging/attributes";
import { PortError } from "@core/ports/common";
import { weatherPlaceUnknown } from "@core/ports/weather";
import type { Weather, WeatherQuery } from "@core/ports/weather";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";

interface World {
  turn: boolean;
  /** What it keeps about them, as memory documents hold it. */
  memory: string[];
  asked: WeatherQuery[];
  answer: () => Promise<Weather>;
  facts: { timezone: string | null; country: string | null } | undefined;
}

const world = vi.hoisted((): World => ({
  turn: true,
  memory: [],
  asked: [],
  answer: () => Promise.reject(new Error("unset")),
  facts: { timezone: "Asia/Kolkata", country: "IN" },
}));

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/memory-documents", () => ({
  memoryOfWorkspace: async () => world.memory,
}));
vi.mock("@db/services/messaging", () => ({
  zoneFactsOf: () => Promise.resolve(world.facts),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/messaging/attributes", async (importOriginal) => ({
  ...(await importOriginal<typeof Attributes>()),
  turnAttributes: () =>
    world.turn
      ? {
          conversationId: "c1",
          conversation: { channel: "telegram", conversationId: "42" },
          market: "in",
          subjectHash: "h",
          turnKey: "turn-1",
          inboundId: 1n,
        }
      : undefined,
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        weather: {
          forecast: (query: WeatherQuery) => {
            world.asked.push(query);
            return world.answer();
          },
        },
      },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
    }),
}));

const { default: tools } = await import("@agent/tools/weather");

const bengaluru: Weather = {
  place: "Bengaluru, Karnataka, India",
  zone: "Asia/Kolkata",
  observedAt: "2026-11-26T13:15",
  now: {
    temperatureC: 26.4,
    apparentC: 28.9,
    windKph: 11,
    gustKph: 24,
    humidityPercent: 78,
    conditions: "light drizzle",
  },
  today: { date: "2026-11-26", highC: 27.8, lowC: 19.2, conditions: "rain" },
  tomorrow: { date: "2026-11-27", highC: 28.1, lowC: 19.6 },
  hours: [
    { time: "2026-11-26T13:00", rainChancePercent: 35 },
    { time: "2026-11-26T17:00", rainChancePercent: 55 },
    { time: "2026-11-26T18:00", rainChancePercent: 60 },
    { time: "2026-11-26T19:00", rainChancePercent: 25 },
  ],
  source: {
    name: "Forecast source",
    url: "https://forecast.example/en/docs#latitude=12.9716&longitude=77.5946",
    attribution: "Weather data by forecast.example",
  },
  latencyMs: 300,
};

const auth = {
  current: messagingAuth({
    userId: "u1",
    channel: "telegram",
    conversationId: "c1",
    conversation: { channel: "telegram", conversationId: "42" },
    market: "in",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  }),
  initiator: null,
};

/** The tool as a person's own turn sees it. */
async function weatherTool() {
  return dynamicTool(
    await evaluateDynamic(tools, dynamicContextFor({ auth })),
    "weather"
  );
}

beforeEach(() => {
  world.turn = true;
  world.memory = [];
  world.asked = [];
  world.facts = { timezone: "Asia/Kolkata", country: "IN" };
});

describe("the weather tool (SXS2-7)", () => {
  it("asks the source for the place they named, in their country, and gives the figures and the evening's rain", async () => {
    world.answer = () => Promise.resolve(bengaluru);
    const tool = await weatherTool();
    const result = await tool.execute(
      { place: "Bengaluru" },
      toolContextFor({ auth })
    );
    expect(world.asked).toEqual([{ place: "Bengaluru", country: "IN" }]);
    const { facts } = z.object({ facts: z.string() }).parse(result);
    expect(facts).toContain("Now: 26°C, light drizzle.");
    expect(facts).toContain("Feels like: 29°C.");
    expect(facts).toContain("Wind: 11 km/h, gusts to 24 km/h.");
    expect(facts).toContain(
      "Rain for the rest of today: likely 17:00 to 19:00, up to 60% chance."
    );
    // The place in their own words, never words the source wrote.
    expect(facts.startsWith("Bengaluru, figures from Forecast source")).toBe(
      true
    );
    expect(facts).not.toContain("Karnataka");
    expect(facts.split("\n").at(-1)).toBe(`Source: ${bengaluru.source.url}`);
  });

  // BU-9 (EVA4): in India "will it rain today?" was answered with Kolkata's forecast, Asia/Kolkata
  // being the whole country's zone. With no place, the city kept as theirs answers; with none kept,
  // it asks once, with the tool that keeps the city they give; a zone of one city answers as before.
  it("asks which city, once, where they named nowhere and their zone is a whole country's", async () => {
    world.answer = () => Promise.resolve(bengaluru);
    const tool = await weatherTool();
    expect(await tool.execute({}, toolContextFor({ auth }))).toEqual({
      found: false,
      note: "Which city they are in is unknown. Ask them once with ask_location, which keeps the city they give, then answer for it. Never pick a city for them.",
    });
    expect(world.asked).toEqual([]);
  });

  it("answers for the city kept as theirs where they named nowhere", async () => {
    world.answer = () => Promise.resolve(bengaluru);
    world.memory = ["1: Usually around Goa\n2: Likes filter coffee"];
    const tool = await weatherTool();
    await tool.execute({}, toolContextFor({ auth }));
    expect(world.asked).toEqual([{ place: "Goa", country: "IN" }]);
  });

  it("still answers for the city of a zone in a country of several zones", async () => {
    world.answer = () => Promise.resolve(bengaluru);
    world.facts = { timezone: "Australia/Perth", country: "AU" };
    const tool = await weatherTool();
    await tool.execute({}, toolContextFor({ auth }));
    expect(world.asked).toEqual([{ place: "Perth", country: "AU" }]);
  });

  // EVA6: the fast lookup no longer guesses a place from "going to Goa" or "Goa mein"; the model
  // reads it and gives it here, where it is the place asked, as given, over a kept city or a zone's.
  // EVA11: every weather question that may name a place ("Mumbai mein baarish hogi kya?", "is it
  // cold at home?") comes here, where the model's place is the place asked, as given.
  it.each([
    ["Asia/Kolkata", "IN"],
    ["Australia/Sydney", "AU"],
    ["America/Chicago", "US"],
    ["Asia/Singapore", "SG"],
  ])("uses the model's place as given, at %s", async (timezone, country) => {
    world.answer = () => Promise.resolve(bengaluru);
    world.facts = { timezone, country };
    world.memory = ["1: Usually around Pune"];
    const tool = await weatherTool();
    for (const place of ["Goa", "Mumbai"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One call at a time, in order.
      await tool.execute({ place }, toolContextFor({ auth }));
    }
    expect(world.asked).toEqual([
      { place: "Goa", country },
      { place: "Mumbai", country },
    ]);
  });

  // EVA11: where the model read no place ("is it cold at home?"), a zone's own city answers, never a
  // word of theirs; a whole country's zone asks which city once.
  it("with no place from the model, answers for Sydney, Chicago and Singapore, and asks in India", async () => {
    world.answer = () => Promise.resolve(bengaluru);
    const results = [];
    for (const [timezone, country] of [
      ["Asia/Kolkata", "IN"],
      ["Australia/Sydney", "AU"],
      ["America/Chicago", "US"],
      ["Asia/Singapore", "SG"],
    ] as const) {
      world.facts = { timezone, country };
      // oxlint-disable-next-line eslint/no-await-in-loop -- One zone at a time, in order.
      const tool = await weatherTool();
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      results.push(await tool.execute({}, toolContextFor({ auth })));
    }
    expect(results[0]).toMatchObject({ found: false });
    expect(world.asked).toEqual([
      { place: "Sydney", country: "AU" },
      { place: "Chicago", country: "US" },
      { place: "Singapore", country: "SG" },
    ]);
  });

  // EVA7: a city-state's zone is its one city, so it answers for it with nothing asked.
  it("answers for a city-state's own city where they named nowhere", async () => {
    world.answer = () => Promise.resolve(bengaluru);
    world.facts = { timezone: "Asia/Singapore", country: "SG" };
    const tool = await weatherTool();
    await tool.execute({}, toolContextFor({ auth }));
    expect(world.asked).toEqual([{ place: "Singapore", country: "SG" }]);
  });

  it.each([
    ["Asia/Kolkata", "IN"],
    ["Europe/Berlin", "DE"],
    ["Asia/Tokyo", "JP"],
  ])(
    "never falls back to the zone's city in a whole country's zone, %s",
    async (timezone, country) => {
      world.answer = () => Promise.resolve(bengaluru);
      world.facts = { timezone, country };
      const tool = await weatherTool();
      expect(await tool.execute({}, toolContextFor({ auth }))).toMatchObject({
        found: false,
      });
      expect(world.asked).toEqual([]);
    }
  );

  it("says plainly when the place is unknown or the source cannot say, and to search instead", async () => {
    world.answer = () =>
      Promise.reject(new PortError(weatherPlaceUnknown, "No such place."));
    const tool = await weatherTool();
    expect(
      await tool.execute({ place: "Qqqzzz" }, toolContextFor({ auth }))
    ).toEqual({
      found: false,
      note: "The forecast source knows no place by that name. Ask them once where they mean, or use web_search.",
    });
    world.answer = () => Promise.reject(new Error("late"));
    expect(
      await tool.execute({ place: "Bengaluru" }, toolContextFor({ auth }))
    ).toEqual({
      found: false,
      note: "The forecast source could not answer just now. Use web_search for it.",
    });
  });

  it("is not offered on a turn with no personal memory, whose room under the compaction line is spent", async () => {
    const plain = {
      current: messagingAuth({
        userId: "u1",
        channel: "telegram",
        conversationId: "c1",
        conversation: { channel: "telegram", conversationId: "42" },
        market: "in",
        route: "tools",
        turnKey: "turn-1",
        inboundId: 1n,
        subjectHash: "feedfacefeedface",
        personalMemory: "off",
      }),
      initiator: null,
    };
    expect(
      await evaluateDynamic(tools, dynamicContextFor({ auth: plain }))
    ).toBeNull();
  });

  it("needs a person's own turn, and a place it can name", async () => {
    world.turn = false;
    const tool = await weatherTool();
    expect(
      await tool.execute({ place: "Bengaluru" }, toolContextFor({ auth }))
    ).toEqual({
      found: false,
      note: "This only works in a conversation with the person themselves.",
    });
    world.turn = true;
    world.facts = { timezone: null, country: null };
    expect(await tool.execute({}, toolContextFor({ auth }))).toEqual({
      found: false,
      note: "Which city they are in is unknown. Ask them once with ask_location, which keeps the city they give, then answer for it. Never pick a city for them.",
    });
    expect(world.asked).toEqual([]);
  });
});
