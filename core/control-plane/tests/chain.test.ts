import { describe, expect, it } from "vitest";
import {
  chainOrThrow,
  effectiveLlmRoute,
  resolveChain,
} from "@core/control-plane/chain";
import { EmptyChainError } from "@core/ports/common";
import {
  permissivePolicy,
  testAdapter,
  testAdapters,
  testPlane,
  testWorld,
} from "@tests/helpers/control-plane";

const inCountry = {
  processing: {
    geo: "country:AU",
    scope: "country",
    enforcement: "endpoint-bound",
  },
} as const;
const global = {
  processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
} as const;

function adapterIds(entries: readonly { readonly adapter: string }[]) {
  return entries.map((entry) => entry.adapter);
}

describe("resolveChain", () => {
  it("returns adapters in the market's order", () => {
    const resolution = resolveChain(testWorld(), "us", "search");
    expect(adapterIds(resolution.chain)).toEqual(["search-a", "search-b"]);
    expect(resolution.denied).toEqual([]);
    expect(resolution.error).toBeNull();
  });

  it("lets a market reorder a port with one line", () => {
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (us) us.overrides = { search: ["search-b", "search-a"] };
    });
    expect(
      adapterIds(resolveChain(testWorld(plane), "us", "search").chain)
    ).toEqual(["search-b", "search-a"]);
  });

  it("drops a denied adapter from the chain and says exactly why", () => {
    const world = testWorld(undefined, [
      testAdapter("search-a", "search", global),
      testAdapter("search-b", "search"),
    ]);
    const plane = testPlane((input) => {
      const us = input.markets.us;
      if (us) {
        us.dataPolicy = { ...permissivePolicy, allowProcessingIn: ["US"] };
      }
    });
    const resolution = resolveChain({ ...world, plane }, "us", "search");
    expect(adapterIds(resolution.chain)).toEqual(["search-b"]);
    expect(adapterIds(resolution.denied)).toEqual(["search-a"]);
    expect(resolution.denied[0]?.decision.reasons[0]?.code).toBe(
      "policy.processing_geo_not_allowed"
    );
  });

  // The region lock itself: a fallback can never be a route the market refused.
  it("never falls through to a global route when in-country adapters fail", () => {
    const plane = testPlane((input) => {
      const au = input.markets.au;
      if (au) {
        au.dataPolicy = {
          ...permissivePolicy,
          allowProcessingIn: ["country:AU"],
        };
      }
    });
    const world = testWorld(plane, [
      testAdapter("search-a", "search", global),
      testAdapter("search-b", "search", inCountry),
    ]);
    expect(adapterIds(resolveChain(world, "au", "search").chain)).toEqual([
      "search-b",
    ]);

    const noCompliantAdapter = testWorld(plane, [
      testAdapter("search-a", "search", global),
      testAdapter("search-b", "search", global),
    ]);
    const empty = resolveChain(noCompliantAdapter, "au", "search");
    expect(empty.chain).toEqual([]);
    expect(empty.error).toBeInstanceOf(EmptyChainError);
    expect(() => chainOrThrow(empty)).toThrow(EmptyChainError);
  });

  it("makes an empty required chain a typed error carrying the reasons", () => {
    const resolution = resolveChain(testWorld(undefined, []), "us", "llm");
    expect(resolution.required).toBe(true);
    expect(resolution.error).toBeInstanceOf(EmptyChainError);
    expect(resolution.error?.market).toBe("us");
    expect(resolution.error?.port).toBe("llm");
    expect(resolution.error?.reasons.map((reason) => reason.code)).toContain(
      "availability.not_registered"
    );
  });

  it("gives the user a short honest line that names no vendor", () => {
    const { error } = resolveChain(testWorld(), "eu", "llm");
    expect(error?.userMessage.length).toBeLessThan(60);
    expect(error?.userMessage).not.toMatch(/llm|adapter|search|policy/iu);
  });

  it("denies everything in an off market with its status as the reason", () => {
    const resolution = resolveChain(testWorld(), "eu", "llm");
    expect(resolution.chain).toEqual([]);
    expect(resolution.denied[0]?.decision.deniedAt).toBe("market");
    expect(resolution.denied[0]?.decision.reasons[0]?.code).toBe("market.off");
  });

  it("is a typed error for a market that does not exist", () => {
    const resolution = resolveChain(testWorld(), "atlantis", "llm");
    expect(resolution.error?.reasons[0]?.code).toBe("market.unknown");
  });

  it("is a typed error when a market lists nothing for a port", () => {
    const resolution = resolveChain(testWorld(), "us", "browser");
    expect(resolution.required).toBe(false);
    expect(resolution.error?.reasons[0]?.code).toBe("toggle.port_unlisted");
  });

  it("resolves a channel port per channel, so a toggle applies to one app", () => {
    const world = testWorld();
    expect(
      adapterIds(
        resolveChain(world, "us", "channel", { channel: "telegram" }).chain
      )
    ).toEqual(["chat-a"]);
    const whatsapp = resolveChain(world, "us", "channel", {
      channel: "whatsapp",
    });
    expect(whatsapp.chain).toEqual([]);
    expect(whatsapp.denied[0]?.decision.reasons[0]?.code).toBe(
      "toggle.channel_off"
    );
  });

  it("lists every channel's adapters when no channel is named", () => {
    const resolution = resolveChain(testWorld(), "us", "channel");
    expect(adapterIds(resolution.chain)).toEqual(["chat-a"]);
    expect(adapterIds(resolution.denied)).toEqual(["chat-b"]);
    expect(resolution.chain[0]?.channel).toBe("telegram");
  });

  it("checks a feature against each adapter in the chain", () => {
    const world = testWorld(undefined, [
      testAdapter("search-a", "search", { features: {} }),
      testAdapter("search-b", "search"),
      ...testAdapters.filter((adapter) => adapter.port !== "search"),
    ]);
    const resolution = resolveChain(world, "us", "search", {
      features: ["vision"],
    });
    expect(adapterIds(resolution.chain)).toEqual(["search-b"]);
    expect(resolution.denied[0]?.decision.reasons[0]?.code).toBe(
      "policy.feature_undeclared"
    );
  });

  it("does not hand back an adapter that needs approval as if it passed", () => {
    const plane = testPlane((input) => {
      input.rules = [
        {
          id: "approve-search-a",
          when: { adapter: "search-a" },
          effect: "require_approval",
        },
      ];
    });
    const resolution = resolveChain(testWorld(plane), "us", "search");
    expect(adapterIds(resolution.chain)).toEqual(["search-b"]);
    expect(resolution.denied[0]?.decision.outcome).toBe("require_approval");
  });
});

describe("effectiveLlmRoute", () => {
  it("merges one market's edit over the stack's route", () => {
    const plane = testPlane((input) => {
      const stack = input.stacks.main;
      const route = stack?.llm.routes["llm-a"];
      if (route) route.reply = { model: "stack-model", reasoning: "none" };
      const us = input.markets.us;
      if (us) {
        us.overrides = {
          llm: { routes: { "llm-a": { reply: { model: "market-model" } } } },
        };
      }
    });
    expect(effectiveLlmRoute(plane, "us", "llm-a", "reply")).toEqual({
      model: "market-model",
      reasoning: "none",
    });
    expect(effectiveLlmRoute(plane, "au", "llm-a", "reply")).toEqual({
      model: "stack-model",
      reasoning: "none",
    });
  });
});
