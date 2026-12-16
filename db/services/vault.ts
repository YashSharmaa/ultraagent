import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { hostOfAddress, ownSiteOf, siteOf } from "@core/browser/domains";
import type { PersonalKind } from "@core/browser/steps";
import { storePeriods } from "@core/rights/store-periods";
import { readOrHold, type HeldRead } from "@core/safety/read-or-hold";
import {
  loginAccountHint,
  parseAddressVaultPayload,
  parseContactVaultPayload,
  parseLoginVaultPayload,
  parseTotpVaultPayload,
  totpAccountHint,
  vaultItemKindSchema,
  type VaultCreateItem,
} from "@shared/vault/schema";
import type { AccessScope } from "@shared/identity/access-scope";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { db, encryptedSecrets, vaultItems } from "@db";
import { env } from "@shared/environment";
import {
  deleteEncryptedSecret,
  readEncryptedSecret,
  writeEncryptedSecret,
} from "@db/services/secrets";
import { ensureScope } from "@db/services/scope";
import { getInstallationSecrets } from "@db/services/installation-secrets";

const vaultRecordSchema = z.object({
  account: z.string(),
  createdAt: z.string(),
  id: z.string(),
  kind: vaultItemKindSchema,
  label: z.string(),
  updatedAt: z.string(),
});

type VaultRecord = z.infer<typeof vaultRecordSchema>;

const selection = {
  account: vaultItems.account,
  createdAt: vaultItems.createdAt,
  id: vaultItems.id,
  kind: vaultItems.kind,
  label: vaultItems.label,
  updatedAt: vaultItems.updatedAt,
};

async function createVaultRecord(scope: AccessScope, record: VaultRecord) {
  await db.insert(vaultItems).values({
    ...record,
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    workspaceId: scope.workspaceId,
  });
}

export async function listVaultItems(scope: AccessScope) {
  return vaultRecordSchema
    .array()
    .parse(
      (
        await db
          .select(selection)
          .from(vaultItems)
          .where(eq(vaultItems.workspaceId, scope.workspaceId))
          .orderBy(desc(vaultItems.updatedAt))
      ).map(serializeVaultRecord)
    );
}

export async function readVaultItems(scope: AccessScope) {
  await ensureScope(scope);
  const records = await listVaultItems(scope);
  return Promise.all(
    records.map(async (record) =>
      Object.assign({}, record, {
        hasSecret: await hasVaultSecret(scope, record.id),
      })
    )
  );
}

export async function readVaultItem(scope: AccessScope, id: string) {
  const rows = await db
    .select(selection)
    .from(vaultItems)
    .where(
      and(eq(vaultItems.workspaceId, scope.workspaceId), eq(vaultItems.id, id))
    )
    .limit(1);
  return vaultRecordSchema
    .optional()
    .parse(rows[0] ? serializeVaultRecord(rows[0]) : undefined);
}

export async function deleteVaultItem(scope: AccessScope, id: string) {
  const rows = await db
    .delete(vaultItems)
    .where(
      and(eq(vaultItems.workspaceId, scope.workspaceId), eq(vaultItems.id, id))
    )
    .returning({ id: vaultItems.id });
  if (rows.length === 0) return false;
  await deleteEncryptedSecret(scope, id);
  return true;
}

export async function saveVaultItem(
  scope: AccessScope,
  input: VaultCreateItem
) {
  await ensureScope(scope);
  const id = randomUUID();
  const now = new Date().toISOString();
  await writeVaultSecret(scope, id, input.secret);

  try {
    await createVaultRecord(scope, {
      account: vaultAccountHint(input),
      createdAt: now,
      id,
      kind: input.kind,
      label: input.label,
      updatedAt: now,
    });
  } catch (error) {
    await deleteEncryptedSecret(scope, id);
    throw error;
  }
}

export async function readVaultSecret(scope: AccessScope, id: string) {
  const encrypted = await readEncryptedSecret(scope, id);
  if (!encrypted) return undefined;
  const { secretEncryptionKey } = await getInstallationSecrets();
  return openWithEither(
    (key) => decryptVaultSecret(scope, id, encrypted, key),
    secretEncryptionKey,
    env.SECRET_ENCRYPTION_KEY_PREVIOUS
  );
}

