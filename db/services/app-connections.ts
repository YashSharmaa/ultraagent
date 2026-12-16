/**
 * The rows in `schema/app-connections.ts`: links that connect one app, and the accounts the
 * connection service made for them. Every change of state is one guarded update, so of two taps,
 * two returns or two sweeps one goes through and the other finds nothing.
 *
 * The service's id for an account is sealed under the deployment's key (the one in use, then the
 * one before it while a rotation is under way), so a copy of the database alone names no account.
 * A row is never used unless it is `active`, and a row is removed only once the service has
 * answered its delete (the plan review's disconnect finding): `markAppsDeleting` comes first,
 * `removeAppRow` only after.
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
  gte,
  inArray,
  isNull,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { db } from "@db";
import { appConnectAttempts, appConnections } from "@db/schema/app-connections";
import { linkConfirmations } from "@db/schema/confirmations";
import { workDrafts, workStyleNotes } from "@db/schema/work";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { env } from "@shared/environment";

const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;

function hashOf(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// Sealing ------------------------------------------------------------------------------------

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
    { authTagLength: 16 }
  );
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(sealed, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

async function deploymentKeys() {
  const { secretEncryptionKey } = await getInstallationSecrets();
  return [secretEncryptionKey, env.SECRET_ENCRYPTION_KEY_PREVIOUS]
    .filter((key): key is string => key !== undefined && key !== "")
    .map((key) => Buffer.from(key, "base64"));
}

const accountAad = (id: string) => `app-account\u0000${id}`;
const shownAad = (id: string) => `app-shown\u0000${id}`;

async function sealUnder(aad: string, value: string) {
  const [current] = await deploymentKeys();
  if (!current) throw new Error("No deployment key is set.");
  return seal(current, aad, value);
}

async function openSealed(aad: string, value: string) {
  for (const key of await deploymentKeys()) {
    try {
      return unseal(key, aad, value);
    } catch {
      // Not under this key: the next one, if there is one.
    }
  }
  throw new Error("No deployment key opens this value.");
}

type Row = typeof appConnections.$inferSelect;

/** A row as the rest of the code sees it: the account opened, the seals gone. */
async function openedRow(row: Row) {
  return {
    id: row.id,
    userId: row.userId,
    ownerRef: row.ownerRef,
    subjectHash: row.subjectHash,
    market: row.market,
    app: row.app,
    connectKind: row.connectKind,
    state: row.state,
    accountId: await openSealed(accountAad(row.id), row.sealedAccount),
    shownAs:
      row.sealedShownAs === null
        ? undefined
        : await openSealed(shownAad(row.id), row.sealedShownAs).catch(
            () => undefined
          ),
    deleteAskedAt: row.deleteAskedAt,
    deleteAttempts: row.deleteAttempts,
    // When it was connected and first read (OLK23), so a read past its first asks nothing more.
    activatedAt: row.activatedAt,
    firstReadAt: row.firstReadAt,
  };
}

export type AppConnectionRow = Awaited<ReturnType<typeof openedRow>>;

// Links --------------------------------------------------------------------------------------

/** The token goes to the person and nowhere else. Its hash is what is kept. */
export async function createAppAttempt(input: {
  readonly userId: string;
  readonly subjectHash: string;
  readonly market: string;
  readonly app: string;
  readonly connectKind: string;
  readonly now: number;
  readonly minutes: number;
}) {
  const token = randomBytes(32).toString("base64url");
  await db.insert(appConnectAttempts).values({
    linkHash: hashOf(token),
    userId: input.userId,
    subjectHash: input.subjectHash,
    market: input.market,
    app: input.app,
    connectKind: input.connectKind,
    expiresAt: new Date(input.now + input.minutes * 60_000),
  });
  return { token, minutes: input.minutes };
}

const attemptFields = {
  userId: appConnectAttempts.userId,
  subjectHash: appConnectAttempts.subjectHash,
  market: appConnectAttempts.market,
  app: appConnectAttempts.app,
  connectKind: appConnectAttempts.connectKind,
};

