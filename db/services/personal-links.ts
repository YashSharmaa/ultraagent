/**
 * A person's own links from the web's places (the founder, 2026-11-26; decisions WD5 and WD6): the
 * link to connect on People, good once, and the invite link on Invites, which a founder shares.
 * Each is one row in Better Auth's own `verification` table, as the A2A handle and the MCP grants
 * are (AGB-p3-2, no new table), under `personal-link:<kind>:` and a SHA-256 of its code (for an
 * invite link, the one a sign-up page's visit keeps, WD18), its value naming its person and a random
 * nonce. The code itself is never stored: it is made again from the
 * nonce with a key derived from the subject key (`purposeKeyOf`, OV8), so the page can show the link
 * whenever it is asked and the rows alone cannot make it. A new link replaces the old one, which
 * stops working at once. Erased with the account (`services/erasure.ts`). Lifetimes come from the
 * caller (`webPlaces` in `config/settings.ts`), since `db/` reads no config.
 */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt, like, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { inviteCodeAlphabet, inviteCodeLength } from "@core/beta/invite";
import { purposeKeyOf } from "@shared/identity/subject-hash";
import { verification } from "../schema/auth";
import type { AuditDatabase } from "./audit/ledger";
import { inviteCodeHash } from "./beta";

/** The two kinds, and the prefix each code carries so the chat and the sign-up page can tell. */
const personalLinkKinds = { connect: "pc-", invite: "inv-" } as const;
export type PersonalLinkKind = keyof typeof personalLinkKinds;

const root = "personal-link:";
const day = 86_400_000;

const valueSchema = z.strictObject({
  userId: z.string().min(1),
  nonce: z.string().regex(/^[a-f0-9]{32}$/u),
});

/**
 * What names a link's row: an invite link by the hash a sign-up page's visit keeps of the code it
 * carried (`inviteCodeHash`, decision FI6), so the friend's own message proving their number finds
 * the link through that visit and nothing else (WD18); a link to connect by the code's SHA-256.
 */
const hashOf = (kind: PersonalLinkKind, code: string) =>
  kind === "invite"
    ? inviteCodeHash(code)
    : createHash("sha256").update(code).digest("hex");

const keyOf = (kind: PersonalLinkKind, code: string) =>
  `${root}${kind}:${hashOf(kind, code)}`;

/** The code a nonce makes for its person: the kind's prefix and twelve letters nobody misreads. */
function codeOf(kind: PersonalLinkKind, userId: string, nonce: string) {
  const bytes = createHmac("sha256", purposeKeyOf(`${root}${kind}`))
    .update(`${userId}:${nonce}`)
    .digest();
  let code: string = personalLinkKinds[kind];
  for (let index = 0; index < inviteCodeLength; index += 1) {
    code += inviteCodeAlphabet.charAt(
      (bytes[index] ?? 0) % inviteCodeAlphabet.length
    );
  }
  return code;
}

/** Whether a string is a whole code of this kind, as a message or an address may carry it. */
export function isPersonalCode(kind: PersonalLinkKind, code: string) {
  const pattern = new RegExp(
    `^${personalLinkKinds[kind]}[${inviteCodeAlphabet}]{${String(inviteCodeLength)}}$`,
    "u"
  );
  return pattern.test(code);
}

function parsed(text: string) {
  try {
    return valueSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

const ofPerson = (kind: PersonalLinkKind, userId: string) =>
  and(
    like(verification.identifier, `${root}${kind}:%`),
    sql`case when ${verification.identifier} like ${`${root}%`} then ${verification.value}::jsonb ->> 'userId' end = ${userId}`
  );

/** Their link of this kind while it lasts: the code, and until when. Nothing once it has gone. */
async function personalLinkOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly kind: PersonalLinkKind;
    readonly userId: string;
    readonly now: Date;
  }
) {
  const rows = await database
    .select()
    .from(verification)
    .where(
      and(
        ofPerson(input.kind, input.userId),
        gt(verification.expiresAt, input.now)
      )
    )
    .limit(1);
  const [row] = rows;
  const value = row === undefined ? undefined : parsed(row.value);
  if (row === undefined || value?.userId !== input.userId) return undefined;
  return {
    code: codeOf(input.kind, input.userId, value.nonce),
    until: row.expiresAt,
  };
}

