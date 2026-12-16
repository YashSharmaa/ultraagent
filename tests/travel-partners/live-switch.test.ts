/**
 * A travel partner's live switch reaches its adapter (cold audit 91, decision A2D5). Each of the four
 * travel adapters refused live mode whatever `config/settings.ts` said, because its definition passed
 * `allowLive: false`. Now the composition root answers each partner's `TRAVEL_<ID>_LIVE` from the
 * settings file alone, as it does a processor's (PM8), and the definition reads it. Every switch ships
 * off, so nothing changes until the founders flip one. Made-up keys, built at run time; nothing
 * reaches a partner.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { amadeusDefinition } from "@adapters/flights/amadeus/definition";
import { duffelOrdersDefinition } from "@adapters/flights/duffel-orders/definition";
import { bookingDemandDefinition } from "@adapters/stays/booking-demand/definition";
import { expediaRapidDefinition } from "@adapters/stays/expedia-rapid/definition";
import type * as Settings from "@config/settings";
import { defineAdapter, plannedAdapter } from "@core/ports/common";
import type { AdapterEnv, Ctl } from "@core/ports/common";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import type { PageReadPort } from "@core/ports/page-read";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@config/settings");
});

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const madeUp = (...parts: string[]) => [...parts, "x".repeat(12)].join("_");

/** The settings file with only the named partners' `live` switches on. */
function liveFor(...ids: string[]) {
  vi.doMock("@config/settings", async (importOriginal) => {
    const actual = await importOriginal<typeof Settings>();
    return {
      ...actual,
      travelPartners: {
        ...actual.travelPartners,
        partners: Object.fromEntries(
          Object.entries(actual.travelPartners.partners).map(([id, own]) => [
            id,
            { ...own, live: ids.includes(id) },
          ])
        ),
      },
    };
  });
}

const flightQuery = {
  from: "JFK",
  to: "ORD",
  departOn: "2026-12-04",
  adults: 1,
};
const stayQuery = {
  near: "Harbour",
  point: { latitude: 40.7, longitude: -74 },
  checkIn: "2026-12-10",
  checkOut: "2026-12-12",
  guests: 2,
  rooms: 1,
};

/** Each travel adapter in its live mode, and one search through it. */
const partners = [
  {
    id: "duffel-orders",
    env: { DUFFEL_API_TOKEN: madeUp("duffel", "live") },
    search: (env: AdapterEnv, fetch: typeof globalThis.fetch) =>
      duffelOrdersDefinition
        .create({
          env,
          fetch,
          now: () => testNow,
          routeFor: () => ({ model: "unused" }),
        })
        .search(flightQuery, ctl),
  },
  {
    id: "amadeus",
    env: {
      AMADEUS_CLIENT_ID: madeUp("client"),
      AMADEUS_CLIENT_SECRET: madeUp("secret"),
      AMADEUS_BASE_URL: "https://api.amadeus.com",
    },
    search: (env: AdapterEnv, fetch: typeof globalThis.fetch) =>
      amadeusDefinition
        .create({
          env,
          fetch,
          now: () => testNow,
          routeFor: () => ({ model: "unused" }),
        })
        .search(flightQuery, ctl),
  },
  {
    id: "expedia-rapid",
    env: {
      EXPEDIA_RAPID_API_KEY: madeUp("key"),
      EXPEDIA_RAPID_SHARED_SECRET: madeUp("secret"),
      EXPEDIA_RAPID_ENV: "production",
    },
    search: (env: AdapterEnv, fetch: typeof globalThis.fetch) =>
      expediaRapidDefinition
        .create({
          env,
          fetch,
          now: () => testNow,
          routeFor: () => ({ model: "unused" }),
        })
        .search(stayQuery, ctl),
  },
  {
    id: "booking-demand",
    env: {
      BOOKING_DEMAND_API_KEY: madeUp("key"),
      BOOKING_DEMAND_AFFILIATE_ID: "123456",
      BOOKING_DEMAND_ENV: "production",
    },
    search: (env: AdapterEnv, fetch: typeof globalThis.fetch) =>
      bookingDemandDefinition
        .create({
          env,
          fetch,
          now: () => testNow,
          routeFor: () => ({ model: "unused" }),
        })
        .search(stayQuery, ctl),
  },
] as const;