/**
 * A link that can still be opened, within its time (decision OIB2): one never pressed, or one for
 * an app signed in at its vendor whose sign-in has not come back. A sign-in back from the service
 * clears its browser's cookie (`takeHeldByCookie`), so a row of theirs for that app made since the
 * link with no cookie, held for its code or active, means it has; a key app's link is spent by its
 * form, once.
 */
const appLinkStillOpens = (now: Date) =>
  and(
    gt(appConnectAttempts.expiresAt, now),
    or(
      isNull(appConnectAttempts.openedAt),
      and(
        ne(appConnectAttempts.connectKind, "key"),
        notExists(
          db
            .select({ one: sql`1` })
            .from(appConnections)
            .where(
              and(
                eq(appConnections.userId, appConnectAttempts.userId),
                eq(appConnections.app, appConnectAttempts.app),
                isNull(appConnections.cookieHash),
                inArray(appConnections.state, ["held", "active"]),
                gte(appConnections.createdAt, appConnectAttempts.createdAt)
              )
            )
        )
      )
    )
  );

/**
 * Whose link this is and which app it connects, without spending it: a link preview reads this.
 * An app's sign-in link pressed in a browser where it could not sign in still answers, within its
 * time, until a sign-in on it comes back (OIB2).
 */
export async function appAttemptOwner(token: string, now: Date) {
  if (!tokenPattern.test(token)) return undefined;
  const [row] = await db
    .select(attemptFields)
    .from(appConnectAttempts)
    .where(
      and(
        eq(appConnectAttempts.linkHash, hashOf(token)),
        appLinkStillOpens(now)
      )
    )
    .limit(1);
  return row;
}

/**
 * The press. A key app's link is spent by it, once; an app signed in at its vendor opens again
 * within its time until a sign-in on it comes back (decision OIB2), and each press holds its own
 * account under its own browser's cookie, so only the browser that pressed can finish, and what it
 * holds waits for the code from the owner's chat. Undefined means the link is no good, for any
 * reason.
 */
export async function spendAppAttempt(token: string, now: Date) {
  if (!tokenPattern.test(token)) return undefined;
  const [row] = await db
    .update(appConnectAttempts)
    .set({ openedAt: now })
    .where(
      and(
        eq(appConnectAttempts.linkHash, hashOf(token)),
        appLinkStillOpens(now)
      )
    )
    .returning(attemptFields);
  return row;
}

/** Who their newest link for this app was made for, so a fresh one is made the same (OIB3). */
export async function newestAppAttemptOf(userId: string, app: string) {
  const [row] = await db
    .select(attemptFields)
    .from(appConnectAttempts)
    .where(
      and(
        eq(appConnectAttempts.userId, userId),
        eq(appConnectAttempts.app, app)
      )
    )
    .orderBy(desc(appConnectAttempts.createdAt))
    .limit(1);
  return row;
}

/** Links past their time, spent or not, for the sweep. */
export async function purgeAppAttempts(now: Date) {
  const rows = await db
    .delete(appConnectAttempts)
    .where(lte(appConnectAttempts.expiresAt, now))
    .returning({ linkHash: appConnectAttempts.linkHash });
  return rows.length;
}

// Accounts -----------------------------------------------------------------------------------

/**
 * An account the service just made, held: usable by nothing until the code from the owner's chat
 * arrives. `cookieHash` ties a sign-in that leaves for the vendor to the browser that started it.
 */
export async function holdAppAccount(input: {
  readonly userId: string;
  readonly ownerRef: string;
  readonly subjectHash: string;
  readonly market: string;
  readonly app: string;
  readonly connectKind: string;
  readonly accountId: string;
  readonly cookie?: string | undefined;
  readonly holdUntil: Date;
}) {
  const id = randomUUID();
  await db.insert(appConnections).values({
    id,
    userId: input.userId,
    ownerRef: input.ownerRef,
    subjectHash: input.subjectHash,
    market: input.market,
    app: input.app,
    sealedAccount: await sealUnder(accountAad(id), input.accountId),
    connectKind: input.connectKind,
    state: "held",
    cookieHash: input.cookie === undefined ? null : hashOf(input.cookie),
    holdUntil: input.holdUntil,
  });
  return id;
}

