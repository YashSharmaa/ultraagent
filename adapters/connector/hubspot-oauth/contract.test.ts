import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeHubspot } from "@tests/helpers/fake-hubspot";
import { PortError } from "@core/ports/common";
import { firstAbilitiesOf } from "@core/ports/connector";
import { hubspotOauthDefinition } from "./definition";

const env = {
  HUBSPOT_OAUTH_CLIENT_ID: "contract-client-id",
  HUBSPOT_OAUTH_CLIENT_SECRET: "contract-client-secret",
};

const redirectUri = "https://agent.example/connect/hubspot/callback";

/** A revoke HubSpot took nothing back from, as the adapter reports it. */
const isStatus = (error: Error) =>
  error instanceof PortError && error.code === "connector.status";
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeHubspot) {
  const sent: Request[] = [];
  const port = hubspotOauthDefinition.create({
    env,
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => {
      const request = new Request(input, init);
      sent.push(request.clone());
      return fake.handle(request);
    },
  });
  return { port, sent };
}

describeAdapterContract("hubspot-oauth", {
  definition: hubspotOauthDefinition,
  env,
  expectedHost: "api.hubapi.com",
  market: "us",
  respond: (() => {
    const fake = new FakeHubspot({
      clientId: env.HUBSPOT_OAUTH_CLIENT_ID,
      clientSecret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
    });
    fake.consent(
      "https://app.hubspot.com/oauth/authorize?scope=oauth%20crm.objects.contacts.read"
    );
    return (request) => fake.handleWire(request);
  })(),
  exercise: async (port, contractCtl) => {
    const grant = await port.exchange(
      { code: "hubspot-code-1", codeVerifier: "v".repeat(43), redirectUri },
      contractCtl
    );
    await port.refresh({ refreshToken: grant.refreshToken ?? "" }, contractCtl);
    await port.revoke({ token: grant.refreshToken ?? "" }, contractCtl);
  },
});

