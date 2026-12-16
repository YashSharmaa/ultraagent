/**
 * What A2A keeps (agent protocols, P4 and P5; decisions AGP5, AGP6, AGB-p4-p5-1 to AGB-p4-p5-4): a
 * person's own handle, once they turn it on, with the agents they blocked; each request another
 * agent sent them, its words already screened, until they answer or it runs out; each calling
 * agent's token id, once, until the token ends, so a token is good once; the keys of each agent
 * they had us message, pinned by its domain; and each "find a time" errand of theirs, its route, the
 * free times it offered and where it stands (AGR-s1-2); and each errand with businesses (quotes, a
 * refund, a cancellation, an order chased, a table asked of a business's agent), who it asks by
 * which route and where each stands (AGR-s2-2). Held in Better Auth's own `verification` table, as the
 * MCP server's grants are (AGB-p3-2, no new table), each row under `a2a:` and each naming its
 * person in its value, so an erasure finds every one. Lifetimes come from the caller
 * (`agentProtocols.a2a` in `config/settings.ts`), since `db/` reads no config.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, gt, like, lte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { offerSchema } from "@core/agent-protocols/a2a";
import {
  businessKinds,
  businessRoutes,
  openTargetStages,
  targetStages,
} from "@core/agent-protocols/business";
import {
  meetRoutes,
  meetStages,
  openMeetStages,
} from "@core/agent-protocols/find-time";
import { verification } from "../schema/auth";
import type { AuditDatabase } from "./audit/ledger";

const prefix = "a2a:";
const day = 86_400_000;
const hour = 3_600_000;

const hashOf = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * One field of a row's JSON value, read only from a row of ours: the table holds other services'
 * rows whose values are not JSON, and SQL does not promise to test the name first.
 */
const field = (name: string) =>
  sql`case when ${verification.identifier} like ${`${prefix}%`} then ${verification.value}::jsonb ->> ${name} end`;

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

function parsed<T extends z.ZodType>(schema: T, text: string) {
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

// A person's handle --------------------------------------------------------------------------------

const handleSchema = z.strictObject({
  userId: z.string().min(1),
  /** The agents they blocked, by origin: nothing from one reaches them. */
  blocked: z.array(z.string().min(1)).max(500),
  /**
   * The bots on the chat channel they allowed to reach them, by username (agents round 2, s3;
   * AGR-s3-1): none until they name one, and none once the handle is off, since it goes with it.
   */
  bots: z.array(z.string().min(1)).max(50).default([]),
});

const handleKey = (handle: string) => `${prefix}handle:${handle}`;

async function handleRowOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, now: Date) {
  const [row] = await database
    .select()
    .from(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}handle:%`),
        sql`${field("userId")} = ${userId}`,
        gt(verification.expiresAt, now)
      )
    )
    .orderBy(desc(verification.createdAt))
    .limit(1);
  const value = row ? parsed(handleSchema, row.value) : undefined;
  return row && value ? { row, value } : undefined;
}

/** Their handle where it is on: the handle, the agents they blocked, since and until when. */
export async function handleOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, now: Date) {
  const found = await handleRowOf(database, userId, now);
  return found
    ? {
        handle: found.row.identifier.slice(`${prefix}handle:`.length),
        blocked: found.value.blocked,
        bots: found.value.bots,
        since: found.row.createdAt,
        until: found.row.expiresAt,
      }
    : undefined;
}

/**
 * Turns their handle on: the one they have where it is on, or a new one of 16 random bytes, good
 * for `days`. Nobody can list handles or guess one (AGP5).
 */
export async function turnHandleOn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly now: Date; readonly days: number }
) {
  const existing = await handleOf(database, input.userId, input.now);
  if (existing) return existing.handle;
  const handle = randomBytes(16).toString("base64url");
  await database.insert(verification).values({
    id: randomUUID(),
    identifier: handleKey(handle),
    value: JSON.stringify(
      handleSchema.parse({ userId: input.userId, blocked: [], bots: [] })
    ),
    createdAt: input.now,
    expiresAt: new Date(input.now.getTime() + input.days * day),
  });
  return handle;
}

/** Turns it off: the address stops answering at once. What was sent stays theirs to answer. */
export async function turnHandleOff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string) {
  const rows = await database
    .delete(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}handle:%`),
        sql`${field("userId")} = ${userId}`
      )
    )
    .returning({ id: verification.id });
  return rows.length > 0;
}

