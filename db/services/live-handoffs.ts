/**
 * Live links (`schema/live-handoffs.ts`, decision BW12): minted by server code and sent to the
 * person directly, claimed once by a guarded update, moved only from an open state, and settled
 * once. A link preview fetches every link it sees, so nothing here runs on a GET. Only hashes of
 * the token and of the device key are kept. It takes its database handle, as `web-grants` does.
 */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { browserSessions } from "../schema/browser";
import { liveHandoffs } from "../schema/live-handoffs";
import type { AuditDatabase } from "./audit/ledger";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

export type LiveHandoffRow = typeof liveHandoffs.$inferSelect;
type LiveHandoffState = LiveHandoffRow["state"];

/** What a token or a device key looks like, so a bad one is turned away with no query. */
const keyPattern = /^[A-Za-z0-9_-]{43}$/u;
const openStates = ["offered", "opened"] as const;

/** The fixed chat lines a link may have, each at most once. */
export const liveSaid = {
  expired: 1,
  timeLeft: 2,
  stillThere: 4,
  pickUp: 8,
  opened: 16,
  ended: 32,
} as const;

function hashOf(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function newKey() {
  return randomBytes(32).toString("base64url");
}

/** Settled rows are kept this long, for the person's own record, and then purged. */
const keepSettledMs = 30 * 24 * 60 * 60_000;

/**
 * A new link. The token goes to the person and nowhere else: whoever calls this sends it to them
 * directly, because a model that has read it could be talked into repeating it. One open link per
 * question: asking again for the same question gives the same row a new token.
 */
export async function mintLiveHandoff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly workspaceId: string;
    readonly browserSessionId: string;
    readonly taskId: string;
    readonly interactionId: string;
    readonly conversationId: string;
    readonly channel: string;
    readonly market: string;
    readonly reason: LiveHandoffRow["reason"];
    readonly now: number;
    readonly linkMs: number;
    readonly traceId?: string | undefined;
  }
) {
  const token = newKey();
  const [already] = await database
    .select({ id: liveHandoffs.id })
    .from(liveHandoffs)
    .where(
      and(
        eq(liveHandoffs.taskId, input.taskId),
        eq(liveHandoffs.interactionId, input.interactionId),
        inArray(liveHandoffs.state, openStates)
      )
    )
    .limit(1);
  if (already) {
    await database
      .update(liveHandoffs)
      .set({ tokenHash: hashOf(token) })
      .where(eq(liveHandoffs.id, already.id));
    return { id: already.id, token };
  }
  const [row] = await database
    .insert(liveHandoffs)
    .values({
      tokenHash: hashOf(token),
      userId: input.userId,
      workspaceId: input.workspaceId,
      browserSessionId: input.browserSessionId,
      taskId: input.taskId,
      interactionId: input.interactionId,
      conversationId: input.conversationId,
      channel: input.channel,
      market: input.market,
      reason: input.reason,
      linkExpiresAt: new Date(input.now + input.linkMs),
      traceId: input.traceId,
    })
    .returning({ id: liveHandoffs.id });
  if (!row) throw new Error("The live link did not stick.");
  return { id: row.id, token };
}

/** The row a token names, while it is open. For the open step only, never for a GET. */
export async function liveHandoffForToken<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, token: string) {
  if (!keyPattern.test(token)) return undefined;
  const [row] = await database
    .select()
    .from(liveHandoffs)
    .where(
      and(
        eq(liveHandoffs.tokenHash, hashOf(token)),
        inArray(liveHandoffs.state, openStates)
      )
    )
    .limit(1);
  return row;
}

export type LiveClaim =
  | {
      readonly kind: "opened" | "moved";
      readonly row: LiveHandoffRow;
      readonly deviceKey: string;
    }
  | { readonly kind: "refused" };

/**
 * Opening the link. Of two taps, one wins. On the web the first device holds it and any other is
 * refused, with a new link offered only to the owner's chat. On Telegram the caller has already
 * checked it is the person's own account, so `mayMove` lets them move it to another device, and
 * the old screen's key stops working.
 */