/**
 * A new link of this kind for them, good for `days`, in place of any they had: the old one stops
 * working as this one is made. Returns the new code.
 */
export async function renewPersonalLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly kind: PersonalLinkKind;
    readonly userId: string;
    readonly now: Date;
    readonly days: number;
  }
) {
  const nonce = randomBytes(16).toString("hex");
  const code = codeOf(input.kind, input.userId, nonce);
  await database.transaction(async (transaction) => {
    await transaction
      .delete(verification)
      .where(ofPerson(input.kind, input.userId));
    await transaction.insert(verification).values({
      id: randomUUID(),
      identifier: keyOf(input.kind, code),
      value: JSON.stringify(valueSchema.parse({ userId: input.userId, nonce })),
      createdAt: input.now,
      expiresAt: new Date(input.now.getTime() + input.days * day),
    });
  });
  return code;
}

/** Their link where it lasts, or a new one: what a page shows. */
export async function ensurePersonalLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly kind: PersonalLinkKind;
    readonly userId: string;
    readonly now: Date;
    readonly days: number;
  }
) {
  return (
    (await personalLinkOf(database, input))?.code ??
    (await renewPersonalLink(database, input))
  );
}

/** Whose link a code is, while it lasts, read and never spent. Nothing for any other value. */
export async function personalLinkOwner<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly kind: PersonalLinkKind;
    readonly code: string;
    readonly now: Date;
  }
) {
  if (!isPersonalCode(input.kind, input.code)) return undefined;
  const [row] = await database
    .select()
    .from(verification)
    .where(
      and(
        eq(verification.identifier, keyOf(input.kind, input.code)),
        gt(verification.expiresAt, input.now)
      )
    )
    .limit(1);
  return row === undefined ? undefined : parsed(row.value)?.userId;
}

/**
 * Whose invite link a sign-up page's visit carried, by the hash the visit kept of its code, while
 * the link lasts (WD18): read and never spent, since one link places several friends. Nothing for a
 * hash of no link, a link made again since, or one run out.
 */
export async function inviteLinkOwnerByHash<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly codeHash: string; readonly now: Date }
) {
  if (!/^[a-f0-9]{64}$/u.test(input.codeHash)) return undefined;
  const [row] = await database
    .select()
    .from(verification)
    .where(
      and(
        eq(verification.identifier, `${root}invite:${input.codeHash}`),
        gt(verification.expiresAt, input.now)
      )
    )
    .limit(1);
  return row === undefined ? undefined : parsed(row.value)?.userId;
}

/**
 * Spends a link that works once (the link to connect): its row goes in the one statement that
 * finds it, so of two opens one gets its owner and the other nothing.
 */
export async function spendPersonalLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly kind: PersonalLinkKind;
    readonly code: string;
    readonly now: Date;
  }
) {
  if (!isPersonalCode(input.kind, input.code)) return undefined;
  const rows = await database
    .delete(verification)
    .where(
      and(
        eq(verification.identifier, keyOf(input.kind, input.code)),
        gt(verification.expiresAt, input.now)
      )
    )
    .returning({ value: verification.value });
  const [row] = rows;
  return row === undefined ? undefined : parsed(row.value)?.userId;
}

/** Every link of theirs, as their account is erased. */
export async function erasePersonalLinksOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string) {
  const rows = await database
    .delete(verification)
    .where(
      and(
        like(verification.identifier, `${root}%`),
        sql`case when ${verification.identifier} like ${`${root}%`} then ${verification.value}::jsonb ->> 'userId' end = ${userId}`
      )
    )
    .returning({ id: verification.id });
  return rows.length;
}
