/**
 * Our MCP server's authorization server, on real SQL (agent protocols, P3; AGB-p3-2): a sign-in a
 * client starts waits for the signed-in person and their yes from a link in their own chat; the
 * code is good once, for its client, its return and its PKCE verifier; tokens are bound to our
 * resource and issuer; a refresh token rotates and one that comes back ends the grant; the person
 * disconnects an app; only hashes are kept; and everything goes at its end and with an erasure.
 */
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { verification } from "@db/schema/auth";
import {
  accessTokenOwner,
  answerConsent,
  authorizationOf,
  bindAuthorization,
  consentOf,
  errandOf,
  errandsOf,
  errandsSince,
  eraseOAuthOf,
  exchangeCode,
  finishAuthorization,
  grantsOf,
  keepErrand,
  openAuthorization,
  purgeEndedOAuth,
  refreshGrant,
  revokeByToken,
  revokeGrant,
  takeTaintFromAppErrands,
  tokenRequestOwner,
  registerClient,
  registeredClientOf,
} from "@db/services/oauth-grants";

const client = new PGlite();
const database = drizzle(client);
const start = Date.parse("2026-11-25T12:00:00Z");
const at = (seconds: number) => new Date(start + seconds * 1000);
const lifetimes = {
  requestMinutes: 10,
  codeSeconds: 60,
  accessTokenMinutes: 60,
  refreshTokenDays: 30,
};
const origin = "https://app.example";
const resource = `${origin}/mcp`;
const clientId = "https://client.example/oauth/client.json";
const redirectUri = "https://client.example/callback";
const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(verification);
});

afterAll(async () => {
  await client.close();
});

async function opened() {
  return openAuthorization(database, {
    clientId,
    clientName: "Client",
    clientHost: "client.example",
    redirectUri,
    codeChallenge: challenge,
    state: "s1",
    scope: "agent:invoke",
    resource,
    issuer: origin,
    now: at(0),
    lifetimes,
  });
}

/** A client's sign-in, allowed by the person in chat, ended in a code. */
async function allowedCode(userId = "owner") {
  const { token } = await opened();
  const bound = await bindAuthorization(database, {
    token,
    userId,
    now: at(1),
  });
  if (bound.outcome !== "link") throw new Error("not bound");
  expect(
    await answerConsent(database, {
      consentToken: bound.consentToken,
      allow: true,
      now: at(2),
    })
  ).toBe(true);
  const done = await finishAuthorization(database, {
    token,
    userId,
    now: at(3),
    lifetimes,
  });
  if (done.outcome !== "allowed") throw new Error("not allowed");
  return done;
}

async function issued(userId = "owner") {
  const { code } = await allowedCode(userId);
  const result = await exchangeCode(database, {
    code,
    clientId,
    redirectUri,
    verifier,
    resource,
    issuer: origin,
    now: at(4),
    lifetimes,
    grantsPerPerson: 10,
  });
  if (result.outcome !== "issued") throw new Error(result.outcome);
  return result.tokens;
}

