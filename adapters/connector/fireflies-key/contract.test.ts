import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeFirefliesServer } from "@tests/helpers/fake-fireflies";
import { PortError } from "@core/ports/common";
import { firefliesKeyDefinition } from "./definition";

const key = ["fireflies", "key", "contract", "fake", "0001"].join("-");
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeFirefliesServer) {
  return firefliesKeyDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
}

describeAdapterContract("fireflies-key", {
  definition: firefliesKeyDefinition,
  env: {},
  expectedHost: "api.fireflies.ai",
  market: "us",
  respond: (() => {
    const fake = new FakeFirefliesServer(key);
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

describe("fireflies-key on the wire", () => {
  it("tries the key once, asking only its owner's name, and keeps reading meetings only", async () => {
    const fake = new FakeFirefliesServer(key);
    const grant = await portOn(fake).acceptKey?.({ key: ` ${key}\n` }, ctl);
    expect(grant).toEqual(
      expect.objectContaining({
        accessToken: key,
        abilities: ["meetings.read"],
        accountShown: "Sam Lee on Fireflies",
      })
    );
    expect(fake.hits).toEqual(["POST /graphql user"]);
  });

  it("keeps nothing of a key Fireflies refuses, or of something that is not a key", async () => {
    const port = portOn(new FakeFirefliesServer(key));
    const accept = (typed: string) =>
      port.acceptKey?.({ key: typed }, ctl) ??
      Promise.reject(new Error("No key."));
    for (const typed of ["not-the-fireflies-key-0001", "short"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One refused key at a time.
      await expect(accept(typed)).rejects.toSatisfy(
        (error) =>
          error instanceof PortError && error.code === "connector.unauthorized"
      );
    }
  });
});
