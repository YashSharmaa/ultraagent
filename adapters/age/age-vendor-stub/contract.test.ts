import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { ageVendorStubDefinition } from "./definition";

describeAdapterContract("age-vendor-stub", {
  definition: ageVendorStubDefinition,
  env: {},
  noVendor: "A stub that stands where a vendor will. It has no network path.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.start({ legalAge: 18 }, ctl);
    await port.read({ text: "1990", legalAge: 18, now: 0 }, ctl);
  },
});

describe("what stands in for a vendor", () => {
  const ctl = { market: "us-ny", signal: new AbortController().signal };
  const port = ageVendorStubDefinition.create({
    env: {},
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });

  it("fails closed: it asks nothing and establishes nothing", async () => {
    expect(await port.start({ legalAge: 18 }, ctl)).toEqual({
      kind: "unavailable",
    });
    const answers = await Promise.all(
      ["1990", "i'm 40", "yes"].map((text) =>
        port.read({ text, legalAge: 18, now: Date.now() }, ctl)
      )
    );
    for (const answer of answers) {
      expect(answer).toEqual({ status: "unavailable" });
    }
  });
});
