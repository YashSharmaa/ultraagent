/**
 * The purchase follow-up chains (round 2b, builder PU): everything that sends ships off, a missing
 * key falls through to the courier's link, and the doctor names what each route needs by name.
 */
import { describe, expect, it } from "vitest";
import type { AdapterDeps } from "@core/ports/common";
import { afterSaleDoctor, parcelsFor, storeOrdersFor } from "../after-sale";

const ctl = { market: "us" as const, signal: new AbortController().signal };

const deps = (env: Record<string, string>): AdapterDeps => ({
  env,
  fetch: () => Promise.reject(new Error("no network in this test")),
  now: () => 0,
  routeFor: () => ({ model: "unused" }),
});

describe("after-sale composition", () => {
  it("ships every route that sends anything off: only the courier link is on", () => {
    for (const market of ["us", "au", "in"]) {
      expect(parcelsFor(market, deps({})).chain).toEqual(["courier-link"]);
      expect(
        storeOrdersFor(
          market,
          deps({ EBAY_CLIENT_ID: "x", EBAY_CLIENT_SECRET: "y" })
        )
      ).toEqual([]);
    }
    // Keys alone switch nothing on.
    expect(
      parcelsFor("us", deps({ UPS_CLIENT_ID: "x", UPS_CLIENT_SECRET: "y" }))
        .chain
    ).toEqual(["courier-link"]);
  });

  it("gives a link when nothing else can read the parcel", async () => {
    const reading = await parcelsFor("in", deps({})).track(
      { carrier: "delhivery", trackingNumber: "1234567890123" },
      ctl
    );
    expect(reading).toMatchObject({ stage: "unknown", source: "courier-link" });
    expect(reading.link).toContain("1234567890123");
  });

  it("names what each route needs, keys by name only", () => {
    const doctor = afterSaleDoctor({ DHL_API_KEY: "present" });
    const ups = doctor.adapters.find((each) => each.adapter === "ups-tracking");
    expect(ups).toMatchObject({
      missingEnv: ["UPS_CLIENT_ID", "UPS_CLIENT_SECRET"],
      onIn: [],
    });
    expect(
      doctor.adapters.find((each) => each.adapter === "dhl-tracking")
        ?.missingEnv
    ).toEqual([]);
    expect(JSON.stringify(doctor)).not.toContain("present");
    const amazon = doctor.stores.find((each) => each.store === "amazon");
    expect(amazon?.browserOnIn).toEqual([]);
    expect(amazon?.needs.join(" ")).toContain("counsel");
    expect(doctor.stores).toHaveLength(11);
  });
});
