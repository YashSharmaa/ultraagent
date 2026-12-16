/**
 * What our MCP server's authorization server keeps (agent protocols, P3; decisions AGP3, AGB-p3-2):
 * a sign-in a client started, waiting for the person's sign-in and their yes in chat; the one-time
 * code it ends in; each connected app's grant; its access and refresh tokens; and the errands each
 * app handed over. Held in Better Auth's own `verification` table, as the web sign-in's attempts
 * are (FCO3, no new table), each row under `mcp-oauth:` with what it is, and a token, a code or a
 * link only ever as its SHA-256: this table never holds one a client could use. A grant ends with
 * its refresh token's life, when the person disconnects it in chat or on `/account`, or when a used
 * refresh token comes back (RFC 9700's reuse rule: the whole grant goes). Lifetimes come from the
 * caller (`agentProtocols.mcpServer` in `config/settings.ts`), since `db/` reads no config. It
 * takes its database handle, as the other operator services do.
 */
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { and, desc, eq, gt, like, lte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { verification } from "../schema/auth";
import type { AuditDatabase } from "./audit/ledger";

const prefix = "mcp-oauth:";

/** What every random value we hand out is: 32 bytes, base64url. Anything else is turned away. */
const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;

const hashOf = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const newToken = () => randomBytes(32).toString("base64url");

const at = (kind: string, value: string) => `${prefix}${kind}:${hashOf(value)}`;
const grantKeyOf = (userId: string, grantId: string) =>
  `${prefix}grant:${userId}:${grantId}`;
const errandKeyOf = (userId: string, grantId: string, invocationId: string) =>
  `${prefix}errand:${userId}:${grantId}:${invocationId}`;

/** How long each thing lasts, from the one settings file. */
export interface OAuthLifetimes {
  readonly requestMinutes: number;
  readonly codeSeconds: number;
  readonly accessTokenMinutes: number;
  readonly refreshTokenDays: number;
}

const clientSchema = z.strictObject({
  clientId: z.string().min(1),
  clientName: z.string().min(1),
  clientHost: z.string().min(1),
});

const requestSchema = clientSchema.extend({
  redirectUri: z.string().min(1),
  codeChallenge: z.string().min(1),
  state: z.string().nullable(),
  scope: z.string().min(1),
  resource: z.string().min(1),
  issuer: z.string().min(1),
  /** Whose sign-in this is, once a signed-in browser has it. */
  userId: z.string().min(1).nullable(),
  answer: z.enum(["waiting", "allowed", "declined"]),
});
type StoredRequest = z.infer<typeof requestSchema>;

const consentSchema = z.strictObject({
  request: z.string().startsWith(prefix),
  userId: z.string().min(1),
});

const codeSchema = clientSchema.extend({
  userId: z.string().min(1),
  redirectUri: z.string().min(1),
  codeChallenge: z.string().min(1),
  scope: z.string().min(1),
  resource: z.string().min(1),
});

const grantSchema = clientSchema.extend({
  userId: z.string().min(1),
  scope: z.string().min(1),
  resource: z.string().min(1),
  issuer: z.string().min(1),
});

const tokenSchema = z.strictObject({
  userId: z.string().min(1),
  grantId: z.string().min(1),
  clientId: z.string().min(1),
  resource: z.string().min(1),
  issuer: z.string().min(1),
  /** A refresh token that was turned in. One that comes back ends its grant. */
  used: z.boolean().optional(),
});

const errandSchema = z.strictObject({
  userId: z.string().min(1),
  jobId: z.string().min(1),
  /**
   * The chat its words were told in as it began, and whether a turn there has taken their taint
   * yet: the app's words are in that chat from then, before any run reports (FC5, AGB-p3-4).
   */
  conversationId: z.string().min(1).optional(),
  taintTaken: z.boolean().optional(),
});

/** One field of an errand row's value, as SQL reads it. */
const errandField = (name: string) =>
  sql`case when ${verification.identifier} like ${`${prefix}errand:%`} then ${verification.value}::jsonb ->> ${name} end`;

function parsed<T extends z.ZodType>(schema: T, text: string) {
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

async function rowAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, identifier: string, now: Date) {
  const [row] = await database
    .select()
    .from(verification)
    .where(
      and(
        eq(verification.identifier, identifier),
        gt(verification.expiresAt, now)
      )
    )
    .limit(1);
  return row;
}

// A sign-in a client started --------------------------------------------------------------------

/** A client's sign-in, kept for the browser that started it, which holds the returned token. */
export async function openAuthorization<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: Omit<StoredRequest, "userId" | "answer" | "state"> & {
    readonly state: string | undefined;
    readonly now: Date;
    readonly lifetimes: OAuthLifetimes;
    /** The browser's earlier sign-in, which this one replaces. */
    readonly replacing?: string | undefined;
  }
) {
  if (input.replacing !== undefined && tokenPattern.test(input.replacing)) {
    await database
      .delete(verification)
      .where(eq(verification.identifier, at("request", input.replacing)));
  }
  const token = newToken();
  const { now, lifetimes, replacing: _replacing, state, ...request } = input;
  await database.insert(verification).values({
    id: randomUUID(),
    identifier: at("request", token),
    value: JSON.stringify(
      requestSchema.parse({
        ...request,
        state: state ?? null,
        userId: null,
        answer: "waiting",
      })
    ),
    expiresAt: new Date(now.getTime() + lifetimes.requestMinutes * 60_000),
  });
  return { token, minutes: lifetimes.requestMinutes };
}

