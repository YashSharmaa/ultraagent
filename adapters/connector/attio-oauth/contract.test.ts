import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeAttio } from "@tests/helpers/fake-attio";
import { PortError } from "@core/ports/common";
import { attioOauthDefinition } from "./definition";

const env = {
  ATTIO_OAUTH_CLIENT_ID: "contract-attio-client",
  ATTIO_OAUTH_CLIENT_SECRET: "contract-attio-secret",
};

const redirectUri = "https://agent.example/connect/attio/callback";
const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeAttio) {
  return attioOauthDefinition.create({
    env,
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
}

const client = {
  clientId: env.ATTIO_OAUTH_CLIENT_ID,
  clientSecret: env.ATTIO_OAUTH_CLIENT_SECRET,
};

describeAdapterContract("attio-oauth", {
  definition: attioOauthDefinition,
  env,
  market: "us",
  respond: (() => {
    const fake = new FakeAttio(client);
    fake.consent(
      `https://app.attio.com/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${challenge}`,
      "contract"
    );
    return (request) => fake.handleWire(request);
  })(),
  exercise: async (port, contractCtl) => {
    await port.exchange(
      { code: "attio-code-1-contract", codeVerifier: verifier, redirectUri },
      contractCtl
    );
  },
});

describe("attio-oauth on the wire", () => {
  it("sends the person to Attio with PKCE, and asks for no scope a link cannot set", async () => {
    const port = portOn(new FakeAttio(client));
    const url = new URL(
      await port.authorizeUrl(
        {
          state: "s".repeat(43),
          codeChallenge: challenge,
          redirectUri,
          abilities: ["crm.read", "crm.log"],
        },
        ctl
      )
    );
    expect(url.origin + url.pathname).toBe("https://app.attio.com/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: env.ATTIO_OAUTH_CLIENT_ID,
      redirect_uri: redirectUri,
      state: "s".repeat(43),
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
  });

  it("trades the code with the verifier, and the grant says what the app's scopes allow and whose workspace it is", async () => {
    const fake = new FakeAttio(client);
    const port = portOn(fake);
    const { code } = fake.consent(
      `https://app.attio.com/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${challenge}`,
      "ana"
    );
    const grant = await port.exchange(
      { code, codeVerifier: verifier, redirectUri },
      ctl
    );
    expect(grant.abilities).toEqual(["crm.log", "crm.read", "crm.update"]);
    expect(grant.refreshToken).toBeUndefined();
    expect(grant.accountShown).toBe("the Seed Fund workspace");
    expect(grant.expiresAt).toBeGreaterThan(1_000 + 9 * 365 * 86_400_000);
  });

  it("gives reading alone where the app's scopes are only reading, and refuses a wrong verifier", async () => {
    const fake = new FakeAttio(client, {}, [
      "record_permission:read",
      "object_configuration:read",
    ]);
    const port = portOn(fake);
    const consented = () =>
      fake.consent(
        `https://app.attio.com/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${challenge}`
      ).code;
    const grant = await port.exchange(
      { code: consented(), codeVerifier: verifier, redirectUri },
      ctl
    );
    expect(grant.abilities).toEqual(["crm.read"]);
    await expect(
      port.exchange(
        { code: consented(), codeVerifier: "w".repeat(43), redirectUri },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoked"
    );
  });

  it("never renews, so a refused token means connecting again, and a revoke asks Attio nothing", async () => {
    const fake = new FakeAttio(client);
    const port = portOn(fake);
    await expect(port.refresh({ refreshToken: "x" }, ctl)).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoked"
    );
    await port.revoke({ token: "attio-fake-token-1" }, ctl);
    expect(fake.hits).toEqual([]);
  });
});
