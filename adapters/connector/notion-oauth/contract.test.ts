import { describe, expect, it } from "vitest";
import { z } from "zod";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { PortError } from "@core/ports/common";
import { notionOauthDefinition } from "./definition";

const env = {
  NOTION_OAUTH_CLIENT_ID: "contract-client-id",
  NOTION_OAUTH_CLIENT_SECRET: "contract-client-secret",
};

const issued = {
  access_token: "ntn_contract",
  token_type: "bearer",
  refresh_token: "nrt_contract",
  bot_id: "b1",
  workspace_id: "w1",
  workspace_name: "Ana's notes",
  workspace_icon: null,
  owner: { type: "user", user: { object: "user", id: "u1" } },
  duplicated_template_id: null,
};

describeAdapterContract("notion-oauth", {
  definition: notionOauthDefinition,
  env,
  expectedHost: "api.notion.com",
  market: "us",
  respond: (request) =>
    new URL(request.url).pathname === "/v1/oauth/revoke"
      ? Response.json({ request_id: "r1" })
      : Response.json(issued),
  exercise: async (port, ctl) => {
    await port.exchange(
      {
        code: "contract-code",
        codeVerifier: "v".repeat(43),
        redirectUri: "https://agent.example/connect/notion/callback",
      },
      ctl
    );
    await port.refresh({ refreshToken: "nrt_contract" }, ctl);
    await port.revoke({ token: "ntn_contract" }, ctl);
  },
});

describe("notion-oauth on the wire", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const portWith = (respond: () => Response) => {
    const sent: Request[] = [];
    const port = notionOauthDefinition.create({
      env,
      now: () => 1_000,
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        sent.push(new Request(input, init));
        return Promise.resolve(respond());
      },
    });
    return { port, sent };
  };

  it("sends them to pick pages as themselves, and trades the code with Basic auth and a pinned version", async () => {
    const { port, sent } = portWith(() => Response.json(issued));
    const url = new URL(
      await port.authorizeUrl(
        {
          state: "s1",
          codeChallenge: "c1",
          redirectUri: "https://agent.example/connect/notion/callback",
          abilities: ["notes.read"],
        },
        ctl
      )
    );
    expect(url.pathname).toBe("/v1/oauth/authorize");
    expect(url.searchParams.get("owner")).toBe("user");
    const grant = await port.exchange(
      { code: "c", codeVerifier: "v", redirectUri: "https://a.example/cb" },
      ctl
    );
    const request = sent[0];
    expect(request?.headers.get("authorization")).toMatch(/^Basic /u);
    expect(request?.headers.get("notion-version")).toBe("2026-03-11");
    const body = z
      .object({ grant_type: z.string(), code: z.string() })
      .parse(await request?.json());
    expect(body).toEqual(
      expect.objectContaining({ grant_type: "authorization_code", code: "c" })
    );
    expect(grant.accountShown).toBe("Ana's notes");
    expect(grant.abilities).toEqual(["notes.read", "notes.write"]);
    const renewed = await port.refresh({ refreshToken: "r" }, ctl);
    // A renewal says nothing about abilities, so what is held stays.
    expect(renewed.abilities).toEqual([]);
  });

  it("refuses to ask for what Notion cannot allow, and reads invalid_grant as revoked", async () => {
    const { port } = portWith(() =>
      Response.json({ error: "invalid_grant" }, { status: 400 })
    );
    await expect(
      port.authorizeUrl(
        {
          state: "s",
          codeChallenge: "c",
          redirectUri: "https://a.example/cb",
          abilities: ["mail.read"],
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
    await expect(port.refresh({ refreshToken: "r" }, ctl)).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoked"
    );
    await expect(port.revoke({ token: "t" }, ctl)).resolves.toBeUndefined();
  });

  it("throws a revoke that Notion refused for any reason but an unknown token (cold audit 16)", async () => {
    const refused = portWith(() =>
      Response.json({ error: "unauthorized" }, { status: 401 })
    );
    await expect(refused.port.revoke({ token: "t" }, ctl)).rejects.toSatisfy(
      (error) => error instanceof PortError && error.code === "connector.status"
    );
    const bad = portWith(() =>
      Response.json({ error: "invalid_request" }, { status: 400 })
    );
    await expect(bad.port.revoke({ token: "t" }, ctl)).rejects.toSatisfy(
      (error) => error instanceof PortError && error.code === "connector.status"
    );
  });
});