/** The sign-in a browser holds, while it lasts. */
export async function authorizationOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, token: string, now: Date) {
  if (!tokenPattern.test(token)) return undefined;
  const row = await rowAt(database, at("request", token), now);
  return row ? parsed(requestSchema, row.value) : undefined;
}

/**
 * The signed-in person takes the sign-in: once, and only theirs. The first time, a link for their
 * chat is made (its hash kept), so their yes is given there; after that, nothing more is made.
 */
export async function bindAuthorization<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly token: string; readonly userId: string; readonly now: Date }
): Promise<
  | { readonly outcome: "gone" | "someone_else" | "bound" }
  | { readonly outcome: "link"; readonly consentToken: string }
> {
  if (!tokenPattern.test(input.token)) return { outcome: "gone" };
  const identifier = at("request", input.token);
  return database.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(verification)
      .where(
        and(
          eq(verification.identifier, identifier),
          gt(verification.expiresAt, input.now)
        )
      )
      .limit(1)
      .for("update");
    const request = row ? parsed(requestSchema, row.value) : undefined;
    if (!row || !request) return { outcome: "gone" } as const;
    if (request.userId !== null) {
      return request.userId === input.userId
        ? ({ outcome: "bound" } as const)
        : ({ outcome: "someone_else" } as const);
    }
    const consentToken = newToken();
    await tx
      .update(verification)
      .set({ value: JSON.stringify({ ...request, userId: input.userId }) })
      .where(eq(verification.id, row.id));
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier: at("consent", consentToken),
      value: JSON.stringify(
        consentSchema.parse({ request: identifier, userId: input.userId })
      ),
      expiresAt: row.expiresAt,
    });
    return { outcome: "link", consentToken } as const;
  });
}

/** What the chat's link opens: whose sign-in, for which client, while it waits for an answer. */
export async function consentOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, consentToken: string, now: Date) {
  if (!tokenPattern.test(consentToken)) return undefined;
  const link = await rowAt(database, at("consent", consentToken), now);
  const consent = link ? parsed(consentSchema, link.value) : undefined;
  if (!consent) return undefined;
  const row = await rowAt(database, consent.request, now);
  const request = row ? parsed(requestSchema, row.value) : undefined;
  if (!request || request.userId !== consent.userId) return undefined;
  if (request.answer !== "waiting") return undefined;
  return {
    userId: request.userId,
    clientId: request.clientId,
    clientName: request.clientName,
    clientHost: request.clientHost,
  };
}