/**
 * The held sign-in a browser's cookie names, while it waits for the service's return: taken once
 * (the cookie's hash is cleared in the same update), so a second return with it finds nothing.
 */
export async function takeHeldByCookie(cookie: string, now: Date) {
  if (!tokenPattern.test(cookie)) return undefined;
  const [row] = await db
    .update(appConnections)
    .set({ cookieHash: null })
    .where(
      and(
        eq(appConnections.cookieHash, hashOf(cookie)),
        eq(appConnections.state, "held"),
        gt(appConnections.holdUntil, now)
      )
    )
    .returning();
  return row === undefined ? undefined : openedRow(row);
}

/** Until when a held row waits for its code, from the moment the service's sign-in finished. */
export async function extendHold(id: string, holdUntil: Date) {
  await db
    .update(appConnections)
    .set({ holdUntil })
    .where(and(eq(appConnections.id, id), eq(appConnections.state, "held")));
}

/** The code arrived from the owner's chat in time: the held account is theirs to use. */
export async function activateAppAccount(input: {
  readonly id: string;
  readonly userId: string;
  readonly now: Date;
}) {
  const [row] = await db
    .update(appConnections)
    .set({ state: "active", activatedAt: input.now, holdUntil: null })
    .where(
      and(
        eq(appConnections.id, input.id),
        eq(appConnections.userId, input.userId),
        eq(appConnections.state, "held"),
        gt(appConnections.holdUntil, input.now)
      )
    )
    .returning();
  // The code's own row has done its work, and goes at once.
  await db
    .delete(linkConfirmations)
    .where(
      and(eq(linkConfirmations.id, input.id), eq(linkConfirmations.kind, "app"))
    );
  return row === undefined ? undefined : openedRow(row);
}

/** The name the app shows for the account, sealed, for the person's own screens. */
export async function noteShownAs(id: string, shownAs: string) {
  await db
    .update(appConnections)
    .set({ sealedShownAs: await sealUnder(shownAad(id), shownAs) })
    .where(eq(appConnections.id, id));
}

/**
 * The name the app showed for a held account of theirs, for the chat's step-left line (decision
 * CK7): their own row only, while it is held; undefined where the app named none.
 */
export async function heldShownAs(userId: string, id: string) {
  const [row] = await db
    .select()
    .from(appConnections)
    .where(
      and(
        eq(appConnections.id, id),
        eq(appConnections.userId, userId),
        eq(appConnections.state, "held")
      )
    )
    .limit(1);
  return row === undefined ? undefined : (await openedRow(row)).shownAs;
}

/** The one account a person may use at an app, and only while it is `active`. */
export async function activeAppAccount(userId: string, app: string) {
  const [row] = await db
    .select()
    .from(appConnections)
    .where(
      and(
        eq(appConnections.userId, userId),
        eq(appConnections.app, app),
        eq(appConnections.state, "active")
      )
    )
    .limit(1);
  return row === undefined ? undefined : openedRow(row);
}

/**
 * Their account at an app that still stands, in use or waiting to be connected again, by its id
 * alone: what the mail desk's copies kept through it hang off (OLK27). One held for its code, or
 * going, is no connection yet or any more.
 */
export async function standingAppAccountId(userId: string, app: string) {
  const [row] = await db
    .select({ id: appConnections.id })
    .from(appConnections)
    .where(
      and(
        eq(appConnections.userId, userId),
        eq(appConnections.app, app),
        inArray(appConnections.state, ["active", "reconnect"])
      )
    )
    .limit(1);
  return row?.id;
}

