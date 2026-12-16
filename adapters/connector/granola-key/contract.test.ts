import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeGranola } from "@tests/helpers/fake-granola";
import { PortError } from "@core/ports/common";
import { granolaKeyDefinition } from "./definition";

const key = "grn_contract0123456789abcdef";
const ctl = { market: "us", signal: new AbortController().signal };
const note = {
  id: "not_1d3tmYTlCICgjy",
  title: "Weekly",
  createdAt: "2026-11-10T09:30:00Z",
};

function portOn(fake: FakeGranola) {
  return granolaKeyDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) =>
      Promise.resolve(fake.handle(new Request(input, init))),
  });
}

describeAdapterContract("granola-key", {
  definition: granolaKeyDefinition,
  env: {},
  expectedHost: "public-api.granola.ai",
  market: "us",
  respond: (() => {
    const fake = new FakeGranola(key, { notes: [note] });
    return (wire) =>
      fake.handle(
        new Request(wire.url, { method: wire.method, headers: wire.headers })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.acceptKey?.({ key }, contractCtl);
  },
});

describe("granola-key on the wire", () => {
  it("tries the key once and keeps reading meeting notes and nothing more", async () => {
    const fake = new FakeGranola(key, { notes: [note] });
    const grant = await portOn(fake).acceptKey?.({ key: ` ${key}\n` }, ctl);
    expect(grant).toEqual(
      expect.objectContaining({
        accessToken: key,
        abilities: ["meetings.read"],
        accountShown: "Ana Gomez on Granola",
      })
    );
    expect(fake.hits).toEqual(["GET /v1/notes?page_size=1"]);
  });

  it("keeps nothing of a key Granola refuses, or of something that is not a key", async () => {
    const fake = new FakeGranola(key);
    const port = portOn(fake);
    const accept = (typed: string) =>
      port.acceptKey?.({ key: typed }, ctl) ??
      Promise.reject(new Error("No key."));
    await expect(accept("grn_not-the-key-0123456789")).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
    await expect(accept("short")).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
    expect(fake.hits).toEqual(["GET /v1/notes?page_size=1"]);
  });
});
