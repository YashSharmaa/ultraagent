/**
 * The Mini App's rows (`schema/app.ts`, wave 9, 9D): one-time links and the sessions they open,
 * each chat's menu button, and deletions asked for from the app. A token is kept only as its
 * hash, a link is good once, and a session is good for its thirty minutes from the moment it
 * opened. It takes its database handle, as the other operator services do.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  ne,
  notInArray,
  notLike,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { appLinkMs, appSessionMs, appTokenPattern } from "@core/app/model";
import type { DeletionScope, VendorStep } from "@core/app/model";
import {
  appAsks,
  appDeletions,
  appLinks,
  appMenuButtons,
  appSessions,
} from "../schema/app";
import type { appOpenings } from "../schema/app";
import { linkConfirmations } from "../schema/confirmations";
import { connectorAccounts } from "../schema/connectors";
import { madeFiles } from "../schema/files";
import { conversations } from "../schema/messaging";
import type { AuditDatabase } from "./audit/ledger";
import { holdOnEverything } from "./audit/retention";

type Opening = (typeof appOpenings)[number];

function tokenHash(token: string) {
  return createHash("sha256").update(`app\u0000${token}`).digest("hex");
}

function newToken() {
  return randomBytes(32).toString("base64url");
}

// One-time links ---------------------------------------------------------------------------------

/**
 * A link to the app for one person, which goes to their own chat and nowhere else: whoever calls
 * this sends it there directly, because a model that has read it could be talked into repeating it.
 */
export async function mintAppLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly channel: string;
    readonly externalId: string;
    readonly market: string;
    readonly opening: string;
    readonly now: number;
  }
) {
  const token = newToken();
  await database.insert(appLinks).values({
    tokenHash: tokenHash(token),
    userId: input.userId,
    channel: input.channel,
    externalId: input.externalId,
    market: input.market,
    opening: input.opening,
    expiresAt: new Date(input.now + appLinkMs),
  });
  return { token, minutes: appLinkMs / 60_000 };
}

/**
 * Good once, inside its time. Of two presses, one gets in and the other finds it gone. Given whose
 * chat account opened it, a press from anyone else spends nothing, so a forwarded link that a
 * stranger opens inside Telegram still works for its owner.
 */
export async function claimAppLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  token: string,
  now: Date,
  openedBy?: { readonly channel: string; readonly externalId: string }
) {
  if (!appTokenPattern.test(token)) return undefined;
  const [row] = await database
    .update(appLinks)
    .set({ usedAt: now })
    .where(
      and(
        eq(appLinks.tokenHash, tokenHash(token)),
        isNull(appLinks.usedAt),
        gt(appLinks.expiresAt, now),
        openedBy === undefined
          ? undefined
          : and(
              eq(appLinks.channel, openedBy.channel),
              eq(appLinks.externalId, openedBy.externalId)
            )
      )
    )
    .returning();
  return row;
}

// Sessions ---------------------------------------------------------------------------------------

/**
 * An open app for one person. `menu` and `link` open at once, from Telegram's signed opening;
 * `code` opens nothing until the code its page shows comes back from their own chat.
 */
export async function openAppSession<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly channel: string;
    readonly externalId: string;
    readonly subjectHash: string;
    readonly market: string;
    readonly via: Opening;
    readonly opening?: string | undefined;
    readonly now: number;
  }
) {
  const token = newToken();
  const [row] = await database
    .insert(appSessions)
    .values({
      tokenHash: tokenHash(token),
      userId: input.userId,
      channel: input.channel,
      externalId: input.externalId,
      subjectHash: input.subjectHash,
      market: input.market,
      via: input.via,
      opening: input.opening ?? null,
      confirmedAt: input.via === "code" ? null : new Date(input.now),
      expiresAt: new Date(input.now + appSessionMs),
    })
    .returning({ id: appSessions.id, expiresAt: appSessions.expiresAt });
  if (!row) throw new Error("The session could not be kept.");
  return { token, id: row.id, expiresAt: row.expiresAt };
}

/**
 * The session a token holds, while it lasts. One waiting on its code is confirmed here the moment
 * the code's own row says it came back from their chat, so the page needs nothing else.
 */