/** Every row of theirs, whatever its state, for their account page and for forgetting. */
export async function appRowsOf(userId: string) {
  const rows = await db
    .select()
    .from(appConnections)
    .where(eq(appConnections.userId, userId));
  return Promise.all(rows.map(openedRow));
}

/**
 * Decision 25's check, once per connection (OLK9): their active row at this app, claimed in one
 * guarded update, so of two first reads only one asks. False when it was asked already, or there
 * is no active row.
 */
export async function claimAppWorkInboxCheck(userId: string, app: string) {
  const rows = await db
    .update(appConnections)
    .set({ workInboxCheckedAt: new Date() })
    .where(
      and(
        eq(appConnections.userId, userId),
        eq(appConnections.app, app),
        eq(appConnections.state, "active"),
        isNull(appConnections.workInboxCheckedAt)
      )
    )
    .returning({ id: appConnections.id });
  return rows.length > 0;
}

/**
 * An app's first read after connecting (OLK23): its row, connected less than `withinMs` ago and not
 * read since, claimed in one guarded update whatever the read came to, so of two first reads one
 * counts, and no later read ever does. Its app and market, codes alone, or undefined when this was
 * not the first read, or that day has passed.
 */
export async function claimFirstRead(input: {
  readonly id: string;
  readonly now: Date;
  readonly withinMs: number;
}) {
  const [row] = await db
    .update(appConnections)
    .set({ firstReadAt: input.now })
    .where(
      and(
        eq(appConnections.id, input.id),
        isNull(appConnections.firstReadAt),
        gt(
          appConnections.activatedAt,
          new Date(input.now.getTime() - input.withinMs)
        )
      )
    )
    .returning({ app: appConnections.app, market: appConnections.market });
  return row;
}

/** A check that could not be read is asked again on a later read (OLK9). */
export async function releaseAppWorkInboxCheck(userId: string, app: string) {
  await db
    .update(appConnections)
    .set({ workInboxCheckedAt: null })
    .where(
      and(
        eq(appConnections.userId, userId),
        eq(appConnections.app, app),
        ne(appConnections.state, "deleting")
      )
    );
}

/** The service said the sign-in no longer works: only connecting again helps. */
export async function markAppReconnect(userId: string, app: string) {
  await db
    .update(appConnections)
    .set({ state: "reconnect" })
    .where(
      and(
        eq(appConnections.userId, userId),
        eq(appConnections.app, app),
        eq(appConnections.state, "active")
      )
    );
}

/**
 * Asked to go: every row of theirs at that app (or at every app), held or in use, becomes
 * `deleting` in one update, so nothing can use it from here on. Rows already going stay as they
 * are and are returned too, so a second ask tries the delete again.
 *
 * What the mail desk kept through one of them (our copy of a draft saved in that mailbox, the style
 * note learnt from it, OLK27) goes in the same step, as it goes with a grant of ours: the row stays
 * here until the service has answered its delete, and nothing waits on that. A connect that clears
 * the account it replaces takes them too, since the account they came from is what goes.
 */
export async function markAppsDeleting(input: {
  readonly userId: string;
  readonly app?: string | undefined;
  readonly now: Date;
}) {
  const whose = eq(appConnections.userId, input.userId);
  const where =
    input.app === undefined
      ? whose
      : and(whose, eq(appConnections.app, input.app));
  const rows = await db.transaction(async (tx) => {
    const marked = await tx
      .update(appConnections)
      .set({
        state: "deleting",
        cookieHash: null,
        subjectHash: null,
        deleteAskedAt: sql`coalesce(${appConnections.deleteAskedAt}, ${input.now.toISOString()}::timestamptz)`,
        nextTryAt: input.now,
      })
      .where(where)
      .returning();
    const ids = marked.map((row) => row.id);
    if (ids.length > 0) {
      await tx
        .delete(workDrafts)
        .where(inArray(workDrafts.appConnectionId, ids));
      await tx
        .delete(workStyleNotes)
        .where(inArray(workStyleNotes.appConnectionId, ids));
    }
    return marked;
  });
  return Promise.all(rows.map(openedRow));
}