/** Under the key in use, or else the one before it, while a rotation is under way. */
function openWithEither(
  open: (key: string) => string,
  current: string,
  previous: string | undefined
) {
  try {
    return open(current);
  } catch (cause) {
    if (!previous) throw cause;
    return open(previous);
  }
}

/**
 * Rotating the key: every sealed vault value is opened and sealed again under the key in use, so
 * once this has run the previous key can be destroyed, and a backup taken before the rotation can
 * no longer be opened by anyone holding only the new one. Values are never returned or printed.
 */
export async function resealVaultSecrets<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: PgDatabase<TQuery, TSchema>,
  keys: { readonly current: string; readonly previous: string | undefined }
) {
  const rows = await database
    .select({
      workspaceId: encryptedSecrets.workspaceId,
      id: encryptedSecrets.id,
      encryptedValue: encryptedSecrets.encryptedValue,
    })
    .from(encryptedSecrets)
    .where(eq(encryptedSecrets.namespace, "vault"));
  let resealed = 0;
  let current = 0;
  let unreadable = 0;
  for (const row of rows) {
    const scope = { workspaceId: row.workspaceId };
    try {
      decryptVaultSecret(scope, row.id, row.encryptedValue, keys.current);
      current += 1;
      continue;
    } catch {
      // Not under the key in use: under the previous one, or under neither.
    }
    let value: string;
    try {
      if (!keys.previous) throw new Error("no previous key");
      value = decryptVaultSecret(
        scope,
        row.id,
        row.encryptedValue,
        keys.previous
      );
    } catch {
      unreadable += 1;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One row at a time keeps one value in memory.
    await database
      .update(encryptedSecrets)
      .set({
        encryptedValue: encryptVaultSecret(scope, row.id, value, keys.current),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(encryptedSecrets.workspaceId, row.workspaceId),
          eq(encryptedSecrets.namespace, "vault"),
          eq(encryptedSecrets.id, row.id)
        )
      );
    resealed += 1;
  }
  return { resealed, current, unreadable };
}

export async function hasVaultSecret(scope: AccessScope, id: string) {
  return (await readEncryptedSecret(scope, id)) !== undefined;
}

async function writeVaultSecret(scope: AccessScope, id: string, value: string) {
  const { secretEncryptionKey } = await getInstallationSecrets();
  await writeEncryptedSecret(
    scope,
    id,
    encryptVaultSecret(scope, id, value, secretEncryptionKey)
  );
}

function vaultAccountHint(input: VaultCreateItem) {
  switch (input.kind) {
    case "login": {
      const payload = parseLoginVaultPayload(input.secret);
      if (!payload)
        throw new Error("The saved login is incomplete or invalid.");
      return loginAccountHint(
        payload.identifier,
        "origin" in payload ? payload.origin : undefined
      );
    }
    case "totp": {
      const payload = parseTotpVaultPayload(input.secret);
      if (!payload) {
        throw new Error("The saved authenticator is incomplete or invalid.");
      }
      return totpAccountHint(payload.origin);
    }
    case "address":
    case "contact":
      return "";
  }
  throw new Error("Unsupported vault item kind.");
}

/**
 * Their own details as the vault holds them, for the browser to paint over wherever a page shows
 * one as text (GAP-73, decision FN10): names, the first name alone too (a "Hi, Asha" header), the
 * email, the phone and the address lines. Server side only: they go to the browser's memory as
 * hashes, never to a model, a log or a reply.
 */
export async function shownDetailsOf(scope: AccessScope) {
  const found = await shownDetailKindsOf(scope);
  return [...new Set(found.map(({ value }) => value))];
}

/**
 * The same details, each with the kind of detail it is (decision BW55), so the browser worker's
 * share gate knows one by its value whatever a page's field calls it. Server side only, as above.
 */
export async function shownDetailKindsOf(scope: AccessScope) {
  const items = await listVaultItems(scope);
  const values: { readonly value: string; readonly kind: PersonalKind }[] = [];
  // The newest twenty contacts and addresses, however many logins are newer (cold audit 328).
  const theirs = items
    .filter((item) => item.kind === "contact" || item.kind === "address")
    .slice(0, 20);
  for (const item of theirs) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A handful of items, read one at a time.
    const secret = await readVaultSecret(scope, item.id).catch(() => undefined);
    if (secret === undefined) continue;
    const contact =
      item.kind === "contact" ? parseContactVaultPayload(secret) : undefined;
    const address =
      item.kind === "address" ? parseAddressVaultPayload(secret) : undefined;
    const name = contact?.fullName ?? address?.recipientName;
    const kinded: readonly (readonly [string | undefined, PersonalKind])[] = [
      [name, "name"],
      [name?.split(/\s+/u)[0], "name"],
      [contact?.email, "email"],
      [contact?.phone, "phone"],
      [address?.line1, "address"],
      [address?.line2, "address"],
    ];
    for (const [value, kind] of kinded) {
      if (value !== undefined && value.trim().length >= 3) {
        values.push({ value, kind });
      }
    }
  }
  return values;
}

