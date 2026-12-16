import { describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { SearchPort, SearchResults } from "@core/ports/search";
import type { Weather, WeatherPort, WeatherQuery } from "@core/ports/weather";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { lookUpFirst, noteLookup } from "@agent/lib/messaging/lookup";
import { noteSearchResults } from "@agent/lib/messaging/taint";
import { seedPrompts } from "@tests/helpers/prompts";
import {
  mayNameAPlace,
  placeWithNoMarker,
} from "@tests/helpers/weather-places";

vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: vi.fn<(where: string, cause: unknown) => void>(),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  noteSearchResults: vi.fn<typeof noteSearchResults>(async () => undefined),
}));

const ctl: Ctl = {
  market: "au",
  correlationHash: "subject-for-tests",
  signal: new AbortController().signal,
};
const stages = { mark: vi.fn<(stage: string) => number>(() => 0) };

const sydney: Weather = {
  place: "Sydney, New South Wales, Australia",
  zone: "Australia/Sydney",
  observedAt: "2026-11-14T09:00+11:00",
  now: { temperatureC: 23.4, apparentC: 25.1, windKph: 18, gustKph: 31 },
  today: { date: "2026-11-14", highC: 27, lowC: 18 },
  source: {
    name: "Open-Meteo",
    url: "https://open-meteo.example/sydney",
    attribution: "Weather data by Open-Meteo.com",
  },
  latencyMs: 120,
};

const found: SearchResults = {
  hits: [
    {
      url: "https://weather.example/sydney",
      title: "Sydney weather",
      snippet: "Mild, 23 degrees.",
    },
  ],
  latencyMs: 40,
};
const search: SearchPort = {
  search: vi.fn<SearchPort["search"]>(async () => found),
};

/** A screen that passes every result: these searches carry nothing planted (WSS1). */
const contentScreen = {
  screen: async (input: { readonly text: string }): Promise<ScreenOutcome> => ({
    status: "clean",
    windows: [
      { start: 0, end: input.text.length, labels: [], verdict: "clean" },
    ],
    canonicalWindows: [],
    ms: 1,
    model: "guard-test",
    unreadBecause: [],
  }),
};
const rows = (body: string) => [{ body }];
const auth = messagingAuth({
  userId: "user-1",
  channel: "telegram",
  conversationId: "conversation-1",
  conversation: { channel: "telegram", conversationId: "chat-1" },
  market: "au",
  route: "chat",
  turnKey: "turn-weather",
  inboundId: 1n,
  subjectHash: "a".repeat(32),
});
const forecasting = () =>
  vi.fn<(query: WeatherQuery, ctl: Ctl) => Promise<Weather>>(
    async () => sydney
  );

// Each with no place in its words, from Sydney's zone: since EVA11 the only place the fast path
// answers for by itself is their zone's city ("weather in Sydney tomorrow?" stands down).
describe("a weather question asks the forecast source beside search (F16, KH6)", () => {
  it("puts the source's figures ahead of the web's, for their zone's city", async () => {
    const forecast = forecasting();
    const read = await lookUpFirst({
      prompts: seedPrompts,
      zone: "Australia/Sydney",
      rows: rows("will it rain tomorrow?"),
      stack: {
        contentScreen,
        search,
        weather: { forecast },
        available: async () => true,
      },
      ctl,
      stages,
    });
    expect(forecast).toHaveBeenCalledWith(
      { place: "Sydney" },
      expect.anything()
    );
    const context = read?.context.text ?? "";
    expect(context).toContain("Feels like:");
    expect(context).toContain("Sydney, New South Wales, Australia");
    expect(context.indexOf("Feels like")).toBeLessThan(
      context.indexOf("https://weather.example/sydney")
    );
  });

  it("goes on from search alone when no source is on, or it fails", async () => {
    const forecast = forecasting();
    const off = await lookUpFirst({
      prompts: seedPrompts,
      zone: "Australia/Sydney",
      rows: rows("will it rain tomorrow?"),
      stack: {
        contentScreen,
        search,
        weather: { forecast },
        available: async () => false,
      },
      ctl,
      stages,
    });
    expect(forecast).not.toHaveBeenCalled();
    expect(off?.context.text).not.toContain("Feels like");
    const failing: WeatherPort = {
      forecast: vi.fn<WeatherPort["forecast"]>(async () => {
        throw new PortError("weather.unreachable", "down");
      }),
    };
    const failed = await lookUpFirst({
      prompts: seedPrompts,
      zone: "Australia/Sydney",
      rows: rows("will it rain tomorrow?"),
      stack: {
        contentScreen,
        search,
        weather: failing,
        available: async () => true,
      },
      ctl,
      stages,
    });
    expect(failed?.context.text).toContain("https://weather.example/sydney");
    expect(failed?.context.text).not.toContain("Feels like");
  });

  it("never asks it for a question that is not about the weather", async () => {
    const forecast = forecasting();
    await lookUpFirst({
      prompts: seedPrompts,
      rows: rows("who won the cricket in Sydney"),
      stack: {
        contentScreen,
        search,
        weather: { forecast },
        available: async () => true,
      },
      ctl,
      stages,
    });
    expect(forecast).not.toHaveBeenCalled();
  });

  it("lists the source's own address on the turn, so its card can show (F16, CBN3)", async () => {
    // f08-weather missed "its preview card on" twice in its queue (r3c lane C): the card may show
    // only for an address listed on the turn, and only search results were listed.
    const read = await lookUpFirst({
      prompts: seedPrompts,
      zone: "Australia/Sydney",
      rows: rows("weather now?"),
      stack: {
        contentScreen,
        search,
        weather: { forecast: forecasting() },
        available: async () => true,
      },
      ctl,
      stages,
    });
    expect(read?.sourceUrl).toBe("https://open-meteo.example/sydney");
    if (read === undefined) throw new Error("no lookup");
    await noteLookup(auth, read);
    expect(vi.mocked(noteSearchResults).mock.calls.at(-1)?.[2]).toEqual([
      "https://weather.example/sydney",
      "https://open-meteo.example/sydney",
    ]);
    // Without the source, only the web's results are listed.
    const plain = await lookUpFirst({
      prompts: seedPrompts,
      zone: "Australia/Sydney",
      rows: rows("weather now?"),
      stack: { contentScreen, search, available: async () => true },
      ctl,
      stages,
    });
    if (plain === undefined) throw new Error("no lookup");
    await noteLookup(auth, plain);
    expect(vi.mocked(noteSearchResults).mock.calls.at(-1)?.[2]).toEqual([
      "https://weather.example/sydney",
    ]);
  });
});

