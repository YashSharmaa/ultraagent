import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeStripe } from "@tests/helpers/fake-stripe";
import type { FakePayout } from "@tests/helpers/fake-stripe";
import { PortError } from "@core/ports/common";
import { stripePayoutsDefinition } from "./definition";

// Made up, and built at run time so no key-shaped literal sits in the tree.
const key = ["rk", "test", "contract0123456789abcdefABCD"].join("_");
const access = { accessToken: key, provider: "stripe" as const };
const ctl = { market: "in", signal: new AbortController().signal };
const at = (day: string) => Math.floor(Date.parse(`${day}T06:00:00Z`) / 1000);

/** Three weeks of payouts, as WS-34's records have them: a refund, a failure and a dispute. */
const payouts: readonly FakePayout[] = [
  {
    id: "po_week0",
    amount: 2_000_000 - 40_000 - 600,
    currency: "inr",
    status: "paid",
    arrival_date: at("2026-10-23"),
    lines: [
      {
        id: "txn_a",
        amount: 1_200_000,
        fee: 24_300,
        type: "charge",
        reporting_category: "charge",
        source: "ch_a",
      },
      {
        id: "txn_b",
        amount: 800_000,
        fee: 16_300,
        type: "charge",
        reporting_category: "charge",
        source: "ch_b",
      },
      {
        id: "txn_p0",
        amount: -(2_000_000 - 40_600),
        fee: 0,
        type: "payout",
        reporting_category: "payout",
        source: "po_week0",
      },
    ],
  },
  {
    id: "po_week1",
    amount: 500_000 - 10_300 - 100_000,
    currency: "inr",
    status: "failed",
    failure_code: "account_closed",
    arrival_date: at("2026-10-30"),
    lines: [
      {
        id: "txn_c",
        amount: 500_000,
        fee: 10_300,
        type: "charge",
        reporting_category: "charge",
        source: "ch_c",
      },
      {
        id: "txn_r",
        amount: -100_000,
        fee: 0,
        type: "refund",
        reporting_category: "refund",
        source: "re_c",
      },
    ],
  },
  {
    id: "po_week2",
    amount: 900_000 - 18_300 - 300_000 - 150_000,
    currency: "inr",
    status: "paid",
    arrival_date: at("2026-11-06"),
    lines: [
      {
        id: "txn_d",
        amount: 900_000,
        fee: 18_300,
        type: "charge",
        reporting_category: "charge",
        source: "ch_d",
      },
      {
        id: "txn_x",
        amount: -300_000,
        fee: 150_000,
        type: "adjustment",
        reporting_category: "dispute",
        source: "dp_x",
      },
    ],
  },
];

function portOn(fake: FakeStripe) {
  return stripePayoutsDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) =>
      Promise.resolve(fake.handle(new Request(input, init))),
  });
}

describeAdapterContract("stripe", {
  definition: stripePayoutsDefinition,
  env: {},
  expectedHost: "api.stripe.com",
  market: "in",
  respond: (() => {
    const fake = new FakeStripe(key, payouts);
    return (wire) =>
      fake.handle(
        new Request(wire.url, { method: wire.method, headers: wire.headers })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.listPayouts(
      { access, from: "2026-10-19", to: "2026-11-09" },
      contractCtl
    );
  },
});

describe("stripe payouts on the wire", () => {
  it("works out each payout's gross, fees, refunds, disputes and net from its own lines, oldest first", async () => {
    const fake = new FakeStripe(key, payouts);
    const read = await portOn(fake).listPayouts(
      { access, from: "2026-10-19", to: "2026-11-09" },
      ctl
    );
    expect(read).toEqual([
      {
        id: "po_week0",
        arrival: "2026-10-23",
        status: "paid",
        currency: "INR",
        grossMinor: 2_000_000,
        feesMinor: 40_600,
        refundsMinor: 0,
        disputesMinor: 0,
        netMinor: 1_959_400,
        disputes: [],
        failure: undefined,
      },
      {
        id: "po_week1",
        arrival: "2026-10-30",
        status: "failed",
        currency: "INR",
        grossMinor: 500_000,
        feesMinor: 10_300,
        refundsMinor: 100_000,
        disputesMinor: 0,
        netMinor: 389_700,
        disputes: [],
        failure: "account_closed",
      },
      {
        id: "po_week2",
        arrival: "2026-11-06",
        status: "paid",
        currency: "INR",
        grossMinor: 900_000,
        feesMinor: 168_300,
        refundsMinor: 0,
        disputesMinor: 300_000,
        netMinor: 431_700,
        disputes: ["dp_x"],
        failure: undefined,
      },
    ]);
    // Every figure adds up: gross less fees, refunds and disputes is what reached the bank.
    for (const payout of read) {
      expect(
        payout.grossMinor -
          payout.feesMinor -
          payout.refundsMinor -
          payout.disputesMinor
      ).toBe(payout.netMinor);
    }
    expect(
      fake.hits.filter((hit) => hit === "GET /v1/balance_transactions")
    ).toHaveLength(3);
  });

  it("keeps to the window asked, and pages through a long list", async () => {
    const many: FakePayout[] = Array.from({ length: 130 }, (_, index) => ({
      id: `po_${String(index).padStart(4, "0")}`,
      amount: 100,
      currency: "inr",
      status: "paid" as const,
      arrival_date: at("2026-11-02") + index,
      lines: [],
    }));
    const read = await portOn(new FakeStripe(key, many)).listPayouts(
      { access, from: "2026-11-02", to: "2026-11-03" },
      ctl
    );
    expect(read).toHaveLength(130);
    const none = await portOn(new FakeStripe(key, payouts)).listPayouts(
      { access, from: "2026-12-01", to: "2026-12-08" },
      ctl
    );
    expect(none).toEqual([]);
  });

  // Finding 185 (cold audit, 2026-11-18): past its cap the list was cut in silence, and a
  // summary of the window read as whole.
  it("says so when a window holds more payouts than it reads, and never cuts the list", async () => {
    const many: FakePayout[] = Array.from({ length: 500 }, (_, index) => ({
      id: `po_${String(index).padStart(4, "0")}`,
      amount: 100,
      currency: "inr",
      status: "paid" as const,
      arrival_date: at("2026-11-02") + index,
      lines: [],
    }));
    await expect(
      portOn(new FakeStripe(key, many)).listPayouts(
        { access, from: "2026-11-02", to: "2026-11-03" },
        ctl
      )
    ).rejects.toEqual(expect.objectContaining({ code: "payouts.too_many" }));
  });

  it("says a refused key as one only a new key mends", async () => {
    const port = portOn(
      new FakeStripe(
        ["rk", "test", "another0123456789abcdefABCD"].join("_"),
        payouts
      )
    );
    await expect(
      port.listPayouts({ access, from: "2026-10-19", to: "2026-11-09" }, ctl)
    ).rejects.toEqual(
      expect.objectContaining({ code: "payouts.unauthorized" })
    );
    const cannot = portOn(
      new FakeStripe(key, payouts, { cannotReadPayouts: true })
    );
    await expect(
      cannot.listPayouts({ access, from: "2026-10-19", to: "2026-11-09" }, ctl)
    ).rejects.toBeInstanceOf(PortError);
  });
});