/** The person's answer, from their own chat's link: once, and the link is spent. */
export async function answerConsent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly consentToken: string;
    readonly allow: boolean;
    readonly now: Date;
  }
) {
  if (!tokenPattern.test(input.consentToken)) return false;
  const linkKey = at("consent", input.consentToken);
  return database.transaction(async (tx) => {
    const [link] = await tx
      .select()
      .from(verification)
      .where(
        and(
          eq(verification.identifier, linkKey),
          gt(verification.expiresAt, input.now)
        )
      )
      .limit(1)
      .for("update");
    const consent = link ? parsed(consentSchema, link.value) : undefined;
    if (!link || !consent) return false;
    await tx.delete(verification).where(eq(verification.id, link.id));
    const [row] = await tx
      .select()
      .from(verification)
      .where(
        and(
          eq(verification.identifier, consent.request),
          gt(verification.expiresAt, input.now)
        )
      )
      .limit(1)
      .for("update");
    const request = row ? parsed(requestSchema, row.value) : undefined;
    if (!row || !request || request.userId !== consent.userId) return false;
    if (request.answer !== "waiting") return false;
    await tx
      .update(verification)
      .set({
        value: JSON.stringify({
          ...request,
          answer: input.allow ? "allowed" : "declined",
        }),
      })
      .where(eq(verification.id, row.id));
    return true;
  });
}

/**
 * The browser that started it comes back: an answered sign-in ends, once. An allowed one becomes a
 * one-time code for the client's return; a declined one is said back to it. Waiting, it waits.
 */
export async function finishAuthorization<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly token: string;
    readonly userId: string;
    readonly now: Date;
    readonly lifetimes: OAuthLifetimes;
  }
): Promise<
  | { readonly outcome: "gone" }
  | { readonly outcome: "waiting" }
  | {
      readonly outcome: "allowed";
      readonly code: string;
      readonly redirectUri: string;
      readonly state: string | null;
      readonly issuer: string;
    }
  | {
      readonly outcome: "declined";
      readonly redirectUri: string;
      readonly state: string | null;
      readonly issuer: string;
    }
> {
  if (!tokenPattern.test(input.token)) return { outcome: "gone" };
  const identifier = at("request", input.token);
  return database.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(verification)
      .where(
        and(
          eq(verification.identifier, identifier),
          gt(verification.expiresAt, input.now)
        )
      )
      .limit(1)
      .for("update");
    const request = row ? parsed(requestSchema, row.value) : undefined;
    if (!row || !request || request.userId !== input.userId) {
      return { outcome: "gone" } as const;
    }
    if (request.answer === "waiting") return { outcome: "waiting" } as const;
    await tx.delete(verification).where(eq(verification.id, row.id));
    const back = {
      redirectUri: request.redirectUri,
      state: request.state,
      issuer: request.issuer,
    };
    if (request.answer === "declined") {
      return { outcome: "declined", ...back } as const;
    }
    const code = newToken();
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier: at("code", code),
      value: JSON.stringify(
        codeSchema.parse({
          clientId: request.clientId,
          clientName: request.clientName,
          clientHost: request.clientHost,
          userId: request.userId,
          redirectUri: request.redirectUri,
          codeChallenge: request.codeChallenge,
          scope: request.scope,
          resource: request.resource,
        })
      ),
      expiresAt: new Date(
        input.now.getTime() + input.lifetimes.codeSeconds * 1000
      ),
    });
    return { outcome: "allowed", code, ...back } as const;
  });
}

// Tokens -----------------------------------------------------------------------------------------

/** What a token endpoint answers on success (RFC 6749 section 5.1). */
interface IssuedTokens {
  readonly access_token: string;
  readonly token_type: "Bearer";
  readonly expires_in: number;
  readonly refresh_token: string;
  readonly scope: string;
}

/** RFC 7636's S256: BASE64URL(SHA256(verifier)), compared in constant time. */
function pkceHolds(verifier: string, challenge: string) {
  const made = Buffer.from(
    createHash("sha256").update(verifier).digest("base64url")
  );
  const kept = Buffer.from(challenge);
  return made.length === kept.length && timingSafeEqual(made, kept);
}