export async function readAppSession<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, token: string, now: Date) {
  if (!appTokenPattern.test(token)) return undefined;
  const [row] = await database
    .select()
    .from(appSessions)
    .where(
      and(
        eq(appSessions.tokenHash, tokenHash(token)),
        gt(appSessions.expiresAt, now)
      )
    )
    .limit(1);
  if (!row) return undefined;
  if (row.confirmedAt !== null) return { row, confirmed: true } as const;
  const [code] = await database
    .select({ confirmedAt: linkConfirmations.confirmedAt })
    .from(linkConfirmations)
    .where(
      and(
        eq(linkConfirmations.id, row.id),
        eq(linkConfirmations.userId, row.userId)
      )
    )
    .limit(1);
  if (!code?.confirmedAt) return { row, confirmed: false } as const;
  const [confirmed] = await database
    .update(appSessions)
    .set({ confirmedAt: code.confirmedAt })
    .where(eq(appSessions.id, row.id))
    .returning();
  return { row: confirmed ?? row, confirmed: true } as const;
}

/** Closed from the page itself, or by a deletion: it opens nothing again. */
export async function closeAppSessions<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly token?: string | undefined }
) {
  const rows = await database
    .delete(appSessions)
    .where(
      input.token === undefined
        ? eq(appSessions.userId, input.userId)
        : and(
            eq(appSessions.userId, input.userId),
            eq(appSessions.tokenHash, tokenHash(input.token))
          )
    )
    .returning({ id: appSessions.id });
  return rows.length;
}

/** Links and sessions past their time, and the code rows they held, for the retention job. */
export async function purgeEndedApp<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const links = await database
    .delete(appLinks)
    .where(lte(appLinks.expiresAt, now))
    .returning({ id: appLinks.tokenHash });
  const sessions = await database
    .delete(appSessions)
    .where(lte(appSessions.expiresAt, now))
    .returning({ id: appSessions.id });
  if (sessions.length > 0) {
    await database.delete(linkConfirmations).where(
      inArray(
        linkConfirmations.id,
        sessions.map(({ id }) => id)
      )
    );
  }
  const asks = await database
    .delete(appAsks)
    .where(lte(appAsks.askedAt, new Date(now.getTime() - 2 * 60 * 60_000)))
    .returning({ id: appAsks.id });
  const deletions = await database
    .delete(appDeletions)
    .where(
      lte(
        appDeletions.requestedAt,
        new Date(now.getTime() - 731 * 24 * 60 * 60_000)
      )
    )
    .returning({ id: appDeletions.id });
  return links.length + sessions.length + asks.length + deletions.length;
}

// The menu button ------------------------------------------------------------------------------

/**
 * Telegram's direct chats in markets with the app on whose menu button does not open the app at
 * this address yet: a private chat's id is the person's own and positive, a group's negative. A
 * chat whose button Telegram refused is left until the address changes. A few at a time.
 */
export async function chatsWantingMenu<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly origin: string;
    readonly markets: readonly string[];
    readonly limit: number;
  }
) {
  if (input.markets.length === 0) return [];
  return database
    .select({
      id: conversations.id,
      providerConversationId: conversations.providerConversationId,
      deliveryHint: conversations.deliveryHint,
      userId: conversations.userId,
      market: conversations.market,
    })
    .from(conversations)
    .leftJoin(
      appMenuButtons,
      eq(appMenuButtons.conversationId, conversations.id)
    )
    .where(
      and(
        eq(conversations.channel, "telegram"),
        inArray(conversations.market, [...input.markets]),
        notLike(conversations.providerConversationId, "closed:%"),
        notLike(conversations.providerConversationId, "-%"),
        or(
          isNull(appMenuButtons.conversationId),
          isNull(appMenuButtons.origin),
          ne(appMenuButtons.origin, input.origin),
          eq(appMenuButtons.state, "reset")
        )
      )
    )
    .orderBy(desc(conversations.createdAt))
    .limit(input.limit);
}

/** Chats whose button opens the app in a market where it is now off, to put back as they were. */
export async function chatsWithMenuOff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly markets: readonly string[]; readonly limit: number }
) {
  return database
    .select({
      id: conversations.id,
      providerConversationId: conversations.providerConversationId,
      deliveryHint: conversations.deliveryHint,
      userId: conversations.userId,
      market: conversations.market,
    })
    .from(appMenuButtons)
    .innerJoin(
      conversations,
      eq(conversations.id, appMenuButtons.conversationId)
    )
    .where(
      and(
        eq(appMenuButtons.state, "set"),
        input.markets.length === 0
          ? undefined
          : notInArray(conversations.market, [...input.markets])
      )
    )
    .limit(input.limit);
}

