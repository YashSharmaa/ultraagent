import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeLinkedin } from "@tests/helpers/fake-linkedin";
import { PortError } from "@core/ports/common";
import { linkedinOauthDefinition } from "./definition";

const env = {
  LINKEDIN_OAUTH_CLIENT_ID: "contract-linkedin-client",
  LINKEDIN_OAUTH_CLIENT_SECRET: "contract-linkedin-secret",
};
const client = {
  clientId: env.LINKEDIN_OAUTH_CLIENT_ID,
  clientSecret: env.LINKEDIN_OAUTH_CLIENT_SECRET,
};
const redirectUri = "https://agent.example/connect/linkedin/callback";
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeLinkedin) {
  return linkedinOauthDefinition.create({
    env,
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
}

describeAdapterContract("linkedin-oauth", {
  definition: linkedinOauthDefinition,
  env,
  market: "us",
  respond: (() => {
    const fake = new FakeLinkedin(client);
    fake.consent(
      `https://www.linkedin.com/oauth/v2/authorization?scope=openid%20profile%20w_member_social&redirect_uri=${encodeURIComponent(redirectUri)}`
    );
    return (request) => fake.handleWire(request);
  })(),
  exercise: async (port, contractCtl) => {
    await port.exchange(
      { code: "linkedin-code-1", codeVerifier: "v".repeat(43), redirectUri },
      contractCtl
    );
  },
});

describe("linkedin-oauth on the wire", () => {
  it("asks for its own sign-in and, only where a post is wanted, w_member_social", async () => {
    const port = portOn(new FakeLinkedin(client));
    const reading = new URL(
      await port.authorizeUrl(
        {
          state: "s",
          codeChallenge: "c",
          redirectUri,
          abilities: ["social.read"],
        },
        ctl
      )
    );
    expect(reading.searchParams.get("scope")).toBe("openid profile");
    const posting = new URL(
      await port.authorizeUrl(
        {
          state: "s",
          codeChallenge: "c",
          redirectUri,
          abilities: ["social.read", "social.post"],
        },
        ctl
      )
    );
    expect(posting.searchParams.get("scope")).toBe(
      "openid profile w_member_social"
    );
    expect(posting.origin + posting.pathname).toBe(
      "https://www.linkedin.com/oauth/v2/authorization"
    );
  });

  it("trades the code for a 60-day grant that names the member and posts only where they allowed it", async () => {
    const fake = new FakeLinkedin(client);
    const { code } = fake.consent(
      `https://www.linkedin.com/oauth/v2/authorization?scope=openid%20profile%20w_member_social&redirect_uri=${encodeURIComponent(redirectUri)}`
    );
    const grant = await portOn(fake).exchange(
      { code, codeVerifier: "v".repeat(43), redirectUri },
      ctl
    );
    expect(grant).toEqual(
      expect.objectContaining({
        abilities: ["social.post", "social.read"],
        accountShown: "Yash Sharma",
        expiresAt: 1_000 + 5_184_000_000,
      })
    );
    expect(grant.refreshToken).toBeUndefined();
    expect(fake.pagesOpened).toBe(0);
  });

  it("never renews: a token that ran out means connecting again", async () => {
    await expect(
      portOn(new FakeLinkedin(client)).refresh({ refreshToken: "x" }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoked"
    );
  });
});
