import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { PortError } from "@core/ports/common";
import { slackOauthDefinition } from "./definition";

const env = {
  SLACK_OAUTH_CLIENT_ID: "1111.2222",
  SLACK_OAUTH_CLIENT_SECRET: "contract-client-secret",
};

const readScope =
  "channels:read,groups:read,im:read,mpim:read,channels:history,groups:history,im:history,mpim:history,users:read";
/** What a link for reading asks: reading's scopes and the search it may use (DCHAT3). */
const askedForReading = `${readScope},search:read`;

const installed = {
  ok: true,
  app_id: "A1",
  team: { id: "T1", name: "Acme" },
  authed_user: {
    id: "U1",
    scope: readScope,
    access_token: "xoxe.xoxp-contract",
    expires_in: 43_200,
    refresh_token: "xoxe-1-contract",
    token_type: "user",
  },
};

describeAdapterContract("slack-oauth", {
  definition: slackOauthDefinition,
  env,
  expectedHost: "slack.com",
  market: "us",
  respond: (request) =>
    new URL(request.url).pathname === "/api/auth.revoke"
      ? Response.json({ ok: true, revoked: true })
      : Response.json(installed),
  exercise: async (port, ctl) => {
    await port.exchange(
      {
        code: "contract-code",
        codeVerifier: "v".repeat(43),
        redirectUri: "https://agent.example/connect/slack/callback",
      },
      ctl
    );
    await port.refresh({ refreshToken: "xoxe-1-contract" }, ctl);
    await port.revoke({ token: "xoxe.xoxp-contract" }, ctl);
  },
});

describe("slack-oauth on the wire", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const portWith = (respond: (url: string) => Response) => {
    const sent: { url: string; body: string; auth: string | null }[] = [];
    const port = slackOauthDefinition.create({
      env,
      now: () => 1_000,
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        sent.push({
          url: request.url,
          body: await request.text(),
          auth: request.headers.get("authorization"),
        });
        return respond(request.url);
      },
    });
    return { port, sent };
  };

  it("asks for user scopes alone, reading only, and no bot", async () => {
    const { port } = portWith(() => new Response(null));
    const url = new URL(
      await port.authorizeUrl(
        {
          state: "s1",
          codeChallenge: "c1",
          redirectUri: "https://agent.example/connect/slack/callback",
          abilities: ["chat.read"],
        },
        ctl
      )
    );
    expect(url.host).toBe("slack.com");
    expect(url.searchParams.get("user_scope")).toBe(askedForReading);
    expect(url.searchParams.has("scope")).toBe(false);
    expect(url.searchParams.has("code_challenge")).toBe(false);
    const more = new URL(
      await port.authorizeUrl(
        {
          state: "s2",
          codeChallenge: "c2",
          redirectUri: "https://a.example/cb",
          abilities: ["chat.read", "chat.post"],
        },
        ctl
      )
    );
    expect(more.searchParams.get("user_scope")).toContain("chat:write");
  });

  it("keeps the user token, never a bot's, and reads what was granted", async () => {
    const { port, sent } = portWith(() =>
      Response.json({
        ...installed,
        access_token: "xoxb-bot-token",
        token_type: "bot",
      })
    );
    const grant = await port.exchange(
      { code: "c", codeVerifier: "v", redirectUri: "https://a.example/cb" },
      ctl
    );
    expect(grant.accessToken).toBe("xoxe.xoxp-contract");
    expect(grant.abilities).toEqual(["chat.read"]);
    expect(grant.accountShown).toBe("Acme");
    expect(grant.expiresAt).toBe(1_000 + 43_200_000);
    expect(sent[0]?.auth).toMatch(/^Basic /u);
    expect(sent[0]?.body).not.toContain("client_secret");
  });

  it("reads a partial reading grant as no reading at all", async () => {
    const { port } = portWith(() =>
      Response.json({
        ...installed,
        authed_user: { ...installed.authed_user, scope: "channels:history" },
      })
    );
    const grant = await port.exchange(
      { code: "c", codeVerifier: "v", redirectUri: "https://a.example/cb" },
      ctl
    );
    expect(grant.abilities).toEqual([]);
  });

  it("reads Slack's ok:false as revoked or as a status, and a revoke of a gone token as done", async () => {
    const { port } = portWith((url) =>
      url.endsWith("auth.revoke")
        ? Response.json({ ok: false, error: "token_revoked" })
        : Response.json({ ok: false, error: "invalid_refresh_token" })
    );
    await expect(port.refresh({ refreshToken: "r" }, ctl)).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoked"
    );
    await expect(port.revoke({ token: "t" }, ctl)).resolves.toBeUndefined();
    const limited = portWith(() =>
      Response.json({ ok: false, error: "ratelimited" }, { status: 429 })
    );
    await expect(
      limited.port.refresh({ refreshToken: "r" }, ctl)
    ).rejects.toSatisfy(
      (error) => error instanceof PortError && error.retryable
    );
  });

  it("throws a revoke Slack answers invalid_auth, since nothing was taken back (cold audit 16)", async () => {
    const { port } = portWith(() =>
      Response.json({ ok: false, error: "invalid_auth" })
    );
    await expect(port.revoke({ token: "t" }, ctl)).rejects.toSatisfy(
      (error) => error instanceof PortError && error.code === "connector.status"
    );
  });
});