async function issueTokens<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  tx: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly grantId: string;
    readonly clientId: string;
    readonly resource: string;
    readonly issuer: string;
    readonly scope: string;
    readonly now: Date;
    readonly lifetimes: OAuthLifetimes;
  }
): Promise<IssuedTokens> {
  const access = newToken();
  const refresh = newToken();
  const owner = tokenSchema.parse({
    userId: input.userId,
    grantId: input.grantId,
    clientId: input.clientId,
    resource: input.resource,
    issuer: input.issuer,
  });
  const accessSeconds = input.lifetimes.accessTokenMinutes * 60;
  await tx.insert(verification).values([
    {
      id: randomUUID(),
      identifier: at("access", access),
      value: JSON.stringify(owner),
      expiresAt: new Date(input.now.getTime() + accessSeconds * 1000),
    },
    {
      id: randomUUID(),
      identifier: at("refresh", refresh),
      value: JSON.stringify(owner),
      expiresAt: new Date(
        input.now.getTime() + input.lifetimes.refreshTokenDays * 86_400_000
      ),
    },
  ]);
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: accessSeconds,
    refresh_token: refresh,
    scope: input.scope,
  };
}

type TokenOutcome =
  | { readonly outcome: "issued"; readonly tokens: IssuedTokens }
  | { readonly outcome: "invalid_grant" }
  | { readonly outcome: "too_many" };

/**
 * A code turned in by the client it was issued to, with the verifier for its challenge, the same
 * return and our resource: once. A code turned in twice, or wrongly, is spent anyway.
 */
export async function exchangeCode<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly code: string;
    readonly clientId: string;
    readonly redirectUri: string;
    readonly verifier: string;
    readonly resource: string | undefined;
    readonly issuer: string;
    readonly now: Date;
    readonly lifetimes: OAuthLifetimes;
    readonly grantsPerPerson: number;
  }
): Promise<TokenOutcome> {
  if (!tokenPattern.test(input.code)) return { outcome: "invalid_grant" };
  return database.transaction(async (tx) => {
    const [row] = await tx
      .delete(verification)
      .where(eq(verification.identifier, at("code", input.code)))
      .returning();
    const code = row ? parsed(codeSchema, row.value) : undefined;
    if (!row || !code || row.expiresAt.getTime() <= input.now.getTime()) {
      return { outcome: "invalid_grant" } as const;
    }
    if (
      code.clientId !== input.clientId ||
      code.redirectUri !== input.redirectUri ||
      (input.resource !== undefined && input.resource !== code.resource) ||
      !pkceHolds(input.verifier, code.codeChallenge)
    ) {
      return { outcome: "invalid_grant" } as const;
    }
    const held = await tx
      .select({ id: verification.id })
      .from(verification)
      .where(
        and(
          like(verification.identifier, `${prefix}grant:${code.userId}:%`),
          gt(verification.expiresAt, input.now)
        )
      );
    if (held.length >= input.grantsPerPerson) {
      return { outcome: "too_many" } as const;
    }
    const grantId = randomUUID();
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier: grantKeyOf(code.userId, grantId),
      value: JSON.stringify(
        grantSchema.parse({
          clientId: code.clientId,
          clientName: code.clientName,
          clientHost: code.clientHost,
          userId: code.userId,
          scope: code.scope,
          resource: code.resource,
          issuer: input.issuer,
        })
      ),
      expiresAt: new Date(
        input.now.getTime() + input.lifetimes.refreshTokenDays * 86_400_000
      ),
    });
    const tokens = await issueTokens(tx, {
      userId: code.userId,
      grantId,
      clientId: code.clientId,
      resource: code.resource,
      issuer: input.issuer,
      scope: code.scope,
      now: input.now,
      lifetimes: input.lifetimes,
    });
    return { outcome: "issued", tokens } as const;
  });
}