// BU-9 (EVA4): in India "will it rain today?" was answered at once with Kolkata's forecast, since
// Asia/Kolkata is the whole country's zone. With no place read there, the turn runs the usual way,
// where the model reads the place they named for the weather tool, which otherwise answers for a
// city kept as theirs or asks once which; a zone of one city, or a city-state, answers as before.
describe("a weather question with no place, from a whole country's zone (BU-9)", () => {
  const everyZone = [
    "Asia/Kolkata",
    "Australia/Sydney",
    "America/Chicago",
    "Asia/Singapore",
  ] as const;
  const lookUp = (body: string, zone: string, forecast = forecasting()) =>
    lookUpFirst({
      prompts: seedPrompts,
      rows: rows(body),
      stack: {
        contentScreen,
        search,
        weather: { forecast },
        available: async () => true,
      },
      ctl,
      stages,
      zone,
    });

  it.each(["will it rain today?", "aaj mausam kaisa hai?"])(
    "leaves %j to the usual way, asking the source for no city",
    async (body) => {
      const forecast = forecasting();
      expect(await lookUp(body, "Asia/Kolkata", forecast)).toBeUndefined();
      expect(forecast).not.toHaveBeenCalled();
    }
  );

  // BU-9's second cold check (EVA11): the reader's capture was sent as a place ("aaj ka", "the
  // office", "what's the"), and "Mumbai mein" in Sydney was answered for Sydney. Now nothing it
  // catches is a place: any message that may name one stands the fast path down in every zone, and
  // the model reads the place for the weather tool. No captured string reaches the forecast source.
  it.each(mayNameAPlace)(
    "for %j: stands down in every zone, asking the source for nothing",
    async (body) => {
      const asked = await Promise.all(
        everyZone.map(async (zone) => {
          const forecast = forecasting();
          const looked = await lookUp(body, zone, forecast);
          return {
            zone,
            found: looked !== undefined,
            asked: forecast.mock.calls,
          };
        })
      );
      expect(asked).toEqual(
        everyZone.map((zone) => ({ zone, found: false, asked: [] }))
      );
    }
  );

  // EVA14: a place said with no preposition, marker or capital ("mumbai rain today?") was answered
  // at once for the zone's city. A word no plain weather question has now stands the fast path
  // down in every zone, so the model reads the place for the weather tool.
  it.each(placeWithNoMarker)(
    "for %j: stands down in every zone, asking the source for nothing",
    async (body) => {
      const asked = await Promise.all(
        everyZone.map(async (zone) => {
          const forecast = forecasting();
          const looked = await lookUp(body, zone, forecast);
          return {
            zone,
            found: looked !== undefined,
            asked: forecast.mock.calls,
          };
        })
      );
      expect(asked).toEqual(
        everyZone.map((zone) => ({ zone, found: false, asked: [] }))
      );
    }
  );

  // "thand" is no weather word of the fast path's, so this goes as a plain search, as before.
  it('asks the source for no place at all for "raat mein thand hogi kya?"', async () => {
    const asked = await Promise.all(
      everyZone.map(async (zone) => {
        const forecast = forecasting();
        await lookUp("raat mein thand hogi kya?", zone, forecast);
        return forecast.mock.calls.length;
      })
    );
    expect(asked).toEqual([0, 0, 0, 0]);
  });

  // What stays fast: a question that may name no place, from a city's zone, is answered at once for
  // that city; from India's zone it goes the usual way.
  it.each([
    "will it rain today?",
    "weather?",
    "is it going to be hot tomorrow?",
  ])(
    "answers %j at once for Sydney, Chicago and Singapore, and stands down in India",
    async (body) => {
      const asked = await Promise.all(
        everyZone.map(async (zone) => {
          const forecast = forecasting();
          const looked = await lookUp(body, zone, forecast);
          return {
            found: looked !== undefined,
            asked: forecast.mock.calls.map(([query]) => query),
          };
        })
      );
      expect(asked).toEqual([
        { found: false, asked: [] },
        { found: true, asked: [{ place: "Sydney" }] },
        { found: true, asked: [{ place: "Chicago" }] },
        { found: true, asked: [{ place: "Singapore" }] },
      ]);
    }
  );

  it("answers for a zone's city where the zone is one of a country's several", async () => {
    const forecast = forecasting();
    expect(
      await lookUp("will it rain today?", "Australia/Sydney", forecast)
    ).toBeDefined();
    expect(forecast).toHaveBeenCalledWith(
      { place: "Sydney" },
      expect.anything()
    );
  });
});