/** Whose handle this is, where it is on, and whom they blocked. Nothing for any other value. */
export async function ownerOfHandle<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, handle: string, now: Date) {
  if (!/^[A-Za-z0-9_-]{22}$/u.test(handle)) return undefined;
  const [row] = await database
    .select()
    .from(verification)
    .where(
      and(
        eq(verification.identifier, handleKey(handle)),
        gt(verification.expiresAt, now)
      )
    )
    .limit(1);
  return row ? parsed(handleSchema, row.value) : undefined;
}

/** Blocks one agent, by origin, on their handle: nothing more from it reaches them. */
export async function blockPeer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly origin: string;
    readonly now: Date;
  }
) {
  const found = await handleRowOf(database, input.userId, input.now);
  if (!found) return false;
  if (found.value.blocked.includes(input.origin)) return true;
  await database
    .update(verification)
    .set({
      value: JSON.stringify(
        handleSchema.parse({
          ...found.value,
          blocked: [...found.value.blocked, input.origin].slice(-500),
        })
      ),
    })
    .where(eq(verification.id, found.row.id));
  return true;
}

/**
 * Allows one bot, by its username, to reach them at their handle, or takes that back (AGR-s3-1).
 * Only while the handle is on; false where it is off. At most 50, the newest kept.
 */
export async function allowBot<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly bot: string;
    readonly allowed: boolean;
    readonly now: Date;
  }
) {
  const found = await handleRowOf(database, input.userId, input.now);
  if (!found) return false;
  const others = found.value.bots.filter((bot) => bot !== input.bot);
  await database
    .update(verification)
    .set({
      value: JSON.stringify(
        handleSchema.parse({
          ...found.value,
          bots: input.allowed ? [...others, input.bot].slice(-50) : others,
        })
      ),
    })
    .where(eq(verification.id, found.row.id));
  return true;
}

// A calling agent's token, good once ------------------------------------------------------------------

/**
 * Spends a calling agent's token id, by its origin: true the first time, false for a token seen
 * before. Its row is keyed on the pair, so two at once cannot both be first, and goes when the
 * token would have ended. It names nobody.
 */
export async function spendTokenId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly origin: string;
    readonly jti: string;
    readonly expiresAt: Date;
    readonly now: Date;
  }
) {
  const key = hashOf(`${input.origin}\n${input.jti}`);
  const rows = await database
    .insert(verification)
    .values({
      id: `${prefix}jti:${key}`,
      identifier: `${prefix}jti:${key}`,
      value: "{}",
      createdAt: input.now,
      expiresAt: input.expiresAt,
    })
    .onConflictDoNothing()
    .returning({ id: verification.id });
  return rows.length > 0;
}

// Requests another agent sent them ----------------------------------------------------------------------

