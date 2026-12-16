import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeAffinity } from "@tests/helpers/fake-affinity";
import { PortError } from "@core/ports/common";
import { affinityKeyDefinition } from "./definition";

const key = "affinity-contract-key-0123456789abcdef";
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeAffinity) {
  return affinityKeyDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
}

describeAdapterContract("affinity-key", {
  definition: affinityKeyDefinition,
  env: {},
  expectedHost: "api.affinity.co",
  market: "us",
  respond: (() => {
    const fake = new FakeAffinity(key);
    return (request) => fake.handleWire(request);
  })(),
  exercise: async (port, contractCtl) => {
    await port.acceptKey?.({ key }, contractCtl);
  },
});

describe("affinity-key on the wire", () => {
  it("tries the key once and says whose it is, with reading and a note and nothing more", async () => {
    const fake = new FakeAffinity(key, {
      tenant: "Contoso Ltd.",
      user: {
        firstName: "John",
        lastName: "Smith",
        email: "john@contoso.example",
      },
    });
    const grant = await portOn(fake).acceptKey?.({ key: ` ${key}\n` }, ctl);
    expect(grant).toEqual(
      expect.objectContaining({
        accessToken: key,
        abilities: ["crm.log", "crm.read"],
        accountShown: "John Smith at Contoso Ltd.",
      })
    );
    expect(grant?.refreshToken).toBeUndefined();
    expect(fake.hits).toEqual(["GET /v2/auth/whoami"]);
  });

  it("keeps nothing of a key Affinity refuses, or of something that is not a key at all", async () => {
    const fake = new FakeAffinity(key);
    const port = portOn(fake);
    const accept = (typed: string) =>
      port.acceptKey?.({ key: typed }, ctl) ??
      Promise.reject(new Error("No key."));
    await expect(accept("not-the-key-0123456789")).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
    await expect(accept("short")).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
    await expect(accept("has spaces in it 0123456789")).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
    expect(fake.hits).toEqual(["GET /v2/auth/whoami"]);
  });

  it("has no sign-in to send anyone to, and nothing to renew", async () => {
    const port = portOn(new FakeAffinity(key));
    await expect(
      port.authorizeUrl(
        {
          state: "s",
          codeChallenge: "c",
          redirectUri: "https://x.example",
          abilities: ["crm.read"],
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
    await expect(port.refresh({ refreshToken: key }, ctl)).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoked"
    );
  });
});
