/**
 * The rows in `schema/connectors.ts`. A grant is sealed twice: the tokens under a key of the
 * person's own, and that key under the deployment's `SECRET_ENCRYPTION_KEY`. So deleting the row
 * is the end of it, and a copy of the database alone opens nothing.
 *
 * A sign-in link opens again within its time until a sign-in on it comes back (decision OIB2):
 * each press makes a new `state` and verifier in one atomic update, so only the newest press's
 * sign-in can come back, and a `state` coming back is taken once, so of two callbacks one goes
 * through and the other finds nothing. Each press is bound to the browser that pressed (decision
 * OIB6): it makes a random value that goes to that browser alone, as a cookie, and the state's
 * hash is kept with it, so a `state` finishes only with that browser's value beside it, and one
 * brought back by any other browser finds nothing and spends nothing. A key link is spent by its
 * form, once. A refresh holds the row's lock, so two replicas cannot both spend a refresh token
 * Google rotates.
 *
 * A person can have several accounts at one provider (wave 9, 9E, decision WA3), each by their
 * own name for it (`work`, `personal`; `primary` for the first). A call that names none goes to
 * the one they said to use, or else `primary`, or else the first they connected. The same account
 * connected again, known by a keyed hash of the vendor's own id for it, renews its row whatever
 * it was asked to be called.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import {
  and,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { ConnectorAbility, ConnectorGrant } from "@core/ports/connector";
import {
  connectorAbilities,
  connectorProviders,
  credentialKindOf,
} from "@core/ports/connector";
import { db } from "@db";
import {
  connectorAccounts,
  connectorAttempts,
  onBehalfChats,
} from "@db/schema/connectors";
import { linkConfirmations } from "@db/schema/confirmations";
import { channelBusinessConnections } from "@db/schema/messaging";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { env } from "@shared/environment";
import { subjectHash } from "@shared/identity/subject-hash";
import {
  forgetHeldGrant,
  holdForConfirmation,
} from "@db/services/confirmations";
import type { HeldRow } from "@db/services/confirmations";

/** Long enough to find the phone, tap and agree, and no longer. */
export const connectLinkMinutes = 10;
/**
 * How long a key typed on our page is tried at the vendor before it is given up on (IV3): a key
 * link pressed within this is still being checked, and after it, it has ended (CK15).
 */
export const keyCheckMs = 10_000;

const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;

function hashOf(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function seal(key: Buffer, aad: string, value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const sealed = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    sealed.toString("base64url"),
  ].join(".");
}

