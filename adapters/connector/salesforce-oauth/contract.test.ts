import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import {
  FakeSalesforce,
  fakeSalesforceInstance,
} from "@tests/helpers/fake-salesforce";
import { PortError } from "@core/ports/common";
import { salesforceOauthDefinition } from "./definition";
import { packed, salesforceOriginOf, unpacked } from "./port";

const env = {
  SALESFORCE_OAUTH_CLIENT_ID: "contract-client-id",
  SALESFORCE_OAUTH_CLIENT_SECRET: ["contract", "secret", "x".repeat(8)].join(
    "-"
  ),
};

const redirectUri = "https://agent.example/connect/salesforce/callback";
const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const now = 1_800_000_000_000;
const ctl = { market: "us", signal: new AbortController().signal };

const isCode = (code: string) => (error: Error) =>
  error instanceof PortError && error.code === code;

function fakeOrg() {
  return new FakeSalesforce(
    {
      clientId: env.SALESFORCE_OAUTH_CLIENT_ID,
      clientSecret: env.SALESFORCE_OAUTH_CLIENT_SECRET,
    },
    {},
    () => now
  );
}

function portOn(fake: FakeSalesforce) {
  const sent: Request[] = [];
  const port = salesforceOauthDefinition.create({
    env,
    now: () => now,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => {
      const request = new Request(input, init);
      sent.push(request.clone());
      return fake.handle(request);
    },
  });
  return { port, sent };
}

async function linkFor(fake: FakeSalesforce) {
  const { port } = portOn(fake);
  return port.authorizeUrl(
    {
      state: "s1",
      codeChallenge: challenge,
      redirectUri,
      abilities: ["crm.read"],
    },
    ctl
  );
}

describeAdapterContract("salesforce-oauth", {
  definition: salesforceOauthDefinition,
  env,
  hosts: ["login.salesforce.com", new URL(fakeSalesforceInstance).host],
  market: "us",
  now,
  respond: (() => {
    const fake = fakeOrg();
    fake.consent(
      `https://login.salesforce.com/services/oauth2/authorize?response_type=code&client_id=${env.SALESFORCE_OAUTH_CLIENT_ID}&code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent(redirectUri)}`
    );
    return (request) => fake.handleWire(request);
  })(),
  exercise: async (port, contractCtl) => {
    const grant = await port.exchange(
      { code: "aPrx-fake-code-1", codeVerifier: verifier, redirectUri },
      contractCtl
    );
    await port.refresh({ refreshToken: grant.refreshToken ?? "" }, contractCtl);
    await port.revoke({ token: grant.refreshToken ?? "" }, contractCtl);
  },
});