export async function claimLiveHandoff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly token: string;
    readonly surface: "mini_app" | "web";
    readonly mayMove: boolean;
    readonly now: number;
    readonly sessionMs: number;
  }
): Promise<LiveClaim> {
  if (!keyPattern.test(input.token)) return { kind: "refused" };
  const deviceKey = newKey();
  const now = new Date(input.now);
  const [opened] = await database
    .update(liveHandoffs)
    .set({
      state: "opened",
      surface: input.surface,
      deviceHash: hashOf(deviceKey),
      openedAt: now,
      activeAt: now,
      sessionEndsAt: new Date(input.now + input.sessionMs),
    })
    .where(
      and(
        eq(liveHandoffs.tokenHash, hashOf(input.token)),
        eq(liveHandoffs.state, "offered"),
        sql`${liveHandoffs.linkExpiresAt} > ${now}`
      )
    )
    .returning();
  if (opened) return { kind: "opened", row: opened, deviceKey };
  if (!input.mayMove) return { kind: "refused" };
  const [moved] = await database
    .update(liveHandoffs)
    .set({ deviceHash: hashOf(deviceKey), surface: input.surface })
    .where(
      and(
        eq(liveHandoffs.tokenHash, hashOf(input.token)),
        eq(liveHandoffs.state, "opened")
      )
    )
    .returning();
  return moved ? { kind: "moved", row: moved, deviceKey } : { kind: "refused" };
}

/** The open handoff a device key holds now, or nothing. A moved or relinked one holds nothing. */
export async function liveHandoffForDevice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string, deviceKey: string) {
  if (!keyPattern.test(deviceKey)) return undefined;
  const [row] = await database
    .select()
    .from(liveHandoffs)
    .where(
      and(
        eq(liveHandoffs.id, id),
        eq(liveHandoffs.state, "opened"),
        eq(liveHandoffs.deviceHash, hashOf(deviceKey))
      )
    )
    .limit(1);
  return row;
}

export async function readLiveHandoff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(liveHandoffs)
    .where(eq(liveHandoffs.id, id))
    .limit(1);
  return row;
}

/** The task's open handoff, if it has one. A task has at most one at a time. */
export async function openLiveHandoffOfTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, taskId: string) {
  const [row] = await database
    .select()
    .from(liveHandoffs)
    .where(
      and(
        eq(liveHandoffs.taskId, taskId),
        inArray(liveHandoffs.state, openStates)
      )
    )
    .limit(1);
  return row;
}

/**
 * A new link for the same handoff, sent only to the owner's chat. The old token and the old
 * device key both stop working, and an opened one goes back to waiting for a tap.
 */
export async function relinkLiveHandoff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  id: string,
  input: { readonly now: number; readonly linkMs: number }
) {
  const token = newKey();
  const [row] = await database
    .update(liveHandoffs)
    .set({
      tokenHash: hashOf(token),
      deviceHash: null,
      state: "offered",
      linkExpiresAt: new Date(input.now + input.linkMs),
    })
    .where(
      and(eq(liveHandoffs.id, id), inArray(liveHandoffs.state, openStates))
    )
    .returning();
  return row ? { row, token } : undefined;
}

/**
 * The one ending. Only an open row settles, so of two endings racing (a tap on Done and the
 * timer, say) exactly one wins, and the caller that got the row is the one that acts on it.
 */
export async function settleLiveHandoff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly to: Exclude<LiveHandoffState, "offered" | "opened">;
    /** Only from this state, when the ending needs one (a hand-back needs it opened). */
    readonly from?: "offered" | "opened" | undefined;
    readonly now: number;
    /** At a hand-back: how many fields they typed into, and whether they ticked keep me signed in. */
    readonly filled?: number | undefined;
    readonly keep?: boolean | undefined;
  }
) {
  const [row] = await database
    .update(liveHandoffs)
    .set({
      state: input.to,
      settledAt: new Date(input.now),
      fieldsFilled: Math.max(0, Math.min(500, Math.trunc(input.filled ?? 0))),
      keepSignedIn: input.keep === true,
    })
    .where(
      and(
        eq(liveHandoffs.id, input.id),
        input.from
          ? eq(liveHandoffs.state, input.from)
          : inArray(liveHandoffs.state, openStates)
      )
    )
    .returning();
  return row;
}

/** They did something: the idle clock starts again, to the minute, and a drop is over. */
export async function noteLiveActivity<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string, now: number) {
  const minute = new Date(Math.floor(now / 60_000) * 60_000);
  await database
    .update(liveHandoffs)
    .set({ activeAt: minute, droppedAt: null })
    .where(and(eq(liveHandoffs.id, id), eq(liveHandoffs.state, "opened")));
}

/** The phone's socket went down, or came back (`at` null). */
export async function noteLiveDropped<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string, at: number | null) {
  await database
    .update(liveHandoffs)
    .set({ droppedAt: at === null ? null : new Date(at) })
    .where(and(eq(liveHandoffs.id, id), eq(liveHandoffs.state, "opened")));
}

/** The one extension. Undefined when it was used already or the row is not open. */
export async function extendLiveHandoff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string, endsAt: number) {
  const [row] = await database
    .update(liveHandoffs)
    .set({ extended: true, sessionEndsAt: new Date(endsAt) })
    .where(
      and(
        eq(liveHandoffs.id, id),
        eq(liveHandoffs.state, "opened"),
        eq(liveHandoffs.extended, false)
      )
    )
    .returning();
  return row;
}