async function deleteGrant<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(tx: Database<TQuery, TSchema>, userId: string, grantId: string) {
  const gone = await tx
    .delete(verification)
    .where(eq(verification.identifier, grantKeyOf(userId, grantId)))
    .returning({ id: verification.id });
  // Its tokens and its errands' rows go with it: a token is good only while its grant stands.
  await tx
    .delete(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}%`),
        sql`${verification.value}::jsonb ->> 'grantId' = ${grantId}`
      )
    );
  await tx
    .delete(verification)
    .where(
      like(verification.identifier, `${prefix}errand:${userId}:${grantId}:%`)
    );
  return gone.length > 0;
}

/**
 * A refresh token turned in for a new pair, rotated: the old one is marked used, and a used one
 * that comes back ends the whole grant, since one of the two holding it is not the client.
 */
export async function refreshGrant<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly refreshToken: string;
    readonly clientId: string;
    readonly resource: string | undefined;
    readonly now: Date;
    readonly lifetimes: OAuthLifetimes;
  }
): Promise<TokenOutcome> {
  if (!tokenPattern.test(input.refreshToken)) {
    return { outcome: "invalid_grant" };
  }
  return database.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(verification)
      .where(
        and(
          eq(verification.identifier, at("refresh", input.refreshToken)),
          gt(verification.expiresAt, input.now)
        )
      )
      .limit(1)
      .for("update");
    const token = row ? parsed(tokenSchema, row.value) : undefined;
    if (!row || !token) return { outcome: "invalid_grant" } as const;
    if (token.used === true) {
      await deleteGrant(tx, token.userId, token.grantId);
      return { outcome: "invalid_grant" } as const;
    }
    if (
      token.clientId !== input.clientId ||
      (input.resource !== undefined && input.resource !== token.resource)
    ) {
      return { outcome: "invalid_grant" } as const;
    }
    const [grantRow] = await tx
      .select()
      .from(verification)
      .where(
        and(
          eq(verification.identifier, grantKeyOf(token.userId, token.grantId)),
          gt(verification.expiresAt, input.now)
        )
      )
      .limit(1)
      .for("update");
    const grant = grantRow ? parsed(grantSchema, grantRow.value) : undefined;
    if (!grantRow || !grant) return { outcome: "invalid_grant" } as const;
    await tx
      .update(verification)
      .set({ value: JSON.stringify({ ...token, used: true }) })
      .where(eq(verification.id, row.id));
    const refreshEnds = new Date(
      input.now.getTime() + input.lifetimes.refreshTokenDays * 86_400_000
    );
    await tx
      .update(verification)
      .set({ expiresAt: refreshEnds })
      .where(eq(verification.id, grantRow.id));
    const tokens = await issueTokens(tx, {
      userId: token.userId,
      grantId: token.grantId,
      clientId: token.clientId,
      resource: token.resource,
      issuer: grant.issuer,
      scope: grant.scope,
      now: input.now,
      lifetimes: input.lifetimes,
    });
    return { outcome: "issued", tokens } as const;
  });
}

/** Whose an access token is, if it is ours, alive, for this resource and from this issuer. */
export async function accessTokenOwner<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly token: string;
    readonly resource: string;
    readonly issuer: string;
    readonly now: Date;
  }
) {
  if (!tokenPattern.test(input.token)) return undefined;
  const row = await rowAt(database, at("access", input.token), input.now);
  const token = row ? parsed(tokenSchema, row.value) : undefined;
  if (!token || token.used === true) return undefined;
  if (token.resource !== input.resource || token.issuer !== input.issuer) {
    return undefined;
  }
  const grantRow = await rowAt(
    database,
    grantKeyOf(token.userId, token.grantId),
    input.now
  );
  const grant = grantRow ? parsed(grantSchema, grantRow.value) : undefined;
  if (!grant) return undefined;
  return {
    userId: token.userId,
    grantId: token.grantId,
    clientId: token.clientId,
    clientName: grant.clientName,
    clientHost: grant.clientHost,
  };
}

/**
 * Whose a code or a refresh token is and for which client, read before it is turned in and
 * changing nothing, so the token endpoint can ask whether that person is still served that app
 * (AGR-s1-9). `spent` is a refresh token already turned in: one that comes back still goes to
 * `refreshGrant`, which ends its grant. Nothing for anything that is not ours or has ended.
 */
export async function tokenRequestOwner<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input:
    | { readonly code: string; readonly now: Date }
    | { readonly refreshToken: string; readonly now: Date }
) {
  const given = "code" in input ? input.code : input.refreshToken;
  if (!tokenPattern.test(given)) return undefined;
  if ("code" in input) {
    const row = await rowAt(database, at("code", given), input.now);
    const code = row ? parsed(codeSchema, row.value) : undefined;
    return code
      ? { userId: code.userId, clientId: code.clientId, spent: false }
      : undefined;
  }
  const row = await rowAt(database, at("refresh", given), input.now);
  const token = row ? parsed(tokenSchema, row.value) : undefined;
  return token
    ? {
        userId: token.userId,
        clientId: token.clientId,
        spent: token.used === true,
      }
    : undefined;
}

/**
 * RFC 7009: a client gives back a token of its own, and its whole grant ends. Any other token, or
 * one that is not ours, changes nothing, and the client is told the same either way.
 */
export async function revokeByToken<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly token: string;
    readonly clientId: string;
    readonly now: Date;
  }
) {
  if (!tokenPattern.test(input.token)) return false;
  const rows = await Promise.all(
    ["access", "refresh"].map((kind) =>
      rowAt(database, at(kind, input.token), input.now)
    )
  );
  const token = rows
    .map((row) => (row ? parsed(tokenSchema, row.value) : undefined))
    .find((one) => one?.clientId === input.clientId);
  if (!token) return false;
  return database.transaction((tx) =>
    deleteGrant(tx, token.userId, token.grantId)
  );
}

// Grants, as the person sees them -----------------------------------------------------------------

/** Each app connected to this person, newest first: its name and host, and since when. */
export async function grantsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, now: Date) {
  const rows = await database
    .select()
    .from(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}grant:${userId}:%`),
        gt(verification.expiresAt, now)
      )
    )
    .orderBy(desc(verification.createdAt));
  return rows.flatMap((row) => {
    const grant = parsed(grantSchema, row.value);
    const grantId = row.identifier.slice(`${prefix}grant:${userId}:`.length);
    return grant?.userId === userId
      ? [
          {
            grantId,
            clientName: grant.clientName,
            clientHost: grant.clientHost,
            since: row.createdAt,
          },
        ]
      : [];
  });
}

