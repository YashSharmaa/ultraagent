/**
 * Buying and booking in hand-back mode, against the real config and declarations: the person pays
 * on their own device in the US, Canada and India, nothing that moves money through a payment
 * rail runs anywhere, `internal` included, until `pnpm ctl payment-rails on` names the market and
 * the status, and card and balance modes stay off everywhere (decisions BK10 and BK13).
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { resolveChain } from "@core/control-plane/chain";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";

const now = Date.parse("2026-11-10T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);

function worldOf(plane: ControlPlane): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now,
    production: true,
    signoffs: everySignoff,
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

const founders = planeWith({
  "markets.us.status": "internal",
  "markets.ca.status": "internal",
  "markets.in.status": "internal",
  "markets.au.status": "internal",
});

function toolCodes(plane: ControlPlane, market: string, tool: string) {
  const entry = plane.tools[tool];
  if (!entry) throw new Error(`No ${tool} in the tools table.`);
  return decide(worldOf(plane), {
    market,
    tool,
    effectClass: entry.effectClass,
    port: entry.port,
    features: entry.feature ? [entry.feature] : undefined,
    internalSubject: true,
    betaAllowlisted: true,
  });
}

function rails(plane: ControlPlane, market: string) {
  const { chain, denied } = resolveChain(worldOf(plane), market, "payments", {
    internalSubject: true,
    betaAllowlisted: true,
  });
  return {
    allowed: chain.map((entry) => entry.adapter),
    refused: Object.fromEntries(
      denied.map((entry) => [
        entry.adapter,
        entry.decision.reasons.map((reason) => reason.code),
      ])
    ),
  };
}

describe("book_travel and buy in hand-back mode", () => {
  it.each(["us", "ca", "in"])("are asked about and allowed in %s", (market) => {
    for (const tool of ["buy", "book_travel"]) {
      const decision = toolCodes(founders, market, tool);
      expect(decision.outcome).toBe("require_approval");
    }
  });

  // Australia bought nothing in chat at beta before the beta set; it now hands back alone (N15,
  // decision SS6), so the case FD1 covered here is the founders' too, asked as before.
  it("are on in Australia with the person paying on their own device, and nothing else", () => {
    for (const tool of ["buy", "book_travel"]) {
      expect(toolCodes(founders, "au", tool).outcome).toBe("require_approval");
    }
    expect(controlPlane.markets.au?.features.payments).toBe(true);
    expect(controlPlane.markets.au?.payments.modes).toEqual(["handoff"]);
    expect(controlPlane.markets.au?.payments.railsAt).toEqual([]);
  });

  it("hand back on the store's own checkout in the US and India, and on a UPI link in India", () => {
    expect(rails(founders, "us").allowed).toEqual(
      expect.arrayContaining(["shopify-cart", "checkout-handoff"])
    );
    expect(rails(founders, "in").allowed).toEqual(
      expect.arrayContaining(["checkout-handoff", "upi-link"])
    );
    expect(rails(founders, "us").allowed).not.toContain("upi-link");
  });
});

describe("payment rails that move money", () => {
  it("are off in every market's file, internal included, and list no status", () => {
    for (const [id, market] of Object.entries(controlPlane.markets)) {
      expect([id, market.features.paymentRails]).toEqual([id, false]);
      expect([id, market.payments.railsAt]).toEqual([id, []]);
    }
  });

  it("refuse Link and every partner, network and machine rail at internal", () => {
    const { allowed, refused } = rails(founders, "us");
    expect(allowed).not.toContain("link");
    expect(refused.link).toContain("toggle.payment_rails_off");
  });

  it("come on in one market at the one status the command named, and nowhere else", () => {
    const on = planeWith({
      "markets.us.status": "internal",
      "markets.ca.status": "internal",
      "markets.us.payments.railsAt": ["internal"],
      "markets.us.features.paymentRails": true,
    });
    expect(rails(on, "us").refused.link ?? []).not.toContain(
      "toggle.payment_rails_off"
    );
    expect(rails(on, "ca").refused.link).toContain("toggle.payment_rails_off");
    const moved = planeWith({
      "markets.us.status": "beta",
      "markets.us.payments.railsAt": ["internal"],
      "markets.us.features.paymentRails": true,
    });
    expect(rails(moved, "us").refused.link).toContain(
      "toggle.payment_rails_off"
    );
    const statusOnly = planeWith({
      "markets.us.status": "internal",
      "markets.us.payments.railsAt": ["internal"],
    });
    expect(rails(statusOnly, "us").refused.link).toContain(
      "toggle.payment_rails_off"
    );
  });

  it("never let a card or a balance through, in any market, whatever is on", () => {
    const everything = planeWith({
      "markets.us.status": "internal",
      "markets.us.payments.railsAt": ["internal"],
      "markets.us.features.paymentRails": true,
    });
    for (const [id, market] of Object.entries(everything.markets)) {
      expect([id, market.payments.modes]).toEqual([
        id,
        expect.not.arrayContaining(["link_card", "stored_card"]),
      ]);
    }
    for (const market of ["us", "us-ny", "ca", "in", "au", "nz", "sg", "gb"]) {
      const { allowed } = rails(everything, market);
      expect([market, allowed]).toEqual([
        market,
        expect.not.arrayContaining(["card-vault", "link-card"]),
      ]);
      expect(everything.markets[market]?.features.bookingFromBalance).not.toBe(
        true
      );
      expect(everything.markets[market]?.features.storedCards).not.toBe(true);
    }
    expect(
      toolCodes(everything, "us", "fill_from_link").reasons.map(
        (reason) => reason.code
      )
    ).toEqual(expect.arrayContaining(["toggle.payment_mode_off"]));
  });
});