// Acceptance round 2, step S2 (scenario 53): "right now" came back from a page in °F and mph for
// someone in India, and no country went to search. Their market's country goes with the search,
// our source's figures are written in their units, and the units line rides with any weather
// answer, the one exception to keeping a number as given (decisions SXS2-S2-6, SXS2-S2-7).
describe("the weather in their units, and the search in their country (S2)", () => {
  const imperialPage: SearchResults = {
    hits: [
      {
        url: "https://weather.example/delhi",
        title: "Delhi weather now",
        snippet: "72°F, wind 8 mph, observed 7:52 pm.",
      },
    ],
    latencyMs: 40,
  };
  // The registry's own line for them (`note/weather.units`), as the turn reads it (PRG297).
  const unitsLine = seedPrompts.text("note/weather.units", {
    temperature: "°C",
    speed: "km/h",
  });

  // From Sydney's zone with no place in the words: since EVA11 a weather question from India's
  // whole-country zone, or naming a place ("weather in delhi"), goes the usual way.
  it("sends their market's country with the search, and the units line with a web result in other units", async () => {
    const asked = vi.fn<SearchPort["search"]>(async () => imperialPage);
    const read = await lookUpFirst({
      prompts: seedPrompts,
      rows: rows("weather right now"),
      zone: "Australia/Sydney",
      stack: { contentScreen, search: { search: asked } },
      ctl,
      stages,
      searchCountry: "AU",
      units: {
        units: { temperature: "°C", speed: "km/h" },
        line: unitsLine,
      },
    });
    expect(asked.mock.calls[0]?.[0]).toMatchObject({
      text: "weather right now",
      maxResults: 6,
      country: "AU",
    });
    expect(read?.context.text).toContain("72°F");
    expect(read?.context.text).toContain(unitsLine.text);
    // A question that is not about the weather carries no units line.
    const other = await lookUpFirst({
      prompts: seedPrompts,
      rows: rows("who won the cricket in Delhi"),
      stack: { contentScreen, search: { search: asked } },
      ctl: { ...ctl, market: "in" },
      stages,
      searchCountry: "IN",
      units: {
        units: { temperature: "°C", speed: "km/h" },
        line: unitsLine,
      },
    });
    expect(other?.context.text).not.toContain(unitsLine.text);
  });

  it("writes our source's figures in their units and asks it with their country", async () => {
    const forecast = forecasting();
    const read = await lookUpFirst({
      prompts: seedPrompts,
      zone: "Australia/Sydney",
      rows: rows("weather now?"),
      stack: {
        contentScreen,
        search,
        weather: { forecast },
        available: async () => true,
      },
      ctl: { ...ctl, market: "us" },
      stages,
      country: "us",
      units: { units: { temperature: "°F", speed: "mph" }, line: undefined },
    });
    expect(forecast).toHaveBeenCalledWith(
      { place: "Sydney", country: "US" },
      expect.anything()
    );
    // 23.4°C is 74°F, and 18 km/h is 11 mph.
    expect(read?.context.text).toContain("Now: 74°F.");
    expect(read?.context.text).toContain("Wind: 11 mph, gusts to 19 mph.");
    expect(read?.context.text).not.toContain("°C");
  });
});