function unseal(key: Buffer, aad: string, value: string) {
  const [version, iv, tag, sealed] = value.split(".");
  if (version !== "v1" || !iv || !tag || !sealed) {
    throw new Error("A sealed value is in a format this cannot read.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(iv, "base64url"),
    // Only a whole 16-byte tag opens it: a cut one would make the seal cheaper to forge (EV13).
    { authTagLength: 16 }
  );
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(sealed, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

/**
 * The deployment's keys: the one in use, then the one before it while a rotation is under way, so
 * a rotation does not break every connection, and a later disconnect still has a token to revoke
 * (cold audit 152, A2D2). Everything is sealed under the first; `pnpm ctl vault reseal` moves the rest.
 */
async function deploymentKeys() {
  const { secretEncryptionKey } = await getInstallationSecrets();
  return [secretEncryptionKey, env.SECRET_ENCRYPTION_KEY_PREVIOUS]
    .filter((key): key is string => key !== undefined && key !== "")
    .map((key) => Buffer.from(key, "base64"));
}

async function deploymentKey() {
  const [current] = await deploymentKeys();
  if (!current) throw new Error("No deployment key is set.");
  return current;
}

/** Opened with the first of the keys that opens it. */
function unsealUnder(keys: readonly Buffer[], aad: string, value: string) {
  for (const key of keys) {
    try {
      return unseal(key, aad, value);
    } catch {
      // Not under this key: the next one, if there is one.
    }
  }
  throw new Error("No deployment key opens this value.");
}

/** A value sealed under the deployment's key, opened with the current key or the one before. */
async function openSealed(aad: string, value: string) {
  return unsealUnder(await deploymentKeys(), aad, value);
}

/** The first account's name, which every row made before wave 9 has. */
export const primaryAccount = "primary";

/**
 * A person's name for an account as it is kept: lower case, words joined by `-`, at most 24
 * characters. Anything with nothing left is the primary one.
 */
export function accountNameOf(said: string | undefined) {
  const name = (said ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 24)
    .replace(/-+$/u, "");
  return name === "" ? primaryAccount : name;
}

/**
 * A row's key at a provider: the provider alone for their first account there, and
 * `<provider>#<name>` for each further one (WA3). Nothing outside this file reads that shape.
 */
const furtherKey = (provider: string, name: string) => `${provider}#${name}`;

/** The provider an account row is at, from its key (`google#work` is at `google`). */
export function providerOfAccountRow(key: string) {
  return key.split("#")[0] ?? key;
}

/** The name a row goes by. */
function nameOfRow(row: { readonly account: string }) {
  return row.account;
}

/** Seals name the row's key, so a first account's seals are as they were before wave 9. */
const keyAad = (userId: string, rowKey: string) =>
  `connector-key\u0000${userId}\u0000${rowKey}`;
const tokenAad = (userId: string, rowKey: string, kind: string) =>
  `connector-token\u0000${userId}\u0000${rowKey}\u0000${kind}`;

/** A vendor's lasting id for an account, as it is kept: a keyed hash, never the id. */
const accountKeyOf = (provider: string, accountId: string | undefined) =>
  accountId === undefined
    ? undefined
    : subjectHash("connector-account", `${provider}:${accountId}`);

const verifierAad = (linkHash: string) => `connector-verifier\u0000${linkHash}`;

/**
 * What is kept for a press's `state`: its hash bound to the value only the pressing browser holds
 * (OIB6), so neither the state nor the browser's value alone matches, and nothing kept is either.
 */
const pressHashOf = (state: string, browser: string) =>
  createHash("sha256")
    .update(`connector-press\u0000${state}\u0000${hashOf(browser)}`)
    .digest("hex");

function abilitiesOf(values: readonly string[]): readonly ConnectorAbility[] {
  return connectorAbilities.filter((ability) => values.includes(ability));
}

// Attempts --------------------------------------------------------------------------------

/** The token goes to the person and nowhere else. Its hash is what is kept. */
export async function createConnectAttempt(input: {
  readonly userId: string;
  readonly provider: string;
  /** Which of their accounts at the provider, by their name for it (WA3). */
  readonly account?: string | undefined;
  readonly subjectHash: string;
  readonly market: string;
  readonly abilities: readonly ConnectorAbility[];
  readonly now: number;
}) {
  const token = randomBytes(32).toString("base64url");
  await db.insert(connectorAttempts).values({
    linkHash: hashOf(token),
    userId: input.userId,
    provider: input.provider,
    account: input.account === undefined ? null : accountNameOf(input.account),
    subjectHash: input.subjectHash,
    market: input.market,
    abilities: [...input.abilities],
    expiresAt: new Date(input.now + connectLinkMinutes * 60_000),
  });
  return { token, minutes: connectLinkMinutes };
}

/** The providers whose link takes a key on our page: spent by its form, once (IV3, CK15). */
const keyProviders = connectorProviders.filter(
  (provider) => credentialKindOf[provider] === "key"
);

/**
 * A link that can still be opened, within its time (decision OIB2): one never pressed, or a
 * sign-in link pressed whose sign-in has not come back. A sign-in that came back is finished, and
 * its code, if one is held, is on that page; a key link is spent by its press.
 */
const stillOpens = (now: Date) =>
  and(
    gt(connectorAttempts.expiresAt, now),
    or(
      isNull(connectorAttempts.openedAt),
      and(
        isNull(connectorAttempts.finishedAt),
        notInArray(connectorAttempts.provider, [...keyProviders])
      )
    )
  );

/**
 * What the newest link of theirs for this provider and account asked for, while a link made that
 * long ago would still open (PW10), so "send the link again" asks for the same. Nothing when there
 * was no such link, or it is older.
 */
export async function lastLinkAsked(input: {
  readonly userId: string;
  readonly provider: string;
  readonly account?: string | undefined;
  readonly now: number;
}) {
  const [row] = await db
    .select({ abilities: connectorAttempts.abilities })
    .from(connectorAttempts)
    .where(
      and(
        eq(connectorAttempts.userId, input.userId),
        eq(connectorAttempts.provider, input.provider),
        input.account === undefined
          ? isNull(connectorAttempts.account)
          : eq(connectorAttempts.account, accountNameOf(input.account)),
        gt(
          connectorAttempts.createdAt,
          new Date(input.now - connectLinkMinutes * 60_000)
        )
      )
    )
    .orderBy(desc(connectorAttempts.createdAt))
    .limit(1);
  return row === undefined ? [] : abilitiesOf(row.abilities);
}

/**
 * Whose link this is and which provider it connects, without spending it, so the page can say
 * whose chat it connects to and where the button goes. A sign-in link pressed in a browser where
 * it could not sign in still answers, within its time, until a sign-in on it comes back (OIB2).
 */
export async function connectLinkOwner(token: string, now: Date) {
  if (!tokenPattern.test(token)) return undefined;
  const [row] = await db
    .select({
      userId: connectorAttempts.userId,
      provider: connectorAttempts.provider,
    })
    .from(connectorAttempts)
    .where(and(eq(connectorAttempts.linkHash, hashOf(token)), stillOpens(now)))
    .limit(1);
  return row;
}

/**
 * The button on the link. It makes the `state` and PKCE verifier for the trip to the vendor, in
 * one atomic update. A sign-in link opens again within its time until a sign-in on it comes back
 * (decision OIB2), say in Chrome after Telegram's own browser could not sign in: each press makes
 * a new `state`, so only the newest press's sign-in can come back, once, and whatever it holds
 * waits for the code from the owner's own chat (FX15). A key link is spent by its press, once.
 * `browser` is the value the press's browser is given as a cookie, and only its hash, bound to the
 * state, is kept (OIB6). Undefined means the link is no good, for whatever reason.
 */
export async function openConnectAttempt(token: string, now: Date) {
  if (!tokenPattern.test(token)) return undefined;
  const linkHash = hashOf(token);
  const state = randomBytes(32).toString("base64url");
  const browser = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const sealedVerifier = seal(
    await deploymentKey(),
    verifierAad(linkHash),
    verifier
  );
  const [row] = await db
    .update(connectorAttempts)
    .set({
      openedAt: now,
      stateHash: pressHashOf(state, browser),
      sealedVerifier,
    })
    .where(and(eq(connectorAttempts.linkHash, linkHash), stillOpens(now)))
    .returning({
      provider: connectorAttempts.provider,
      account: connectorAttempts.account,
      market: connectorAttempts.market,
      subjectHash: connectorAttempts.subjectHash,
      abilities: connectorAttempts.abilities,
    });
  if (!row) return undefined;
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return {
    state,
    browser,
    codeChallenge: challenge,
    provider: row.provider,
    account: row.account,
    market: row.market,
    subjectHash: row.subjectHash,
    abilities: abilitiesOf(row.abilities),
  };
}

/**
 * A fresh link for the same person, provider, account and abilities as their newest link there,
 * for "it's not working" or "send the link again" (decision OIB3): a new token, its own 10 minutes,
 * and the same binding, since it is made from their own row and goes only to their own chat.
 * Undefined when they have no link there to renew.
 */
export async function renewConnectAttempt(input: {
  readonly userId: string;
  readonly provider: string;
  readonly now: number;
}) {
  const [row] = await db
    .select({
      account: connectorAttempts.account,
      subjectHash: connectorAttempts.subjectHash,
      market: connectorAttempts.market,
      abilities: connectorAttempts.abilities,
    })
    .from(connectorAttempts)
    .where(
      and(
        eq(connectorAttempts.userId, input.userId),
        eq(connectorAttempts.provider, input.provider)
      )
    )
    .orderBy(desc(connectorAttempts.createdAt))
    .limit(1);
  if (!row) return undefined;
  return createConnectAttempt({
    userId: input.userId,
    provider: input.provider,
    account: row.account ?? undefined,
    subjectHash: row.subjectHash,
    market: row.market,
    abilities: abilitiesOf(row.abilities),
    now: input.now,
  });
}

/**
 * The vendor sent them back. Good once, inside the link's time from when it was opened, and only
 * with the value of the browser that pressed (OIB6): another browser's, or none, finds nothing and
 * leaves the press as it was, for its own browser to finish.
 */
export async function finishConnectAttempt(
  state: string,
  browser: string,
  now: Date
) {
  if (!tokenPattern.test(state) || !tokenPattern.test(browser)) {
    return undefined;
  }
  const [row] = await db
    .update(connectorAttempts)
    .set({ finishedAt: now })
    .where(
      and(
        eq(connectorAttempts.stateHash, pressHashOf(state, browser)),
        isNull(connectorAttempts.finishedAt),
        isNotNull(connectorAttempts.openedAt),
        gt(
          connectorAttempts.openedAt,
          new Date(now.getTime() - connectLinkMinutes * 60_000)
        )
      )
    )
    .returning();
  if (!row?.sealedVerifier) return undefined;
  return {
    userId: row.userId,
    provider: row.provider,
    account: row.account,
    subjectHash: row.subjectHash,
    market: row.market,
    abilities: abilitiesOf(row.abilities),
    verifier: await openSealed(verifierAad(row.linkHash), row.sealedVerifier),
  };
}

/**
 * A key link whose check ended without a key taken ends here, where the key page says so (CK15),
 * with why (CK21): `refused` only when the vendor refused the key, and `unchecked` for anything
 * else (the vendor out, a timeout, a hold that failed), which never judged it. Its press spent it,
 * and a key has no vendor return to finish it, so without this it would stand as pressed and in
 * progress. Good once, for a pressed link not finished.
 */
export async function finishKeyAttempt(
  press: { readonly state: string; readonly browser: string },
  now: Date,
  outcome: "refused" | "unchecked"
) {
  if (!tokenPattern.test(press.state) || !tokenPattern.test(press.browser)) {
    return;
  }
  await db
    .update(connectorAttempts)
    .set({ finishedAt: now, keyOutcome: outcome })
    .where(
      and(
        eq(
          connectorAttempts.stateHash,
          pressHashOf(press.state, press.browser)
        ),
        isNull(connectorAttempts.finishedAt),
        isNotNull(connectorAttempts.openedAt)
      )
    );
}

// Accounts --------------------------------------------------------------------------------

type AccountRow = typeof connectorAccounts.$inferSelect;

/** Every row of theirs at a provider: their first account's and each further one's. */
const ofProvider = (userId: string, provider: string) =>
  and(
    eq(connectorAccounts.userId, userId),
    sql`(${connectorAccounts.provider} = ${provider} OR ${connectorAccounts.provider} LIKE ${`${provider}#%`})`
  );

const oneRow = (userId: string, rowKey: string) =>
  and(
    eq(connectorAccounts.userId, userId),
    eq(connectorAccounts.provider, rowKey)
  );

/** The one they prefer first: the one they said to use, else their first, else the oldest. */
function preferred(rows: readonly AccountRow[]) {
  return rows.toSorted(
    (one, other) =>
      (other.preferredAt?.getTime() ?? 0) - (one.preferredAt?.getTime() ?? 0) ||
      Number(one.provider.includes("#")) -
        Number(other.provider.includes("#")) ||
      one.createdAt.getTime() - other.createdAt.getTime()
  );
}

/**
 * The row an account name picks, or with none named the one they prefer. `primary` is also their
 * first account's row, whatever they named it.
 */
function pick(rows: readonly AccountRow[], account: string | undefined) {
  if (account === undefined) return preferred(rows)[0];
  const name = accountNameOf(account);
  return (
    rows.find((row) => nameOfRow(row) === name) ??
    (name === primaryAccount
      ? rows.find((row) => !row.provider.includes("#"))
      : undefined)
  );
}

/**
 * A grant, sealed, under the account it was asked for. The same account at the vendor already
 * kept under another name renews that row, and keeps that name; a name already holding a
 * different account takes this one in its place, with a key of its own. Their first account at
 * a provider is always the row keyed by the provider alone. A renewal that brought no refresh
 * token keeps the one held. Says which name it was kept under.
 */
async function saveConnectorGrant(input: {
  readonly userId: string;
  readonly provider: string;
  readonly account: string | undefined;
  readonly subjectHash: string;
  readonly market: string;
  readonly grant: ConnectorGrant;
}) {
  const master = await deploymentKey();
  const accountKey = accountKeyOf(input.provider, input.grant.accountId);
  const rows = await db
    .select()
    .from(connectorAccounts)
    .where(ofProvider(input.userId, input.provider));
  const same =
    accountKey === undefined
      ? undefined
      : rows.find((row) => row.accountKey === accountKey);
  const named =
    input.account === undefined ? undefined : accountNameOf(input.account);
  // Where it goes: the same account's row, else the row of that name, else their first
  // account's row (a first connection, or one naming nothing), else a further account's.
  const target =
    same ??
    (named === undefined ? pick(rows, undefined) : pick(rows, named)) ??
    undefined;
  const rowKey =
    target?.provider ??
    (rows.length === 0
      ? input.provider
      : furtherKey(input.provider, named ?? primaryAccount));
  // A new row keeps their name for it, `primary` for a first one they did not name.
  const label = target === undefined ? (named ?? primaryAccount) : undefined;
  // A different account taking this name gets a key of its own, and none of the old one's tokens.
  const replacing =
    target !== undefined &&
    accountKey !== undefined &&
    target.accountKey !== null &&
    target.accountKey !== accountKey;
  const key =
    target && !replacing
      ? Buffer.from(
          await openSealed(keyAad(input.userId, rowKey), target.sealedKey),
          "base64"
        )
      : randomBytes(32);
  const sealedKey = seal(
    master,
    keyAad(input.userId, rowKey),
    key.toString("base64")
  );
  const sealedAccess = seal(
    key,
    tokenAad(input.userId, rowKey, "access"),
    input.grant.accessToken
  );
  const sealedRefresh = input.grant.refreshToken
    ? seal(
        key,
        tokenAad(input.userId, rowKey, "refresh"),
        input.grant.refreshToken
      )
    : undefined;
  const values = {
    subjectHash: input.subjectHash,
    market: input.market,
    abilities: [...input.grant.abilities],
    sealedKey,
    sealedAccess,
    accessExpiresAt: new Date(input.grant.expiresAt),
    status: "active",
    organizationDomain: input.grant.organizationDomain ?? null,
    updatedAt: new Date(),
    // Left undefined, a column is not set, so a vendor that names no account keeps what is held.
    accountKey,
  };
  await db
    .insert(connectorAccounts)
    .values({
      ...values,
      userId: input.userId,
      provider: rowKey,
      account: label ?? primaryAccount,
      sealedRefresh: sealedRefresh ?? null,
    })
    .onConflictDoUpdate({
      target: [connectorAccounts.userId, connectorAccounts.provider],
      // A renewal with no refresh token keeps the one held: `undefined` is left out of a set. A
      // different account in this name keeps none of the old one's.
      set: {
        ...values,
        sealedRefresh: replacing ? (sealedRefresh ?? null) : sealedRefresh,
        workInboxCheckedAt: replacing ? null : undefined,
        version: sql`${connectorAccounts.version} + 1`,
      },
    });
  const kept =
    target === undefined ? (label ?? primaryAccount) : nameOfRow(target);
  return {
    account: kept,
    rowKey,
    renamed:
      same !== undefined && named !== undefined && nameOfRow(same) !== named,
  };
}

const heldAad = (id: string) => `connector-held\u0000${id}`;

const heldGrantSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).optional(),
  expiresAt: z.number(),
  abilities: z.array(z.enum(connectorAbilities)),
  organizationDomain: z.string().optional(),
  account: z.string().optional(),
  accountId: z.string().optional(),
  /** Whose account the sign-in was, as the vendor names it, for the chat's step-left line (CK7). */
  accountShown: z.string().optional(),
  /**
   * What the link asked for, where its sign-in came back with less (boxes left unticked), so the
   * chat's confirmation can say what was left off (OB-10). Never saved with the account.
   */
  asked: z.array(z.enum(connectorAbilities)).optional(),
});

