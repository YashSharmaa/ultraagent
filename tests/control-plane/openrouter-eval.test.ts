/**
 * Who reaches OpenRouter (decisions ORA8, BM1, BM10 and ORF3). The eval stack is for measuring
 * models: internal only, no market names it, and FD1's overlay never brings it. The founders' Opus
 * stack, `openrouter-best`, is internal only too, and no market names it either, by the founders'
 * choice (BM10); since ORF3 the founders' three name `openrouter-fallback` instead, whose own tests
 * are `openrouter-behind-openai.test.ts`. Here "off" is the founders with no internal stack, as they ran
 * before ORF3 (`foundersOnTheirOwnStack`). With the switch made
 * (`tests/helpers/founders-on-opus.ts`: the real config with `in`, `au` and `us` naming it as their
 * internal stack), at `internal` the founders there resolve to it and reach OpenRouter on `reply`
 * alone; nobody resolves to it at beta, live or waitlist; a tester never gets it; and every other
 * market resolves exactly as with the switch off. An eval can still put the eval stack on the dev
 * market for one run, and then `reply` and `coordinator` go to OpenRouter first, OpenAI stands
 * behind each, and quick questions stay on Jev. Against the real config.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { resolveChain } from "@core/control-plane/chain";
import {
  buildAdapterCatalog,
  chainCandidates,
} from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { validateControlPlane } from "@core/control-plane/define";
import {
  buildEffectiveControlPlane,
  controlPlaneTree,
  setAtPath,
} from "@core/control-plane/overrides";
import type {
  ControlPlane,
  JsonValue,
  LlmRoute,
} from "@core/control-plane/types";
import {
  decideFamilySchema,
  llmRouteSchema,
  llmRouteSpecSchema,
} from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";
import {
  foundersOnOpus,
  foundersOnTheirOwnStack,
} from "@tests/helpers/founders-on-opus";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const stackId = "openrouter-eval";
const foundersStack = "openrouter-best";
/** The markets the founders test from (TC1). */
const founders = ["au", "in", "us"];
const declarations = adapterRegistry.map((definition) => definition.handling);

/** The real file with the founders switched on (BM1), which the file leaves off (BM10). */
const switched = foundersOnOpus();
/** The real file with the founders on no internal stack, as they ran before ORF3. */
const unswitched = foundersOnTheirOwnStack();
/** The founders' stack as the file stands (ORF3, ORV11). */
const fallbackStack = "openrouter-fallback";

function fileWith(edits: Readonly<Record<string, JsonValue>>) {
  const tree = Object.entries(edits).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  return validateControlPlane(tree);
}

/** The file with database rows on it, then FD1's overlay, as a running server sees it. */
function served(file: ControlPlane, rows: Readonly<Record<string, JsonValue>>) {
  return buildEffectiveControlPlane({
    file,
    declarations,
    layers: [
      {
        source: "db",
        entries: Object.entries(rows).map(([path, value]) => ({ path, value })),
      },
    ],
  });
}

const markets = Object.keys(controlPlane.markets);
const routes: readonly LlmRoute[] = llmRouteSchema.options;

/** Every adapter a market's model calls could reach, on any route or quick question. */
function reachable(plane: ControlPlane, market: string) {
  return new Set([
    ...chainCandidates(plane, market, "llm").map(({ adapter }) => adapter),
    ...routes.flatMap((route) =>
      chainCandidates(plane, market, "llm", undefined, undefined, route).map(
        ({ adapter }) => adapter
      )
    ),
  ]);
}

/** Where each route and each family of quick questions goes in a market, by adapter. */
function chainsOf(plane: ControlPlane, market: string) {
  return {
    stack: plane.markets[market]?.stack,
    routes: Object.fromEntries(
      routes.map((route) => [
        route,
        chainCandidates(plane, market, "llm", undefined, undefined, route).map(
          ({ adapter }) => adapter
        ),
      ])
    ),
    quick: Object.fromEntries(
      decideFamilySchema.options.map((family) => [
        family,
        chainCandidates(plane, market, "llm", undefined, family).map(
          ({ adapter }) => adapter
        ),
      ])
    ),
  };
}

/** Where a group chat's call on this route goes in a market (BV1). */
function groupChain(plane: ControlPlane, market: string, route: LlmRoute) {
  return chainCandidates(
    plane,
    market,
    "llm",
    undefined,
    undefined,
    route,
    true
  ).map(({ adapter }) => adapter);
}

const allInternal = Object.fromEntries(
  markets.map((market) => [`markets.${market}.status`, "internal"])
);