/** The service answered the delete (gone, or never there): the row goes now, and only now. */
export async function removeAppRow(id: string) {
  await db
    .delete(appConnections)
    .where(
      and(eq(appConnections.id, id), eq(appConnections.state, "deleting"))
    );
}

/** The delete did not get an answer: tried again later, on a doubling wait. */
export async function noteDeleteFailed(input: {
  readonly id: string;
  /** How many tries had failed before this one. */
  readonly attempts: number;
  readonly now: Date;
  readonly baseMs: number;
  readonly mostMs: number;
}) {
  const waitMs = Math.min(
    input.mostMs,
    input.baseMs * 2 ** Math.min(input.attempts, 30)
  );
  await db
    .update(appConnections)
    .set({
      deleteAttempts: input.attempts + 1,
      nextTryAt: new Date(input.now.getTime() + waitMs),
    })
    .where(
      and(eq(appConnections.id, input.id), eq(appConnections.state, "deleting"))
    );
}

/**
 * Held rows whose time has passed, made `deleting` in one update: a connect whose code never came
 * within its hold (OLK23). Each one's app and market, codes alone, for the operators' count.
 */
export async function endUnfinishedConnects(now: Date) {
  return db
    .update(appConnections)
    .set({
      state: "deleting",
      cookieHash: null,
      subjectHash: null,
      deleteAskedAt: now,
      nextTryAt: now,
    })
    .where(
      and(eq(appConnections.state, "held"), lte(appConnections.holdUntil, now))
    )
    .returning({ app: appConnections.app, market: appConnections.market });
}

/**
 * What the sweep finishes: every `deleting` row that is due, oldest ask first, once the held rows
 * whose time has passed are among them (`endUnfinishedConnects`).
 */
export async function dueForDelete(now: Date, limit: number) {
  const rows = await db
    .select()
    .from(appConnections)
    .where(
      and(
        eq(appConnections.state, "deleting"),
        or(isNull(appConnections.nextTryAt), lte(appConnections.nextTryAt, now))
      )
    )
    .orderBy(appConnections.deleteAskedAt)
    .limit(limit);
  return Promise.all(
    rows.map(async (row) =>
      openedRow(row).catch(() => ({ unopenable: row.id }) as const)
    )
  );
}

/** Rows asked to go longer ago than `olderThanMs` and still here: what the report names. */
export async function deletingSince(now: Date, olderThanMs: number) {
  const rows = await db
    .select({ id: appConnections.id, app: appConnections.app })
    .from(appConnections)
    .where(
      and(
        eq(appConnections.state, "deleting"),
        lte(appConnections.deleteAskedAt, new Date(now.getTime() - olderThanMs))
      )
    );
  return rows;
}

/** The opaque ids the service knows them by, from every row of theirs, whatever its state. */
export async function ownerRefsOf(userId: string) {
  const rows = await db
    .selectDistinct({ ownerRef: appConnections.ownerRef })
    .from(appConnections)
    .where(eq(appConnections.userId, userId));
  return rows.map(({ ownerRef }) => ownerRef);
}

/** After the service confirmed everything under their owner ids is gone, their rows go too. */
export async function removeAllAppRowsOf(userId: string) {
  const rows = await db
    .delete(appConnections)
    .where(eq(appConnections.userId, userId))
    .returning({ id: appConnections.id });
  await db
    .delete(appConnectAttempts)
    .where(eq(appConnectAttempts.userId, userId));
  return rows.length;
}

/** Rows of theirs in any state but `deleting`, by app: what the account page shows. */
export async function appStatesOf(userId: string) {
  const rows = await db
    .select({ app: appConnections.app, state: appConnections.state })
    .from(appConnections)
    .where(
      and(
        eq(appConnections.userId, userId),
        ne(appConnections.state, "deleting")
      )
    );
  return new Map(rows.map(({ app, state }) => [app, state]));
}