/** True the first time a line is marked for this link, and false every time after. */
export async function markLiveSaid<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string, bit: number) {
  const rows = await database
    .update(liveHandoffs)
    .set({ said: sql`${liveHandoffs.said} | ${bit}` })
    .where(
      and(eq(liveHandoffs.id, id), sql`(${liveHandoffs.said} & ${bit}) = 0`)
    )
    .returning({ id: liveHandoffs.id });
  return rows.length > 0;
}

/** Every open link, for the timer sweep. A few at most per person, so no paging. */
export async function openLiveHandoffs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>) {
  return database
    .select()
    .from(liveHandoffs)
    .where(inArray(liveHandoffs.state, openStates));
}

/**
 * For the retention job: settled links past their keeping, and any that never settled long
 * after their link ran out (a crash between the two writes).
 */
export async function purgeEndedLiveHandoffs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, now: Date) {
  const before = new Date(now.getTime() - keepSettledMs);
  const rows = await database
    .delete(liveHandoffs)
    .where(
      or(
        lte(liveHandoffs.settledAt, before),
        and(
          isNull(liveHandoffs.settledAt),
          lt(liveHandoffs.linkExpiresAt, before)
        )
      )
    )
    .returning({ id: liveHandoffs.id });
  return rows.length;
}

/** Everything of one person's, for an erasure that runs before the account itself goes. */
export async function eraseLiveHandoffsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string) {
  const rows = await database
    .delete(liveHandoffs)
    .where(eq(liveHandoffs.userId, userId))
    .returning({ id: liveHandoffs.id });
  return rows.length;
}

/** They pressed something that commits. Kept as a fact, never as the label. */
export async function noteLivePersonCommitted<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string) {
  await database
    .update(liveHandoffs)
    .set({ personCommitted: true })
    .where(eq(liveHandoffs.id, id));
}

/**
 * The person's open handoff, for a chat word while it is open. At most one at a time. A watch is
 * one only once they took it over: while they only watch, their words are an ordinary turn.
 */
export async function openLiveHandoffOfUser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, channel: string) {
  const [row] = await database
    .select()
    .from(liveHandoffs)
    .where(
      and(
        eq(liveHandoffs.userId, userId),
        eq(liveHandoffs.channel, channel),
        inArray(liveHandoffs.state, openStates),
        or(eq(liveHandoffs.kind, "handoff"), isNotNull(liveHandoffs.takenAt))
      )
    )
    .orderBy(desc(liveHandoffs.createdAt))
    .limit(1);
  return row;
}

// Watching (decision SW3) --------------------------------------------------------------

/** What a watch's question is called until a hand-over answers on it. */
export function watchInteractionOf(taskId: string) {
  return `watch:${taskId}`;
}

/**
 * A watch link's token, worked out again from its row and this deployment's own secret whenever
 * its buttons are drawn, so a picture edited in place on any copy of the server still carries
 * it. Only its hash is kept, as for every live link (BW12): the table alone opens nothing.
 */
export async function watchTokenOf(id: string) {
  // Loaded here, not with the module: it reads the whole environment on import (WX3), and
  // `pnpm ctl doctor --file-only` loads this file with no database configured.
  const { getInstallationSecrets } = await import("./installation-secrets");
  const { betterAuthSecret } = await getInstallationSecrets();
  return createHmac("sha256", betterAuthSecret)
    .update(`live-watch\u0000${id}`)
    .digest("base64url");
}

/** The task's open watch, if it has one. */
export async function openLiveWatchOfTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, taskId: string) {
  const [row] = await database
    .select()
    .from(liveHandoffs)
    .where(
      and(
        eq(liveHandoffs.taskId, taskId),
        eq(liveHandoffs.kind, "watch"),
        inArray(liveHandoffs.state, openStates)
      )
    )
    .orderBy(desc(liveHandoffs.createdAt))
    .limit(1);
  return row;
}

/**
 * A watch link for a task's browser, or the one it already has, with its token. None while the
 * task has a hand-over open: the link in their chat for that is the one to use.
 */