describe("the OpenRouter stacks (ORA8, as BM1 and BM10 amend it)", () => {
  it("are both internal only; no market names either as the file stands (BM10), where the founders' three name openrouter-fallback (ORF3, ORV11), and switched on the founders' three alone name theirs", () => {
    expect(controlPlane.stacks[stackId]?.internalOnly).toBe(true);
    expect(controlPlane.stacks[foundersStack]?.internalOnly).toBe(true);
    for (const [id, market] of Object.entries(controlPlane.markets)) {
      expect([id, market.stack]).not.toEqual([id, stackId]);
      expect([id, market.stack]).not.toEqual([id, foundersStack]);
      expect([id, market.internalStack]).toEqual([
        id,
        founders.includes(id) ? fallbackStack : undefined,
      ]);
    }
    for (const [id, market] of Object.entries(switched.markets)) {
      expect([id, market.stack]).not.toEqual([id, stackId]);
      expect([id, market.stack]).not.toEqual([id, foundersStack]);
      expect([id, market.internalStack]).not.toEqual([id, stackId]);
      expect([id, market.internalStack]).toEqual([
        id,
        founders.includes(id) ? foundersStack : undefined,
      ]);
    }
  });

  // FD1's overlay acts at `internal` alone, so that is where every market is put: once with the
  // switch made and once on the file as it stands, as it is slow to apply a row to each of some two
  // hundred markets.
  let onAtInternal: ControlPlane | undefined;
  let offAtInternal: ControlPlane | undefined;
  beforeAll(() => {
    onAtInternal = served(switched, allInternal).plane;
    offAtInternal = served(unswitched, allInternal).plane;
  }, 120_000);

  it("is what the founders run at internal once switched on, with OpenRouter on reply alone and OpenAI behind it", () => {
    for (const market of founders) {
      // With no internal stack they run on their own stack, and reach OpenRouter on nothing.
      expect([market, offAtInternal?.markets[market]?.stack]).toEqual([
        market,
        controlPlane.markets[market]?.stack,
      ]);
      expect([
        market,
        offAtInternal
          ? reachable(offAtInternal, market).has("openrouter")
          : true,
      ]).toEqual([market, false]);
      expect([market, onAtInternal?.markets[market]?.stack]).toEqual([
        market,
        foundersStack,
      ]);
      const on = onAtInternal && chainsOf(onAtInternal, market);
      const off = offAtInternal && chainsOf(offAtInternal, market);
      expect(on?.routes.reply).toEqual(["openrouter", "openai"]);
      // Every other route, and every family of quick questions, goes where it went.
      expect({ ...on?.routes, reply: [] }).toEqual({
        ...off?.routes,
        reply: [],
      });
      expect(on?.quick).toEqual(off?.quick);
      expect(off?.routes.reply).toEqual(["openai"]);
    }
  });

  // A group chat carries what other people in the room wrote, so the founders' own best model
  // never reads it, at internal too: every route a group's turn takes goes where the founders'
  // chats go with the switch off (decision BV1).
  it("never takes a group chat's call: the founders' groups stay where their chats were before", () => {
    for (const market of founders) {
      if (!onAtInternal || !offAtInternal) throw new Error("not served");
      expect([market, groupChain(onAtInternal, market, "reply")]).toEqual([
        market,
        ["openai"],
      ]);
      for (const route of routes) {
        expect([
          market,
          route,
          groupChain(onAtInternal, market, route),
        ]).toEqual([
          market,
          route,
          chainCandidates(
            offAtInternal,
            market,
            "llm",
            undefined,
            undefined,
            route
          ).map(({ adapter }) => adapter),
        ]);
      }
    }
  });

  it("leaves every other market as it was at internal, and none of them reaches OpenRouter, switched on or off", () => {
    for (const market of markets.filter((id) => !founders.includes(id))) {
      expect([
        market,
        onAtInternal ? chainsOf(onAtInternal, market) : undefined,
      ]).toEqual([
        market,
        offAtInternal ? chainsOf(offAtInternal, market) : undefined,
      ]);
      for (const effective of [onAtInternal, offAtInternal]) {
        expect([
          market,
          effective ? reachable(effective, market).has("openrouter") : true,
        ]).toEqual([market, false]);
      }
    }
  });

  it("is never the stack at beta, live or waitlist, where the founders' markets run as before", () => {
    for (const status of ["beta", "live", "waitlist"]) {
      const rows = Object.fromEntries(
        founders.map((market) => [`markets.${market}.status`, status])
      );
      const effective = served(switched, rows).plane;
      const off = served(controlPlane, rows).plane;
      for (const market of [...founders, "dev"]) {
        expect(effective.markets[market]?.stack).not.toBe(stackId);
        expect(effective.markets[market]?.stack).not.toBe(foundersStack);
        expect(reachable(effective, market).has("openrouter")).toBe(false);
        expect(chainsOf(effective, market)).toEqual(chainsOf(off, market));
      }
    }
  });

  it("reaches a closed-beta tester where the founders stand, and nobody at beta (ORV7; the founders' answer (f), CBT1)", () => {
    const world = (plane: ControlPlane): PolicyWorld => ({
      plane,
      policyVersion: policyVersionOf(plane, declarations),
      catalog: buildAdapterCatalog(adapterRegistry),
      now: Date.parse("2026-11-14T12:00:00Z"),
      production: false,
      signoffs: everySignoff,
      envFor: () => ({
        OPENAI_API_KEY: "made-up-openai-key",
        OPENROUTER_API_KEY: "made-up-openrouter-key",
      }),
    });
    for (const market of founders) {
      const atBeta = served(switched, {
        [`markets.${market}.status`]: "beta",
      }).plane;
      const tester = resolveChain(world(atBeta), market, "llm", {
        route: "reply",
        betaAllowlisted: true,
      });
      expect(tester.chain.map((entry) => entry.adapter)).toEqual(["openai"]);
      expect(tester.denied.map((entry) => entry.adapter)).not.toContain(
        "openrouter"
      );
      const inside = served(switched, {
        [`markets.${market}.status`]: "internal",
      }).plane;
      // A closed-beta tester at internal answers from the founders' chain, the stack included.
      const closedBeta = resolveChain(world(inside), market, "llm", {
        route: "reply",
        betaAllowlisted: true,
        internalSubject: false,
      });
      const founder = resolveChain(world(inside), market, "llm", {
        route: "reply",
        internalSubject: true,
      });
      expect(closedBeta.chain.map((entry) => entry.adapter)).toEqual(
        founder.chain.map((entry) => entry.adapter)
      );
      expect(closedBeta.chain.length).toBeGreaterThan(0);
      const outsider = resolveChain(world(inside), market, "llm", {
        route: "reply",
        betaAllowlisted: false,
        internalSubject: false,
      });
      expect(outsider.chain).toEqual([]);
    }
  });

  it("cannot be a market's own stack, nor be brought in by a database row", () => {
    for (const stack of [stackId, foundersStack]) {
      const own = fileWith({ "markets.us.stack": stack });
      expect(own.ok ? "" : own.issues.join(" ")).toContain(
        "may only be a market's internalStack"
      );
    }
    // As the file stands, a row cannot move the founders to either stack (BM10), from the one the
    // file names (ORF3, ORV11), and with no internal stack it cannot give them one.
    for (const stack of [stackId, foundersStack]) {
      const switchedOn = served(controlPlane, {
        "markets.us.status": "internal",
        "markets.us.internalStack": stack,
      });
      expect(
        switchedOn.rejected.flatMap((layer) => layer.issues).join(" ")
      ).toContain("markets.us.internalStack");
      expect(switchedOn.plane.markets.us?.stack).toBe(fallbackStack);
      const given = served(unswitched, {
        "markets.us.status": "internal",
        "markets.us.internalStack": stack,
      });
      expect(
        given.rejected.flatMap((layer) => layer.issues).join(" ")
      ).toContain("markets.us.internalStack");
      expect(given.plane.markets.us?.stack).toBe("openai-direct");
    }
    // Switched on, a row cannot change the founders' one, nor bring it where the file names none.
    const added = served(switched, {
      "markets.us.status": "internal",
      "markets.us.internalStack": stackId,
    });
    expect(added.rejected.flatMap((layer) => layer.issues).join(" ")).toContain(
      "markets.us.internalStack"
    );
    expect(added.plane.markets.us?.stack).toBe(foundersStack);
    const elsewhere = served(switched, {
      "markets.ca.status": "internal",
      "markets.ca.internalStack": foundersStack,
    });
    expect(
      elsewhere.rejected.flatMap((layer) => layer.issues).join(" ")
    ).toContain("markets.ca.internalStack");
    expect(elsewhere.plane.markets.ca?.stack).toBe("openai-direct");
  });
});