describe("a client's sign-in", () => {
  it("waits for the signed-in person, then for their yes in chat, and ends in one code for the client's return", async () => {
    const { token } = await opened();
    expect((await authorizationOf(database, token, at(1)))?.answer).toBe(
      "waiting"
    );
    const bound = await bindAuthorization(database, {
      token,
      userId: "owner",
      now: at(1),
    });
    expect(bound.outcome).toBe("link");
    if (bound.outcome !== "link") return;
    // A second look makes no second link.
    expect(
      (
        await bindAuthorization(database, {
          token,
          userId: "owner",
          now: at(2),
        })
      ).outcome
    ).toBe("bound");
    expect(
      (
        await finishAuthorization(database, {
          token,
          userId: "owner",
          now: at(2),
          lifetimes,
        })
      ).outcome
    ).toBe("waiting");
    expect(await consentOf(database, bound.consentToken, at(2))).toEqual({
      userId: "owner",
      clientId,
      clientName: "Client",
      clientHost: "client.example",
    });
    expect(
      await answerConsent(database, {
        consentToken: bound.consentToken,
        allow: true,
        now: at(3),
      })
    ).toBe(true);
    // The chat's link is spent.
    expect(
      await answerConsent(database, {
        consentToken: bound.consentToken,
        allow: false,
        now: at(3),
      })
    ).toBe(false);
    const done = await finishAuthorization(database, {
      token,
      userId: "owner",
      now: at(4),
      lifetimes,
    });
    expect(done).toMatchObject({
      outcome: "allowed",
      redirectUri,
      state: "s1",
      issuer: origin,
    });
    expect(
      (
        await finishAuthorization(database, {
          token,
          userId: "owner",
          now: at(5),
          lifetimes,
        })
      ).outcome
    ).toBe("gone");
  });

  it("is never someone else's: another signed-in person cannot take it or end it", async () => {
    const { token } = await opened();
    await bindAuthorization(database, { token, userId: "owner", now: at(1) });
    expect(
      (
        await bindAuthorization(database, {
          token,
          userId: "other",
          now: at(1),
        })
      ).outcome
    ).toBe("someone_else");
    expect(
      (
        await finishAuthorization(database, {
          token,
          userId: "other",
          now: at(2),
          lifetimes,
        })
      ).outcome
    ).toBe("gone");
  });

  it("goes back declined when the person says no in chat, and lasts 10 minutes", async () => {
    const { token } = await opened();
    const bound = await bindAuthorization(database, {
      token,
      userId: "owner",
      now: at(1),
    });
    if (bound.outcome !== "link") throw new Error("not bound");
    await answerConsent(database, {
      consentToken: bound.consentToken,
      allow: false,
      now: at(2),
    });
    expect(
      (
        await finishAuthorization(database, {
          token,
          userId: "owner",
          now: at(3),
          lifetimes,
        })
      ).outcome
    ).toBe("declined");
    const late = await opened();
    expect(
      await authorizationOf(database, late.token, at(601))
    ).toBeUndefined();
  });

  it("keeps no token, code or link a client could use, only their hashes", async () => {
    const { token } = await opened();
    const bound = await bindAuthorization(database, {
      token,
      userId: "owner",
      now: at(1),
    });
    if (bound.outcome !== "link") throw new Error("not bound");
    const rows = await database.select().from(verification);
    const kept = JSON.stringify(rows);
    expect(kept).not.toContain(token);
    expect(kept).not.toContain(bound.consentToken);
  });
});