/** The person disconnects an app, in chat or on `/account`: its grant, tokens and errand rows go. */
export async function revokeGrant<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly grantId: string }
) {
  if (!/^[0-9a-f-]{36}$/u.test(input.grantId)) return false;
  return database.transaction((tx) =>
    deleteGrant(tx, input.userId, input.grantId)
  );
}

// Errands an app handed over -------------------------------------------------------------------------

/** How many errands this app handed over since `since`, for its daily cap. */
export async function errandsSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly grantId: string;
    readonly since: Date;
  }
) {
  const rows = await database
    .select({ id: verification.id })
    .from(verification)
    .where(
      and(
        like(
          verification.identifier,
          `${prefix}errand:${input.userId}:${input.grantId}:%`
        ),
        gt(verification.createdAt, input.since)
      )
    );
  return rows.length;
}

/**
 * An errand handed over, by the routine that runs it, kept as long as a refresh token lasts. Kept
 * before their chat is told its words, so the turn that hears them next is tainted (FC5).
 */
export async function keepErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly grantId: string;
    readonly jobId: string;
    /** The chat its words are told in as it begins. */
    readonly conversationId: string;
    readonly now: Date;
    readonly lifetimes: OAuthLifetimes;
  }
) {
  const invocationId = randomUUID();
  await database.insert(verification).values({
    id: randomUUID(),
    identifier: errandKeyOf(input.userId, input.grantId, invocationId),
    value: JSON.stringify(
      errandSchema.parse({
        userId: input.userId,
        jobId: input.jobId,
        conversationId: input.conversationId,
        taintTaken: false,
      })
    ),
    createdAt: input.now,
    expiresAt: new Date(
      input.now.getTime() + input.lifetimes.refreshTokenDays * 86_400_000
    ),
  });
  return invocationId;
}

/**
 * Whether their chat was told an app's errand whose taint no turn has taken yet, taken now: the
 * app's words are in the chat from the moment it began, so the turn that hears them next is
 * tainted, as an A2A request's is (`takeTaintFromPeerRequests`). Once, by whoever gets it.
 */
