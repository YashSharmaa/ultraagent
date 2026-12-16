import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeGithub } from "@tests/helpers/fake-github";
import { PortError } from "@core/ports/common";
import { githubKeyDefinition } from "./definition";

const token = "github_pat_contract0123456789abcdef";
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeGithub) {
  return githubKeyDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
}

describeAdapterContract("github-key", {
  definition: githubKeyDefinition,
  env: {},
  expectedHost: "api.github.com",
  market: "us",
  respond: (() => {
    const fake = new FakeGithub(token);
    return (wire) =>
      fake.handle(
        new Request(wire.url, { method: wire.method, headers: wire.headers })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.acceptKey?.({ key: token }, contractCtl);
  },
});

describe("github-key on the wire", () => {
  it("tries the token once and says whose it is", async () => {
    const fake = new FakeGithub(token);
    const grant = await portOn(fake).acceptKey?.({ key: ` ${token} ` }, ctl);
    expect(grant).toEqual(
      expect.objectContaining({
        accessToken: token,
        abilities: ["code.read", "code.write"],
        accountShown: "Ana Gomez (@anagomez) on GitHub",
      })
    );
    expect(fake.hits).toEqual(["GET /user"]);
  });

  it("keeps nothing of a token GitHub refuses", async () => {
    await expect(
      portOn(new FakeGithub(token)).acceptKey?.(
        { key: "github_pat_wrong-0123456789" },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
  });
});