/**
 * A grant that came back from the vendor, held sealed until its owner sends the code the page
 * shows from their own chat. A link can be forwarded, and until then nothing reads through it:
 * whoever pressed someone else's link has connected nothing to that chat (decision FX15).
 */
export async function holdConnectorGrant(input: {
  readonly userId: string;
  readonly provider: string;
  /** Which of their accounts this connects, by their name for it (WA3). */
  readonly account?: string | null | undefined;
  readonly subjectHash: string;
  readonly market: string;
  readonly grant: ConnectorGrant;
  /** What the link asked the vendor for, to say what a narrower grant left off (OB-10). */
  readonly asked?: readonly ConnectorAbility[] | undefined;
  readonly now: number;
}) {
  const id = randomUUID();
  const kept = {
    accessToken: input.grant.accessToken,
    refreshToken: input.grant.refreshToken,
    expiresAt: input.grant.expiresAt,
    abilities: [...input.grant.abilities],
    organizationDomain: input.grant.organizationDomain,
    account: input.account ?? undefined,
    accountId: input.grant.accountId,
    accountShown: input.grant.accountShown,
    asked: input.asked === undefined ? undefined : [...input.asked],
  } satisfies z.input<typeof heldGrantSchema>;
  return holdForConfirmation(db, {
    id,
    userId: input.userId,
    kind: "connector",
    now: input.now,
    provider: input.provider,
    subjectHash: input.subjectHash,
    market: input.market,
    sealedGrant: seal(await deploymentKey(), heldAad(id), JSON.stringify(kept)),
  });
}