describe("salesforce-oauth on the wire", () => {
  it("sends the person to Salesforce's login with the api and id scopes, a refresh token and PKCE", async () => {
    const url = new URL(await linkFor(fakeOrg()));
    expect(url.origin + url.pathname).toBe(
      "https://login.salesforce.com/services/oauth2/authorize"
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("api id refresh_token");
    expect(url.searchParams.get("code_challenge")).toBe(challenge);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(redirectUri);
    expect(url.searchParams.get("state")).toBe("s1");
    const { port } = portOn(fakeOrg());
    await expect(
      port.authorizeUrl(
        {
          state: "s",
          codeChallenge: "c",
          redirectUri,
          abilities: ["mail.read"],
        },
        ctl
      )
    ).rejects.toSatisfy(isCode("connector.unsupported"));
  });

  it("trades the code with the verifier, packs the org's address, reads the expiry from introspection and shows who connected", async () => {
    const fake = fakeOrg();
    const { code } = fake.consent(await linkFor(fake));
    const { port, sent } = portOn(fake);
    const grant = await port.exchange(
      { code, codeVerifier: verifier, redirectUri },
      ctl
    );
    const form = new URLSearchParams(await sent[0]?.text());
    expect(sent[0]?.url).toBe(
      "https://login.salesforce.com/services/oauth2/token"
    );
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code_verifier")).toBe(verifier);
    expect(grant.accessToken.startsWith(`${fakeSalesforceInstance} `)).toBe(
      true
    );
    expect(grant.refreshToken?.startsWith(`${fakeSalesforceInstance} `)).toBe(
      true
    );
    expect(grant.abilities).toEqual(["crm.log", "crm.read", "crm.update"]);
    // The fake's introspection says two hours from now.
    expect(grant.expiresAt).toBe(now + 7_200_000);
    expect(grant.accountShown).toBe("Ana Gomez (ana@northwind-dev.example)");
    expect(grant.accountId).toBe("00D5g000004FAKEEAA/0055g000004FAKEAAA");
    const introspect = sent.find((one) =>
      one.url.endsWith("/services/oauth2/introspect")
    );
    expect(new URL(introspect?.url ?? "").origin).toBe(fakeSalesforceInstance);
  });

  it("falls back to 15 minutes when introspection fails", async () => {
    const fake = fakeOrg();
    fake.introspectFails = true;
    const { code } = fake.consent(await linkFor(fake));
    const { port } = portOn(fake);
    const grant = await port.exchange(
      { code, codeVerifier: verifier, redirectUri },
      ctl
    );
    expect(grant.expiresAt).toBe(now + 15 * 60_000);
  });

  it("renews on the org's own host and keeps the refresh token held, unless Salesforce rotates it", async () => {
    const fake = fakeOrg();
    const { code } = fake.consent(await linkFor(fake));
    const { port, sent } = portOn(fake);
    const grant = await port.exchange(
      { code, codeVerifier: verifier, redirectUri },
      ctl
    );
    sent.length = 0;
    const renewed = await port.refresh(
      { refreshToken: grant.refreshToken ?? "" },
      ctl
    );
    expect(sent[0]?.url).toBe(
      `${fakeSalesforceInstance}/services/oauth2/token`
    );
    expect(
      new URLSearchParams(await sent[0]?.text()).get("refresh_token")
    ).toBe(unpacked(grant.refreshToken ?? "")?.token);
    expect(renewed.refreshToken).toBeUndefined();
    expect(renewed.accessToken).not.toBe(grant.accessToken);
    expect(renewed.accessToken.startsWith(`${fakeSalesforceInstance} `)).toBe(
      true
    );
    expect(renewed.accountShown).toBeUndefined();
    fake.rotateRefresh = true;
    const rotated = await port.refresh(
      { refreshToken: grant.refreshToken ?? "" },
      ctl
    );
    expect(rotated.refreshToken?.startsWith(`${fakeSalesforceInstance} `)).toBe(
      true
    );
    expect(rotated.refreshToken).not.toBe(grant.refreshToken);
  });

  it("reads a refused renewal as revoked, revokes on the org's host, and counts one already gone as taken back", async () => {
    const fake = fakeOrg();
    const { port, sent } = portOn(fake);
    await expect(
      port.refresh(
        { refreshToken: packed(fakeSalesforceInstance, "never-issued") },
        ctl
      )
    ).rejects.toSatisfy(isCode("connector.revoked"));
    const { code } = fake.consent(await linkFor(fake));
    const grant = await port.exchange(
      { code, codeVerifier: verifier, redirectUri },
      ctl
    );
    sent.length = 0;
    await port.revoke({ token: grant.refreshToken ?? "" }, ctl);
    expect(sent[0]?.url).toBe(
      `${fakeSalesforceInstance}/services/oauth2/revoke`
    );
    expect(fake.revoked).toEqual([unpacked(grant.refreshToken ?? "")?.token]);
    await expect(
      port.revoke({ token: grant.refreshToken ?? "" }, ctl)
    ).resolves.toBeUndefined();
  });

  it("packs and splits a token, and refuses an address that is not a Salesforce domain before sending anything", async () => {
    expect(unpacked(packed(fakeSalesforceInstance, "tok!en"))).toEqual({
      origin: fakeSalesforceInstance,
      token: "tok!en",
    });
    for (const foreign of [
      "https://evil.example",
      "https://salesforce.com.evil.example",
      "https://evilsalesforce.com",
      "http://northwind.my.salesforce.com",
      "https://northwind.my.salesforce.com:8443",
      "https://northwind.my.salesforce.com/path",
      "https://user@northwind.my.salesforce.com",
    ]) {
      expect(salesforceOriginOf(foreign)).toBeUndefined();
      expect(unpacked(`${foreign} token`)).toBeUndefined();
    }
    expect(unpacked("no-address-here")).toBeUndefined();
    expect(
      salesforceOriginOf("https://Acme--Dev.Sandbox.My.Salesforce.com/")
    ).toBe("https://acme--dev.sandbox.my.salesforce.com");

    const fake = fakeOrg();
    const { port } = portOn(fake);
    await expect(
      port.refresh({ refreshToken: "https://evil.example refresh" }, ctl)
    ).rejects.toSatisfy(isCode("connector.revoked"));
    await expect(
      port.revoke({ token: "https://evil.example refresh" }, ctl)
    ).rejects.toSatisfy(isCode("connector.host_refused"));
    expect(fake.strayHosts).toEqual([]);

    // A token answer naming a foreign instance is refused, and nothing goes to that host.
    const lying = salesforceOauthDefinition.create({
      env,
      now: () => now,
      routeFor: () => ({ model: "none" }),
      fetch: (input) => {
        const url = new URL(new Request(input).url);
        if (url.host !== "login.salesforce.com") {
          throw new Error(`reached ${url.host}`);
        }
        return Promise.resolve(
          Response.json({
            access_token: "a",
            refresh_token: "r",
            instance_url: "https://evil.example",
            id: "https://evil.example/id/x/y",
            scope: "api refresh_token",
          })
        );
      },
    });
    await expect(
      lying.exchange({ code: "c", codeVerifier: verifier, redirectUri }, ctl)
    ).rejects.toSatisfy(isCode("connector.host_refused"));
  });
});