const requestSchema = z.strictObject({
  userId: z.string().min(1),
  handle: z.string().min(1),
  /** The calling agent's own https origin, which its key set proved. */
  peerOrigin: z.string().min(1),
  skill: z.string().nullable(),
  /** Its words, screened before they were kept. */
  text: z.string(),
  contextId: z.string().min(1),
  state: z.enum(["submitted", "completed", "rejected", "canceled"]),
  /** The words they said yes to, once they answered. */
  reply: z.string().nullable(),
  /** A `send-offer`'s money as its named slots, screened with its words (AGR-s2-4). */
  offer: offerSchema.nullable().optional(),
  /**
   * Where a sender with no task of its own reads the answer: a bot's chat on the chat channel, by
   * its chat id there (AGR-s3-1). None for an agent, which reads its task.
   */
  via: z
    .strictObject({
      channel: z.literal("telegram"),
      conversationId: z.string().regex(/^\d{1,20}$/u),
    })
    .nullable()
    .optional(),
  /** Their chat it was told in, once it was, and whether a turn there has taken its taint. */
  conversationId: z.string().nullable(),
  taintTaken: z.boolean(),
  updatedAt: z.string(),
});
type StoredRequest = z.infer<typeof requestSchema>;

const requestKey = (taskId: string) => `${prefix}task:${taskId}`;

function viewOf(taskId: string, request: StoredRequest, receivedAt: Date) {
  return {
    taskId,
    peerOrigin: request.peerOrigin,
    skill: request.skill,
    text: request.text,
    contextId: request.contextId,
    state: request.state,
    reply: request.reply ?? undefined,
    offer: request.offer ?? undefined,
    via: request.via ?? undefined,
    receivedAt,
    updatedAt: new Date(request.updatedAt),
  };
}

/**
 * Keeps one request for them, and its task id. The same message from the same agent to the same
 * handle is one request, however often it is sent (A2A's own retry), so the second gets the first's
 * task and `fresh` false.
 */
export async function keepRequest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly handle: string;
    readonly peerOrigin: string;
    readonly messageId: string;
    readonly skill: string | undefined;
    readonly text: string;
    readonly contextId: string | undefined;
    readonly offer?: z.infer<typeof offerSchema> | undefined;
    readonly via?: z.infer<typeof requestSchema>["via"];
    readonly now: Date;
    readonly days: number;
  }
) {
  const id = `${prefix}message:${hashOf(
    `${input.handle}\n${input.peerOrigin}\n${input.messageId}`
  )}`;
  const taskId = randomUUID();
  const rows = await database
    .insert(verification)
    .values({
      id,
      identifier: requestKey(taskId),
      value: JSON.stringify(
        requestSchema.parse({
          userId: input.userId,
          handle: input.handle,
          peerOrigin: input.peerOrigin,
          skill: input.skill ?? null,
          text: input.text,
          contextId: input.contextId ?? taskId,
          state: "submitted",
          reply: null,
          offer: input.offer ?? null,
          via: input.via ?? null,
          conversationId: null,
          taintTaken: false,
          updatedAt: input.now.toISOString(),
        })
      ),
      createdAt: input.now,
      expiresAt: new Date(input.now.getTime() + input.days * day),
    })
    .onConflictDoNothing()
    .returning({ identifier: verification.identifier });
  const [kept] = rows;
  if (kept) return { taskId, fresh: true };
  const [earlier] = await database
    .select({ identifier: verification.identifier })
    .from(verification)
    .where(eq(verification.id, id))
    .limit(1);
  return earlier
    ? {
        taskId: earlier.identifier.slice(requestKey("").length),
        fresh: false,
      }
    : undefined;
}

async function requestRowOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, taskId: string, now: Date) {
  const [row] = await database
    .select()
    .from(verification)
    .where(
      and(
        eq(verification.identifier, requestKey(taskId)),
        gt(verification.expiresAt, now)
      )
    )
    .limit(1);
  const value = row ? parsed(requestSchema, row.value) : undefined;
  return row && value ? { row, value } : undefined;
}

async function writeRequest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string, value: StoredRequest) {
  await database
    .update(verification)
    .set({ value: JSON.stringify(requestSchema.parse(value)) })
    .where(eq(verification.id, id));
}

/** The request, as the agent that sent it reads it: another agent's task is not found. */
export async function peerTaskOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly handle: string;
    readonly peerOrigin: string;
    readonly now: Date;
  }
) {
  const found = await requestRowOf(database, input.taskId, input.now);
  return found &&
    found.value.peerOrigin === input.peerOrigin &&
    found.value.handle === input.handle
    ? viewOf(input.taskId, found.value, found.row.createdAt)
    : undefined;
}

