/**
 * The agent protocols' switches and rows (AGP2; AGB-p1-p2-1, AGB-p1-p2-2): each a feature in the
 * file, deny by default where its data policy cannot pass, on for the founders and testers at
 * `internal` through FD1, and the catalog's two tools in the tools table, read as outside words.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { mcpCandidates, mcpServers, mcpTools } from "@config/mcp";
import { agentProtocols } from "@config/settings";
import type { X402Policy } from "@core/agent-protocols/x402";
import { tools } from "@config/tools";
import { servedRowPrefix, servedTools } from "@core/agent-protocols/mcp-server";
import {
  buildAdapterCatalog,
  decide,
  toolEntryOf,
} from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";

const launch = ["us", "au", "in"];

const atInternal = buildEffectiveControlPlane({
  file: controlPlane,
  declarations: adapterRegistry.map((definition) => definition.handling),
  layers: [
    {
      source: "db",
      entries: launch.map((market) => ({
        path: `markets.${market}.status`,
        value: "internal",
      })),
    },
  ],
}).plane;

describe("the agent protocols' switches (AGP2)", () => {
  it("ship mcpConnections off where a launch market opens, since no server is vetted for its data policy to pass", () => {
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.mcpConnections).toBe(false);
    }
    expect(mcpServers).toEqual({});
  });

  it("ship discovery on in every launch market: public, and about nobody", () => {
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.agentDiscovery).toBe(true);
    }
  });

  it("reach the founders and testers at internal (FD1)", () => {
    for (const market of launch) {
      expect(atInternal.markets[market]?.features.mcpConnections).toBe(true);
      expect(atInternal.markets[market]?.features.agentDiscovery).toBe(true);
    }
  });

  it("are declared only in the launch markets and the states inside them: elsewhere unknown is off", () => {
    const declaring = Object.entries(controlPlane.markets).filter(
      ([, market]) =>
        Object.hasOwn(market.features, "mcpConnections") ||
        Object.hasOwn(market.features, "agentDiscovery")
    );
    expect(
      declaring.filter(
        ([id, market]) =>
          !launch.includes(id) && !launch.includes(market.subdivision?.of ?? "")
      )
    ).toEqual([]);
  });
});

describe("our MCP server's switch and rows (P3; AGP4, AGB-p3-1)", () => {
  it("ships mcpServer off where a launch market opens, and on for the founders and testers at internal", () => {
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.mcpServer).toBe(false);
      expect(atInternal.markets[market]?.features.mcpServer).toBe(true);
    }
  });

  it("ships Dynamic Client Registration off where a launch market opens, and on at internal first (AGR-s1-6)", () => {
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.mcpClientRegistration).toBe(
        false
      );
      expect(atInternal.markets[market]?.features.mcpClientRegistration).toBe(
        true
      );
    }
    const silent = Object.entries(controlPlane.markets).filter(
      ([id, market]) =>
        !launch.includes(id) &&
        !launch.includes(market.subdivision?.of ?? "") &&
        Object.hasOwn(market.features, "mcpClientRegistration")
    );
    expect(silent).toEqual([]);
  });

  it("gives every served tool its row, marked to publish, behind mcpServer, and never an irreversible one", () => {
    for (const name of Object.keys(servedTools)) {
      const row = toolEntryOf(controlPlane, `${servedRowPrefix}${name}`);
      expect(row).toMatchObject({ feature: "mcpServer", mcpPublish: true });
      expect(row?.effectClass).not.toBe("irreversible");
      expect(row?.reads).toBeDefined();
    }
    // Nothing else is served: no other row says publish, and agent_update has none.
    expect(
      Object.entries(tools)
        .filter(([, row]) => "mcpPublish" in row)
        .map(([name]) => name)
        .toSorted()
    ).toEqual(
      Object.keys(servedTools)
        .map((name) => `${servedRowPrefix}${name}`)
        .toSorted()
    );
    expect(toolEntryOf(controlPlane, `${servedRowPrefix}agent_update`)).toBe(
      undefined
    );
  });

  it("puts the chat's own two tools behind mcpServer, the disconnect with its slot", () => {
    expect(toolEntryOf(controlPlane, "agent-apps")).toMatchObject({
      effectClass: "read",
      feature: "mcpServer",
    });
    expect(toolEntryOf(controlPlane, "agent-app-disconnect")).toMatchObject({
      effectClass: "reversible",
      feature: "mcpServer",
      slots: { app: "id" },
    });
  });
});

describe("the catalog's rows (HX87, AGB-p1-p2-1)", () => {
  it("lists eve__search and eve__tool by name, each a read of words from outside", () => {
    for (const name of ["eve__search", "eve__tool"]) {
      expect(toolEntryOf(controlPlane, name)).toEqual({
        effectClass: "read",
        reads: "outside",
        screenAs: "tool_result",
      });
    }
    // The framework's other own tools keep their family row, `eve__*`, itself a read of words from
    // outside since v0.33.11 (the screen-coverage rows).
    expect(toolEntryOf(controlPlane, "eve__skill")).toEqual({
      effectClass: "read",
      reads: "outside",
      screenAs: "tool_result",
    });
  });

  it("puts every vetted server's tools in the table, and no others", () => {
    const rows = Object.keys(tools).filter((name) =>
      Object.keys(mcpServers).some((server) => name.startsWith(`${server}__`))
    );
    expect(rows.toSorted()).toEqual(Object.keys(mcpTools).toSorted());
  });
});

describe("A2A's switches, rows and data policy (P4, P5; AGP2, AGP5, AGP6)", () => {
  const declarations = adapterRegistry.map((definition) => definition.handling);
  const now = Date.parse("2026-11-25T12:00:00Z");
  const worldOf = (plane: ControlPlane): PolicyWorld => ({
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now,
    production: true,
    signoffs: everySignoff,
    envFor: () => ({}),
  });
  const atBeta = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "db",
        entries: launch.map((market) => ({
          path: `markets.${market}.status`,
          value: "beta",
        })),
      },
    ],
  }).plane;

  it("ships both switches on in every launch market, and through FD1 at internal", () => {
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.a2aInbound).toBe(true);
      expect(controlPlane.markets[market]?.features.a2aOutbound).toBe(true);
      expect(atInternal.markets[market]?.features.a2aInbound).toBe(true);
      expect(atInternal.markets[market]?.features.a2aOutbound).toBe(true);
    }
  });

  it.each(launch)(
    "lets the a2a adapter pass the data policy in %s for each switch, at beta and at internal",
    (market) => {
      for (const plane of [atBeta, atInternal]) {
        for (const feature of ["a2aInbound", "a2aOutbound"]) {
          const decision = decide(worldOf(plane), {
            market,
            port: "agent-peers",
            adapter: "a2a",
            features: [feature],
            internalSubject: true,
            betaAllowlisted: true,
          });
          expect(decision.outcome, `${market} ${feature}`).toBe("allow");
        }
      }
    }
  );

  it("is off in a market that never declares it: unknown is off", () => {
    const silent = Object.entries(controlPlane.markets).filter(
      ([id, market]) =>
        !launch.includes(id) &&
        !launch.includes(market.subdivision?.of ?? "") &&
        market.features.a2aInbound === true
    );
    expect(silent).toEqual([]);
  });

  it("puts each tool behind its switch, every send irreversible with its slots, every read of another agent's words outside", () => {
    expect(toolEntryOf(controlPlane, "agent-handle")).toEqual({
      effectClass: "reversible",
      feature: "a2aInbound",
      slots: { block: "recipient" },
      reads: "own",
    });
    expect(toolEntryOf(controlPlane, "agent-requests")).toMatchObject({
      effectClass: "read",
      feature: "a2aInbound",
      reads: "outside",
      screenAs: "tool_result",
    });
    expect(toolEntryOf(controlPlane, "agent-request-answer")).toMatchObject({
      effectClass: "irreversible",
      feature: "a2aInbound",
      slots: { request: "id", to: "recipient", answer: "words" },
    });
    expect(toolEntryOf(controlPlane, "agent_find")).toMatchObject({
      effectClass: "read",
      port: "agent-peers",
      feature: "a2aOutbound",
      reads: "outside",
    });
    expect(toolEntryOf(controlPlane, "agent_ask")).toMatchObject({
      effectClass: "irreversible",
      port: "agent-peers",
      feature: "a2aOutbound",
      slots: { recipient: "recipient", words: "words", id: "id" },
    });
    // Finding a time reads their own calendar for busy times only, and sends nothing (AGR-s1-2).
    expect(toolEntryOf(controlPlane, "find-time")).toEqual({
      effectClass: "read",
      reads: "own",
      port: "calendar",
    });
    // Errands with businesses send nothing, behind their own switch (AGR-s2-2, AGR-s2-5).
    expect(toolEntryOf(controlPlane, "business-errand")).toEqual({
      effectClass: "read",
      reads: "own",
      feature: "businessAgents",
    });
    // Nothing A2A is served to an MCP client.
    for (const name of [
      "agent-handle",
      "agent-requests",
      "agent-request-answer",
      "agent_find",
      "agent_ask",
      "find-time",
      "business-errand",
    ]) {
      expect(toolEntryOf(controlPlane, name)).not.toHaveProperty("mcpPublish");
    }
  });
});

describe("errands with businesses' agents (agents round 2, s2; AGR-s2-5)", () => {
  it("ship businessAgents off where a launch market opens, and on for the founders and testers at internal", () => {
    // Off where a market opens: with deferred loading off outside `internal`, a turn there has
    // no room for one more tool under requirement 26, and a switch-gated tool is not counted by
    // `tool-chokepoints` (the plane is not read there), so this holds the switch instead.
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.businessAgents).toBe(false);
      expect(atInternal.markets[market]?.features.businessAgents).toBe(true);
    }
    const silent = Object.entries(controlPlane.markets).filter(
      ([id, market]) =>
        !launch.includes(id) &&
        !launch.includes(market.subdivision?.of ?? "") &&
        Object.hasOwn(market.features, "businessAgents")
    );
    expect(silent).toEqual([]);
  });

  it("ask at least three for quotes and show at least two", () => {
    expect(agentProtocols.business.quotesAskAtLeast).toBeGreaterThanOrEqual(3);
    expect(agentProtocols.business.quotesShowAtLeast).toBeGreaterThanOrEqual(2);
    expect(agentProtocols.business.targetsAtMost).toBeGreaterThanOrEqual(
      agentProtocols.business.quotesAskAtLeast
    );
  });
});

describe("agent payments and Web Bot Auth's switches (P6, P7; AGB-p6-p7-1 to AGB-p6-p7-6)", () => {
  it("ship AP2's own page and Web Bot Auth on in every launch market: neither uses a vendor", () => {
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.ap2Mandates).toBe(true);
      expect(controlPlane.markets[market]?.features.webBotAuth).toBe(true);
    }
  });

  it("ship shared payment tokens off where a market opens, and on for the founders at internal (FD1)", () => {
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.agentCheckout).toBe(false);
      expect(atInternal.markets[market]?.features.agentCheckout).toBe(true);
      expect(atInternal.markets[market]?.features.ap2Mandates).toBe(true);
      expect(atInternal.markets[market]?.features.webBotAuth).toBe(true);
    }
  });

  it("name only test networks and the exact scheme for x402's plumbing, never a main network", () => {
    const policy: X402Policy = agentProtocols.x402;
    expect(policy.testNetworks.toSorted()).toEqual([
      // Base Sepolia, Avalanche Fuji and Solana devnet, as x402's own specification names them.
      "eip155:43113",
      "eip155:84532",
      "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    ]);
    expect(policy.schemes).toEqual(["exact"]);
  });

  it("keep x402 off everywhere, the founders too, until they give the product a wallet", () => {
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.x402Payments).toBe(false);
      expect(atInternal.markets[market]?.features.x402Payments).toBe(false);
    }
  });

  it("move no money by themselves: payment rails stay off at internal, the founders too (BK13)", () => {
    for (const market of launch) {
      expect(atInternal.markets[market]?.features.paymentRails).not.toBe(true);
    }
  });
});

describe("agents round 2, step s3: bots as peers and HubSpot's own MCP server (AGR-s3-1, AGR-s3-5)", () => {
  const declarations = adapterRegistry.map((definition) => definition.handling);
  const worldOf = (plane: ControlPlane): PolicyWorld => ({
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now: Date.parse("2026-11-26T12:00:00Z"),
    production: true,
    signoffs: everySignoff,
    envFor: () => ({}),
  });
  const atBeta = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "db",
        entries: launch.map((market) => ({
          path: `markets.${market}.status`,
          value: "beta",
        })),
      },
    ],
  }).plane;

  it("ship telegramBotPeers off where a launch market opens, and on for the founders and testers at internal", () => {
    for (const market of launch) {
      expect(controlPlane.markets[market]?.features.telegramBotPeers).toBe(
        false
      );
      expect(atInternal.markets[market]?.features.telegramBotPeers).toBe(true);
    }
    const silent = Object.entries(controlPlane.markets).filter(
      ([id, market]) =>
        !launch.includes(id) &&
        !launch.includes(market.subdivision?.of ?? "") &&
        Object.hasOwn(market.features, "telegramBotPeers")
    );
    expect(silent).toEqual([]);
  });

  it("put which bots may reach them behind that switch, each change asked with the bot as its recipient", () => {
    expect(toolEntryOf(controlPlane, "agent-bots")).toEqual({
      effectClass: "reversible",
      feature: "telegramBotPeers",
      slots: { allow: "recipient", remove: "recipient" },
      reads: "own",
    });
    expect(toolEntryOf(controlPlane, "agent-bots")).not.toHaveProperty(
      "mcpPublish"
    );
  });

  it("cap our side's turns in one exchange, and come back to the person (rule 2)", () => {
    expect(agentProtocols.a2a.peerTurnsPerExchange).toBeGreaterThanOrEqual(1);
    expect(agentProtocols.a2a.peerTurnsPerExchange).toBeLessThanOrEqual(6);
  });

  it("hold HubSpot's own MCP server as a candidate, never a vetted server, beside our own adapter", () => {
    const hubspot = mcpCandidates.hubspot;
    expect(hubspot).toBeDefined();
    expect(Object.keys(mcpServers)).not.toContain("hubspot");
    expect(
      Object.keys(mcpTools).some((name) => name.startsWith("hubspot__"))
    ).toBe(false);
    // Read tools only, until an irreversible call through eve__tool writes its own intent row.
    expect(
      Object.values(hubspot.tools).every((tool) => tool.effectClass === "read")
    ).toBe(true);
    const ours = adapterRegistry.find(
      (definition) => definition.handling.adapterId === hubspot.alternativeTo
    );
    const theirs = adapterRegistry.find(
      (definition) => definition.handling.adapterId === hubspot.adapter
    );
    expect(ours?.handling.port).toBe("crm");
    expect(theirs?.handling.vendor).toEqual(ours?.handling.vendor);
  });

  it.each(launch)(
    "refuse HubSpot's own MCP server by data policy in %s, at beta and at internal, until it is vetted",
    (market) => {
      for (const plane of [atBeta, atInternal]) {
        const decision = decide(worldOf(plane), {
          market,
          adapter: "hubspot",
          features: ["mcpConnections"],
          internalSubject: true,
          betaAllowlisted: true,
        });
        expect(decision.outcome, `${market} mcpConnections`).toBe("deny");
        expect(decision.reasons.map((reason) => reason.code)).toContain(
          "policy.feature_forbidden_in_market"
        );
        // Our own adapter still serves the CRM where its own switch is on.
        const own = decide(worldOf(plane), {
          market,
          port: "crm",
          adapter: "hubspot",
          features: ["hubspotConnector"],
          internalSubject: true,
          betaAllowlisted: true,
        });
        expect(own.reasons.map((reason) => reason.code)).not.toContain(
          "policy.feature_forbidden_in_market"
        );
      }
    }
  );
});
