import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { PortError } from "@core/ports/common";
import { googleOauthDefinition } from "./definition";

const env = {
  GOOGLE_OAUTH_CLIENT_ID: "contract-client.apps.example",
  GOOGLE_OAUTH_CLIENT_SECRET: "contract-client-secret",
};

/** An ID token whose payload says an organization's domain. Nothing checks its signature here. */
const idToken = `x.${Buffer.from(JSON.stringify({ hd: "Clinic.Example" })).toString("base64url")}.y`;

describeAdapterContract("google-oauth", {
  definition: googleOauthDefinition,
  env,
  expectedHost: "oauth2.googleapis.com",
  market: "us",
  respond: (request) =>
    new URL(request.url).pathname === "/revoke"
      ? new Response(null, { status: 200 })
      : Response.json({
          access_token: "ya29.contract",
          expires_in: 3599,
          refresh_token: "1//contract",
          scope: "openid https://www.googleapis.com/auth/gmail.readonly",
          id_token: idToken,
        }),
  exercise: async (port, ctl) => {
    await port.exchange(
      {
        code: "4/contract-code",
        codeVerifier: "v".repeat(43),
        redirectUri: "https://agent.example/connect/google/callback",
      },
      ctl
    );
    await port.refresh({ refreshToken: "1//contract" }, ctl);
    await port.revoke({ token: "1//contract" }, ctl);
  },
});

describe("google-oauth on the wire", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const portWith = (respond: (url: string, body: string) => Response) => {
    const sent: { url: string; body: string }[] = [];
    const port = googleOauthDefinition.create({
      env,
      now: () => 1_000,
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const body = await request.text();
        sent.push({ url: request.url, body });
        return respond(request.url, body);
      },
    });
    return { port, sent };
  };

  it("asks for reading alone, with PKCE, offline access and the scopes already granted", async () => {
    const { port } = portWith(() => new Response(null));
    const url = new URL(
      await port.authorizeUrl(
        {
          state: "s1",
          codeChallenge: "c1",
          redirectUri: "https://agent.example/connect/google/callback",
          abilities: ["mail.read", "calendar.read", "contacts.read"],
        },
        ctl
      )
    );
    expect(url.host).toBe("accounts.google.com");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
    // `email` only so the page that finishes connecting can name the account (decision FX15).
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/contacts.readonly",
    ]);
  });

  it("reads what was granted, not what was asked, and only the domain from the ID token", async () => {
    const { port, sent } = portWith(() =>
      Response.json({
        access_token: "a",
        expires_in: 60,
        refresh_token: "r",
        scope:
          "openid https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events",
        id_token: idToken,
      })
    );
    const grant = await port.exchange(
      { code: "c", codeVerifier: "v", redirectUri: "https://a.example/cb" },
      ctl
    );
    expect(grant.abilities).toEqual([
      "calendar.read",
      "calendar.write",
      "mail.organize",
      "mail.read",
    ]);
    expect(grant.organizationDomain).toBe("clinic.example");
    expect(grant.expiresAt).toBe(61_000);
    expect(sent[0]?.body).toContain("code_verifier=v");
    expect(sent[0]?.body).toContain("grant_type=authorization_code");
  });

  it("never asks for drive.file or tasks until the founders have added them to the client (WA2)", async () => {
    const asked = async (extra: Record<string, string>) => {
      const port = googleOauthDefinition.create({
        env: { ...env, ...extra },
        now: () => 1_000,
        routeFor: () => ({ model: "none" }),
        fetch: () => Promise.resolve(new Response(null)),
      });
      const url = new URL(
        await port.authorizeUrl(
          {
            state: "s",
            codeChallenge: "c",
            redirectUri: "https://agent.example/connect/google/callback",
            abilities: [
              "mail.read",
              "files.write",
              "tasks.read",
              "tasks.write",
            ],
          },
          ctl
        )
      );
      return {
        scopes: url.searchParams.get("scope")?.split(" ") ?? [],
        unaskable: (await port.unaskable?.(ctl)) ?? [],
      };
    };
    const before = await asked({});
    expect(before.scopes).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/gmail.readonly",
    ]);
    expect(before.unaskable.toSorted()).toEqual([
      "files.read",
      "files.write",
      "tasks.read",
      "tasks.write",
    ]);
    // Only `tasks` added: reading tasks is asked with it, as there is no narrower one to ask.
    const after = await asked({
      GOOGLE_OAUTH_ADDED_SCOPES: "drive.file, tasks",
    });
    expect(after.scopes).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/tasks",
    ]);
    expect(after.unaskable).toEqual([]);
    // A name that is not a scope's adds nothing.
    const odd = await asked({
      GOOGLE_OAUTH_ADDED_SCOPES: "https://evil.example/x DRIVE",
    });
    expect(odd.unaskable).toHaveLength(4);
  });

  it("reads the account's lasting id, so the same account connected again is the same row (WA3)", async () => {
    const withSub = `x.${Buffer.from(JSON.stringify({ sub: "1098765432101234567890", email: "ana@example.com" })).toString("base64url")}.y`;
    const { port } = portWith(() =>
      Response.json({
        access_token: "a",
        expires_in: 60,
        scope: "openid https://www.googleapis.com/auth/drive.file",
        id_token: withSub,
      })
    );
    const grant = await port.exchange(
      { code: "c", codeVerifier: "v", redirectUri: "https://a.example/cb" },
      ctl
    );
    expect(grant.accountId).toBe("1098765432101234567890");
    expect(grant.abilities).toEqual(["files.read", "files.write"]);
  });

  it("says a refresh Google refused needs connecting again, and treats a grant already gone as revoked", async () => {
    const { port } = portWith((url) =>
      url.endsWith("/revoke")
        ? Response.json({ error: "invalid_token" }, { status: 400 })
        : Response.json({ error: "invalid_grant" }, { status: 400 })
    );
    await expect(port.refresh({ refreshToken: "r" }, ctl)).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoked"
    );
    await expect(port.revoke({ token: "r" }, ctl)).resolves.toBeUndefined();
  });

  // Field round 2's verify (F2Y1): the Picker client asks for `drive.file` too, so it is held to the
  // same rule as every other link: nothing the env does not name is ever asked for (WA2).
  it("makes no Picker link asking for drive.file until the founders have added it (F2Y1)", async () => {
    const pickerClient = ["fake", "picker", "client"].join("-");
    const ask = {
      fileIds: ["1AbCdEfGhIjKlMnOpQrStUv"],
      redirectUri: "https://agent.example/connect/google/picked",
      state: "s".repeat(43),
    };
    const create = (extra: Record<string, string>) =>
      googleOauthDefinition.create({
        env: { ...env, GOOGLE_PICKER_CLIENT_ID: pickerClient, ...extra },
        now: () => 1_000,
        routeFor: () => ({ model: "none" }),
        fetch: () => Promise.reject(new Error("No call is made for a link.")),
      });
    await expect(create({}).pickerUrl?.(ask, ctl)).resolves.toBeUndefined();
    await expect(
      create({ GOOGLE_OAUTH_ADDED_SCOPES: "tasks" }).pickerUrl?.(ask, ctl)
    ).resolves.toBeUndefined();
    const link = await create({
      GOOGLE_OAUTH_ADDED_SCOPES: "drive.file",
    }).pickerUrl?.(ask, ctl);
    expect(
      new URL(link ?? "https://none.example").searchParams.get("scope")
    ).toBe("https://www.googleapis.com/auth/drive.file");
  });
});