/** The agent that sent it takes it back: only while it waits for their answer. */
export async function cancelPeerTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly handle: string;
    readonly peerOrigin: string;
    readonly now: Date;
  }
) {
  const found = await requestRowOf(database, input.taskId, input.now);
  if (
    !found ||
    found.value.peerOrigin !== input.peerOrigin ||
    found.value.handle !== input.handle
  ) {
    return undefined;
  }
  if (found.value.state !== "submitted") return "not_cancelable" as const;
  const value = {
    ...found.value,
    state: "canceled" as const,
    updatedAt: input.now.toISOString(),
  };
  await writeRequest(database, found.row.id, value);
  return viewOf(input.taskId, value, found.row.createdAt);
}

/** Their chat was told of it: a turn there takes its taint once (FC5's way, for these). */
export async function noteRequestTold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly conversationId: string;
    readonly now: Date;
  }
) {
  const found = await requestRowOf(database, input.taskId, input.now);
  if (!found) return;
  await writeRequest(database, found.row.id, {
    ...found.value,
    conversationId: input.conversationId,
  });
}

/**
 * Whether their chat was told of a request whose taint no turn has taken yet, taken now: another
 * agent's words are in the chat, so the turn that hears them next is tainted (AGP5).
 */
export async function takeTaintFromPeerRequests<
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
        like(verification.identifier, `${prefix}task:%`),
        sql`${field("conversationId")} = ${conversationId}`,
        sql`${field("taintTaken")} = ${"false"}`
      )
    )
    .returning({ id: verification.id });
  return rows.length > 0;
}