describe("an eval's run on it (ORA8)", () => {
  const onDev = fileWith({
    "markets.dev.status": "internal",
    "markets.dev.internalStack": stackId,
  });
  if (!onDev.ok) throw new Error(onDev.issues.join("\n"));
  const effective = served(onDev.plane, {}).plane;
  const chain = (route?: LlmRoute, family?: "message" | "safety") =>
    chainCandidates(effective, "dev", "llm", undefined, family, route).map(
      ({ adapter }) => adapter
    );

  it("puts reply and coordinator on OpenRouter first, with OpenAI behind each", () => {
    expect(effective.markets.dev?.stack).toBe(stackId);
    expect(chain("reply")).toEqual(["openrouter", "openai"]);
    expect(chain("coordinator")).toEqual(["openrouter", "openai"]);
    expect(chain("compaction")).toEqual(["openai"]);
    expect(chain("triage")).toEqual(["openai"]);
  });

  it("keeps quick questions on Jev, with Decisions behind it", () => {
    expect(chain(undefined, "message")).toEqual(["typesafe", "openai"]);
    expect(chain(undefined, "safety")).toEqual(["typesafe", "openai"]);
  });

  it("names only models the adapter will send, on the routes it serves", () => {
    const definition = adapterRegistry.find(({ id }) => id === "openrouter");
    const table = controlPlane.stacks[stackId]?.llm.routes.openrouter;
    for (const route of ["reply", "coordinator", "deep"] as const) {
      const spec = table?.[route];
      if (!spec) throw new Error(`no ${route} route`);
      expect(
        (definition?.checkRoute?.(llmRouteSpecSchema.parse(spec)) ?? []).filter(
          (issue) => issue.kind === "refused"
        )
      ).toEqual([]);
    }
  });
});
