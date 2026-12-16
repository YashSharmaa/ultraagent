import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeFathom, fathomRecordedMeeting } from "@tests/helpers/fake-fathom";
import { PortError } from "@core/ports/common";
import { fathomKeyDefinition } from "./definition";

const key = ["fathom", "key", "contract", "fake", "0001"].join("-");
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeFathom) {
  return fathomKeyDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) =>
      Promise.resolve(fake.handle(new Request(input, init))),
  });
}

describeAdapterContract("fathom-key", {
  definition: fathomKeyDefinition,
  env: {},
  expectedHost: "api.fathom.ai",
  market: "us",
  respond: (() => {
    const fake = new FakeFathom(key, [fathomRecordedMeeting]);
    return (wire) =>
      fake.handle(
        new Request(wire.url, { method: wire.method, headers: wire.headers })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.acceptKey?.({ key }, contractCtl);
  },
});

describe("fathom-key on the wire", () => {
  it("tries the key once, with a light page and no summary, and keeps reading meetings only", async () => {
    const fake = new FakeFathom(key, [fathomRecordedMeeting]);
    const grant = await portOn(fake).acceptKey?.({ key: ` ${key}\n` }, ctl);
    expect(grant).toEqual(
      expect.objectContaining({
        accessToken: key,
        abilities: ["meetings.read"],
      })
    );
    expect(fake.hits).toEqual(["GET /external/v1/meetings"]);
  });

  it("keeps nothing of a key Fathom refuses, or of something that is not a key", async () => {
    const port = portOn(new FakeFathom(key));
    const accept = (typed: string) =>
      port.acceptKey?.({ key: typed }, ctl) ??
      Promise.reject(new Error("No key."));
    for (const typed of ["not-the-fathom-key-0001", "short"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One refused key at a time.
      await expect(accept(typed)).rejects.toSatisfy(
        (error) =>
          error instanceof PortError && error.code === "connector.unauthorized"
      );
    }
  });
});