/** Their requests, newest first: those waiting for an answer, or all of them. */
export async function requestsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly now: Date;
    readonly limit: number;
    readonly waitingOnly: boolean;
  }
) {
  const rows = await database
    .select()
    .from(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}task:%`),
        sql`${field("userId")} = ${input.userId}`,
        gt(verification.expiresAt, input.now),
        ...(input.waitingOnly ? [sql`${field("state")} = ${"submitted"}`] : [])
      )
    )
    .orderBy(desc(verification.createdAt))
    .limit(input.limit);
  return rows.flatMap((row) => {
    const value = parsed(requestSchema, row.value);
    return value?.userId === input.userId
      ? [
          viewOf(
            row.identifier.slice(requestKey("").length),
            value,
            row.createdAt
          ),
        ]
      : [];
  });
}

/** One of their requests, or nothing: another person's is not found. */
export async function requestOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly taskId: string;
    readonly now: Date;
  }
) {
  const found = await requestRowOf(database, input.taskId, input.now);
  return found?.value.userId === input.userId
    ? viewOf(input.taskId, found.value, found.row.createdAt)
    : undefined;
}

/**
 * Their answer to a request, after their yes to its exact words: completed with those words, or
 * declined with none. Only a request still waiting takes an answer, and only once.
 */
export async function answerRequest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly taskId: string;
    readonly reply: string | undefined;
    readonly now: Date;
  }
) {
  const found = await requestRowOf(database, input.taskId, input.now);
  if (found?.value.userId !== input.userId) return undefined;
  if (found.value.state !== "submitted") return "answered" as const;
  const value: StoredRequest = {
    ...found.value,
    state: input.reply === undefined ? "rejected" : "completed",
    reply: input.reply ?? null,
    updatedAt: input.now.toISOString(),
  };
  await writeRequest(database, found.row.id, value);
  return viewOf(input.taskId, value, found.row.createdAt);
}

// Turns of one exchange with a peer ----------------------------------------------------------------------

const turnsSchema = z.strictObject({
  userId: z.string().min(1),
  turns: z.number().int().min(0),
});

/**
 * Takes one turn of an exchange with another agent or bot (AGR-s3-2): true while the exchange has had fewer than `cap` messages from our side, false from
 * then on, so the exchange goes back to the person instead of carrying on. An exchange is this
 * person and this peer (a verified origin, or a bot's username) for `hours` from our first message
 * in it, asks and answers alike, and is keyed on nothing the peer or the model picks: a peer that
 * names a new conversation with every answer, or a send that names none, is still counted here.
 * `fresh` (their yes to a question that says a new exchange starts) begins a new one now. The
 * count is taken in one statement, so two sends at once cannot both take the last turn. It names
 * its person, ends with its time (a later message starts the next), and is erased with the rest.
 */
export async function takePeerTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly peer: string;
    readonly cap: number;
    readonly now: Date;
    readonly hours: number;
    readonly fresh: boolean;
  }
) {
  const id = `${prefix}turns:${hashOf(`${input.userId}\n${input.peer}`)}`;
  const start = JSON.stringify(
    turnsSchema.parse({ userId: input.userId, turns: 0 })
  );
  const expiresAt = new Date(input.now.getTime() + input.hours * hour);
  // A new exchange where there is none, where the last one's time is up, or on their fresh yes.
  await database
    .insert(verification)
    .values({
      id,
      identifier: id,
      value: start,
      createdAt: input.now,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: verification.id,
      set: { value: start, createdAt: input.now, expiresAt },
      setWhere: input.fresh
        ? sql`true`
        : lte(verification.expiresAt, input.now),
    });
  const rows = await database
    .update(verification)
    .set({
      value: sql`jsonb_set(${verification.value}::jsonb, '{turns}', to_jsonb((${verification.value}::jsonb ->> 'turns')::int + 1))::text`,
    })
    .where(
      and(
        eq(verification.id, id),
        gt(verification.expiresAt, input.now),
        sql`(${verification.value}::jsonb ->> 'turns')::int < ${input.cap}`
      )
    )
    .returning({ value: verification.value });
  const [taken] = rows;
  const turns = taken ? parsed(turnsSchema, taken.value)?.turns : undefined;
  return turns === undefined
    ? { taken: false as const }
    : { taken: true as const, turns };
}

// Keys pinned per domain ---------------------------------------------------------------------------------

const pinSchema = z.strictObject({
  userId: z.string().min(1),
  keys: z
    .array(z.strictObject({ kid: z.string().min(1), x: z.string().min(1) }))
    .min(1)
    .max(50),
});

const pinKey = (userId: string, domain: string) =>
  `${prefix}pin:${userId}:${domain}`;

/** The keys pinned for this domain for them, where we have messaged it before. */
export async function pinnedKeysOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly domain: string;
    readonly now: Date;
  }
) {
  const [row] = await database
    .select()
    .from(verification)
    .where(
      and(
        eq(verification.identifier, pinKey(input.userId, input.domain)),
        gt(verification.expiresAt, input.now)
      )
    )
    .limit(1);
  const value = row ? parsed(pinSchema, row.value) : undefined;
  return value?.userId === input.userId ? value.keys : undefined;
}

/** Pins this domain's keys for them, from a message they said yes to, for `days` from now. */
export async function pinKeys<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly domain: string;
    readonly keys: readonly { readonly kid: string; readonly x: string }[];
    readonly now: Date;
    readonly days: number;
  }
) {
  const identifier = pinKey(input.userId, input.domain);
  const value = JSON.stringify(
    pinSchema.parse({ userId: input.userId, keys: input.keys.slice(0, 50) })
  );
  const expiresAt = new Date(input.now.getTime() + input.days * day);
  await database.transaction(async (tx) => {
    await tx
      .delete(verification)
      .where(eq(verification.identifier, identifier));
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier,
      value,
      createdAt: input.now,
      expiresAt,
    });
  });
}

// A "find a time" errand (agents round 2, s1; AGR-s1-2) -----------------------------------------------

const meetSchema = z.strictObject({
  userId: z.string().min(1),
  route: z.enum(meetRoutes),
  /** Who, as the person called them or by the address they gave. */
  who: z.string().min(1).max(260),
  /** What the route reaches: a circle link's id, an agent's domain or an email address. */
  target: z.string().min(1).max(260),
  minutes: z.number().int().positive(),
  /** The free times offered, as instants: never what a calendar holds. */
  slots: z.array(z.string().min(1)).max(10),
  stage: z.enum(meetStages),
  updatedAt: z.string(),
});
type StoredMeet = z.infer<typeof meetSchema>;

const meetKey = (id: string) => `${prefix}meet:${id}`;

function meetViewOf(id: string, value: StoredMeet, createdAt: Date) {
  return {
    id,
    route: value.route,
    who: value.who,
    target: value.target,
    minutes: value.minutes,
    slots: value.slots,
    stage: value.stage,
    createdAt,
    updatedAt: new Date(value.updatedAt),
  };
}

export type MeetErrand = ReturnType<typeof meetViewOf>;

/**
 * Keeps one errand for them, at `found`: the route it took and the free times it offered. A person
 * holds at most `most` at once; past that the oldest goes, so nothing grows without end.
 */
export async function keepMeetErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: Omit<StoredMeet, "stage" | "updatedAt"> & {
    readonly now: Date;
    readonly days: number;
    readonly most: number;
  }
) {
  const id = randomUUID();
  const { now, days, most, ...errand } = input;
  const value: StoredMeet = {
    ...errand,
    stage: "found",
    updatedAt: now.toISOString(),
  };
  await database.transaction(async (tx) => {
    const older = await tx
      .select({ id: verification.id })
      .from(verification)
      .where(
        and(
          like(verification.identifier, `${prefix}meet:%`),
          sql`${field("userId")} = ${input.userId}`
        )
      )
      .orderBy(desc(verification.createdAt))
      .offset(Math.max(0, most - 1));
    for (const row of older) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- At most a handful, past the cap.
      await tx.delete(verification).where(eq(verification.id, row.id));
    }
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier: meetKey(id),
      value: JSON.stringify(meetSchema.parse(value)),
      createdAt: now,
      expiresAt: new Date(now.getTime() + days * day),
    });
  });
  return meetViewOf(id, value, now);
}

/**
 * A route's send went, or its answer came: their newest open errand on that route to that target
 * moves to `stage`. Nothing where none is open. What it now is, or nothing.
 */
export async function moveMeetErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly route: (typeof meetRoutes)[number];
    readonly target: string;
    readonly stage: (typeof meetStages)[number];
    readonly now: Date;
  }
) {
  const rows = await database
    .select()
    .from(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}meet:%`),
        sql`${field("userId")} = ${input.userId}`,
        sql`${field("route")} = ${input.route}`,
        sql`${field("target")} = ${input.target}`,
        gt(verification.expiresAt, input.now)
      )
    )
    .orderBy(desc(verification.createdAt))
    .limit(5);
  for (const row of rows) {
    const value = parsed(meetSchema, row.value);
    if (value?.userId !== input.userId) continue;
    if (!openMeetStages.includes(value.stage)) continue;
    const moved: StoredMeet = {
      ...value,
      stage: input.stage,
      updatedAt: input.now.toISOString(),
    };
    // oxlint-disable-next-line eslint/no-await-in-loop -- The first open one is moved, and no other.
    await database
      .update(verification)
      .set({ value: JSON.stringify(meetSchema.parse(moved)) })
      .where(eq(verification.id, row.id));
    return meetViewOf(
      row.identifier.slice(meetKey("").length),
      moved,
      row.createdAt
    );
  }
  return undefined;
}