/**
 * Whose account a waiting grant of theirs signed in as, as the code page names it, for the chat's
 * step-left line (decision CK7). This person's own row only, still waiting; undefined where the
 * vendor named none, or anything is off.
 */
export async function heldAccountShown(userId: string, id: string) {
  const [row] = await db
    .select({ sealedGrant: linkConfirmations.sealedGrant })
    .from(linkConfirmations)
    .where(
      and(
        eq(linkConfirmations.id, id),
        eq(linkConfirmations.userId, userId),
        eq(linkConfirmations.kind, "connector"),
        isNull(linkConfirmations.confirmedAt)
      )
    )
    .limit(1);
  if (!row?.sealedGrant) return undefined;
  const grant = heldGrantSchema.safeParse(
    JSON.parse(await openSealed(heldAad(id), row.sealedGrant))
  );
  return grant.success ? grant.data.accountShown : undefined;
}

/** A held grant its owner confirmed: saved as any grant is, and its sealed copy gone. */
export async function releaseHeldGrant(row: HeldRow) {
  if (
    row.kind !== "connector" ||
    !row.sealedGrant ||
    !row.provider ||
    !row.subjectHash ||
    !row.market
  ) {
    return undefined;
  }
  const { asked, ...grant } = heldGrantSchema.parse(
    JSON.parse(await openSealed(heldAad(row.id), row.sealedGrant))
  );
  const saved = await saveConnectorGrant({
    userId: row.userId,
    provider: row.provider,
    account: grant.account,
    subjectHash: row.subjectHash,
    market: row.market,
    grant,
  });
  await forgetHeldGrant(db, row.id);
  return {
    provider: row.provider,
    account: saved.account,
    /** The row's own key, which the reconnect nudge hangs off (RH10). */
    rowKey: saved.rowKey,
    /** The same account was already kept under another name, so that row was renewed. */
    renamed: saved.renamed,
    subjectHash: row.subjectHash,
    market: row.market,
    abilities: grant.abilities,
    /** What the link asked for that the vendor did not give: boxes left unticked (OB-10). */
    leftOff: (asked ?? []).filter(
      (ability) => !grant.abilities.includes(ability)
    ),
  };
}

