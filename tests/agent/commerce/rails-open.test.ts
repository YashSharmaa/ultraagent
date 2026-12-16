/**
 * Finding 86 (cold audit, 2026-11-18): a rail that moves money is on only at the statuses
 * `pnpm ctl payment-rails on` named (`payments.railsAt`, BK13). The payment desk, the settle sweep
 * and the money card read `features.paymentRails` alone, and the mandate rails' chain read
 * neither, so a market moved from internal to beta kept its desk. Here rails were turned on for
 * the US at internal, and the market then moved to beta.
 */
import { describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { resolveChain } from "@core/control-plane/chain";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";

const declarations = adapterRegistry.map((definition) => definition.handling);

function planeWith(entries: Readonly<Record<string, JsonValue>>) {
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "env",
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

interface State {
  plane: ControlPlane | undefined;
  stackAsked: string[];
}
const state = vi.hoisted((): State => ({ plane: undefined, stackAsked: [] }));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      get latest() {
        return { plane: state.plane };
      },
    },
    stackFor: (market: string) => {
      state.stackAsked.push(market);
      throw new Error("No desk where the rails are shut.");
    },
  },
  paymentDeskFor: async () => undefined,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/pay-mandates", () => ({
  unsettledPayments: async () => [
    {
      idempotencyKey: "k1",
      provider: "square",
      personRef: "a".repeat(32),
      updatedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    },
  ],
}));

const moved = planeWith({
  "markets.us.status": "beta",
  "markets.us.payments.railsAt": ["internal"],
  "markets.us.features.paymentRails": true,
});

describe("payment rails turned on at internal, in a market now at beta", () => {
  it("are shut for the mandate rails' chain", () => {
    const world = {
      plane: moved,
      policyVersion: policyVersionOf(moved, declarations),
      catalog: buildAdapterCatalog(adapterRegistry),
      now: Date.parse("2026-11-18T12:00:00Z"),
      production: true,
      signoffs: everySignoff,
    };
    const { chain, denied } = resolveChain(world, "us", "mandate-payments", {
      internalSubject: true,
      betaAllowlisted: true,
    });
    expect(chain).toEqual([]);
    expect(denied.length).toBeGreaterThan(0);
    for (const entry of denied) {
      expect(entry.decision.reasons.map((reason) => reason.code)).toContain(
        "toggle.payment_rails_off"
      );
    }
  });

  it("are shut for the money card and the settle sweep", async () => {
    state.plane = moved;
    const { railsOpenHere } = await import("@agent/lib/commerce/buyer");
    const { settleOpenPayments } = await import("@agent/lib/payments/settle");
    expect(railsOpenHere("us")).toBe(false);
    expect(await settleOpenPayments()).toEqual({ asked: 0, settled: 0 });
    expect(state.stackAsked).toEqual([]);
    state.plane = planeWith({
      "markets.us.status": "internal",
      "markets.us.payments.railsAt": ["internal"],
      "markets.us.features.paymentRails": true,
    });
    expect(railsOpenHere("us")).toBe(true);
  });
});

describe("one rule for whether money may move, wherever it is read (findings 86 and 105)", () => {
  it("shuts a sub-national market's rails when its country's switch is off", async () => {
    const { featureOnIn, railsOpenIn } =
      await import("@core/control-plane/decide");
    const countryOff = planeWith({
      "markets.us.features.paymentRails": false,
      "markets.us-ca.status": "internal",
      "markets.us-ca.payments.railsAt": ["internal"],
      "markets.us-ca.features.paymentRails": true,
    });
    expect(
      featureOnIn(countryOff, "us-ca", "paymentRails"),
      "the country's kill did not reach its state"
    ).toBe(false);
    expect(railsOpenIn(countryOff, "us-ca")).toBe(false);
    expect(railsOpenIn(moved, "us"), "rails open at a status not named").toBe(
      false
    );
  });

  it("is the rule the payment desk, the money card and the tools all read", async () => {
    const { readFile } = await import("node:fs/promises");
    const production = await readFile("compose/production.ts", "utf8");
    const desk = production.slice(
      production.indexOf("export async function paymentDeskFor("),
      production.indexOf("composePaymentDesk(")
    );
    expect(desk, "the payment desk builds where rails are shut").toMatch(
      /!railsOpenIn\(plane, ctl\.market\)\) return undefined;/u
    );
    expect(production).toMatch(/featureOnIn\(plane, market, feature\)/u);
    const buyer = await readFile("agent/lib/commerce/buyer.ts", "utf8");
    expect(buyer, "the tools read a feature their own way").toMatch(
      /featureOnIn\(plane, market, feature\)/u
    );
    expect(buyer).toMatch(/railsOpenIn\(plane, market\)/u);
  });
});