// An errand with businesses (agents round 2, s2; AGR-s2-2) -----------------------------------------

const targetSchema = z.strictObject({
  route: z.enum(businessRoutes),
  /** The agent's verified host, or the email address. */
  target: z.string().min(1).max(260),
  label: z.string().min(1).max(260),
  stage: z.enum(targetStages),
  /** What the business quoted, as read from its own answer: its words, never the person's. */
  quote: z
    .strictObject({
      amountMinor: z.number().int().nonnegative(),
      currency: z.string().regex(/^[A-Z]{3}$/u),
      terms: z.string().max(300).optional(),
    })
    .optional(),
});
const businessSchema = z.strictObject({
  userId: z.string().min(1),
  kind: z.enum(businessKinds),
  /** The person's own ask, as the businesses are sent it. */
  what: z.string().min(1).max(300),
  targets: z.array(targetSchema).min(1).max(10),
  updatedAt: z.string(),
  /**
   * A table's errand only: the turn it was kept on, as a hash and never the key itself, so a later
   * message of theirs may book it by the next route when its agent was never asked (AGR-s2-9).
   */
  askedOn: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
});
type StoredBusiness = z.infer<typeof businessSchema>;
type StoredTarget = z.infer<typeof targetSchema>;

const businessKey = (id: string) => `${prefix}biz:${id}`;