async function opened(row: AccountRow) {
  const key = Buffer.from(
    await openSealed(keyAad(row.userId, row.provider), row.sealedKey),
    "base64"
  );
  return {
    account: nameOfRow(row),
    // The account itself, the same across a refresh (LQC8): the keyed hash of the vendor's own id
    // for it, or for a row made before that was kept, a keyed hash of the row's own key.
    accountRef:
      row.accountKey ??
      subjectHash("connector-row", `${row.userId}\u0000${row.provider}`),
    abilities: abilitiesOf(row.abilities),
    status: row.status,
    market: row.market,
    subjectHash: row.subjectHash,
    organizationDomain: row.organizationDomain ?? undefined,
    workInboxCheckedAt: row.workInboxCheckedAt ?? undefined,
    accessToken: unseal(
      key,
      tokenAad(row.userId, row.provider, "access"),
      row.sealedAccess
    ),
    refreshToken: row.sealedRefresh
      ? unseal(
          key,
          tokenAad(row.userId, row.provider, "refresh"),
          row.sealedRefresh
        )
      : undefined,
    accessExpiresAt: row.accessExpiresAt.getTime(),
  };
}

export type OpenedConnectorAccount = Awaited<ReturnType<typeof opened>>;

/**
 * One of their accounts at a provider: the one named, or with none named the one they prefer.
 * Undefined when they have none there, or none by that name.
 */