export async function saveMenuButton<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly market: string;
    readonly origin: string | undefined;
    readonly state: (typeof appMenuButtons.$inferInsert)["state"];
    readonly now: Date;
  }
) {
  await database
    .insert(appMenuButtons)
    .values({
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      origin: input.origin ?? null,
      state: input.state,
      setAt: input.now,
    })
    .onConflictDoUpdate({
      target: appMenuButtons.conversationId,
      set: {
        origin: input.origin ?? null,
        state: input.state,
        market: input.market,
        setAt: input.now,
      },
    });
}

export async function menuButtonOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select()
    .from(appMenuButtons)
    .where(eq(appMenuButtons.conversationId, conversationId))
    .limit(1);
  return row;
}

// Connections ------------------------------------------------------------------------------------

/**
 * What their connection screen shows of each account: the kind, their own name for it, what it
 * allows, whether it still works and since when. Never a sealed token, and never an address: none
 * is kept. The whole row is read and only these leave here, so a column the accounts' own builder
 * renames (9E, WA3) never breaks the screen.
 */
export async function connectorAccountsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  const rows = await database
    .select()
    .from(connectorAccounts)
    .where(eq(connectorAccounts.userId, userId))
    .orderBy(connectorAccounts.createdAt);
  // A further account's row is keyed `google#work`; it is shown under its provider by the name
  // they gave it (9E, WA3). Not through `connectors.ts`, which opens the database on import, and
  // the retention queries that load this file run with none (`ctl doctor --file-only`).
  return rows.map((row) => ({
    provider: row.provider.split("#")[0] ?? row.provider,
    account: row.account,
    abilities: row.abilities,
    status: row.status,
    organizationDomain: row.organizationDomain,
    createdAt: row.createdAt,
  }));
}

// Approvals --------------------------------------------------------------------------------------

/** An approval asked in their chat, by the session waiting on it: ids only (AP5). */
export async function noteAsk<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly sessionId: string;
    readonly interactionId: string;
    readonly turnKey: string;
    readonly at: Date;
  }
) {
  await database
    .insert(appAsks)
    .values({
      conversationId: input.conversationId,
      userId: input.userId,
      sessionId: input.sessionId,
      interactionId: input.interactionId,
      turnKey: input.turnKey,
      askedAt: input.at,
    })
    .onConflictDoNothing();
}

const askColumns = {
  id: appAsks.id,
  conversationId: appAsks.conversationId,
  userId: appAsks.userId,
  sessionId: appAsks.sessionId,
  interactionId: appAsks.interactionId,
  turnKey: appAsks.turnKey,
  askedAt: appAsks.askedAt,
  channel: conversations.channel,
  providerConversationId: conversations.providerConversationId,
  deliveryHint: conversations.deliveryHint,
  market: conversations.market,
};

/** The approvals their own chats asked lately, newest first. Whether each is open is the session's. */
export async function asksSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly since: Date;
    readonly limit: number;
  }
) {
  return database
    .select(askColumns)
    .from(appAsks)
    .innerJoin(conversations, eq(conversations.id, appAsks.conversationId))
    .where(
      and(
        eq(appAsks.userId, input.userId),
        eq(conversations.userId, input.userId),
        gt(appAsks.askedAt, input.since)
      )
    )
    .orderBy(desc(appAsks.askedAt))
    .limit(input.limit);
}

/** One of those, by its own id, and only if it is theirs. */
export async function askOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly id: string }
) {
  const [row] = await database
    .select(askColumns)
    .from(appAsks)
    .innerJoin(conversations, eq(conversations.id, appAsks.conversationId))
    .where(
      and(
        eq(appAsks.id, input.id),
        eq(appAsks.userId, input.userId),
        eq(conversations.userId, input.userId)
      )
    )
    .limit(1);
  return row;
}

// Pages ------------------------------------------------------------------------------------------

/** One of their live pages, by its id, wherever it was made for them, for the viewer and editor. */
export async function pageOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly id: string; readonly now: Date }
) {
  const [row] = await database
    .select()
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.id, input.id),
        eq(madeFiles.userId, input.userId),
        eq(madeFiles.kind, "page"),
        gt(madeFiles.expiresAt, input.now),
        isNull(madeFiles.forgottenAt)
      )
    )
    .limit(1);
  return row;
}