export async function takeTaintFromAppErrands<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationId: string) {
  const rows = await database
    .update(verification)
    .set({
      value: sql`jsonb_set(${verification.value}::jsonb, '{taintTaken}', 'true'::jsonb)::text`,
    })
    .where(
      and(
        like(verification.identifier, `${prefix}errand:%`),
        sql`${errandField("conversationId")} = ${conversationId}`,
        sql`${errandField("taintTaken")} = ${"false"}`
      )
    )
    .returning({ id: verification.id });
  return rows.length > 0;
}

/** One errand of this app's, or nothing: another app's, or another person's, is not found. */
export async function errandOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly grantId: string;
    readonly invocationId: string;
    readonly now: Date;
  }
) {
  const row = await rowAt(
    database,
    errandKeyOf(input.userId, input.grantId, input.invocationId),
    input.now
  );
  const errand = row ? parsed(errandSchema, row.value) : undefined;
  return row && errand && errand.userId === input.userId
    ? {
        invocationId: input.invocationId,
        jobId: errand.jobId,
        createdAt: row.createdAt,
      }
    : undefined;
}

/** This app's errands, newest first, at most `limit`. */
export async function errandsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly grantId: string;
    readonly now: Date;
    readonly limit: number;
  }
) {
  const start = `${prefix}errand:${input.userId}:${input.grantId}:`;
  const rows = await database
    .select()
    .from(verification)
    .where(
      and(
        like(verification.identifier, `${start}%`),
        gt(verification.expiresAt, input.now)
      )
    )
    .orderBy(desc(verification.createdAt))
    .limit(input.limit);
  return rows.flatMap((row) => {
    const errand = parsed(errandSchema, row.value);
    return errand && errand.userId === input.userId
      ? [
          {
            invocationId: row.identifier.slice(start.length),
            jobId: errand.jobId,
            createdAt: row.createdAt,
          },
        ]
      : [];
  });
}

// Clients that registered (RFC 7591; AGR-s1-6) ---------------------------------------------------------

const registeredSchema = z.strictObject({
  clientName: z.string().max(60),
  redirectUris: z.array(z.string().min(1)).min(1).max(20),
});

const registeredKeyOf = (clientId: string) => at("client", clientId);

/**
 * Keeps a client that registered, about nobody, for `days`: its own name and its returns, under the
 * hash of its new id. While `most` are live in all, another is refused (`full`), so registrations
 * cannot fill the table. Its id, or `full`.
 */
export async function registerClient<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly clientName: string;
    readonly redirectUris: readonly string[];
    readonly now: Date;
    readonly days: number;
    readonly most: number;
  }
) {
  const [live] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}client:%`),
        gt(verification.expiresAt, input.now)
      )
    );
  if ((live?.count ?? 0) >= input.most) return "full" as const;
  const clientId = `dcr-${newToken()}`;
  await database.insert(verification).values({
    id: randomUUID(),
    identifier: registeredKeyOf(clientId),
    value: JSON.stringify(
      registeredSchema.parse({
        clientName: input.clientName.slice(0, 60),
        redirectUris: input.redirectUris,
      })
    ),
    createdAt: input.now,
    expiresAt: new Date(input.now.getTime() + input.days * 86_400_000),
  });
  return clientId;
}

/** A registered client, while it lasts: its own name and its returns. Nothing for any other id. */
export async function registeredClientOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, clientId: string, now: Date) {
  if (!/^dcr-[A-Za-z0-9_-]{43}$/u.test(clientId)) return undefined;
  const row = await rowAt(database, registeredKeyOf(clientId), now);
  return row ? parsed(registeredSchema, row.value) : undefined;
}

// Retention and erasure ------------------------------------------------------------------------------

/** Everything here past its time, for the retention job beside the web sign-in's. */
export async function purgeEndedOAuth<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}%`),
        lte(verification.expiresAt, now)
      )
    )
    .returning({ id: verification.id });
  return rows.length;
}

/** Everything here that names them, as their account is erased. */
export async function eraseOAuthOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string) {
  const rows = await database
    .delete(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}%`),
        sql`${verification.value}::jsonb ->> 'userId' = ${userId}`
      )
    )
    .returning({ id: verification.id });
  return rows.length;
}