export async function readConnectorAccount(
  userId: string,
  provider: string,
  account?: string
) {
  const rows = await db
    .select()
    .from(connectorAccounts)
    .where(ofProvider(userId, provider));
  const row = pick(rows, account);
  return row ? opened(row) : undefined;
}

/**
 * How many accounts they hold at a provider, and whether a name they gave is one of them exactly as
 * `removeConnectorAccounts` picks it (SAF43): "primary" names only their first account's row, so a
 * further account left alone after the first went is not it. No token is opened.
 */
export async function accountsNamedAt(
  userId: string,
  provider: string,
  account: string
) {
  const rows = await db
    .select()
    .from(connectorAccounts)
    .where(ofProvider(userId, provider));
  return { held: rows.length, named: pick(rows, account) !== undefined };
}

/** Their accounts at a provider, or everywhere, the preferred first: names and state, no token. */
export async function listConnectorAccounts(userId: string, provider?: string) {
  const rows = await db
    .select()
    .from(connectorAccounts)
    .where(
      provider === undefined
        ? eq(connectorAccounts.userId, userId)
        : ofProvider(userId, provider)
    );
  const providers = [
    ...new Set(rows.map((row) => providerOfAccountRow(row.provider))),
  ].toSorted();
  return providers.flatMap((each) =>
    preferred(
      rows.filter((row) => providerOfAccountRow(row.provider) === each)
    ).map((row) => ({
      provider: each,
      account: nameOfRow(row),
      status: row.status,
      abilities: row.abilities,
      preferredAt: row.preferredAt,
      createdAt: row.createdAt,
    }))
  );
}

/**
 * The providers they have an account row at, in any state, a lapsed one included: provider names
 * only, read from the key alone, so no token or name is read. What a turn's tools are offered by
 * (TOOL-OFFER.b, `agent/lib/tool-scope.ts`).
 */
export async function connectedProvidersOf(userId: string) {
  const rows = await db
    .selectDistinct({ provider: connectorAccounts.provider })
    .from(connectorAccounts)
    .where(eq(connectorAccounts.userId, userId));
  return [
    ...new Set(rows.map((row) => providerOfAccountRow(row.provider))),
  ].toSorted();
}

/** Use this one unless they name another. False when they have none by that name. */
export async function preferConnectorAccount(
  userId: string,
  provider: string,
  account: string,
  at: Date
) {
  const rows = await db
    .select()
    .from(connectorAccounts)
    .where(ofProvider(userId, provider));
  const row = pick(rows, account);
  if (row === undefined) return false;
  await db
    .update(connectorAccounts)
    .set({ preferredAt: at })
    .where(oneRow(userId, row.provider));
  return true;
}

/**
 * Renew under the row's lock. `renew` is handed what is held and returns a grant, or undefined
 * when what is held is still good, which another replica may have just made so. The account is
 * the one named, or the preferred one.
 */
