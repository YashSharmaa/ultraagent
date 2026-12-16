import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeLinkedin } from "@tests/helpers/fake-linkedin";
import { PortError } from "@core/ports/common";
import { linkedinSocialDefinition } from "./definition";

const env = {
  LINKEDIN_OAUTH_CLIENT_ID: "contract-linkedin-client",
  LINKEDIN_OAUTH_CLIENT_SECRET: "contract-linkedin-secret",
};
const client = {
  clientId: env.LINKEDIN_OAUTH_CLIENT_ID,
  clientSecret: env.LINKEDIN_OAUTH_CLIENT_SECRET,
};
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeLinkedin) {
  return linkedinSocialDefinition.create({
    env,
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
}

describeAdapterContract("linkedin", {
  definition: linkedinSocialDefinition,
  env,
  expectedHost: "api.linkedin.com",
  market: "us",
  respond: (() => {
    const fake = new FakeLinkedin(client);
    fake.issueToken("contract");
    return (request) => fake.handleWire(request);
  })(),
  exercise: async (port, contractCtl) => {
    const access = {
      accessToken: "linkedin-fake-token-1-contract",
      provider: "linkedin" as const,
    };
    await port.whoAmI({ access }, contractCtl);
    await port.post(
      { access, text: "Hello from the contract", visibility: "public" },
      contractCtl
    );
  },
});

describe("linkedin on the wire", () => {
  it("posts exactly the words given, once, as the member, and hands back the post's link", async () => {
    const fake = new FakeLinkedin(client);
    const access = {
      accessToken: fake.issueToken("yash"),
      provider: "linkedin" as const,
    };
    const posted = await portOn(fake).post(
      {
        access,
        text: "We're hiring a founding engineer in Bengaluru.",
        visibility: "connections",
      },
      ctl
    );
    expect(fake.posts).toEqual([
      {
        id: posted.id,
        author: "urn:li:person:member-yash",
        text: "We're hiring a founding engineer in Bengaluru.",
        visibility: "CONNECTIONS",
      },
    ]);
    expect(posted.url).toBe(
      `https://www.linkedin.com/feed/update/${posted.id}/`
    );
    expect(fake.pagesOpened).toBe(0);
  });

  it("says a token without w_member_social is forbidden, and posts nothing", async () => {
    const fake = new FakeLinkedin(client);
    const access = {
      accessToken: fake.issueToken("yash", "openid profile"),
      provider: "linkedin" as const,
    };
    await expect(
      portOn(fake).post({ access, text: "x", visibility: "public" }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError &&
        error.code === "connector.forbidden" &&
        !error.retryable
    );
    expect(fake.posts).toEqual([]);
  });
});