/** Their live pages from every chat of theirs, newest first, with no word but each title. */
export async function pagesOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly now: Date; readonly limit: number }
) {
  return database
    .select({
      id: madeFiles.id,
      title: madeFiles.title,
      name: madeFiles.name,
      format: madeFiles.format,
      createdAt: madeFiles.createdAt,
      expiresAt: madeFiles.expiresAt,
      shared: sql<boolean>`${madeFiles.shareTokenHash} is not null`,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.userId, input.userId),
        eq(madeFiles.kind, "page"),
        gt(madeFiles.expiresAt, input.now),
        isNull(madeFiles.forgottenAt)
      )
    )
    .orderBy(desc(madeFiles.createdAt))
    .limit(input.limit);
}

/** A page's new title, after an edit from the app; its words are in the blob store. */
export async function retitlePage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly id: string;
    readonly title: string;
  }
) {
  await database
    .update(madeFiles)
    .set({ title: input.title })
    .where(and(eq(madeFiles.id, input.id), eq(madeFiles.userId, input.userId)));
}

// Deletions --------------------------------------------------------------------------------------

export async function startAppDeletion<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly subjectHash: string;
    readonly market: string;
    readonly scope: DeletionScope;
    readonly provider: string;
    readonly account?: string | undefined;
    readonly now: Date;
  }
) {
  const [row] = await database
    .insert(appDeletions)
    .values({
      userId: input.userId,
      subjectHash: input.subjectHash,
      market: input.market,
      scope: input.scope,
      provider: input.provider,
      account: input.account ?? null,
      requestedAt: input.now,
    })
    .returning({ id: appDeletions.id });
  if (!row) throw new Error("The deletion could not be kept.");
  return row.id;
}

export async function finishAppDeletion<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly deletedHereAt: Date;
    /** `unread`: the hold could not be read, so the copies were kept and it is no hold (120). */
    readonly held: boolean | "unread";
    readonly vendorStep?: VendorStep | undefined;
    readonly counts: Readonly<Record<string, number>>;
  }
) {
  await database
    .update(appDeletions)
    .set({
      deletedHereAt: input.deletedHereAt,
      held: input.held === "unread" ? "unread" : input.held ? "yes" : "no",
      vendorStep: input.vendorStep ?? null,
      vendorAt: input.vendorStep === undefined ? null : input.deletedHereAt,
      counts: input.counts,
    })
    .where(eq(appDeletions.id, input.id));
}

/**
 * Deletions a legal hold kept, or kept because the hold could not be read, a few a sweep: the
 * sweep reads the hold again and deletes what it kept once none covers it (finding 120). The ones
 * read longest ago come first, so a row released later is reached however many stay held before
 * it (S2); a row never read since 0072 has no time and sorts first, then the oldest request.
 * While a hold on everything stands, none could go, so none is read.
 *
 * A row the code before 0071 wrote as `yes` may mean that its hold could not be read (that code
 * read a failed read as a hold). It cannot be told from a real hold, and is taken for one: it
 * runs once a read says no hold covers the person, bounded to its own request's time like every
 * other row (`deleteReleasedCopies`).
 */
export async function heldAppDeletions<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, limit: number) {
  if (await holdOnEverything(database)) return [];
  return database
    .select()
    .from(appDeletions)
    .where(inArray(appDeletions.held, ["yes", "unread"]))
    .orderBy(
      sql`${appDeletions.heldReadAt} ASC NULLS FIRST`,
      asc(appDeletions.requestedAt)
    )
    .limit(limit);
}

/** A held deletion the sweep read and could not run yet: it goes to the back of the next ones. */
export async function noteHeldAppDeletionRead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string, at: Date) {
  await database
    .update(appDeletions)
    .set({ heldReadAt: at })
    .where(eq(appDeletions.id, id));
}

/**
 * A held deletion that has now run: no longer held, deleted here now, its counts with what went,
 * and for a disconnect its sessions owed an end again, since they held what the account gave.
 */
export async function releaseAppDeletion<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly scope: DeletionScope;
    readonly deletedHereAt: Date;
    readonly counts: Readonly<Record<string, number>>;
  }
) {
  const released = {
    held: "no" as const,
    deletedHereAt: input.deletedHereAt,
    counts: input.counts,
  };
  await database
    .update(appDeletions)
    .set(
      input.scope === "disconnect"
        ? { ...released, sessionsEndedAt: null }
        : released
    )
    .where(eq(appDeletions.id, input.id));
}

/** Their deletions, newest first, for the timeline on the privacy screen. */
export async function appDeletionsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly limit: number }
) {
  return database
    .select()
    .from(appDeletions)
    .where(eq(appDeletions.userId, input.userId))
    .orderBy(desc(appDeletions.requestedAt))
    .limit(input.limit);
}
