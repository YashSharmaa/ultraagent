import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeStripe } from "@tests/helpers/fake-stripe";
import { stripeKeyDefinition } from "./definition";

/** Made-up keys, built at run time so no key-shaped literal sits in the tree (gitleaks). */
const madeUp = (prefix: string, rest: string) =>
  [prefix, "live", rest].join("_");
const key = madeUp("rk", "contract0123456789abcdefABCD");
const ctl = { market: "in", signal: new AbortController().signal };

function portOn(fake: FakeStripe) {
  return stripeKeyDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) =>
      Promise.resolve(fake.handle(new Request(input, init))),
  });
}

describeAdapterContract("stripe-key", {
  definition: stripeKeyDefinition,
  env: {},
  expectedHost: "api.stripe.com",
  market: "in",
  respond: (() => {
    const fake = new FakeStripe(key);
    return (wire) =>
      fake.handle(
        new Request(wire.url, { method: wire.method, headers: wire.headers })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.acceptKey?.({ key }, contractCtl);
  },
});

describe("stripe-key on the wire", () => {
  it("tries a restricted key once and keeps it to reading payouts", async () => {
    const fake = new FakeStripe(key);
    const grant = await portOn(fake).acceptKey?.({ key: ` ${key}\n` }, ctl);
    expect(grant).toEqual(
      expect.objectContaining({
        accessToken: key,
        abilities: ["payouts.read"],
        accountShown: "a restricted key; I only read payouts with it",
      })
    );
    expect(grant?.refreshToken).toBeUndefined();
    expect(fake.hits).toEqual(["GET /v1/payouts"]);
  });

  it("never sends a secret or publishable key anywhere, and keeps nothing of one Stripe refuses", async () => {
    const fake = new FakeStripe(key);
    const port = portOn(fake);
    const accept = (typed: string) =>
      port.acceptKey?.({ key: typed }, ctl) ??
      Promise.reject(new Error("No key."));
    await expect(
      accept(madeUp("sk", "0123456789abcdefABCDEFGH"))
    ).rejects.toEqual(
      expect.objectContaining({ code: "connector.unauthorized" })
    );
    await expect(
      accept(madeUp("pk", "0123456789abcdefABCDEFGH"))
    ).rejects.toEqual(
      expect.objectContaining({ code: "connector.unauthorized" })
    );
    expect(fake.hits).toEqual([]);
    await expect(
      accept(madeUp("rk", "somebodyelse0123456789abcd"))
    ).rejects.toEqual(
      expect.objectContaining({ code: "connector.unauthorized" })
    );
    const cannot = portOn(new FakeStripe(key, [], { cannotReadPayouts: true }));
    await expect(cannot.acceptKey?.({ key }, ctl)).rejects.toEqual(
      expect.objectContaining({ code: "connector.unauthorized" })
    );
  });
});