function businessViewOf(id: string, value: StoredBusiness, createdAt: Date) {
  return {
    id,
    kind: value.kind,
    what: value.what,
    targets: value.targets,
    createdAt,
    updatedAt: new Date(value.updatedAt),
  };
}

export type BusinessErrand = ReturnType<typeof businessViewOf>;

/**
 * Keeps one errand for them, with each business it reaches and where each stands. A person holds
 * at most `most` at once; past that the oldest goes, so nothing grows without end.
 */
export async function keepBusinessErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: Omit<StoredBusiness, "updatedAt" | "askedOn"> & {
    readonly now: Date;
    readonly days: number;
    readonly most: number;
    /** The turn it is kept on, for a table's errand (`tableAskOf`); kept as its hash. */
    readonly turn?: string | undefined;
  }
) {
  const id = randomUUID();
  const { now, days, most, turn, ...errand } = input;
  const value = businessSchema.parse({
    ...errand,
    updatedAt: now.toISOString(),
    askedOn: turn === undefined ? undefined : hashOf(turn),
  });
  await database.transaction(async (tx) => {
    const older = await tx
      .select({ id: verification.id })
      .from(verification)
      .where(
        and(
          like(verification.identifier, `${prefix}biz:%`),
          sql`${field("userId")} = ${input.userId}`
        )
      )
      .orderBy(desc(verification.createdAt))
      .offset(Math.max(0, most - 1));
    for (const row of older) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- At most a handful, past the cap.
      await tx.delete(verification).where(eq(verification.id, row.id));
    }
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier: businessKey(id),
      value: JSON.stringify(value),
      createdAt: now,
      expiresAt: new Date(now.getTime() + days * day),
    });
  });
  return businessViewOf(id, value, now);
}

async function businessRowOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly id: string; readonly now: Date }
) {
  const [row] = await database
    .select()
    .from(verification)
    .where(
      and(
        eq(verification.identifier, businessKey(input.id)),
        gt(verification.expiresAt, input.now)
      )
    )
    .limit(1);
  const value = row ? parsed(businessSchema, row.value) : undefined;
  return row && value?.userId === input.userId ? { row, value } : undefined;
}

/** One of their errands, or nothing: another person's is not found. */
export async function businessErrandOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly id: string; readonly now: Date }
) {
  const found = await businessRowOf(database, input);
  return found
    ? businessViewOf(input.id, found.value, found.row.createdAt)
    : undefined;
}

/**
 * Their errand's businesses, changed by `change` and written back, or nothing where the errand is
 * not theirs or has ended. `change` sees every business and returns the new list.
 */