export async function renewConnectorAccount(
  userId: string,
  provider: string,
  renew: (
    held: OpenedConnectorAccount
  ) => Promise<ConnectorGrant | "lapsed" | undefined>,
  account?: string
) {
  const chosen = pick(
    await db
      .select()
      .from(connectorAccounts)
      .where(ofProvider(userId, provider)),
    account
  );
  if (chosen === undefined) return undefined;
  const rowKey = chosen.provider;
  return db.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(connectorAccounts)
      .where(oneRow(userId, rowKey))
      .for("update");
    if (!row) return undefined;
    const held = await opened(row);
    const grant = await renew(held);
    if (grant === undefined) return held;
    if (grant === "lapsed") {
      await transaction
        .update(connectorAccounts)
        .set({ status: "lapsed", updatedAt: new Date() })
        .where(oneRow(userId, rowKey));
      return { ...held, status: "lapsed" };
    }
    const key = Buffer.from(
      await openSealed(keyAad(userId, rowKey), row.sealedKey),
      "base64"
    );
    const accountKey = accountKeyOf(provider, grant.accountId);
    // A renewal can only keep or shrink what is held, never widen it: a refreshed scope that names
    // more than they agreed to is not more they agreed to (cold audit 319).
    const kept = grant.abilities.filter((ability) =>
      held.abilities.includes(ability)
    );
    await transaction
      .update(connectorAccounts)
      .set({
        sealedAccess: seal(
          key,
          tokenAad(userId, rowKey, "access"),
          grant.accessToken
        ),
        // Left undefined, a column is not set, so what is held stays.
        sealedRefresh: grant.refreshToken
          ? seal(key, tokenAad(userId, rowKey, "refresh"), grant.refreshToken)
          : undefined,
        accessExpiresAt: new Date(grant.expiresAt),
        // A renewal says what is still allowed, which shrinks if they took some of it back.
        abilities: grant.abilities.length > 0 ? kept : undefined,
        // A row from before wave 9 learns which account it is the first time it renews.
        accountKey: row.accountKey === null ? accountKey : undefined,
        version: sql`${connectorAccounts.version} + 1`,
        updatedAt: new Date(),
      })
      .where(oneRow(userId, rowKey));
    return {
      ...held,
      accessToken: grant.accessToken,
      refreshToken: grant.refreshToken ?? held.refreshToken,
      accessExpiresAt: grant.expiresAt,
      abilities: grant.abilities.length > 0 ? kept : held.abilities,
    };
  });
}

/** Asked once per connection. Of two reads at once, one asks. */
export async function claimWorkInboxCheck(userId: string, provider: string) {
  const rows = await db
    .update(connectorAccounts)
    .set({ workInboxCheckedAt: new Date() })
    .where(
      and(
        eq(connectorAccounts.userId, userId),
        eq(connectorAccounts.provider, provider),
        isNull(connectorAccounts.workInboxCheckedAt)
      )
    )
    .returning({ id: connectorAccounts.userId });
  return rows.length > 0;
}

/**
 * The token a provider's revoke takes back. Slack's `auth.revoke` takes back the token it is
 * called with, and refuses a refresh token, so Slack's is the access token; every other provider
 * takes the refresh token, which ends the access tokens made from it (cold audit 16).
 */
function revokeTokenOf(
  rowKey: string,
  held:
    | {
        readonly accessToken: string;
        readonly refreshToken?: string | undefined;
      }
    | undefined
) {
  if (held === undefined) return undefined;
  return providerOfAccountRow(rowKey) === "slack"
    ? held.accessToken
    : (held.refreshToken ?? held.accessToken);
}

/**
 * Takes the rows out, and hands back the tokens they held so they can be revoked at the vendor:
 * every account they connected, one provider's when it is named (every account there), and one
 * account's when that is named too. The rows go first: a revoke that fails leaves a grant at the
 * vendor nobody here can use.
 */
export async function removeConnectorAccounts(
  userId: string,
  provider?: string,
  account?: string
) {
  let where = eq(connectorAccounts.userId, userId);
  if (provider !== undefined) {
    const chosen =
      account === undefined
        ? undefined
        : pick(
            await db
              .select()
              .from(connectorAccounts)
              .where(ofProvider(userId, provider)),
            account
          );
    if (account !== undefined && chosen === undefined) return [];
    where =
      chosen === undefined
        ? (ofProvider(userId, provider) ?? where)
        : (oneRow(userId, chosen.provider) ?? where);
  }
  const rows = await db.delete(connectorAccounts).where(where).returning();
  // Unfinished links go with the provider, or with every provider; one account's leave the rest.
  if (account === undefined) {
    await db
      .delete(connectorAttempts)
      .where(
        provider === undefined
          ? eq(connectorAttempts.userId, userId)
          : and(
              eq(connectorAttempts.userId, userId),
              eq(connectorAttempts.provider, provider)
            )
      );
  }
  return Promise.all(
    rows.map(async (row) => {
      const held = await opened(row).catch(() => undefined);
      return {
        provider: providerOfAccountRow(row.provider),
        account: nameOfRow(row),
        market: row.market,
        // Lapsed: the vendor refused its renewal, so nothing of it stands there to take back.
        lapsed: row.status === "lapsed",
        token: revokeTokenOf(row.provider, held),
      };
    })
  );
}