describe("hubspot-oauth on the wire", () => {
  it("asks for reading as required and a write as optional, with PKCE", async () => {
    const fake = new FakeHubspot({
      clientId: env.HUBSPOT_OAUTH_CLIENT_ID,
      clientSecret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
    });
    const { port } = portOn(fake);
    const url = new URL(
      await port.authorizeUrl(
        {
          state: "s1",
          codeChallenge: "c1",
          redirectUri,
          abilities: ["crm.read", "crm.log"],
        },
        ctl
      )
    );
    expect(url.origin + url.pathname).toBe(
      "https://app.hubspot.com/oauth/authorize"
    );
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "oauth",
      "crm.objects.contacts.read",
      "crm.objects.companies.read",
      "crm.objects.deals.read",
      "crm.schemas.contacts.read",
      "crm.schemas.deals.read",
    ]);
    expect(url.searchParams.get("optional_scope")).toBe(
      "crm.objects.contacts.write"
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("s1");
  });

  it("trades the code with the verifier, keeps only abilities whose scopes all came back, and shows who connected", async () => {
    const fake = new FakeHubspot({
      clientId: env.HUBSPOT_OAUTH_CLIENT_ID,
      clientSecret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
    });
    const { port, sent } = portOn(fake);
    const { code } = fake.consent(
      `https://app.hubspot.com/oauth/authorize?scope=${encodeURIComponent(
        "oauth crm.objects.contacts.read crm.objects.companies.read crm.objects.deals.read crm.schemas.contacts.read crm.schemas.deals.read"
      )}&optional_scope=crm.objects.contacts.write`,
      "yash"
    );
    const grant = await port.exchange(
      { code, codeVerifier: "v".repeat(43), redirectUri },
      ctl
    );
    const form = new URLSearchParams(await sent[0]?.text());
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code_verifier")).toBe("v".repeat(43));
    expect(sent[0]?.headers.get("content-type")).toBe(
      "application/x-www-form-urlencoded"
    );
    expect(grant.abilities).toEqual(["crm.log", "crm.read"]);
    expect(grant.expiresAt).toBe(1_000 + 1_800_000);
    expect(grant.accountShown).toBe(
      "yash@hubspot-user.example (acme-sales.example)"
    );
    const renewed = await port.refresh(
      { refreshToken: grant.refreshToken ?? "" },
      ctl
    );
    expect(renewed.accessToken).not.toBe(grant.accessToken);
    expect(renewed.accountShown).toBeUndefined();
  });

  it("reads a refused renewal as revoked, takes a grant back, and counts one already gone as taken back", async () => {
    const fake = new FakeHubspot({
      clientId: env.HUBSPOT_OAUTH_CLIENT_ID,
      clientSecret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
    });
    const { port } = portOn(fake);
    await expect(
      port.refresh({ refreshToken: "never-issued" }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoked"
    );
    const { code } = fake.consent(
      "https://app.hubspot.com/oauth/authorize?scope=oauth%20crm.objects.contacts.read"
    );
    const grant = await port.exchange(
      { code, codeVerifier: "v".repeat(43), redirectUri },
      ctl
    );
    await port.revoke({ token: grant.refreshToken ?? "" }, ctl);
    expect(fake.revoked).toEqual([grant.refreshToken]);
    await expect(
      port.revoke({ token: grant.refreshToken ?? "" }, ctl)
    ).resolves.toBeUndefined();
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
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
  });

  it("throws a revoke HubSpot refused for our client, and takes only an unknown token as gone (cold audit 16)", async () => {
    const answering = (answer: () => Response) =>
      hubspotOauthDefinition.create({
        env,
        now: () => 1_000,
        routeFor: () => ({ model: "none" }),
        fetch: () => Promise.resolve(answer()),
      });
    await expect(
      answering(() =>
        Response.json(
          { status: "error", message: "unauthorized" },
          { status: 401 }
        )
      ).revoke({ token: "r" }, ctl)
    ).rejects.toSatisfy(isStatus);
    await expect(
      answering(() =>
        Response.json(
          { status: "BAD_CLIENT_ID", error: "invalid_client" },
          { status: 400 }
        )
      ).revoke({ token: "r" }, ctl)
    ).rejects.toSatisfy(isStatus);
    await expect(
      answering(() =>
        Response.json(
          { status: "error", message: "bad request" },
          { status: 400 }
        )
      ).revoke({ token: "r" }, ctl)
    ).rejects.toSatisfy(isStatus);
    await expect(
      answering(() =>
        Response.json(
          { status: "BAD_REFRESH_TOKEN", error: "invalid_grant" },
          { status: 400 }
        )
      ).revoke({ token: "r" }, ctl)
    ).resolves.toBeUndefined();
  });
});

