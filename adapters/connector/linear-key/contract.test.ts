import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeLinear } from "@tests/helpers/fake-linear";
import { PortError } from "@core/ports/common";
import { linearKeyDefinition } from "./definition";

const key = "lin_api_contract0123456789abcdef";
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeLinear) {
  return linearKeyDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
}

describeAdapterContract("linear-key", {
  definition: linearKeyDefinition,
  env: {},
  expectedHost: "api.linear.app",
  market: "us",
  respond: (() => {
    const fake = new FakeLinear(key);
    return (wire) =>
      fake.handle(
        new Request(wire.url, {
          method: wire.method,
          headers: wire.headers,
          body: wire.body,
        })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.acceptKey?.({ key }, contractCtl);
  },
});

describe("linear-key on the wire", () => {
  it("tries the key once and says whose it is", async () => {
    const fake = new FakeLinear(key);
    const grant = await portOn(fake).acceptKey?.({ key: `${key}\n` }, ctl);
    expect(grant).toEqual(
      expect.objectContaining({
        accessToken: key,
        abilities: ["issues.read", "issues.write"],
        accountShown: "Ana Gomez at Northwind",
      })
    );
    expect(fake.hits).toEqual(["Viewer"]);
  });

  it("keeps nothing of a key Linear refuses", async () => {
    const fake = new FakeLinear(key);
    await expect(
      portOn(fake).acceptKey?.({ key: "lin_api_not-the-key-0123456789" }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
  });
});
