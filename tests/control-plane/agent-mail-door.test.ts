/**
 * The agent's own address, switched on for the founders and every accepted tester, who stand with
 * them at `internal` (am-close, AMH10; FD1, CBT1), now that the mail domain and its webhook exist.
 * Off in the file in every market, and off where a market opens: the founders' overlay turns
 * `agentEmail` on at `internal` alone. The door answers mail only where the feature is on, the
 * adapter has its three keys and the market's data policy takes the adapter; every agent-mail tool
 * needs the feature, so none is offered elsewhere.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { tools } from "@config/tools";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { decideMailDoor } from "@core/control-plane/door";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";

const declarations = adapterRegistry.map((definition) => definition.handling);

/** The adapter's three names, with made-up values: the door asks only that they are there. */
const mailEnv = {
  RESEND_API_KEY: "made-up-for-the-door",
  RESEND_WEBHOOK_SECRET: "made-up-for-the-door",
  AGENT_MAIL_DOMAIN: "mail.example.com",
};

function worldOf(
  plane: ControlPlane,
  env: Readonly<Record<string, string>>
): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now: Date.parse("2026-11-25T09:00:00Z"),
    production: true,
    signoffs: everySignoff,
    envFor: () => env,
  };
}

function planeWith(entries: Readonly<Record<string, JsonValue>>) {
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "db",
        entries: Object.entries(entries).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
  expect(effective.rejected).toEqual([]);
  return effective.plane;
}

/** Whether the market would serve the agent-mail port to the founders' or a tester's turn. */
function serves(plane: ControlPlane, market: string) {
  return (
    decide(worldOf(plane, mailEnv), {
      market,
      port: "agent-mail",
      adapter: "resend",
      features: ["agentEmail"],
      betaAllowlisted: true,
      internalSubject: true,
    }).outcome !== "deny"
  );
}

describe("the agent's own address, switched on at internal (AMH10)", () => {
  it("is off in the file in every market, so its door is shut", () => {
    for (const config of Object.values(controlPlane.markets)) {
      expect(config.features.agentEmail === true).toBe(false);
    }
    expect(decideMailDoor(worldOf(controlPlane, mailEnv))).toEqual({
      open: false,
      reason: "door.feature_off",
    });
  });

  // Replaced (AMH14): this held the door shut at internal on `policy.training_unknown`, Resend's
  // terms unread. The founders recorded them on 2026-11-25 from its DPA (no training on content,
  // by contract; the agreement's term, with no fixed number of days, then deleted within 90 days),
  // so the door opens at internal, on the declared `open-retention` exception, and nowhere above.
  it("opens for the founders and testers at internal, on the DPA's terms", () => {
    const declaration = declarations.find(
      (each) => each.port === "agent-mail" && each.adapterId === "resend"
    );
    expect(declaration?.training).toMatchObject({
      usesContentByDefault: false,
      disabledBy: "contract",
    });
    expect(declaration?.training.contractRef).toContain(
      "documented instructions"
    );
    expect(declaration?.retention.defaultContentDays).toBe("no-fixed-limit");
    expect(
      declaration?.evidence.some(
        (each) =>
          each.url === "https://resend.com/legal/dpa" &&
          each.retrieved === "2026-11-25"
      )
    ).toBe(true);
    for (const market of ["au", "us"]) {
      const founders = planeWith({ [`markets.${market}.status`]: "internal" });
      expect(founders.markets[market]?.features.agentEmail).toBe(true);
      const decision = decide(worldOf(founders, mailEnv), {
        market,
        port: "agent-mail",
        adapter: "resend",
        features: ["agentEmail"],
        betaAllowlisted: true,
        internalSubject: true,
      });
      expect({ market, outcome: decision.outcome }).not.toEqual({
        market,
        outcome: "deny",
      });
      expect(decideMailDoor(worldOf(founders, mailEnv))).toMatchObject({
        open: true,
        adapter: "resend",
      });
    }
  });

  it("keeps the vendor off above internal, where its open-ended keeping is not waived", () => {
    const decision = decide(
      worldOf(planeWith({ "markets.au.status": "beta" }), mailEnv),
      {
        market: "au",
        port: "agent-mail",
        adapter: "resend",
        features: ["agentEmail"],
        betaAllowlisted: true,
        internalSubject: true,
      }
    );
    expect(decision.outcome).toBe("deny");
  });

  it("stays shut at internal while a key is missing, before the data policy is asked", () => {
    const founders = planeWith({ "markets.au.status": "internal" });
    const { RESEND_WEBHOOK_SECRET: _secret, ...missing } = mailEnv;
    expect(decideMailDoor(worldOf(founders, missing))).toEqual({
      open: false,
      reason: "door.adapter_unavailable",
    });
  });

  it("stays off where a market opens, and where a row turned it off at internal", () => {
    const beta = planeWith({ "markets.au.status": "beta" });
    expect(beta.markets.au?.features.agentEmail === true).toBe(false);
    expect(serves(beta, "au")).toBe(false);
    expect(decideMailDoor(worldOf(beta, mailEnv)).open).toBe(false);
    const off = planeWith({
      "markets.au.status": "internal",
      "markets.au.features.agentEmail": false,
    });
    expect(off.markets.au?.features.agentEmail).toBe(false);
    expect(serves(off, "au")).toBe(false);
  });

  it("gates every agent-mail tool on the feature and the port", () => {
    const mailTools = Object.entries(tools).filter(
      ([name]) => name.startsWith("agent-email-") || name.startsWith("filed-")
    );
    expect(mailTools.map(([name]) => name).toSorted()).toEqual([
      "agent-email-address",
      "agent-email-allow",
      "agent-email-handle",
      "agent-email-remove",
      "agent-email-send",
      "filed-delete",
      "filed-list",
    ]);
    for (const [name, row] of mailTools) {
      expect({
        name,
        feature: "feature" in row ? row.feature : undefined,
      }).toEqual({
        name,
        feature: "agentEmail",
      });
    }
  });
});