/**
 * The second half of rotating the deployment's key, for connections (`pnpm ctl vault reseal`,
 * cold audit 152): every account's own key sealed again under the current key. Counts only,
 * never a value. A row under neither key stays as it is and is counted, so the caller can refuse
 * to call the rotation done while one is left.
 */
export async function resealConnectorKeys<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: PgDatabase<TQuery, TSchema>,
  keys: { readonly current: string; readonly previous: string | undefined }
) {
  const current = Buffer.from(keys.current, "base64");
  const previous =
    keys.previous === undefined
      ? undefined
      : Buffer.from(keys.previous, "base64");
  const rows = await database
    .select({
      userId: connectorAccounts.userId,
      provider: connectorAccounts.provider,
      sealedKey: connectorAccounts.sealedKey,
    })
    .from(connectorAccounts);
  const counts = { resealed: 0, current: 0, unreadable: 0 };
  for (const row of rows) {
    const aad = keyAad(row.userId, row.provider);
    try {
      unseal(current, aad, row.sealedKey);
      counts.current += 1;
      continue;
    } catch {
      // Not under the key in use: under the previous one, or under neither.
    }
    let accountKey: string;
    try {
      if (previous === undefined) throw new Error("no previous key");
      accountKey = unseal(previous, aad, row.sealedKey);
    } catch {
      counts.unreadable += 1;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One row at a time keeps one key in memory.
    await database
      .update(connectorAccounts)
      .set({ sealedKey: seal(current, aad, accountKey) })
      .where(oneRow(row.userId, row.provider));
    counts.resealed += 1;
  }
  return counts;
}

// Telegram Business chats -------------------------------------------------------------------

/** Someone wrote in a chat a connected account has. Only who, which chat and when. */
export async function noteOnBehalfIncoming(input: {
  readonly channel: string;
  readonly connectionId: string;
  readonly chatId: string;
  readonly ownerHash: string;
  readonly displayName: string;
  readonly at: Date;
}) {
  await db
    .insert(onBehalfChats)
    .values({ ...input, lastIncomingAt: input.at })
    .onConflictDoUpdate({
      target: [
        onBehalfChats.channel,
        onBehalfChats.connectionId,
        onBehalfChats.chatId,
      ],
      set: {
        displayName: input.displayName,
        lastIncomingAt: sql`greatest(${onBehalfChats.lastIncomingAt}, ${input.at})`,
      },
    });
}

export async function listOnBehalfChats(ownerHash: string) {
  return db
    .select()
    .from(onBehalfChats)
    .where(eq(onBehalfChats.ownerHash, ownerHash));
}

export async function chooseOnBehalfChats(
  ownerHash: string,
  chatIds: readonly string[],
  chosen: boolean
) {
  if (chatIds.length === 0) return 0;
  const rows = await db
    .update(onBehalfChats)
    .set({ chosenAt: chosen ? new Date() : null })
    .where(
      and(
        eq(onBehalfChats.ownerHash, ownerHash),
        sql`${onBehalfChats.chatId} IN (${sql.join(
          chatIds.map((id) => sql`${id}`),
          sql`, `
        )})`
      )
    )
    .returning({ id: onBehalfChats.chatId });
  return rows.length;
}

/** Everything about one connected account's chats, when the connection ends. */
export async function forgetOnBehalfChats(input: {
  readonly ownerHash?: string;
  readonly channel?: string;
  readonly connectionId?: string;
}) {
  if (input.ownerHash) {
    await db
      .delete(onBehalfChats)
      .where(eq(onBehalfChats.ownerHash, input.ownerHash));
  }
  if (input.channel && input.connectionId) {
    await db
      .delete(onBehalfChats)
      .where(
        and(
          eq(onBehalfChats.channel, input.channel),
          eq(onBehalfChats.connectionId, input.connectionId)
        )
      );
  }
}

/** A connected business account, by its id. */
export async function readBusinessConnection(
  channel: string,
  connectionId: string
) {
  const [row] = await db
    .select()
    .from(channelBusinessConnections)
    .where(
      and(
        eq(channelBusinessConnections.channel, channel),
        eq(channelBusinessConnections.connectionId, connectionId)
      )
    );
  return row;
}

/** The business accounts one person connected, newest first. */
export async function businessConnectionsOf(ownerHash: string) {
  return db
    .select()
    .from(channelBusinessConnections)
    .where(eq(channelBusinessConnections.ownerHash, ownerHash))
    .orderBy(sql`${channelBusinessConnections.updatedAt} desc`);
}

/** A check that could not be read goes back, so a later read asks again. */
export async function releaseWorkInboxCheck(userId: string, provider: string) {
  await db
    .update(connectorAccounts)
    .set({ workInboxCheckedAt: null })
    .where(oneRow(userId, provider));
}