describe("hubspot-oauth's marketing scopes (B2HSM2)", () => {
  const fakeOf = () =>
    new FakeHubspot({
      clientId: env.HUBSPOT_OAUTH_CLIENT_ID,
      clientSecret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
    });
  const portWith = (added: string | undefined) =>
    hubspotOauthDefinition.create({
      env:
        added === undefined
          ? env
          : { ...env, HUBSPOT_OAUTH_ADDED_SCOPES: added },
      now: () => 1_000,
      routeFor: () => ({ model: "none" }),
      fetch: () =>
        Promise.reject(new Error("No call is made to build a link.")),
    });
  const linkOf = async (
    port: ReturnType<typeof portWith>,
    abilities: Parameters<typeof port.authorizeUrl>[0]["abilities"]
  ) =>
    new URL(
      await port.authorizeUrl(
        { state: "s", codeChallenge: "c", redirectUri, abilities },
        ctl
      )
    );

  it("asks for no marketing scope until the founders name it, and says so", async () => {
    const port = portWith(undefined);
    expect(await port.unaskable?.(ctl)).toEqual([
      "marketing.read",
      "marketing.draft",
    ]);
    const url = await linkOf(port, [
      "crm.read",
      "marketing.read",
      "marketing.draft",
    ]);
    expect(url.searchParams.get("optional_scope")).toBeNull();
    // A name we do not know, the one that sends above all, is never asked for.
    const sending = portWith("marketing-email crm.lists.read");
    expect(await sending.unaskable?.(ctl)).toEqual([
      "marketing.read",
      "marketing.draft",
    ]);
    expect(
      (await linkOf(sending, ["crm.read", "marketing.read"])).searchParams.get(
        "optional_scope"
      )
    ).toBeNull();
  });

  it("puts in optional_scope only the scopes HUBSPOT_OAUTH_ADDED_SCOPES names, and never the one that sends", async () => {
    const port = portWith(
      "crm.lists.read, forms marketing.campaigns.read MARKETING.EMAIL.READ marketing.email.write marketing-email"
    );
    expect(await port.unaskable?.(ctl)).toEqual([]);
    const url = await linkOf(port, [
      "crm.read",
      "marketing.read",
      "marketing.draft",
    ]);
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "oauth",
      "crm.objects.contacts.read",
      "crm.objects.companies.read",
      "crm.objects.deals.read",
      "crm.schemas.contacts.read",
      "crm.schemas.deals.read",
    ]);
    expect(url.searchParams.get("optional_scope")?.split(" ")).toEqual([
      "crm.lists.read",
      "forms",
      "marketing.campaigns.read",
      "marketing.email.read",
      "marketing.email.write",
    ]);
    // `content` in place of the two email scopes, where the app holds that instead.
    const content = portWith("crm.lists.read forms content");
    expect(
      (
        await linkOf(content, ["crm.read", "marketing.read", "marketing.draft"])
      ).searchParams.get("optional_scope")
    ).toBe("crm.lists.read forms content");
    expect(url.toString()).not.toContain("marketing-email");
  });

  it("leaves the first link exactly as it was, whatever is added", async () => {
    const before = await linkOf(
      portWith(undefined),
      firstAbilitiesOf("hubspot")
    );
    const after = await linkOf(
      portWith("crm.lists.read forms content marketing.campaigns.read"),
      firstAbilitiesOf("hubspot")
    );
    expect(firstAbilitiesOf("hubspot")).toEqual(["crm.read"]);
    expect(after.searchParams.toString()).toBe(before.searchParams.toString());
    expect(after.searchParams.get("optional_scope")).toBeNull();
  });

  it("asks for the owners scope on a CRM link only once the founders name it (DCRM2)", async () => {
    const owners = "crm.objects.owners.read";
    const named = await linkOf(portWith(`forms ${owners}`), ["crm.read"]);
    expect(named.searchParams.get("optional_scope")).toBe(owners);
    const unnamed = await linkOf(portWith("forms"), ["crm.read"]);
    expect(unnamed.searchParams.get("optional_scope")).toBeNull();
    // A marketing link alone, with no CRM ability asked, never carries it.
    const marketingOnly = await linkOf(
      portWith(`crm.lists.read forms ${owners}`),
      ["marketing.read"]
    );
    expect(marketingOnly.searchParams.get("optional_scope")).toBe(
      "crm.lists.read forms"
    );
  });

  it("gives marketing abilities only for the scopes HubSpot granted", async () => {
    const fake = fakeOf();
    const { port } = portOn(fake);
    const granted = async (optional: string) => {
      const { code } = fake.consent(
        `https://app.hubspot.com/oauth/authorize?scope=oauth%20crm.objects.contacts.read&optional_scope=${encodeURIComponent(optional)}`
      );
      return (
        await port.exchange(
          { code, codeVerifier: "v".repeat(43), redirectUri },
          ctl
        )
      ).abilities;
    };
    expect(await granted("crm.lists.read forms content")).toEqual([
      "marketing.draft",
      "marketing.read",
    ]);
    expect(await granted("crm.lists.read")).toEqual([]);
    expect(await granted("forms crm.lists.read marketing.email.write")).toEqual(
      ["marketing.draft", "marketing.read"]
    );
    expect(await granted("marketing.email.read")).toEqual([]);
  });
});
