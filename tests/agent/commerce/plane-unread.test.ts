/**
 * control-plane-10 (cold audit, 2026-11-18): before this process has read the control plane, a
 * switch is off. Six reads fell back to `config/control-plane.ts`, the one place a kill stored in
 * the database could be skipped, on money (settle, orders, the payment desk) and on sends. The
 * file here turns payment rails and circles on for "us" while nothing has been read.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ControlPlaneFile from "@config/control-plane";

interface State {
  stackAsked: string[];
}
const state = vi.hoisted((): State => ({ stackAsked: [] }));

vi.mock("@config/control-plane", async (original) => {
  const { default: file } = await original<typeof ControlPlaneFile>();
  const us = file.markets.us;
  if (!us) throw new Error("The file has no us market.");
  return {
    default: {
      ...file,
      markets: {
        ...file.markets,
        us: {
          ...us,
          features: { ...us.features, paymentRails: true, circles: true },
        },
      },
    },
  };
});

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { latest: undefined },
    stackFor: (market: string) => {
      state.stackAsked.push(market);
      throw new Error("No desk is built before the plane is read.");
    },
  },
  paymentDeskFor: async () => undefined,
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/pay-mandates", () => ({
  unsettledPayments: async () => [
    {
      idempotencyKey: "k1",
      provider: "stripe",
      personRef: "a".repeat(32),
      updatedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    },
  ],
}));

const { featureOn, marketNow } = await import("@agent/lib/commerce/buyer");
const { settleOpenPayments } = await import("@agent/lib/payments/settle");

beforeEach(() => {
  state.stackAsked = [];
});

describe("before the control plane is read", () => {
  it("a market's switch is off, whatever the file says", () => {
    expect(featureOn("us", "paymentRails")).toBe(false);
    expect(featureOn("us", "circles")).toBe(false);
    expect(marketNow("us")).toBeUndefined();
  });

  it("the settle sweep asks no processor", async () => {
    expect(await settleOpenPayments()).toEqual({ asked: 0, settled: 0 });
    expect(state.stackAsked).toEqual([]);
  });

  // The orders list and the payment desk's own switch read the same way. Words may still come from
  // the file (people-send's copy is no switch), so only a switch read is held to this.
  it("no switch read falls back to the file", () => {
    for (const file of [
      "agent/tools/orders.ts",
      "agent/lib/commerce/buyer.ts",
      "agent/lib/payments/settle.ts",
      "compose/production.ts",
    ]) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      expect({
        file,
        fallsBack: /latest\?\.plane \?\? controlPlane/u.test(source),
      }).toEqual({ file, fallsBack: false });
    }
  });
});