export async function mintLiveWatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly workspaceId: string;
    readonly browserSessionId: string;
    readonly taskId: string;
    readonly conversationId: string;
    readonly channel: string;
    readonly market: string;
    readonly now: number;
    readonly linkMs: number;
    readonly traceId?: string | undefined;
  }
) {
  const open = await openLiveHandoffOfTask(database, input.taskId);
  if (open && open.kind !== "watch") return undefined;
  if (open) {
    return open.browserSessionId === input.browserSessionId
      ? { row: open, token: await watchTokenOf(open.id), fresh: false }
      : undefined;
  }
  const id = randomUUID();
  const token = await watchTokenOf(id);
  const [row] = await database
    .insert(liveHandoffs)
    .values({
      id,
      tokenHash: hashOf(token),
      userId: input.userId,
      workspaceId: input.workspaceId,
      browserSessionId: input.browserSessionId,
      taskId: input.taskId,
      interactionId: watchInteractionOf(input.taskId),
      conversationId: input.conversationId,
      channel: input.channel,
      market: input.market,
      reason: "person_asked",
      kind: "watch",
      linkExpiresAt: new Date(input.now + input.linkMs),
      traceId: input.traceId,
    })
    .returning();
  if (!row) throw new Error("The watch link did not stick.");
  return { row, token, fresh: true };
}

/**
 * They took over the watch they have open (decision SW3): from now the browser is theirs, its
 * idle clock starts, and its session ends within the market's own minutes. Of two taps, one wins.
 */
export async function takeLiveWatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly now: number;
    readonly sessionMs: number;
  }
) {
  const now = new Date(input.now);
  const [row] = await database
    .update(liveHandoffs)
    .set({
      takenAt: now,
      activeAt: now,
      reason: "person_asked",
      sessionEndsAt: sql`least(${liveHandoffs.sessionEndsAt}, ${new Date(input.now + input.sessionMs)})`,
    })
    .where(
      and(
        eq(liveHandoffs.id, input.id),
        eq(liveHandoffs.kind, "watch"),
        eq(liveHandoffs.state, "opened"),
        isNull(liveHandoffs.takenAt)
      )
    )
    .returning();
  return row;
}

/**
 * The worker's hand-over lands on the watch the task has open, so the same screen takes their
 * input (decisions SW3 and BWC4): its question is the one an ending answers from now on.
 */
export async function adoptLiveWatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly interactionId: string;
    readonly reason: LiveHandoffRow["reason"];
    readonly now: number;
    readonly sessionMs: number;
  }
) {
  const now = new Date(input.now);
  const [row] = await database
    .update(liveHandoffs)
    .set({
      interactionId: input.interactionId,
      reason: input.reason,
      takenAt: sql`coalesce(${liveHandoffs.takenAt}, ${now})`,
      activeAt: now,
      sessionEndsAt: sql`least(coalesce(${liveHandoffs.sessionEndsAt}, ${new Date(input.now + input.sessionMs)}), ${new Date(input.now + input.sessionMs)})`,
    })
    .where(
      and(
        eq(liveHandoffs.id, input.id),
        eq(liveHandoffs.kind, "watch"),
        inArray(liveHandoffs.state, openStates)
      )
    )
    .returning();
  return row;
}

/**
 * They handed a watch they took over back: it is a watch again, on the same screen, and its
 * question is its own once more. Of two endings racing, one wins: only the row as it was read,
 * still taken, moves. Says the row as it is now.
 */
export async function returnLiveWatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly row: Pick<LiveHandoffRow, "id" | "taskId" | "interactionId">;
    readonly now: number;
    /** How long it may be watched from now on. */
    readonly watchMs: number;
    readonly filled?: number | undefined;
    readonly keep?: boolean | undefined;
  }
) {
  const [row] = await database
    .update(liveHandoffs)
    .set({
      takenAt: null,
      returnedAt: new Date(input.now),
      sessionEndsAt: new Date(input.now + input.watchMs),
      interactionId: watchInteractionOf(input.row.taskId),
      reason: "person_asked",
      fieldsFilled: Math.max(0, Math.min(500, Math.trunc(input.filled ?? 0))),
      keepSignedIn: input.keep === true,
    })
    .where(
      and(
        eq(liveHandoffs.id, input.row.id),
        eq(liveHandoffs.kind, "watch"),
        eq(liveHandoffs.state, "opened"),
        eq(liveHandoffs.interactionId, input.row.interactionId),
        isNotNull(liveHandoffs.takenAt)
      )
    )
    .returning();
  return row;
}

/** Whose browser this is, by its row, for minting a link to the right person only. */
export async function browserOwnerOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, sessionId: string) {
  const [row] = await database
    .select({
      workspaceId: browserSessions.workspaceId,
      userId: browserSessions.createdByUserId,
      taskId: browserSessions.taskId,
    })
    .from(browserSessions)
    .where(eq(browserSessions.sessionId, sessionId))
    .limit(1);
  return row;
}

/** The newest handoff of a browser, for the worker's tool once it has its answer. */
export async function latestLiveHandoffOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, browserSessionId: string) {
  const [row] = await database
    .select()
    .from(liveHandoffs)
    .where(eq(liveHandoffs.browserSessionId, browserSessionId))
    .orderBy(desc(liveHandoffs.createdAt))
    .limit(1);
  return row;
}