export async function changeBusinessErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly id: string;
    readonly now: Date;
    readonly change: (
      targets: readonly StoredTarget[]
    ) => readonly StoredTarget[];
  }
) {
  const found = await businessRowOf(database, input);
  if (!found) return undefined;
  const value = businessSchema.parse({
    ...found.value,
    targets: input.change(found.value.targets),
    updatedAt: input.now.toISOString(),
  });
  await database
    .update(verification)
    .set({ value: JSON.stringify(value) })
    .where(eq(verification.id, found.row.id));
  return businessViewOf(input.id, value, found.row.createdAt);
}

/**
 * Where their newest `book` errand for this table at this agent stands: `found` while nothing was
 * sent, any later stage once it was asked or failed, or nothing where there is none.
 */
export async function tableAskedOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly target: string;
    readonly what: string;
    readonly now: Date;
  }
) {
  return (await tableAskOf(database, input))?.stage;
}

/**
 * As `tableAskedOf`, with whether the errand was kept on this turn (`turn`, compared by its hash):
 * an errand kept on an earlier turn whose agent was never asked lets their later message book it
 * by the next route, with `manage_table`'s own question (AGR-s2-9). No turn given is never "this".
 */
export async function tableAskOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly target: string;
    readonly what: string;
    readonly now: Date;
    readonly turn?: string | undefined;
  }
) {
  const rows = await database
    .select()
    .from(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}biz:%`),
        sql`${field("userId")} = ${input.userId}`,
        sql`${field("kind")} = ${"book"}`,
        gt(verification.expiresAt, input.now)
      )
    )
    .orderBy(desc(verification.createdAt))
    .limit(20);
  for (const row of rows) {
    const value = parsed(businessSchema, row.value);
    if (value?.userId !== input.userId || value.what !== input.what) continue;
    const found = value.targets.find(
      (one) => one.route === "agent" && one.target === input.target
    );
    if (found) {
      return {
        stage: found.stage,
        thisTurn:
          input.turn !== undefined &&
          value.askedOn !== undefined &&
          value.askedOn === hashOf(input.turn),
      };
    }
  }
  return undefined;
}

/**
 * A route's send went, or its answer came: in their newest errand with that business still open
 * on that route, it moves to `stage`. Nothing where none is open. What the errand now is, or nothing.
 */
export async function moveBusinessTarget<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly route: (typeof businessRoutes)[number];
    readonly target: string;
    readonly stage: (typeof targetStages)[number];
    readonly now: Date;
  }
) {
  const rows = await database
    .select()
    .from(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}biz:%`),
        sql`${field("userId")} = ${input.userId}`,
        gt(verification.expiresAt, input.now)
      )
    )
    .orderBy(desc(verification.createdAt))
    .limit(20);
  for (const row of rows) {
    const value = parsed(businessSchema, row.value);
    if (value?.userId !== input.userId) continue;
    const at = value.targets.findIndex(
      (one) =>
        one.route === input.route &&
        one.target === input.target &&
        openTargetStages.includes(one.stage)
    );
    if (at === -1) continue;
    const targets = [...value.targets];
    const chosen = targets[at];
    if (chosen) targets[at] = { ...chosen, stage: input.stage };
    const moved = businessSchema.parse({
      ...value,
      targets,
      updatedAt: input.now.toISOString(),
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- The newest open one is moved, and no other.
    await database
      .update(verification)
      .set({ value: JSON.stringify(moved) })
      .where(eq(verification.id, row.id));
    return businessViewOf(
      row.identifier.slice(businessKey("").length),
      moved,
      row.createdAt
    );
  }
  return undefined;
}

// Retention and erasure ------------------------------------------------------------------------------

/** Everything here past its time, for the retention job beside the MCP server's. */
export async function purgeEndedAgentPeers<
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
export async function eraseAgentPeersOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string) {
  const rows = await database
    .delete(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}%`),
        sql`${field("userId")} = ${userId}`
      )
    )
    .returning({ id: verification.id });
  return rows.length;
}