/** A fetch that answers nothing: reaching it means the switch let the search through. */
const reached = () => Promise.reject(new Error("reached the partner"));

/** What a live search ends on: the switch's refusal, or the partner reached. */
async function liveSearch(
  partner: (typeof partners)[number],
  switchOn: boolean
) {
  const { travelLiveSwitch } = await import("@compose/travel-switches");
  const env: AdapterEnv = {
    ...partner.env,
    [travelLiveSwitch(partner.id)]: switchOn ? "on" : undefined,
  };
  return partner.search(env, reached).then(
    () => "answered",
    (cause: unknown) =>
      cause instanceof Error &&
      "code" in cause &&
      cause.code === "travel.live_off"
        ? "travel.live_off"
        : "reached the partner"
  );
}

describe("a travel partner's live switch reaches its adapter (91)", () => {
  it("each definition declares its switch and goes live only when it is on", async () => {
    const { travelLiveSwitch } = await import("@compose/travel-switches");
    for (const partner of partners) {
      const definition = {
        "duffel-orders": duffelOrdersDefinition,
        amadeus: amadeusDefinition,
        "expedia-rapid": expediaRapidDefinition,
        "booking-demand": bookingDemandDefinition,
      }[partner.id];
      expect([partner.id, definition.optionalEnv]).toEqual([
        partner.id,
        expect.arrayContaining([travelLiveSwitch(partner.id)]),
      ]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One partner at a time, for a clear failure.
      expect([partner.id, await liveSearch(partner, false)]).toEqual([
        partner.id,
        "travel.live_off",
      ]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One partner at a time, for a clear failure.
      expect([partner.id, await liveSearch(partner, true)]).toEqual([
        partner.id,
        "reached the partner",
      ]);
    }
  });

  it("answers a switch from the settings file alone, never the environment", async () => {
    liveFor("amadeus");
    const { travelLiveSwitch, withTravelSwitches } =
      await import("@compose/travel-switches");
    const read = withTravelSwitches((name) =>
      name.endsWith("_LIVE") ? "on" : "kept"
    );
    expect(partners.map(({ id }) => [id, read(travelLiveSwitch(id))])).toEqual([
      ["duffel-orders", undefined],
      ["amadeus", "on"],
      ["expedia-rapid", undefined],
      ["booking-demand", undefined],
    ]);
    // A name that only looks like a switch is not passed through, and any other name is.
    expect(read("TRAVEL_SOMETHING_ELSE_LIVE")).toBeUndefined();
    expect(read("DUFFEL_API_TOKEN")).toBe("kept");
  });

  it("is handed to an adapter by the composition root from the settings file", async () => {
    liveFor("duffel-orders");
    const { createComposition } = await import("@compose/stack");
    const { travelLiveSwitch } = await import("@compose/travel-switches");
    const seen: AdapterEnv[] = [];
    // A page reader that asks for two switches, to see what the root hands an adapter.
    const reader = defineAdapter({
      handling: testHandling("reader-a", "page-read"),
      requiredEnv: [],
      optionalEnv: [
        travelLiveSwitch("duffel-orders"),
        travelLiveSwitch("amadeus"),
      ],
      create: ({ env }): PageReadPort => {
        seen.push(env);
        return {
          read: (request) =>
            Promise.resolve({
              url: request.url,
              text: "words",
              mediaType: "text/html",
              complete: true,
            }),
          fetchPicture: () => Promise.reject(new Error("No pictures here.")),
        };
      },
    });
    const composition = createComposition({
      file: testPlane((input) => {
        const main = input.stacks.main;
        if (main) main["page-read"] = ["reader-a"];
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
        reader,
      ],
      // The environment says every switch is on: only the settings file may say so.
      readEnv: (name) => (name.endsWith("_LIVE") ? "on" : undefined),
      refreshMs: 1000,
      production: true,
      now: () => testNow,
      decisionSink: () => Promise.resolve(),
      fetch,
    });
    await composition
      .stackFor("us")
      .pageRead.read(
        { url: "https://jobs.example/a", fresh: true },
        { ...ctl, correlationHash: "subject-a" }
      );
    expect(seen).toEqual([
      {
        [travelLiveSwitch("duffel-orders")]: "on",
        [travelLiveSwitch("amadeus")]: undefined,
      },
    ]);
  });
});