// Authenticator codes (founder ruling N6, decision FN1) ------------------------------

const base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648's base32, as a setup key is written: upper case, no padding (checked when saved). */
function base32Bytes(secret: string) {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const letter of secret) {
    const index = base32Alphabet.indexOf(letter);
    if (index === -1) throw new Error("The saved setup key is not base32.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * One time-based code, RFC 6238 over RFC 4226's truncation: the HMAC of the count of `period`
 * seconds since 1970, its low four bits choosing four bytes, the top bit dropped, kept to
 * `digits` digits. Exported for its tests against the RFC's own vectors.
 */
export function totpCodeAt(
  key: Uint8Array,
  input: {
    readonly algorithm: "SHA1" | "SHA256" | "SHA512";
    readonly digits: number;
    readonly period: number;
  },
  nowMs: number
) {
  const counter = Math.floor(nowMs / 1000 / input.period);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(input.algorithm.toLowerCase(), key)
    .update(message)
    .digest();
  const offset = (mac.at(-1) ?? 0) & 0x0f;
  const binary =
    (((mac[offset] ?? 0) & 0x7f) << 24) |
    ((mac[offset + 1] ?? 0) << 16) |
    ((mac[offset + 2] ?? 0) << 8) |
    (mac[offset + 3] ?? 0);
  return String(binary % 10 ** input.digits).padStart(input.digits, "0");
}

/** Why no code was made for that page, in words a worker can act on. */
type AuthenticatorRefusal =
  | { readonly refused: "not_found" }
  | { readonly refused: "unreadable" }
  | { readonly refused: "other_site"; readonly site: string };

/**
 * The code their authenticator would show now, for a page on the site it was saved for, made here
 * on the server so it goes from this function straight into that page and never to a model, a
 * log or a reply. A code with less than `freshSeconds` left waits for the next one, so it is not
 * already stale when the site checks it. The site is held by its registrable name, so a sign-in
 * page on `login.` of the saved `www.` site is the same site, and nothing else is.
 */
export async function authenticatorCodeFor(
  scope: AccessScope,
  id: string,
  pageOrigin: string,
  options: {
    readonly now?: () => number;
    readonly wait?: (ms: number) => Promise<void>;
  } = {}
): Promise<
  | AuthenticatorRefusal
  | { readonly code: string; readonly digits: number; readonly site: string }
> {
  const item = await readVaultItem(scope, id);
  if (item?.kind !== "totp") return { refused: "not_found" };
  const secret = await readVaultSecret(scope, id);
  const payload =
    secret === undefined ? undefined : parseTotpVaultPayload(secret);
  if (!payload) return { refused: "unreadable" };
  // A stranger on the same shared hosting name is another site (cold audit 144).
  const saved = ownSiteOf(hostOfAddress(payload.origin) ?? "");
  const page = ownSiteOf(hostOfAddress(pageOrigin) ?? "");
  if (saved === "" || saved !== page) {
    return { refused: "other_site", site: saved };
  }
  const now = options.now ?? Date.now;
  const freshSeconds = 4;
  const left = payload.period - ((now() / 1000) % payload.period);
  if (left < freshSeconds) {
    await (options.wait ?? sleepFor)(Math.ceil(left * 1000) + 50);
  }
  return {
    code: totpCodeAt(base32Bytes(payload.secret), payload, now()),
    digits: payload.digits,
    site: saved,
  };
}

function sleepFor(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function encryptVaultSecret(
  scope: Pick<AccessScope, "workspaceId">,
  id: string,
  value: string,
  secretEncryptionKey: string
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(secretEncryptionKey, "base64"),
    iv
  );
  cipher.setAAD(vaultSecretAad(scope, id));
  const ciphertext = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

function decryptVaultSecret(
  scope: Pick<AccessScope, "workspaceId">,
  id: string,
  value: string,
  secretEncryptionKey: string
) {
  const [version, encodedIv, encodedTag, encodedCiphertext] = value.split(".");
  if (version !== "v1" || !encodedIv || !encodedTag || !encodedCiphertext) {
    throw new Error("The stored secret uses an unsupported format.");
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(secretEncryptionKey, "base64"),
    Buffer.from(encodedIv, "base64url"),
    // Only a whole 16-byte tag opens it: a cut one would make the seal cheaper to forge (EV13).
    { authTagLength: 16 }
  );
  decipher.setAAD(vaultSecretAad(scope, id));
  decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encodedCiphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

function vaultSecretAad(scope: Pick<AccessScope, "workspaceId">, id: string) {
  return Buffer.from(`${scope.workspaceId}\u0000vault\u0000${id}`);
}

function serializeVaultRecord<T extends { createdAt: Date; updatedAt: Date }>(
  record: T
) {
  return {
    ...record,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/**
 * A kept sign-in lasts no longer than this, nor past the latest of its own cookies' ends
 * (decisions BW14, C3F15).
 */
const signInMostMs = storePeriods.keptSignInDays * 24 * 60 * 60_000;

const keptCookieSchema = z.object({
  name: z.string(),
  value: z.string(),
  domain: z.string(),
  path: z.string(),
  /** Epoch seconds, or -1 for a session cookie. */
  expires: z.number(),
  httpOnly: z.boolean(),
  secure: z.boolean(),
  sameSite: z.enum(["Strict", "Lax", "None"]),
});

const keptSignInSchema = z.object({
  expiresAt: z.number(),
  state: z.object({
    origin: z.string(),
    cookies: z.array(keptCookieSchema),
    localStorage: z.array(z.object({ name: z.string(), value: z.string() })),
  }),
});

/**
 * "Keep me signed in", ticked: one site's sign-in sealed under the workspace's key like every
 * vault value, one per site, labelled by the site's host and nothing else. It ends when the site's
 * longest-lived cookie ends, never past 30 days (with only session cookies, at 30 days), and goes
 * with the workspace, so `delete_everything` takes it (C3F15). The end is sealed with it when it is
 * kept, so one kept before C3F15 keeps the earlier end it was sealed with: shorter, never cut early.
 */
export async function saveSignInSession(
  scope: AccessScope,
  input: {
    readonly origin: string;
    readonly state: z.infer<typeof keptSignInSchema>["state"];
    readonly now: number;
  }
) {
  const host = new URL(input.origin).host;
  const cookieEnds = input.state.cookies
    .map((cookie) => cookie.expires)
    .filter((seconds) => seconds > 0)
    .map((seconds) => seconds * 1000);
  const expiresAt = Math.min(
    input.now + signInMostMs,
    cookieEnds.length === 0 ? Number.POSITIVE_INFINITY : Math.max(...cookieEnds)
  );
  await forgetSignInSession(scope, input.origin);
  const id = randomUUID();
  const at = new Date(input.now).toISOString();
  await ensureScope(scope);
  await writeVaultSecret(
    scope,
    id,
    JSON.stringify({ expiresAt, state: input.state })
  );
  try {
    await createVaultRecord(scope, {
      account: "",
      createdAt: at,
      id,
      kind: "signin_session",
      label: host,
      updatedAt: at,
    });
  } catch (error) {
    await deleteEncryptedSecret(scope, id);
    throw error;
  }
  return { id, expiresAt };
}

/** A kept sign-in's end alone, which a value that no longer reads whole may still say (SAF1). */
const keptEndSchema = z.object({ expiresAt: z.number() });

/**
 * One kept sign-in's sealed value, read to decide whether it goes (SAF1, G1 of the outside review):
 * `present` with what it holds while it lasts; `absent` once it has been deleted here, which only
 * positive proof does (its sealed value is gone, or it reads and has ended); `unread` where it
 * cannot be opened (a store or key fault, a rotated key with no previous one set) or no longer
 * parses whole after a deploy and says no end that has passed. An unread one is kept, never deleted
 * on the read alone, until the most any kept sign-in lasts has passed since it was kept, which
 * proves it has ended whatever it holds.
 */
async function keptSignInRead(
  scope: AccessScope,
  row: { readonly id: string; readonly keptAt: Date },
  now: number
): Promise<HeldRead<z.infer<typeof keptSignInSchema>>> {
  const { id } = row;
  const read = await readOrHold(async () => {
    const secret = await readVaultSecret(scope, id);
    return secret === undefined
      ? undefined
      : z.unknown().parse(JSON.parse(secret));
  });
  if (read.state === "unread") {
    if (row.keptAt.getTime() + signInMostMs > now) return read;
    await deleteVaultItem(scope, id);
    return { state: "absent" };
  }
  if (read.state === "present") {
    const kept = keptSignInSchema.safeParse(read.value);
    if (kept.success && kept.data.expiresAt > now) {
      return { state: "present", value: kept.data };
    }
    // A value that no longer reads whole goes only where it still says it has ended.
    const end = keptEndSchema.safeParse(read.value);
    if (!kept.success && !(end.success && end.data.expiresAt <= now)) {
      return {
        state: "unread",
        cause: new Error("A kept sign-in does not read as one."),
      };
    }
  }
  await deleteVaultItem(scope, id);
  return { state: "absent" };
}

/**
 * The kept sign-in for a site, while it lasts. One past its end, or whose sealed value is gone, is
 * deleted here; one that cannot be read is kept and the read throws, so the browser starts signed
 * out and the caller logs it (SAF2). A cookie past its own end is left out of what is put back
 * (C3F15); a session cookie (`expires` -1) is kept.
 */
export async function readSignInSession(
  scope: AccessScope,
  origin: string,
  now: number
) {
  const host = new URL(origin).host;
  const [row] = await db
    .select({ id: vaultItems.id, keptAt: vaultItems.updatedAt })
    .from(vaultItems)
    .where(
      and(
        eq(vaultItems.workspaceId, scope.workspaceId),
        eq(vaultItems.kind, "signin_session"),
        eq(vaultItems.label, host)
      )
    )
    .limit(1);
  if (!row) return undefined;
  const kept = await keptSignInRead(scope, row, now);
  if (kept.state === "unread") {
    throw kept.cause instanceof Error
      ? kept.cause
      : new Error("A kept sign-in could not be read.", { cause: kept.cause });
  }
  if (kept.state === "absent") return undefined;
  const { state } = kept.value;
  return {
    ...state,
    cookies: state.cookies.filter(
      ({ expires }) => expires <= 0 || expires * 1000 > now
    ),
  };
}

/** "Forget my login for X": every kept sign-in for that site's host goes. */
export async function forgetSignInSession(scope: AccessScope, origin: string) {
  const host = new URL(origin).host;
  const rows = await db
    .select({ id: vaultItems.id })
    .from(vaultItems)
    .where(
      and(
        eq(vaultItems.workspaceId, scope.workspaceId),
        eq(vaultItems.kind, "signin_session"),
        eq(vaultItems.label, host)
      )
    );
  await Promise.all(rows.map(({ id }) => deleteVaultItem(scope, id)));
  return rows.length;
}

/** A kept sign-in as /vault shows it (F50): the site's host and when it ends, never what it holds. */
export interface KeptSignIn {
  readonly id: string;
  readonly host: string;
  readonly expiresAt: number;
}

/**
 * Every kept sign-in row of theirs, newest first, each with how its sealed value read (SAF1): one
 * past its end, or whose sealed value is gone, is deleted here and left out; one that cannot be
 * read is kept and comes back `unread`, with its host, which its row says without its value.
 */
async function signInRowsOf(scope: AccessScope, now: number) {
  const rows = await db
    .select({
      id: vaultItems.id,
      host: vaultItems.label,
      keptAt: vaultItems.updatedAt,
    })
    .from(vaultItems)
    .where(
      and(
        eq(vaultItems.workspaceId, scope.workspaceId),
        eq(vaultItems.kind, "signin_session")
      )
    )
    .orderBy(desc(vaultItems.updatedAt));
  const read = await Promise.all(
    rows.map(async (row) => {
      const kept = await keptSignInRead(scope, row, now);
      return kept.state === "absent" ? [] : [{ ...row, kept }];
    })
  );
  return read.flat();
}

/**
 * Every kept sign-in of theirs, while it lasts, newest first: what /vault lists with its delete,
 * and what "forget my login for X" names as kept (F50). One past its end, or whose sealed value is
 * gone, is deleted here, as `readSignInSession` deletes it; one that cannot be read is kept and
 * not listed, since nothing says when it ends (SAF1).
 */
export async function keptSignInsOf(
  scope: AccessScope,
  now: number
): Promise<readonly KeptSignIn[]> {
  return (await signInRowsOf(scope, now)).flatMap(({ id, host, kept }) =>
    kept.state === "present"
      ? [{ id, host, expiresAt: kept.value.expiresAt }]
      : []
  );
}

/** Whether they hold any kept sign-in, one that cannot be read now included (SAF1). */
export async function holdsKeptSignIns(scope: AccessScope, now: number) {
  return (await signInRowsOf(scope, now)).length > 0;
}

/** A site as they name it in chat: "Amazon", "amazon.in", "www.amazon.in" or an address. */
function hostWordsOf(said: string) {
  const trimmed = said.trim().toLowerCase();
  const host =
    hostOfAddress(trimmed) ??
    hostOfAddress(`https://${trimmed.replace(/^\/+/u, "")}`) ??
    trimmed;
  return host.replace(/^www\./u, "");
}

/** Whether a kept host is the site they named: the same host, a name under it, or its own name. */
export function signInHostMatches(host: string, said: string) {
  const named = hostWordsOf(said);
  if (named === "") return false;
  const kept = host.toLowerCase().replace(/^www\./u, "");
  if (kept === named) return true;
  // A bare ending ("com", "co.uk") names no site, so it is under every site and matches none
  // (SAF10, G7 of the outside review): `forget_login({site: "com"})` takes nothing.
  const ending = onlyAnEnding(named);
  if (!ending && kept.endsWith(`.${named}`)) return true;
  if (named.includes(".")) return !ending && siteOf(kept) === siteOf(named);
  // "Amazon" names amazon.in and amazon.com.au: the site's own name, before its ending.
  return siteOf(kept).split(".")[0] === named;
}

/** Whether a name is only an ending a site sits under, such as "com" or "co.uk" (SAF10). */
function onlyAnEnding(named: string) {
  const probe = `site.${named}`;
  return siteOf(probe) === probe;
}

/**
 * "Forget my login for X" (F50): every kept sign-in whose host is the site they named goes, by
 * the same delete /vault's button runs. The hosts that went, for the reply to name.
 */
export async function forgetSignInsNamed(
  scope: AccessScope,
  said: string,
  now: number
) {
  // One whose value cannot be read goes too: their ask is the proof, and its row names its host
  // (SAF1).
  const kept = await signInRowsOf(scope, now);
  const matching = kept.filter((row) => signInHostMatches(row.host, said));
  const gone = await Promise.all(
    matching.map(async (row) =>
      (await deleteVaultItem(scope, row.id)) ? [row.host] : []
    )
  );
  return gone.flat();
}