describe("the code and the tokens", () => {
  it("issues a token pair once, for the client, its return, its verifier and our resource", async () => {
    const { code } = await allowedCode();
    const base = {
      code,
      clientId,
      redirectUri,
      verifier,
      resource,
      issuer: origin,
      now: at(4),
      lifetimes,
      grantsPerPerson: 10,
    };
    // A wrong verifier spends the code anyway.
    expect(
      (await exchangeCode(database, { ...base, verifier: "w".repeat(43) }))
        .outcome
    ).toBe("invalid_grant");
    expect((await exchangeCode(database, base)).outcome).toBe("invalid_grant");
  });

  for (const [what, change] of [
    ["another client", { clientId: "https://other.example/client.json" }],
    ["another return", { redirectUri: "https://client.example/elsewhere" }],
    ["another resource", { resource: "https://other.example/mcp" }],
  ] as const) {
    it(`refuses a code turned in with ${what}`, async () => {
      const { code } = await allowedCode();
      expect(
        (
          await exchangeCode(database, {
            code,
            clientId,
            redirectUri,
            verifier,
            resource,
            issuer: origin,
            now: at(4),
            lifetimes,
            grantsPerPerson: 10,
            ...change,
          })
        ).outcome
      ).toBe("invalid_grant");
    });
  }

  it("refuses a code past its minute", async () => {
    const { code } = await allowedCode();
    expect(
      (
        await exchangeCode(database, {
          code,
          clientId,
          redirectUri,
          verifier,
          resource,
          issuer: origin,
          now: at(70),
          lifetimes,
          grantsPerPerson: 10,
        })
      ).outcome
    ).toBe("invalid_grant");
  });

  it("knows whose an access token is only for our resource and issuer, and only within the hour", async () => {
    const tokens = await issued();
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    const owner = await accessTokenOwner(database, {
      token: tokens.access_token,
      resource,
      issuer: origin,
      now: at(10),
    });
    expect(owner).toMatchObject({ userId: "owner", clientName: "Client" });
    const wrongs = await Promise.all(
      [
        { resource: "https://other.example/mcp" },
        { issuer: "https://other.example" },
        { now: at(3605) },
        { token: tokens.refresh_token },
      ].map((wrong) =>
        accessTokenOwner(database, {
          token: tokens.access_token,
          resource,
          issuer: origin,
          now: at(10),
          ...wrong,
        })
      )
    );
    expect(wrongs).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("rotates a refresh token, and ends the grant when a used one comes back", async () => {
    const first = await issued();
    const refreshed = await refreshGrant(database, {
      refreshToken: first.refresh_token,
      clientId,
      resource,
      now: at(20),
      lifetimes,
    });
    expect(refreshed.outcome).toBe("issued");
    if (refreshed.outcome !== "issued") return;
    const replayed = await refreshGrant(database, {
      refreshToken: first.refresh_token,
      clientId,
      resource,
      now: at(21),
      lifetimes,
    });
    expect(replayed.outcome).toBe("invalid_grant");
    // The new pair died with the grant.
    expect(
      await accessTokenOwner(database, {
        token: refreshed.tokens.access_token,
        resource,
        issuer: origin,
        now: at(22),
      })
    ).toBeUndefined();
    expect(await grantsOf(database, "owner", at(22))).toEqual([]);
  });

  it("refuses a refresh by another client", async () => {
    const first = await issued();
    expect(
      (
        await refreshGrant(database, {
          refreshToken: first.refresh_token,
          clientId: "https://other.example/client.json",
          resource,
          now: at(20),
          lifetimes,
        })
      ).outcome
    ).toBe("invalid_grant");
  });

  it("says whose a code or a refresh token is, and for which client, before either is turned in and spending neither (AGR-s1-9)", async () => {
    const { code } = await allowedCode();
    expect(await tokenRequestOwner(database, { code, now: at(4) })).toEqual({
      userId: "owner",
      clientId,
      spent: false,
    });
    // Read, not spent: the code still buys its pair once.
    const result = await exchangeCode(database, {
      code,
      clientId,
      redirectUri,
      verifier,
      resource,
      issuer: origin,
      now: at(5),
      lifetimes,
      grantsPerPerson: 10,
    });
    if (result.outcome !== "issued") throw new Error(result.outcome);
    expect(await tokenRequestOwner(database, { code, now: at(6) })).toBe(
      undefined
    );
    const refreshToken = result.tokens.refresh_token;
    expect(
      await tokenRequestOwner(database, { refreshToken, now: at(6) })
    ).toEqual({ userId: "owner", clientId, spent: false });
    await refreshGrant(database, {
      refreshToken,
      clientId,
      resource,
      now: at(7),
      lifetimes,
    });
    expect(
      await tokenRequestOwner(database, { refreshToken, now: at(8) })
    ).toEqual({ userId: "owner", clientId, spent: true });
    expect(
      await tokenRequestOwner(database, { refreshToken: "x", now: at(8) })
    ).toBeUndefined();
    expect(
      await tokenRequestOwner(database, {
        refreshToken: result.tokens.access_token,
        now: at(8),
      })
    ).toBeUndefined();
  });

  it("holds a person to their cap of connected apps", async () => {
    await issued();
    const { code } = await allowedCode();
    expect(
      (
        await exchangeCode(database, {
          code,
          clientId,
          redirectUri,
          verifier,
          resource,
          issuer: origin,
          now: at(4),
          lifetimes,
          grantsPerPerson: 1,
        })
      ).outcome
    ).toBe("too_many");
  });
});

describe("disconnecting, retention and erasure", () => {
  it("lets the person disconnect an app, and its tokens stop at once", async () => {
    const tokens = await issued();
    const [grant] = await grantsOf(database, "owner", at(10));
    expect(grant).toMatchObject({
      clientName: "Client",
      clientHost: "client.example",
    });
    if (!grant) return;
    // Nobody else's id can take it.
    expect(
      await revokeGrant(database, { userId: "other", grantId: grant.grantId })
    ).toBe(false);
    expect(
      await revokeGrant(database, { userId: "owner", grantId: grant.grantId })
    ).toBe(true);
    expect(
      await accessTokenOwner(database, {
        token: tokens.access_token,
        resource,
        issuer: origin,
        now: at(11),
      })
    ).toBeUndefined();
  });

  it("lets a client give its own token back (RFC 7009), and no other client", async () => {
    const tokens = await issued();
    expect(
      await revokeByToken(database, {
        token: tokens.refresh_token,
        clientId: "https://other.example/client.json",
        now: at(10),
      })
    ).toBe(false);
    expect(
      await revokeByToken(database, {
        token: tokens.refresh_token,
        clientId,
        now: at(10),
      })
    ).toBe(true);
    expect(await grantsOf(database, "owner", at(11))).toEqual([]);
  });

  it("keeps an app's errands for it alone, counts them for the day, and drops them with the grant", async () => {
    await issued();
    const [grant] = await grantsOf(database, "owner", at(10));
    if (!grant) throw new Error("no grant");
    const invocationId = await keepErrand(database, {
      userId: "owner",
      grantId: grant.grantId,
      jobId: "job-1",
      conversationId: "0f0e0d0c-0b0a-4908-8706-050403020100",
      now: at(10),
      lifetimes,
    });
    expect(
      await errandOf(database, {
        userId: "owner",
        grantId: grant.grantId,
        invocationId,
        now: at(11),
      })
    ).toMatchObject({ jobId: "job-1" });
    expect(
      await errandOf(database, {
        userId: "owner",
        grantId: "0f0e0d0c-0b0a-4908-8706-050403020100",
        invocationId,
        now: at(11),
      })
    ).toBeUndefined();
    expect(
      await errandsSince(database, {
        userId: "owner",
        grantId: grant.grantId,
        since: at(0),
      })
    ).toBe(1);
    expect(
      await errandsOf(database, {
        userId: "owner",
        grantId: grant.grantId,
        now: at(11),
        limit: 10,
      })
    ).toHaveLength(1);
    await revokeGrant(database, { userId: "owner", grantId: grant.grantId });
    expect(
      await errandsOf(database, {
        userId: "owner",
        grantId: grant.grantId,
        now: at(12),
        limit: 10,
      })
    ).toEqual([]);
  });

  it("taints the next turn in their chat once an errand's words are told there, once, in that chat alone", async () => {
    // The chat hears the app's words as the errand begins, before any run reports: the turn that
    // hears them next is tainted, as an A2A request's is (the merge's cold check, 2026-11-26).
    await issued();
    const [grant] = await grantsOf(database, "owner", at(10));
    if (!grant) throw new Error("no grant");
    const chat = "0f0e0d0c-0b0a-4908-8706-050403020101";
    expect(await takeTaintFromAppErrands(database, chat)).toBe(false);
    await keepErrand(database, {
      userId: "owner",
      grantId: grant.grantId,
      jobId: "job-1",
      conversationId: chat,
      now: at(10),
      lifetimes,
    });
    expect(
      await takeTaintFromAppErrands(
        database,
        "0f0e0d0c-0b0a-4908-8706-050403020102"
      )
    ).toBe(false);
    expect(await takeTaintFromAppErrands(database, chat)).toBe(true);
    expect(await takeTaintFromAppErrands(database, chat)).toBe(false);
  });

  it("purges what is past its time, and erases everything that names them", async () => {
    await issued("owner");
    await issued("other");
    expect(await purgeEndedOAuth(database, at(3700))).toBeGreaterThan(0);
    expect(await grantsOf(database, "owner", at(3700))).toHaveLength(1);
    expect(await eraseOAuthOf(database, "owner")).toBeGreaterThan(0);
    expect(await grantsOf(database, "owner", at(3700))).toEqual([]);
    expect(await grantsOf(database, "other", at(3700))).toHaveLength(1);
  });
});

describe("a client that registered (RFC 7591; AGR-s1-6)", () => {
  const registered = (seconds: number, most = 2) =>
    registerClient(database, {
      clientName: "Desk",
      redirectUris: ["http://127.0.0.1:7777/oauth/callback"],
      now: at(seconds),
      days: 90,
      most,
    });

  it("gets a random id that is never an address, kept as a hash, about nobody", async () => {
    const registeredId = await registered(0);
    expect(registeredId).toMatch(/^dcr-[A-Za-z0-9_-]{43}$/u);
    expect(await registeredClientOf(database, registeredId, at(1))).toEqual({
      clientName: "Desk",
      redirectUris: ["http://127.0.0.1:7777/oauth/callback"],
    });
    const rows = await database.select().from(verification);
    expect(JSON.stringify(rows)).not.toContain(registeredId);
    expect(JSON.stringify(rows)).not.toContain("userId");
    expect(
      await registeredClientOf(database, registeredId, at(91 * 86_400))
    ).toBeUndefined();
    expect(
      await registeredClientOf(database, "https://client.example/x", at(1))
    ).toBeUndefined();
  });

  it("refuses another once the live record is full, and takes one again once one has ended", async () => {
    await registered(0);
    await registered(1);
    expect(await registered(2)).toBe("full");
    expect(await registered(91 * 86_400)).toMatch(/^dcr-/u);
  });
});
