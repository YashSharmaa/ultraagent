import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "@db/schema";
import { accessScopeForUser } from "@shared/identity/access-scope";
import type { ConnectionPrincipal } from "eve/connections";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Link wallet integration", () => {
  // Include PGlite startup and the full OAuth lifecycle on slower CI runners.
  it("connects someone whose one-time link opened a session, isolates callbacks, refreshes encrypted tokens, and revokes on disconnect", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("BETTER_AUTH_URL", "https://assistant.example");
    vi.stubEnv("LINK_CLIENT_ID", "test-link-client");
    vi.stubEnv("LINK_CLIENT_SECRET", "test-link-secret");
    vi.stubEnv("STRIPE_PUBLISHABLE_KEY", "pk_test_link");
    const client = new PGlite();
    try {
      await client.exec(
        await readFile(
          new URL("../../db/migrations/0001_better-auth.sql", import.meta.url),
          "utf8"
        )
      );
      await client.exec(
        await readFile(
          new URL("../../db/migrations/0014_chief_tigra.sql", import.meta.url),
          "utf8"
        )
      );
      await client.exec(
        await readFile(
          new URL("../../db/migrations/0031_web_grants.sql", import.meta.url),
          "utf8"
        )
      );
      await client.exec(
        await readFile(
          new URL(
            "../../db/migrations/0038_link_confirmations.sql",
            import.meta.url
          ),
          "utf8"
        )
      );
      const database = drizzle(client, { schema });
      const Database = await import("@db");
      // SAFETY: PGlite implements the shared Drizzle query-builder and transaction API used by these services.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only the database driver changes in this integration test.
      vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
      const { getAuth } = await import("@db/services/auth");
      const link = await import("@db/services/auth/link");
      const { mintWebGrant } = await import("@db/services/web-grants");
      const { confirmByCode } = await import("@db/services/confirmations");
      const { GET } = await import("@app/api/link/route");
      const { linkAuth } = await import("@agent/lib/link-auth");
      const auth = await getAuth();
      /**
       * What a person's chat is the only way to get: a link, a tap on its page, and the code that
       * page shows sent back from the same chat.
       */
      const openLink = async (
        id: string,
        target = "/vault",
        confirmed = true
      ) => {
        await database
          .insert(schema.user)
          .values({
            id,
            name: "Messaging user",
            email: `${id}@channel.invalid`,
          })
          .onConflictDoNothing();
        const { token } = await mintWebGrant(database, {
          userId: id,
          target,
          now: Date.now(),
        });
        const opened = await auth.api.openWebGrant({
          body: { token },
          headers: new Headers(),
          returnHeaders: true,
        });
        if (confirmed) {
          await confirmByCode(database, {
            userId: id,
            code: opened.response.code,
            now: new Date(),
          });
        }
        return opened;
      };
      const userId = "person-with-a-wallet";
      const signedIn = await openLink(userId, "/vault", false);
      const headers = new Headers({
        origin: "https://assistant.example",
        cookie: signedIn.headers
          .getSetCookie()
          .map((cookie) => cookie.split(";")[0])
          .join("; "),
      });
      await expect(link.getLinkToken(userId)).rejects.toThrow(
        link.LinkConnectionRequiredError
      );

      const principal = {
        type: "user",
        id: `better-auth:${userId}`,
        issuer: "authjs",
        attributes: {
          workspaceId: accessScopeForUser(`better-auth:${userId}`).workspaceId,
        },
      } satisfies ConnectionPrincipal;
      const connection = { url: "" };
      const callbackUrl =
        "https://assistant.example/eve/v1/connections/link/callback/eve-attempt/session:auth";
      await expect(
        linkAuth.getToken({ principal, connection })
      ).rejects.toMatchObject({ name: "ConnectionAuthorizationRequiredError" });
      await expect(
        linkAuth.getToken({ principal: { type: "app" }, connection })
      ).rejects.toMatchObject({ reason: "principal_required" });
      await expect(
        linkAuth.getToken({
          principal: {
            ...principal,
            attributes: { ...principal.attributes, scheduleId: "scheduled" },
          },
          connection,
        })
      ).rejects.toMatchObject({ reason: "principal_required" });
      const authorization = await linkAuth.startAuthorization({
        principal,
        connection,
        callbackUrl,
      });
      if (!authorization.resume)
        throw new Error("Expected a resumable Link authorization.");
      const pending = authorization.resume;
      // Nobody has a session to start this from, so what a turn hands out opens one, once.
      const challenge = authorization.challenge.url ?? "";
      expect(challenge).toMatch(
        /^https:\/\/assistant\.example\/grant\/[\w-]{43}$/u
      );
      const opened = await auth.api.openWebGrant({
        body: { token: challenge.split("/").at(-1) ?? "" },
        headers: new Headers(),
        returnHeaders: true,
      });
      expect(opened.response.target).toBe(
        `/api/link?attempt=${pending.attempt}`
      );
      await expect(
        auth.api.openWebGrant({
          body: { token: challenge.split("/").at(-1) ?? "" },
          headers: new Headers(),
        })
      ).rejects.toMatchObject({ statusCode: 410 });
      await expect(
        link.linkAuthorizationCallback("different-user", pending.attempt)
      ).rejects.toThrow("expired");
      await expect(
        link.startLinkAuthorization(userId, "https://attacker.example/callback")
      ).rejects.toThrow("Invalid");
      const expectedCallback = await link.linkAuthorizationCallback(
        userId,
        pending.attempt
      );
      const authorizationUrl = `https://assistant.example/api/link?attempt=${pending.attempt}`;
      expect(
        (await GET(new Request("https://assistant.example/api/link"))).status
      ).toBe(400);
      expect(
        (await GET(new Request(`${authorizationUrl}invalid`))).status
      ).toBe(400);
      expect((await GET(new Request(authorizationUrl))).status).toBe(401);
      const otherSignedIn = await openLink("someone-else");
      const otherHeaders = new Headers({
        cookie: otherSignedIn.headers
          .getSetCookie()
          .map((cookie) => cookie.split(";")[0])
          .join("; "),
      });
      const otherUser = await GET(
        new Request(authorizationUrl, { headers: otherHeaders })
      );
      expect(otherUser.status).toBe(502);
      expect(otherUser.headers.getSetCookie()).toEqual([]);
      const navigationHeaders = new Headers(headers);
      navigationHeaders.delete("origin");
      // A link can be forwarded: until the code it showed comes back from the owner's chat, the
      // wallet does not start, and the page that shows the code comes first.
      const unconfirmed = await GET(
        new Request(authorizationUrl, { headers: navigationHeaders })
      );
      expect(unconfirmed.status).toBe(303);
      expect(unconfirmed.headers.get("location")).toMatch(
        /^\/vault\/confirm\?next=%2Fapi%2Flink%3Fattempt%3D/u
      );
      // Their code, sent from another person's chat, confirms nothing.
      expect(
        await confirmByCode(database, {
          userId: "someone-else",
          code: signedIn.response.code,
          now: new Date(),
        })
      ).toEqual({ outcome: "none" });
      expect(
        await confirmByCode(database, {
          userId,
          code: signedIn.response.code,
          now: new Date(),
        })
      ).toMatchObject({ outcome: "confirmed" });
      const started = await GET(
        new Request(authorizationUrl, { headers: navigationHeaders })
      );
      expect(started.status).toBe(303);
      expect(started.headers.get("referrer-policy")).toBe("no-referrer");
      const destination = new URL(started.headers.get("location") ?? "");
      expect(destination.origin).toBe("https://login.link.com");
      expect(destination.searchParams.get("redirect_uri")).toBe(
        "https://assistant.example/api/auth/callback/link"
      );
      expect(destination.searchParams.get("code_challenge")).toBeTruthy();
      updateCookies(headers, started.headers);

      let linkSubject = "link-user";
      let refreshes = 0;
      const tokenRequests: URLSearchParams[] = [];
      const revokedTokens: (string | null)[] = [];
      let revokeSucceeds = false;
      const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
        const outgoing = new Request(input, init);
        const url = outgoing.url;
        const body = new URLSearchParams(await outgoing.text());
        if (url === "https://login.link.com/auth/token") {
          tokenRequests.push(body);
          if (body.get("grant_type") === "refresh_token") {
            refreshes++;

            return Response.json({
              access_token: "access-refreshed",
              refresh_token: "refresh-rotated",
              expires_in: 3600,
              token_type: "Bearer",
              scope: "payment_methods.agentic userinfo:read",
            });
          }

          return Response.json({
            access_token: "access-original",
            refresh_token: "refresh-original",
            expires_in: 3600,
            token_type: "Bearer",
            scope: "payment_methods.agentic userinfo:read",
          });
        }
        if (url === "https://api.link.com/userinfo")
          return Response.json({
            id: linkSubject,
            email: "wallet@example.com",
            email_verified: true,
            name: "Wallet owner",
          });
        if (url === "https://login.link.com/auth/revoke") {
          revokedTokens.push(body.get("token"));
          return new Response(null, { status: revokeSucceeds ? 200 : 503 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
      const callback = new URL(
        "https://assistant.example/api/auth/callback/link"
      );
      callback.searchParams.set("code", "oauth-code");
      callback.searchParams.set(
        "state",
        destination.searchParams.get("state") ?? ""
      );
      const completed = await auth.handler(new Request(callback, { headers }));
      expect(completed.headers.get("location")).toBe(expectedCallback);
      const [saved] = await database.select().from(schema.account);
      expect(saved).toMatchObject({
        userId,
        issuer: "link",
        providerId: "link",
        accountId: "link-user",
      });
      expect(saved?.accessToken).not.toBe("access-original");
      expect(saved?.refreshToken).not.toBe("refresh-original");
      expect((await link.getLinkToken(userId)).token).toBe("access-original");
      await database
        .update(schema.account)
        .set({ accessTokenExpiresAt: new Date(0) })
        .where(eq(schema.account.userId, userId));
      expect((await link.getLinkToken(userId)).token).toBe("access-refreshed");
      expect(refreshes).toBe(1);
      expect(tokenRequests.map((body) => body.get("client_secret"))).toEqual([
        "test-link-secret",
        "test-link-secret",
      ]);
      expect(tokenRequests[0]?.get("code_verifier")).toBeTruthy();
      expect(tokenRequests[1]?.get("refresh_token")).toBe("refresh-original");
      await expect(link.getLinkToken("different-user")).rejects.toThrow(
        link.LinkConnectionRequiredError
      );
      expect(
        await link.consumeLinkAuthorization("different-user", pending.attempt)
      ).toBe(false);
      const completion = {
        principal,
        connection,
        callbackUrl,
        resume: pending,
        callback: { method: "GET", params: { attempt: pending.attempt } },
      };
      await expect(
        linkAuth.completeAuthorization({
          ...completion,
          callback: { method: "GET", params: { attempt: "wrong-attempt" } },
        })
      ).rejects.toMatchObject({ reason: "invalid_state" });
      expect((await linkAuth.completeAuthorization(completion)).token).toBe(
        "access-refreshed"
      );
      await expect(
        linkAuth.completeAuthorization(completion)
      ).rejects.toMatchObject({ reason: "invalid_state" });
      expect(await link.consumeLinkAuthorization(userId, pending.attempt)).toBe(
        false
      );
      const expired = await link.startLinkAuthorization(
        userId,
        expectedCallback
      );
      await database
        .update(schema.verification)
        .set({ expiresAt: new Date(0) });
      expect(await link.consumeLinkAuthorization(userId, expired.attempt)).toBe(
        false
      );
      const expiredRedirect = await GET(
        new Request(
          `https://assistant.example/api/link?attempt=${expired.attempt}`,
          { headers }
        )
      );
      expect(expiredRedirect.status).toBe(502);
      expect(expiredRedirect.headers.getSetCookie()).toEqual([]);

      // A different wallet cannot silently replace or coexist with this one.
      linkSubject = "different-link-user";
      const again = await link.startLinkAuthorization(userId, expectedCallback);
      const reconnect = await GET(
        new Request(
          `https://assistant.example/api/link?attempt=${again.attempt}`,
          {
            headers,
          }
        )
      );
      const reconnectUrl = new URL(reconnect.headers.get("location") ?? "");
      updateCookies(headers, reconnect.headers);
      callback.searchParams.set(
        "state",
        reconnectUrl.searchParams.get("state") ?? ""
      );
      const rejected = await auth.handler(new Request(callback, { headers }));
      expect(
        new URL(rejected.headers.get("location") ?? "").searchParams.get(
          "error"
        )
      ).toBe("authorization_failed");
      expect(
        await database
          .select({ accountId: schema.account.accountId })
          .from(schema.account)
      ).toEqual([{ accountId: "link-user" }]);
      // The database also enforces this invariant if concurrent callbacks pass the precheck.
      await expect(
        database.insert(schema.account).values({
          id: "second-account",
          issuer: "link",
          accountId: "second-wallet",
          providerId: "link",
          userId,
          updatedAt: new Date(),
        })
      ).rejects.toMatchObject({ cause: { code: "23505" } });

      const accountRows = () =>
        database
          .select({ id: schema.account.id })
          .from(schema.account)
          .where(eq(schema.account.userId, userId));
      const [wallet] = await accountRows();
      if (!wallet) throw new Error("Expected a connected wallet.");
      const disconnect = (withHeaders: Headers) =>
        auth.api.disconnectLink({
          body: { accountId: wallet.id },
          headers: withHeaders,
        });

      // A valid session older than the freshness window needs a new link.
      await database
        .update(schema.session)
        .set({ createdAt: new Date(Date.now() - 25 * 60 * 60_000) })
        .where(eq(schema.session.userId, userId));
      expect((await auth.api.getSession({ headers }))?.user.id).toBe(userId);
      await expect(disconnect(headers)).rejects.toMatchObject({
        body: { code: "SESSION_NOT_FRESH" },
      });
      expect(revokedTokens).toEqual([]);
      expect(await accountRows()).toHaveLength(1);

      const reopened = await openLink(userId);
      updateCookies(headers, reopened.headers);
      await expect(disconnect(headers)).rejects.toBeDefined();
      expect(await accountRows()).toHaveLength(1);
      revokeSucceeds = true;
      await disconnect(headers);
      expect(await accountRows()).toEqual([]);
      expect(revokedTokens).toEqual(["refresh-rotated", "refresh-rotated"]);
      expect((await auth.api.getSession({ headers }))?.user.id).toBe(userId);
    } finally {
      await client.close();
    }
  }, 15_000);

  // Decision LK6: the wallet's link opens a page of the web app, so on an address no phone can
  // open (a development run's default) nothing is started and no link is handed over.
  it("starts nothing, and hands over no link, where no phone could open it", async () => {
    // The case before this one took every stub off, so this sets what the environment needs.
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv(
      "BETTER_AUTH_SECRET",
      "test-auth-secret-0123456789abcdefghijklmnop"
    );
    vi.stubEnv(
      "SECRET_ENCRYPTION_KEY",
      "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE="
    );
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://user:password@example.com/database"
    );
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    vi.stubEnv("LINK_CLIENT_ID", "test-link-client");
    vi.stubEnv("LINK_CLIENT_SECRET", "test-link-secret");
    const mintWebGrant = vi.fn<() => Promise<never>>();
    const startLinkAuthorization = vi.fn<() => Promise<never>>();
    vi.doMock("@db/services/web-grants", () => ({ mintWebGrant }));
    vi.doMock("@db/services/auth/link", async (original) => ({
      ...(await original<object>()),
      startLinkAuthorization,
    }));
    const { linkAuth } = await import("@agent/lib/link-auth");
    const userId = "person-on-a-development-run";
    await expect(
      linkAuth.startAuthorization({
        principal: {
          type: "user",
          id: `better-auth:${userId}`,
          issuer: "authjs",
          attributes: {
            workspaceId: accessScopeForUser(`better-auth:${userId}`)
              .workspaceId,
          },
        },
        connection: { url: "" },
        callbackUrl:
          "http://localhost:3000/eve/v1/connections/link/callback/eve-attempt/session:auth",
      })
    ).rejects.toMatchObject({ reason: "no_public_address" });
    expect(startLinkAuthorization).not.toHaveBeenCalled();
    expect(mintWebGrant).not.toHaveBeenCalled();
    vi.doUnmock("@db/services/web-grants");
    vi.doUnmock("@db/services/auth/link");
  });

  // AF12: behind a development ingress the grant would send the browser on to `/api/link` and the
  // wallet's return, which no ingress row passes, so nothing is started there either.
  it("starts nothing, and mints no grant, behind a development ingress", async () => {
    vi.stubEnv("NODE_ENV", "development");
    // Stand-ins built here, never a real value.
    vi.stubEnv("BETTER_AUTH_SECRET", "q".repeat(40));
    vi.stubEnv("SECRET_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://user:password@example.com/database"
    );
    vi.stubEnv("BETTER_AUTH_URL", "https://t.example.com");
    vi.stubEnv("LIVE_TUNNEL", "cloudflared");
    vi.stubEnv("WEB_APP_ORIGIN", "http://127.0.0.1:4311");
    vi.stubEnv("INGRESS_EDGE", "own");
    vi.stubEnv("LINK_CLIENT_ID", "test-link-client");
    vi.stubEnv("LINK_CLIENT_SECRET", "test-link-secret");
    const mintWebGrant = vi.fn<() => Promise<never>>();
    const startLinkAuthorization = vi.fn<() => Promise<never>>();
    vi.doMock("@db/services/web-grants", () => ({ mintWebGrant }));
    vi.doMock("@db/services/auth/link", async (original) => ({
      ...(await original<object>()),
      startLinkAuthorization,
    }));
    const { linkAuth } = await import("@agent/lib/link-auth");
    const userId = "person-behind-the-ingress";
    await expect(
      linkAuth.startAuthorization({
        principal: {
          type: "user",
          id: `better-auth:${userId}`,
          issuer: "authjs",
          attributes: {
            workspaceId: accessScopeForUser(`better-auth:${userId}`)
              .workspaceId,
          },
        },
        connection: { url: "" },
        callbackUrl:
          "https://t.example.com/eve/v1/connections/link/callback/eve-attempt/session:auth",
      })
    ).rejects.toMatchObject({ reason: "no_public_address" });
    expect(startLinkAuthorization).not.toHaveBeenCalled();
    expect(mintWebGrant).not.toHaveBeenCalled();
    vi.doUnmock("@db/services/web-grants");
    vi.doUnmock("@db/services/auth/link");
  });
});

function updateCookies(headers: Headers, response: Headers) {
  const cookies = new Map(
    [
      ...(headers.get("cookie") ?? "").split("; "),
      ...response.getSetCookie().map((cookie) => cookie.split(";")[0] ?? ""),
    ]
      .filter(Boolean)
      .map((cookie) => [cookie.split("=")[0], cookie])
  );
  headers.set("cookie", [...cookies.values()].join("; "));
}
