/**
 * Monitors (`schema/monitors.ts`, decisions MN1 to MN9): made with a cap per person held under a
 * lock, listed and stopped by their owner only, and claimed for a check under a lease so every
 * replica can sweep. A stored target or state is checked against its schema on every read, and
 * one this code cannot read is never acted on. It takes its database handle, as `recipes` does.
 */
import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  like,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT, PgUpdateSetSource } from "drizzle-orm/pg-core";
import { jsonMentionsTerms, mentionsTerms } from "@core/memory/edits";
import {
  endedErrandState,
  errandFollowUp,
  errandChaseDue,
  errandStanding,
  errandToAnswered,
  mergeErrandLook,
} from "@core/monitors/errand";
import type { ErrandLook, ErrandWatchTarget } from "@core/monitors/errand";
import {
  monitorLimits,
  monitorStateSchema,
  monitorTargetSchema,
} from "@core/monitors/model";
import type {
  ErrandCloseOut,
  ErrandEscalationDraft,
  MonitorState,
  MonitorStatus,
  MonitorTarget,
} from "@core/monitors/model";
import type { AccessScope } from "@shared/identity/access-scope";
import { conversationMessages } from "../schema/messaging";
import { monitors } from "../schema/monitors";
import type { AuditDatabase } from "./audit/ledger";
import { proactiveKeyPrefix } from "./proactive";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

type Row = typeof monitors.$inferSelect;

/**
 * A monitor's state with a chaser's held draft taken out, as a stop leaves it (WT6), and an
 * errand watch's log of readings and gists and its chasers' words with it (critic low 21).
 */
const withoutDraft = sql`((${monitors.state} #- '{reply,chase,words}') #- '{reply,chase,drafts}') #- '{reply,errand}'`;

/** Where a check leaves a monitor that is over: its errand log goes with it (low 21). */
const endStatuses: ReadonlySet<string> = new Set([
  "done",
  "expired",
  "failed",
  "stopped",
]);

/** An errand watch's line's key, as `reachPerson` stores it: `proactive:errand:<hash>`. Read when called, never at import. */
function errandLinePrefix() {
  return `${proactiveKeyPrefix}errand:`;
}

/** An errand watch's chaser line's key, per watch and chase time (AE136). */
export function errandChaseKeyOf(id: string, at: number) {
  return `errand-chase:${id}:${String(at)}`;
}

/**
 * An errand watch's escalation offer's key, per watch, step and window (esc, EX6): it goes once for
 * that step after that send, and a retry of it is the same line.
 */
export function errandEscalateKeyOf(id: string, rung: string, anchor: number) {
  return `errand-escalate:${id}:${rung}:${String(anchor)}`;
}

/** Whether a stored target is an errand watch's: a reply watch with the record its sends made. */
function errandOf(target: MonitorTarget): ErrandWatchTarget | undefined {
  return target.kind === "reply" && target.errand !== undefined
    ? { ...target, errand: target.errand }
    : undefined;
}

/**
 * The line keys of an errand watch's readings whose line has not gone (AE133), as stored on their
 * outbound rows. A reading already told keeps its row as it is: another watch that places the same
 * reply finds it there, sent.
 */
function unsentLineKeysOf(state: MonitorState | undefined) {
  return Object.entries(state?.reply?.errand?.readings ?? {}).flatMap(
    ([key, reading]) =>
      reading.toldAt === undefined ? [`${errandLinePrefix()}${key}`] : []
  );
}

/**
 * Every line of these watches that has not gone, dropped (core-build, AE128, I5; AE140): their
 * readings' lines by key, which name the person and the mail and so are theirs in every chat, and
 * their chasers' and escalation offers' lines (esc, EX6), in any chat, while `sending`, `deferred`
 * or `failed`. A row a send is still
 * inside may yet be marked sent by it, which is the truth; nothing queues one again over this (the
 * outbound guards, AE140). A dropped row keeps its key, so nothing reserves it again. Run in the
 * step that ends them, under their row locks, so a line reserved before it (which reads the row
 * under a share lock) is found here and one tried after it is refused.
 */
async function dropUnsentLines<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  rows: readonly { readonly id: string; readonly state: unknown }[]
) {
  for (const row of rows) {
    const keys = unsentLineKeysOf(monitorStateSchema.safeParse(row.state).data);
    // oxlint-disable-next-line eslint/no-await-in-loop -- Their handful of watches.
    await database
      .update(conversationMessages)
      .set({ status: "suppressed", deferred: null })
      .where(
        and(
          or(
            keys.length === 0
              ? undefined
              : inArray(conversationMessages.idempotencyKey, keys),
            like(
              conversationMessages.idempotencyKey,
              `${proactiveKeyPrefix}errand-chase:${row.id}:%`
            ),
            like(
              conversationMessages.idempotencyKey,
              `${proactiveKeyPrefix}errand-escalate:${row.id}:%`
            )
          ),
          inArray(conversationMessages.status, [
            "sending",
            "deferred",
            "failed",
          ])
        )
      );
  }
}

/**
 * The unsent lines of the watches a delete is about to take (AE140): disconnect and incognito
 * take monitor rows directly, so their queued lines are dropped first, in the same transaction and
 * under the rows' locks, as the end step drops them.
 */
export async function dropLinesOfWatchesWhere<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, where: ReturnType<typeof and>) {
  const rows = await database
    .select({ id: monitors.id, state: monitors.state })
    .from(monitors)
    .where(where)
    .orderBy(asc(monitors.id))
    .for("update");
  await dropUnsentLines(database, rows);
}

/**
 * Watches ended in one step (core-build, AE128, I1 and I5): each row locked, set to `status` with
 * its draft and its errand log gone, and its unsent lines dropped, in one transaction. Under a
 * legal hold nothing of a row is rewritten but its status. `onlyIf` is checked on each locked row
 * as it stands, so a time limit's end re-reads what the row owes (AE108). What ended, for the line
 * that says so.
 */
async function endMonitorsWhere<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly where: ReturnType<typeof and>;
    readonly status: "stopped" | "expired" | "done";
    readonly now: number;
    readonly held?: boolean | undefined;
    readonly onlyIf?: ((monitor: Monitor) => boolean) | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const locked = await transaction
      .select()
      .from(monitors)
      .where(and(input.where, inArray(monitors.status, live)))
      .orderBy(asc(monitors.id))
      .for("update");
    const rows =
      input.onlyIf === undefined
        ? locked
        : locked.filter((row) => {
            const monitor = parseMonitor(row);
            return monitor !== undefined && input.onlyIf?.(monitor) === true;
          });
    if (rows.length === 0) return [];
    await dropUnsentLines(transaction, rows);
    return transaction
      .update(monitors)
      .set(
        input.held === true
          ? { status: input.status, updatedAt: new Date(input.now) }
          : {
              status: input.status,
              state: sql`(${withoutDraft}) - 'parked'`,
              updatedAt: new Date(input.now),
            }
      )
      .where(
        inArray(
          monitors.id,
          rows.map(({ id }) => id)
        )
      )
      .returning();
  });
}

/** Statuses that still count against the cap and show in the list. A chaser waiting on them is live. */
const live: readonly MonitorStatus[] = ["active", "paused", "waiting"];

const ownedBy = (scope: AccessScope) =>
  and(
    eq(monitors.workspaceId, scope.workspaceId),
    eq(monitors.createdByUserId, scope.userId)
  );

/** A row as this code reads it, or nothing if its target or state is in a shape it does not know. */
function parseMonitor(row: Row) {
  const target = monitorTargetSchema.safeParse(row.target);
  const state = monitorStateSchema.safeParse(row.state);
  if (!target.success || !state.success || target.data.kind !== row.kind) {
    return undefined;
  }
  return { ...row, target: target.data, state: state.data };
}

export type Monitor = NonNullable<ReturnType<typeof parseMonitor>>;

export interface NewMonitor {
  readonly scope: AccessScope;
  readonly market: string;
  readonly conversationChannel: string;
  readonly conversationId: string;
  readonly label: string;
  readonly target: MonitorTarget;
  readonly state: MonitorState;
  readonly host: string | undefined;
  readonly everyMinutes: number;
  readonly fasterAgreed: boolean;
  /** They said to be told at once, even at night (N12, decision NL14). */
  readonly atNight?: boolean | undefined;
  readonly afterHit: "stop" | "keep";
  readonly offer: "none" | "buy" | "book";
  readonly id: string;
  readonly nextCheckAt: number;
  readonly expiresAt: number;
  readonly now: number;
}

/**
 * Make one, unless they already have as many as one person may. The count and the insert are one
 * step under a lock on the person, so two at once cannot both take the last place. What they ask
 * for and what filing their mail follows (AM14) have a place each, so neither crowds the other.
 */
export async function createMonitor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: NewMonitor) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`monitors:${input.scope.workspaceId}:${input.scope.userId}`}))`
    );
    // What they ask for, what filing follows (AM14), their briefs (WT9) and a care reminder's
    // missed-tap watches (CR7) have a place each.
    const own =
      input.target.kind === "filed" ||
      input.target.kind === "brief" ||
      input.target.kind === "unconfirmed";
    const [held] = await transaction
      .select({ count: sql<number>`count(*)::int` })
      .from(monitors)
      .where(
        and(
          ownedBy(input.scope),
          inArray(monitors.status, live),
          own
            ? eq(monitors.kind, input.target.kind)
            : and(
                ne(monitors.kind, "filed"),
                ne(monitors.kind, "brief"),
                ne(monitors.kind, "unconfirmed")
              )
        )
      );
    const count = held?.count ?? 0;
    const cap =
      input.target.kind === "filed"
        ? monitorLimits.filedPerPerson
        : input.target.kind === "brief"
          ? monitorLimits.briefsPerPerson
          : input.target.kind === "unconfirmed"
            ? monitorLimits.unconfirmedPerPerson
            : monitorLimits.perPerson;
    if (count >= cap) {
      return { outcome: "full" as const, count };
    }
    const at = new Date(input.now);
    const [row] = await transaction
      .insert(monitors)
      .values({
        id: input.id,
        workspaceId: input.scope.workspaceId,
        createdByUserId: input.scope.userId,
        market: input.market,
        conversationChannel: input.conversationChannel,
        conversationId: input.conversationId,
        kind: input.target.kind,
        label: input.label,
        target: input.target,
        state: input.state,
        host: input.host ?? null,
        everyMinutes: input.everyMinutes,
        fasterAgreed: input.fasterAgreed,
        atNight: input.atNight ?? false,
        afterHit: input.afterHit,
        offer: input.offer,
        nextCheckAt: new Date(input.nextCheckAt),
        expiresAt: new Date(input.expiresAt),
        createdAt: at,
        updatedAt: at,
      })
      .returning();
    const monitor = row && parseMonitor(row);
    if (!monitor) throw new Error("The monitor was not saved.");
    return { outcome: "created" as const, monitor };
  });
}

/**
 * Chasers whose time came inside a window and that have not fired: what came due while the
 * deployment was down, folded into its one offline line and then sent once by the sweep (W-46,
 * wave 7 leftover 5, decision CH14), each with the time it came due. An errand watch's chaser is
 * due when the watch as it stands says (core-fix, AE148): their named time, a desk's promise or
 * the send's own, and only while no line or chaser went for that time and its party has not
 * answered (`errandChaseDue`), so the line never names a chase already settled or one at the
 * wrong time.
 */
export async function chasersDueBetween<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly from: number; readonly to: number }
) {
  const rows = await database
    .select()
    .from(monitors)
    .where(
      and(
        eq(monitors.kind, "reply"),
        eq(monitors.status, "active"),
        or(
          sql`(${monitors.target}->'chase'->>'at')::bigint between ${input.from} and ${input.to}`,
          // An errand's chase time is worked out from its log, not read off the row.
          and(
            sql`${monitors.target} ? 'errand'`,
            sql`${monitors.target} ? 'chase'`
          )
        )
      )
    )
    .orderBy(asc(monitors.createdAt))
    .limit(500);
  return rows.flatMap((row) => {
    const monitor = parseMonitor(row);
    if (monitor?.target.kind !== "reply") return [];
    const errand = errandOf(monitor.target);
    if (errand === undefined) {
      const at = monitor.target.chase?.at;
      return at === undefined ? [] : [{ monitor, at }];
    }
    const standing = errandStanding(errand, monitor.state);
    const at = standing.chaseAt;
    return at !== undefined &&
      at >= input.from &&
      errandChaseDue(errand, monitor.state, standing, input.to)
      ? [{ monitor, at }]
      : [];
  });
}

/** What they have being watched, oldest first, as the list numbers it. */
export async function listMonitors<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, scope: AccessScope) {
  const rows = await database
    .select()
    .from(monitors)
    .where(and(ownedBy(scope), inArray(monitors.status, live)))
    .orderBy(asc(monitors.createdAt), asc(monitors.id));
  return rows.flatMap((row) => {
    const monitor = parseMonitor(row);
    return monitor ? [monitor] : [];
  });
}

/**
 * Stop, pause or resume one of theirs. Only one that is still live can change, and a resumed one
 * is looked at again from now. A stop is the end step (core-build, AE128): its row locked, its
 * draft and errand log gone and its unsent lines dropped in the same transaction.
 */
export async function setMonitorStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly status: "stopped" | "paused" | "active";
    readonly now: number;
  }
) {
  if (input.status === "stopped") {
    const [row] = await endMonitorsWhere(database, {
      where: and(ownedBy(input.scope), eq(monitors.id, input.id)),
      status: "stopped",
      now: input.now,
    });
    return row && parseMonitor(row);
  }
  const at = new Date(input.now);
  const change: PgUpdateSetSource<typeof monitors> = {
    status: input.status,
    updatedAt: at,
    // Whatever they set it to is theirs, no longer parked on a lapsed sign-in for a reconnect to
    // wake (AE60).
    state: sql`${monitors.state} - 'parked'`,
  };
  if (input.status === "active") {
    change.nextCheckAt = at;
    change.failures = 0;
  }
  const [row] = await database
    .update(monitors)
    .set(change)
    .where(
      and(
        ownedBy(input.scope),
        eq(monitors.id, input.id),
        inArray(monitors.status, live)
      )
    )
    .returning();
  return row && parseMonitor(row);
}

/** Stop everything they have watched. What was stopped, for the line that says so. */
export async function stopAllMonitors<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly scope: AccessScope; readonly now: number }
) {
  const stopped = await endMonitorsWhere(database, {
    where: ownedBy(input.scope),
    status: "stopped",
    now: input.now,
  });
  return stopped.map(({ id, label }) => ({ id, label }));
}

function likePattern(term: string) {
  return `%${term.replace(/[\\%_]/gu, "\\$&").replaceAll(/\s+/gu, "%")}%`;
}

/**
 * "Forget X" reaches their watches (the founders' rule that forgetting reaches every copy; 7C's
 * note at integration, decision XA8): every watch, chaser or brief of theirs whose label, target
 * or last reading names X stops at once, a chaser's held draft with it, and then the rows go;
 * under a legal hold they only stop, and stay as they are. How many stood, for the line that says
 * so: never their labels, which would say X again.
 */
export async function forgetInMonitors<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly terms: readonly string[];
    /** Whether a legal hold covers them: the watches still stop, and the rows stay. */
    readonly held: boolean;
    readonly now: number;
  }
) {
  if (input.terms.length === 0) return { stopped: 0, removed: 0 };
  const candidates = await database
    .select({
      id: monitors.id,
      status: monitors.status,
      label: monitors.label,
      target: monitors.target,
      state: monitors.state,
    })
    .from(monitors)
    .where(
      and(
        ownedBy(input.scope),
        or(
          ...input.terms.map((term) =>
            or(
              sql`${monitors.label} ILIKE ${likePattern(term)}`,
              sql`${monitors.target}::text ILIKE ${likePattern(term)}`,
              sql`${monitors.state}::text ILIKE ${likePattern(term)}`
            )
          )
        )
      )
    );
  // The pattern only finds what might hold one. The exact match is this.
  const about = candidates.filter(
    (row) =>
      mentionsTerms(row.label, input.terms) ||
      jsonMentionsTerms(JSON.stringify(row.target), input.terms) ||
      jsonMentionsTerms(JSON.stringify(row.state), input.terms)
  );
  if (about.length === 0) return { stopped: 0, removed: 0 };
  const ids = about.map(({ id }) => id);
  // Under a hold nothing of the row is rewritten, as PR12 keeps what was made: it only stops. Its
  // unsent lines go either way (AE128).
  const stopped = await endMonitorsWhere(database, {
    where: and(ownedBy(input.scope), inArray(monitors.id, ids)),
    status: "stopped",
    now: input.now,
    held: input.held,
  });
  if (input.held) return { stopped: stopped.length, removed: 0 };
  const removed = await database
    .delete(monitors)
    .where(and(ownedBy(input.scope), inArray(monitors.id, ids)))
    .returning({ id: monitors.id });
  return { stopped: stopped.length, removed: removed.length };
}

/**
 * Due monitors, each claimed under a lease of its own. A claim whose replica died is free again
 * once its lease has run out. Oldest due first.
 */
export async function claimDueMonitors<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly now: number;
    readonly limit: number;
    readonly leaseMs: number;
  }
) {
  const now = new Date(input.now);
  const due = database
    .select({ id: monitors.id })
    .from(monitors)
    .where(
      and(
        eq(monitors.status, "active"),
        lte(monitors.nextCheckAt, now),
        or(isNull(monitors.leaseUntil), lt(monitors.leaseUntil, now))
      )
    )
    .orderBy(asc(monitors.nextCheckAt))
    .limit(input.limit)
    .for("update", { skipLocked: true });
  const token = randomUUID();
  const rows = await database
    .update(monitors)
    .set({
      leaseToken: token,
      leaseUntil: new Date(input.now + input.leaseMs),
    })
    .where(inArray(monitors.id, due))
    .returning();
  return rows.map((row) => ({ row, monitor: parseMonitor(row), token }));
}

/**
 * A sweep's claims, kept a while longer as each item starts (OR-WATCH-LEASES, decision RW8): every
 * monitor this token still holds, whose lease has not run out, is held until `now + leaseMs`. A
 * batch claimed under one lease ran its items one after another past it, so a slow sweep's tail
 * was claimed again by the next and its readings thrown away by the fence. Says which this sweep
 * still holds; one it lost is someone else's, and is left alone.
 */
export async function renewMonitorLeases<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly token: string;
    readonly now: number;
    readonly leaseMs: number;
  }
) {
  const rows = await database
    .update(monitors)
    .set({ leaseUntil: new Date(input.now + input.leaseMs) })
    .where(
      and(
        eq(monitors.leaseToken, input.token),
        gt(monitors.leaseUntil, new Date(input.now))
      )
    )
    .returning({ id: monitors.id });
  return new Set(rows.map(({ id }) => id));
}

/**
 * What a check came to, written under a lock on the row (ae-races, AE105; core-build, AE129). Only
 * the lease holder can write it. A monitor no longer active (they stopped or paused it, a chain or
 * a "forget" stopped it, while it was being checked) keeps its status and state as they were left:
 * a stop's stripped draft and errand log stay stripped. The next look is the look's own where the
 * row still holds the one it was claimed with (`read`), and otherwise the earlier of the two, so a
 * look-now set while it ran (a push, a reconnect, a follow-up send, a nearer chase) is never pushed
 * out (AE104). An errand watch's look passes no state or status here: its log was merged in its
 * own step (`mergeErrandWatchLook`), and only its time limit ends it.
 */
export async function finishMonitorCheck<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly token: string;
    /** The row as the look claimed it: its next look then. */
    readonly read?: Pick<Monitor, "nextCheckAt"> | undefined;
    readonly now: number;
    readonly nextCheckAt: number;
    readonly state?: MonitorState | undefined;
    readonly failures?: number | undefined;
    readonly hit?: boolean | undefined;
    /** Where it ends up. Left out, it stays active. A chaser that fired waits on them (WT6). */
    readonly status?:
      | "done"
      | "expired"
      | "failed"
      | "stopped"
      | "waiting"
      /** Parked: their sign-in lapsed, and connecting again wakes it (ae-r2, AE60). */
      | "paused"
      | undefined;
    /** It was not looked at, only put off, so its last check stays as it was. */
    readonly deferred?: boolean | undefined;
  }
) {
  const at = new Date(input.now);
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(monitors)
      .where(
        and(eq(monitors.id, input.id), eq(monitors.leaseToken, input.token))
      )
      .for("update");
    // Fenced: another look holds it now, or it is gone.
    if (!row) return false;
    const change: PgUpdateSetSource<typeof monitors> = {
      leaseToken: null,
      leaseUntil: null,
      updatedAt: at,
    };
    if (!input.deferred) change.lastCheckedAt = at;
    if (input.hit) {
      change.hits = sql`${monitors.hits} + 1`;
      change.lastHitAt = at;
    }
    // Only an active row is claimed, so one that is not was changed while it was looked at: that
    // stop, pause or settling stands whole, its state included (AE105, AE106).
    if (row.status === "active") {
      const computed = new Date(input.nextCheckAt);
      const moved =
        input.read !== undefined &&
        row.nextCheckAt.getTime() !== input.read.nextCheckAt.getTime();
      change.nextCheckAt =
        moved && row.nextCheckAt.getTime() < computed.getTime()
          ? row.nextCheckAt
          : computed;
      if (input.state !== undefined) change.state = input.state;
      // A watch that is over keeps no errand record (ae-r1, critic low 21).
      if (input.status !== undefined && endStatuses.has(input.status)) {
        change.state =
          input.state === undefined
            ? withoutDraft
            : endedErrandState(input.state);
      }
      if (input.failures !== undefined) change.failures = input.failures;
      if (input.status !== undefined) change.status = input.status;
    }
    await transaction
      .update(monitors)
      .set(change)
      .where(eq(monitors.id, input.id));
    return true;
  });
}

/**
 * One monitor claimed now, under a lease, whenever it was due: filing a trip's later mail checks
 * its monitor at once rather than at the next sweep (AM14). Undefined when it is not active or
 * someone else holds it.
 */
export async function claimMonitorNow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly now: number; readonly leaseMs: number }
) {
  const now = new Date(input.now);
  const token = randomUUID();
  const [row] = await database
    .update(monitors)
    .set({ leaseToken: token, leaseUntil: new Date(input.now + input.leaseMs) })
    .where(
      and(
        eq(monitors.id, input.id),
        eq(monitors.status, "active"),
        or(isNull(monitors.leaseUntil), lt(monitors.leaseUntil, now))
      )
    )
    .returning();
  return row ? { row, monitor: parseMonitor(row), token } : undefined;
}

/**
 * Their live monitors that follow one of these filed items, so a later mail under the same
 * reference finds the one already following it rather than starting another (AM14).
 */
export async function filedMonitorsFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly scope: AccessScope; readonly itemIds: readonly string[] }
) {
  if (input.itemIds.length === 0) return [];
  const rows = await database
    .select()
    .from(monitors)
    .where(
      and(
        ownedBy(input.scope),
        eq(monitors.kind, "filed"),
        inArray(monitors.status, live),
        inArray(sql<string>`${monitors.target}->>'itemId'`, [...input.itemIds])
      )
    )
    .orderBy(asc(monitors.createdAt));
  return rows.flatMap((row) => {
    const monitor = parseMonitor(row);
    return monitor ? [monitor] : [];
  });
}

/**
 * A chain step's watch as it stands (ae-decouple, AE95): its status; whether it is an errand
 * watch a mail send made, which no end of the chain stops; and whether every To party it asked
 * has answered, refused or bounced, by its own record, for the step to move on.
 */
export async function watchStandingOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select({
      status: monitors.status,
      target: monitors.target,
      state: monitors.state,
      // Asked of the stored row itself, so one this code cannot read is still known as one.
      errand: sql<boolean>`(${monitors.target} ? 'errand')`,
    })
    .from(monitors)
    .where(eq(monitors.id, id));
  if (!row) return undefined;
  const target = monitorTargetSchema.safeParse(row.target).data;
  const state = monitorStateSchema.safeParse(row.state).data;
  const errand =
    target?.kind === "reply" && target.errand !== undefined
      ? { ...target, errand: target.errand }
      : undefined;
  return {
    status: row.status,
    errand: row.errand,
    answered:
      errand !== undefined && state !== undefined
        ? errandToAnswered(errand, state)
        : false,
  };
}

/** One monitor as it stands, by its id, or undefined where it is gone or unreadable. */
export async function monitorById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(monitors)
    .where(eq(monitors.id, id));
  return row && parseMonitor(row);
}

/** Its status now, read again just before an alert goes, so a stop that came in wins. */
export async function monitorStatusOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select({ status: monitors.status })
    .from(monitors)
    .where(eq(monitors.id, id));
  return row?.status;
}

/**
 * One of theirs by the first eight characters of its id, as a button names it (WT6). Only theirs,
 * and only one: two that share the eight are no answer at all.
 */
export async function monitorByHandle<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly scope: AccessScope; readonly handle: string }
) {
  if (!/^[0-9a-f]{8}$/u.test(input.handle)) return undefined;
  const rows = await database
    .select()
    .from(monitors)
    .where(
      and(
        ownedBy(input.scope),
        sql`${monitors.id}::text like ${`${input.handle}%`}`
      )
    )
    .limit(2);
  const [row] = rows;
  return rows.length === 1 && row ? parseMonitor(row) : undefined;
}

/**
 * A plain chaser or watch settled by them from its buttons: only from the status the tap was read
 * against, so two taps settle it once. An errand watch's taps never come here: they write only the
 * person's own fields, each in its own step (`setErrandChaseAt`, `claimErrandChaser`).
 */
export async function settleMonitor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly from: MonitorStatus;
    readonly to: MonitorStatus;
    readonly state?: MonitorState | undefined;
    readonly target?: MonitorTarget | undefined;
    readonly nextCheckAt?: number | undefined;
    readonly now: number;
  }
) {
  const change: PgUpdateSetSource<typeof monitors> = {
    status: input.to,
    updatedAt: new Date(input.now),
  };
  if (input.state !== undefined) change.state = input.state;
  if (input.target !== undefined) change.target = input.target;
  if (input.nextCheckAt !== undefined) {
    change.nextCheckAt = new Date(input.nextCheckAt);
  }
  const [row] = await database
    .update(monitors)
    .set(change)
    .where(
      and(
        ownedBy(input.scope),
        eq(monitors.id, input.id),
        eq(monitors.status, input.from)
      )
    )
    .returning();
  return row && parseMonitor(row);
}

/**
 * Their active reply watches and chasers read in their Gmail, oldest first, for a push on their
 * mailbox (GPU8): a watch made by either form of their id, and only one read in Gmail (a watch with
 * no mailbox named is Gmail's, WA13). Ids only, at most `limit`.
 */
export async function activeReplyWatches<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly limit: number }
) {
  const rows = await database
    .select({ id: monitors.id })
    .from(monitors)
    .where(
      and(
        inArray(monitors.createdByUserId, [
          input.userId,
          `better-auth:${input.userId}`,
        ]),
        eq(monitors.kind, "reply"),
        eq(monitors.status, "active"),
        sql`coalesce(${monitors.target}->>'mailbox', 'google') = 'google'`
      )
    )
    .orderBy(asc(monitors.createdAt))
    .limit(input.limit);
  return rows.map(({ id }) => id);
}

/** Either form of their id a watch may have been made under (WA13's `better-auth:` prefix). */
function madeBy(userId: string) {
  return inArray(monitors.createdByUserId, [userId, `better-auth:${userId}`]);
}

/** A watch parked on this provider because its sign-in lapsed (AE60): never an errand watch. */
function parkedOn(provider: string) {
  return and(
    eq(monitors.status, "paused"),
    sql`${monitors.state}->'parked'->>'reason' = 'connection'`,
    sql`${monitors.state}->'parked'->>'provider' = ${provider}`
  );
}

/** An errand watch whose reads are failing now, by its log (AE124): a fact, never a status. */
const errandReadsFailing = and(
  eq(monitors.status, "active"),
  sql`${monitors.target} ? 'errand'`,
  sql`${monitors.state}#>>'{reply,errand,read,reason}' is not null`
);

/**
 * Their watches parked on a lapsed sign-in at this provider, active again now that it is connected
 * (ae-r2, AE60): due at once, no failure carried, the park's code gone and the rest of the state,
 * `reply.since` included, as it was. A pause they made themselves is never woken. And their errand
 * watches whose reads were failing in Gmail, brought forward to now (AE124): only their next look
 * moves, earlier, never their status. Ids, oldest first, at most `limit`.
 */
export async function wakeParkedMonitors<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly provider: string;
    readonly now: number;
    readonly limit: number;
  }
) {
  const at = new Date(input.now);
  const parked = database
    .select({ id: monitors.id })
    .from(monitors)
    .where(and(madeBy(input.userId), parkedOn(input.provider)))
    .orderBy(asc(monitors.createdAt))
    .limit(input.limit);
  const woken = await database
    .update(monitors)
    .set({
      status: "active",
      state: sql`${monitors.state} - 'parked'`,
      nextCheckAt: at,
      failures: 0,
      updatedAt: at,
    })
    .where(and(inArray(monitors.id, parked), parkedOn(input.provider)))
    .returning({ id: monitors.id, createdAt: monitors.createdAt });
  const errands =
    input.provider === "google"
      ? await database
          .update(monitors)
          .set(lookSooner(input.now))
          .where(and(madeBy(input.userId), errandReadsFailing))
          .returning({ id: monitors.id, createdAt: monitors.createdAt })
      : [];
  return [...woken, ...errands.slice(0, input.limit)]
    .toSorted(
      (one, other) => one.createdAt.getTime() - other.createdAt.getTime()
    )
    .map(({ id }) => id);
}

/**
 * Watches whose time ran out with nothing to look at them (AE60, AE108): one parked on a sign-in
 * never renewed is over, with a chaser's draft gone (critic low 21); nothing could be read, so
 * nothing is said, and the line in each reply that needs the account told them it lapsed. An errand
 * watch they paused themselves ends at its limit too (I1), its unsent lines dropped in the same
 * step. An errand watch is never parked: its own look at its limit ends it, saying so. How many.
 */
export async function endParkedPastExpiry<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: { readonly now: number }) {
  const at = new Date(input.now);
  const errand = sql`${monitors.target} ? 'errand'`;
  const ended = await database
    .update(monitors)
    .set({
      status: "expired",
      state: sql`(${withoutDraft}) - 'parked'`,
      updatedAt: at,
    })
    .where(
      and(
        eq(monitors.status, "paused"),
        sql`${monitors.state}->'parked'->>'reason' = 'connection'`,
        lte(monitors.expiresAt, at),
        sql`not (${errand})`
      )
    )
    .returning({ id: monitors.id });
  const paused = await endMonitorsWhere(database, {
    where: and(
      eq(monitors.status, "paused"),
      errand,
      lte(monitors.expiresAt, at)
    ),
    status: "expired",
    now: input.now,
  });
  return ended.length + paused.length;
}

/**
 * Their oldest live errand watch read in their Gmail, parked or not, for the reconnect line to name
 * (ae-r2, AE61). Undefined when none is open.
 */
export async function openErrandWatchOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: { readonly userId: string }) {
  const rows = await database
    .select()
    .from(monitors)
    .where(
      and(
        madeBy(input.userId),
        eq(monitors.kind, "reply"),
        inArray(monitors.status, ["active", "paused", "waiting"]),
        sql`${monitors.target} ? 'errand'`,
        sql`coalesce(${monitors.target}->>'mailbox', 'google') = 'google'`
      )
    )
    .orderBy(asc(monitors.createdAt))
    .limit(1);
  const [row] = rows;
  return row ? parseMonitor(row) : undefined;
}

/**
 * The watch a send that asked something carries (core-build, AE123, I4), in one transaction under
 * the person's lock (the one `createMonitor` takes, so two sends in one thread go one after the
 * other) and a row lock on the thread's live errand watch. With one live (active, or paused by
 * them), the send is added to it in one update: its Message-ID and parties (`errandFollowUp`), its
 * chase, its time limit by the later of the two, and a look at once; a pause of theirs is lifted,
 * since the send's card said it would be watched. Its id, its errand row and any chain step that
 * names it never change, and nothing a look wrote is touched. With none, `fresh` is made. What is
 * returned exists: the caller says "watching" only for it. A send that asks nothing (`send.asks`
 * false, core-fix, AE146) only joins a live watch: its Message-ID and parties, its time limit as
 * it was; with none live, nothing is made (`none`).
 */
export async function watchErrandSend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly fresh: NewMonitor & { readonly target: ErrandWatchTarget };
    readonly send: Parameters<typeof errandFollowUp>[1];
  }
): Promise<
  | { readonly outcome: "created" | "added"; readonly monitor: Monitor }
  | { readonly outcome: "full" }
  | { readonly outcome: "none" }
> {
  const { fresh } = input;
  const asks = input.send.asks !== false;
  const threadId = fresh.target.threadId;
  if (threadId === undefined) {
    return asks ? createMonitor(database, fresh) : { outcome: "none" as const };
  }
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`monitors:${fresh.scope.workspaceId}:${fresh.scope.userId}`}))`
    );
    const [row] = await transaction
      .select()
      .from(monitors)
      .where(
        and(
          ownedBy(fresh.scope),
          eq(monitors.kind, "reply"),
          inArray(monitors.status, ["active", "paused"]),
          sql`${monitors.target}->>'threadId' = ${threadId}`,
          sql`${monitors.target} ? 'errand'`
        )
      )
      .orderBy(desc(monitors.createdAt))
      .limit(1)
      .for("update");
    const current = row && parseMonitor(row);
    const errand = current && errandOf(current.target);
    if (!current || !errand) {
      return asks
        ? createMonitor(transaction, fresh)
        : { outcome: "none" as const };
    }
    const target = monitorTargetSchema.parse(
      errandFollowUp(errand, input.send)
    );
    const at = new Date(fresh.now);
    const [updated] = await transaction
      .update(monitors)
      .set({
        target,
        // A send that asks nothing lifts no pause of theirs and moves no time limit (AE146).
        status: asks ? "active" : current.status,
        expiresAt: asks
          ? new Date(Math.max(current.expiresAt.getTime(), fresh.expiresAt))
          : current.expiresAt,
        ...lookSooner(fresh.now),
        updatedAt: at,
      })
      .where(eq(monitors.id, current.id))
      .returning();
    const monitor = updated && parseMonitor(updated);
    if (!monitor) throw new Error("The watch was not saved.");
    return { outcome: "added" as const, monitor };
  });
}

/**
 * A look's log merged onto an errand watch as it stands (core-build, AE121, I3): the row locked,
 * and written only while it is live (active, or paused by them), so a stop's purge stays purged
 * (AE105). Every field merges by set-if-absent, max or union (`mergeErrandLook`), so two looks,
 * or a stale one, agree. Each reading newly marked told counts as a hit, for the spacing between
 * lines (BD2). The row as committed, or undefined where it is over or gone.
 */
export async function mergeErrandWatchLook<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly look: ErrandLook;
    readonly now: number;
  }
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(monitors)
      .where(
        and(
          eq(monitors.id, input.id),
          inArray(monitors.status, ["active", "paused"])
        )
      )
      .for("update");
    const monitor = row && parseMonitor(row);
    const errand = monitor && errandOf(monitor.target);
    if (!monitor || !errand) return undefined;
    const before = monitor.state.reply?.errand?.readings ?? {};
    const state = monitorStateSchema.parse(
      mergeErrandLook(monitor.state, input.look, errand)
    );
    const after = state.reply?.errand?.readings ?? {};
    // A quiet reading the case card or a rider showed is no message of the watch's (er-r4, EC2):
    // only a line that went counts as a hit, which the spacing between lines reads.
    const newlyTold = Object.entries(after).filter(
      ([key, reading]) =>
        reading.toldAt !== undefined &&
        before[key]?.toldAt === undefined &&
        input.look.told?.[key] !== undefined
    ).length;
    const toldChaser =
      (state.reply?.chase?.toldFor ?? 0) >
      (monitor.state.reply?.chase?.toldFor ?? 0)
        ? 1
        : 0;
    const hits = newlyTold + toldChaser;
    const at = new Date(input.now);
    const change: PgUpdateSetSource<typeof monitors> = { state, updatedAt: at };
    if (hits > 0) {
      change.hits = sql`${monitors.hits} + ${hits}`;
      change.lastHitAt = at;
    }
    const [updated] = await transaction
      .update(monitors)
      .set(change)
      .where(eq(monitors.id, input.id))
      .returning();
    return updated && parseMonitor(updated);
  });
}

/**
 * An errand watch at its time limit ended (I1; core-build, AE131): the row locked, still live, past
 * `expiresAt`, and owing no line, or a day past its limit whatever it owes; its unsent lines
 * dropped in the same step. Undefined where it was not ended: a follow-up moved its limit, a line
 * is still owed, or they ended it first.
 */
export async function endErrandAtLimit<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly now: number; readonly graceMs: number }
) {
  const [ended] = await endMonitorsWhere(database, {
    where: and(
      eq(monitors.id, input.id),
      lte(monitors.expiresAt, new Date(input.now))
    ),
    status: "expired",
    now: input.now,
    onlyIf: (monitor) => {
      const errand = errandOf(monitor.target);
      if (errand === undefined) return true;
      return (
        input.now >= monitor.expiresAt.getTime() + input.graceMs ||
        errandStanding(errand, monitor.state).owed.length === 0
      );
    },
  });
  return ended && parseMonitor(ended);
}

/**
 * What a person's action that wants a look sooner writes (core-build, AE129): the next look at
 * `at` at the latest, and any look's lease let go. A look running then was claimed while the row
 * was already due, so lowering its next look alone would change nothing it could see; with its
 * lease gone, its finish is fenced and writes no next look of its own, the row stays due, and the
 * next sweep (or a look claimed at once) reads it. No write of a look depends on its lease, so a
 * second look meanwhile is only a second read (I3).
 */
function lookSooner(at: number, always = true) {
  const when = new Date(at);
  if (always) {
    return {
      nextCheckAt: sql`least(${monitors.nextCheckAt}, ${when})`,
      leaseToken: null,
      leaseUntil: null,
    };
  }
  // Only where it is sooner than the next look as it stands: a later chase time leaves a running
  // look to finish as it would.
  const sooner = sql`${when} < ${monitors.nextCheckAt}`;
  return {
    nextCheckAt: sql`least(${monitors.nextCheckAt}, ${when})`,
    leaseToken: sql`case when ${sooner} then null else ${monitors.leaseToken} end`,
    leaseUntil: sql`case when ${sooner} then null else ${monitors.leaseUntil} end`,
  };
}

/**
 * A look brought forward to `at` at the latest (core-build, AE129): a push on their mailbox, a
 * reconnect. Only ever earlier, and a look running meanwhile never pushes it out.
 */
export async function lowerMonitorNextCheck<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly at: number }
) {
  await database
    .update(monitors)
    .set(lookSooner(input.at))
    .where(and(eq(monitors.id, input.id), eq(monitors.status, "active")));
}

/**
 * One person action on an errand watch's own fields (I3): the row locked, theirs and live, and
 * `change` worked out from it as it stands. A look never writes these fields, so nothing a look
 * did meanwhile is lost and no tap ever waits on one. Undefined where it is not theirs, not live,
 * not an errand watch, or `change` leaves it.
 */
async function changeErrandWatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope?: AccessScope | undefined;
    readonly id: string;
    readonly now: number;
    readonly change: (
      monitor: Monitor,
      errand: ErrandWatchTarget
    ) =>
      | {
          readonly target: ErrandWatchTarget;
          readonly nextCheckAt?: number | undefined;
        }
      | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(monitors)
      .where(
        and(
          input.scope === undefined ? undefined : ownedBy(input.scope),
          eq(monitors.id, input.id),
          inArray(monitors.status, ["active", "paused"])
        )
      )
      .for("update");
    const monitor = row && parseMonitor(row);
    const errand = monitor && errandOf(monitor.target);
    if (!monitor || !errand) return undefined;
    const change = input.change(monitor, errand);
    if (change === undefined) return undefined;
    const set: PgUpdateSetSource<typeof monitors> = {
      target: monitorTargetSchema.parse(change.target),
      updatedAt: new Date(input.now),
    };
    if (change.nextCheckAt !== undefined) {
      Object.assign(set, lookSooner(change.nextCheckAt, false));
    }
    const [updated] = await transaction
      .update(monitors)
      .set(set)
      .where(eq(monitors.id, input.id))
      .returning();
    return updated && parseMonitor(updated);
  });
}

/**
 * Their own time for an errand's chaser ([Later], "nudge me Friday"; AE101): it wins over a
 * promise's for the send it was named after, and the watch looks then at the latest (AE100).
 */
export async function setErrandChaseAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly at: number;
    readonly now: number;
  }
) {
  return changeErrandWatch(database, {
    scope: input.scope,
    id: input.id,
    now: input.now,
    change: (_monitor, errand) =>
      errand.chase === undefined
        ? undefined
        : {
            target: {
              ...errand,
              chase: { ...errand.chase, at: input.at, namedAt: input.now },
            },
            nextCheckAt: input.at,
          },
  });
}

/**
 * A [Send] on an errand's chaser taken in hand (core-build, AE137): for the chase time `of`, while
 * no chaser went for it and no other tap holds it (a claim younger than `claimMs`). The second of
 * two taps finds it held and sends nothing. The row, or undefined.
 */
export async function claimErrandChaser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly of: number;
    readonly now: number;
    readonly claimMs: number;
  }
) {
  return changeErrandWatch(database, {
    scope: input.scope,
    id: input.id,
    now: input.now,
    change: (monitor, errand) => {
      const chase = errand.chase;
      if (chase === undefined || monitor.status !== "active") return undefined;
      if ((chase.sentFor ?? 0) >= input.of) return undefined;
      const claim = chase.sendClaim;
      if (
        claim !== undefined &&
        claim.for === input.of &&
        input.now - claim.at < input.claimMs
      ) {
        return undefined;
      }
      return {
        target: {
          ...errand,
          chase: { ...chase, sendClaim: { for: input.of, at: input.now } },
        },
      };
    },
  });
}

/**
 * A [Send]'s end (AE137): `sent`, the chaser for `of` went, never again for that time or an
 * earlier one (`sentFor` by max); otherwise its claim is let go, where it is still this tap's, so
 * [Send] can be tapped again at once. Its words stay either way until a look drops them.
 */
export async function settleErrandChaser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly of: number;
    readonly claimedAt: number;
    readonly sent: boolean;
    readonly now: number;
  }
) {
  return changeErrandWatch(database, {
    id: input.id,
    now: input.now,
    change: (_monitor, errand) => {
      const chase = errand.chase;
      if (chase === undefined) return undefined;
      const ours =
        chase.sendClaim?.for === input.of &&
        chase.sendClaim.at === input.claimedAt;
      return {
        target: {
          ...errand,
          chase: {
            ...chase,
            sentFor: input.sent
              ? Math.max(chase.sentFor ?? 0, input.of)
              : chase.sentFor,
            sendClaim: ours ? undefined : chase.sendClaim,
          },
        },
      };
    },
  });
}

/**
 * Their reply watches touched since a moment, whatever their status, for a brief: chasers that
 * closed because they replied, and chasers that fired and slipped (WT9, W-16, W-30).
 */
export async function replyWatchesSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly scope: AccessScope; readonly since: number }
) {
  const rows = await database
    .select()
    .from(monitors)
    .where(
      and(
        ownedBy(input.scope),
        eq(monitors.kind, "reply"),
        sql`${monitors.updatedAt} >= ${new Date(input.since)}`
      )
    )
    .orderBy(asc(monitors.updatedAt))
    .limit(50);
  return rows.flatMap((row) => {
    const monitor = parseMonitor(row);
    return monitor ? [monitor] : [];
  });
}

/**
 * Everything they have watched here, for their export (master plan 10.8, rule 8): what each
 * watches, as they set it, how it stands, what its last look read, and a chaser's draft while it
 * is held for their [Send]. A page's words or a mail's body were never kept, so none is here.
 * Rows go with their workspace membership on erasure, and a draft goes once it is sent.
 */
export async function monitorsForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, workspaceId: string) {
  const rows = await database
    .select()
    .from(monitors)
    .where(eq(monitors.workspaceId, workspaceId))
    .orderBy(asc(monitors.createdAt));
  return rows.flatMap((row) => {
    const monitor = parseMonitor(row);
    if (!monitor) return [];
    return [
      {
        label: monitor.label,
        kind: monitor.kind,
        status: monitor.status,
        watches: monitor.target,
        lastLook: {
          price: monitor.state.price,
          fare: monitor.state.fare,
          slot: monitor.state.slot,
          calendar: monitor.state.calendar,
        },
        draftHeldForYou: monitor.state.reply?.chase?.words ?? null,
        setAt: monitor.createdAt,
        lastAlert: monitor.lastHitAt,
        until: monitor.expiresAt,
      },
    ];
  });
}

/**
 * An errand closed on their word (er-r56, plan round 5; I1, I5): its watch and every live errand
 * watch of theirs in the same thread end `done` in one step, under their row locks, with their
 * unsent lines dropped and their logs purged (readings, gists, promises, chaser drafts), as every
 * end step does. Their own question and any escalation draft go from the targets too; the one
 * watch closed by the tap keeps only the close-out it drafted, code's words, for a [Send it] that
 * alone sends it. The close-out is worked out from the tapped watch as this step's lock read it
 * (`closeOutOf`; er-esc, EG5), never from a copy read before, and that row comes back as `locked`
 * so whatever the close says is read from the same row. The watch closed, the siblings ended with
 * it and the row as locked, or undefined where it was not theirs or not live.
 */
export async function closeErrandWatches<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly now: number;
    readonly closeOutOf?: (locked: Monitor) => ErrandCloseOut | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [main] = await transaction
      .select()
      .from(monitors)
      .where(
        and(
          ownedBy(input.scope),
          eq(monitors.id, input.id),
          inArray(monitors.status, live)
        )
      )
      .for("update");
    const locked = main && parseMonitor(main);
    const errand = locked && errandOf(locked.target);
    if (!locked || !errand) return undefined;
    const closeOut = input.closeOutOf?.(locked);
    const thread = errand.threadId;
    const others =
      thread === undefined
        ? []
        : (
            await transaction
              .select()
              .from(monitors)
              .where(
                and(
                  ownedBy(input.scope),
                  ne(monitors.id, input.id),
                  eq(monitors.kind, "reply"),
                  inArray(monitors.status, live),
                  sql`${monitors.target}->>'threadId' = ${thread}`,
                  sql`${monitors.target} ? 'errand'`
                )
              )
              .orderBy(asc(monitors.id))
              .for("update")
          ).filter((row) => {
            const monitor = parseMonitor(row);
            return (
              monitor !== undefined && errandOf(monitor.target) !== undefined
            );
          });
    const rows = [main, ...others];
    await dropUnsentLines(transaction, rows);
    const at = new Date(input.now);
    const ended: Monitor[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- The one watch and its few siblings, in one step. */
    for (const row of rows) {
      const monitor = parseMonitor(row);
      const own = monitor && errandOf(monitor.target);
      if (!monitor || !own) continue;
      const { question: _question, ...record } = own.errand;
      const { escalation: _escalation, ...rest } = own;
      const target = monitorTargetSchema.parse({
        ...rest,
        errand: record,
        closeOut: row.id === input.id ? closeOut : undefined,
      });
      const [updated] = await transaction
        .update(monitors)
        .set({
          status: "done",
          target,
          state: endedErrandState(monitor.state),
          updatedAt: at,
        })
        .where(eq(monitors.id, row.id))
        .returning();
      const parsed = updated && parseMonitor(updated);
      if (parsed) ended.push(parsed);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const [first, ...siblings] = ended;
    return first === undefined
      ? undefined
      : { closed: first, siblings, locked };
  });
}

/**
 * An escalation's mail step drafted on their tap (er-r56, plan round 6; esc, EX5; I3): a person's
 * write to the watch's own target, under its row lock while it is active, and only where `holds`
 * says, on the row as locked, that the step is still earned for the very step and window it was
 * drafted for. It replaces any earlier draft, so the new digest makes every older [Send it] out of
 * date; a [Send it] in hand on a draft of the same digest keeps its hold, since its mail is the
 * same. The steps whose mail went are never touched here (EX2), and a portal step never comes here.
 */
export async function setErrandEscalationDraft<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly now: number;
    readonly draft: Omit<ErrandEscalationDraft, "claimAt">;
    /** Whether the step is still earned for this draft, on the row as this write locked it. */
    readonly holds: (locked: Monitor) => boolean;
  }
) {
  return changeErrandWatch(database, {
    scope: input.scope,
    id: input.id,
    now: input.now,
    change: (monitor, errand) => {
      const record = errand.escalation;
      if (
        monitor.status !== "active" ||
        record?.unreadable === true ||
        !input.holds(monitor)
      ) {
        return undefined;
      }
      const held =
        record?.draft?.digest === input.draft.digest
          ? record.draft.claimAt
          : undefined;
      return {
        target: {
          ...errand,
          escalation: {
            sent: record?.sent ?? [],
            draft: { ...input.draft, claimAt: held },
          },
        },
      };
    },
  });
}

/**
 * An escalation's [Send it] taken in hand (er-r56; esc, EX5): only for the draft whose digest the
 * button names, while it has not gone and no other tap holds it (two taps send one mail), and only
 * where `holds` says, on the row as locked, that the step is still earned for the draft's step and
 * window. The hold lapses by time, so a crash leaves nothing to undo. The row, or undefined.
 */
export async function claimErrandEscalation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly digest: string;
    readonly now: number;
    readonly claimMs: number;
    readonly holds: (locked: Monitor) => boolean;
  }
) {
  return changeErrandWatch(database, {
    scope: input.scope,
    id: input.id,
    now: input.now,
    change: (monitor, errand) => {
      const record = errand.escalation;
      const draft = record?.draft;
      if (
        monitor.status !== "active" ||
        record === undefined ||
        draft === undefined ||
        draft.digest !== input.digest ||
        record.sent.some(({ digest }) => digest === input.digest) ||
        (draft.claimAt !== undefined &&
          input.now - draft.claimAt < input.claimMs) ||
        !input.holds(monitor)
      ) {
        return undefined;
      }
      return {
        target: {
          ...errand,
          escalation: { ...record, draft: { ...draft, claimAt: input.now } },
        },
      };
    },
  });
}

/**
 * An escalation's [Send it] settled (esc, EX2): where its mail went, the step joins `sent` with
 * when, once per digest, so a settle tried again after a lost answer never climbs twice, and the
 * draft it sent goes; where it did not, this tap's hold is let go and the draft stays to tap again.
 * A newer draft that replaced it meanwhile is left as it is: the step it was drafted for has moved,
 * so no [Send it] of it can be claimed.
 */
export async function settleErrandEscalation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly digest: string;
    readonly claimedAt: number;
    /** The step and when its mail went; left out, nothing went. */
    readonly sent?: { readonly rung: string; readonly at: number } | undefined;
    readonly now: number;
  }
) {
  return changeErrandWatch(database, {
    id: input.id,
    now: input.now,
    change: (_monitor, errand) => {
      const record = errand.escalation;
      if (record === undefined || record.unreadable === true) return undefined;
      const draft = record.draft;
      const own = draft?.digest === input.digest;
      if (input.sent === undefined) {
        if (!own || draft.claimAt !== input.claimedAt) return undefined;
        return {
          target: {
            ...errand,
            escalation: { ...record, draft: { ...draft, claimAt: undefined } },
          },
        };
      }
      const already = record.sent.some(({ digest }) => digest === input.digest);
      return {
        target: {
          ...errand,
          escalation: {
            sent: already
              ? record.sent
              : [
                  ...record.sent,
                  {
                    rung: input.sent.rung,
                    at: input.sent.at,
                    digest: input.digest,
                  },
                ].slice(-8),
            draft: own ? undefined : draft,
          },
        },
      };
    },
  });
}

/**
 * A portal step they lodged (esc-windows, ESW6; I3): their [I've lodged it], a person's write to the
 * watch's own target under its row lock while it is active, and only where `holds` says, on the
 * row as locked, that the errand still stands at that very step. The step joins `sent` with when,
 * once per digest, so the next step's window runs from it (EX2); nothing else changes, and nothing
 * is sent. The row, or undefined.
 */
export async function lodgeErrandEscalation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly now: number;
    readonly lodged: {
      readonly rung: string;
      readonly at: number;
      readonly digest: string;
    };
    /** Whether the errand still stands at the lodged step, on the row as this write locked it. */
    readonly holds: (locked: Monitor) => boolean;
  }
) {
  return changeErrandWatch(database, {
    scope: input.scope,
    id: input.id,
    now: input.now,
    change: (monitor, errand) => {
      const record = errand.escalation;
      if (
        monitor.status !== "active" ||
        record?.unreadable === true ||
        record?.sent.some(({ digest }) => digest === input.lodged.digest) ||
        !input.holds(monitor)
      ) {
        return undefined;
      }
      return {
        target: {
          ...errand,
          escalation: {
            sent: [...(record?.sent ?? []), input.lodged].slice(-8),
            draft: record?.draft,
          },
        },
      };
    },
  });
}

/**
 * A closed errand's close-out as [Tell them it's sorted] showed it (er-ship, EI2): the mail exactly
 * as it would go, and when it was shown, which its [Send it] then names. On the closed watch, which
 * is theirs, while it has not gone and no [Send it] holds it, so the text a send in its 20 s is
 * bound to is never replaced under it. The row, or undefined.
 */
export async function showErrandCloseOut<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly now: number;
    readonly claimMs: number;
    readonly body: string;
  }
) {
  return changeErrandCloseOut(database, input, (closeOut) =>
    closeOut.sentAt !== undefined ||
    (closeOut.sendClaim !== undefined &&
      input.now - closeOut.sendClaim.at < input.claimMs)
      ? undefined
      : { ...closeOut, shown: { body: input.body, at: input.now } }
  );
}

/**
 * A closed errand's close-out taken in hand for its one [Send it] (er-r56): on the closed watch,
 * which is theirs, while it has not gone and no other tap holds it, and only for the text shown at
 * `shownAt` (er-ship, EI2). Written to a watch that is over only here and in `showErrandCloseOut`,
 * and only to its close-out. The row, or undefined.
 */
export async function claimErrandCloseOut<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly now: number;
    readonly claimMs: number;
    /** When the text its [Send it] was shown under was shown: another shown text is not claimed. */
    readonly shownAt: number;
    /** Once it went: its sent mark, else its claim let go. Left out, the claim is taken. */
    readonly settle?: { readonly claimedAt: number; readonly sent: boolean };
  }
) {
  return changeErrandCloseOut(database, input, (closeOut) => {
    if (input.settle === undefined) {
      if (
        closeOut.shown?.at !== input.shownAt ||
        closeOut.sentAt !== undefined ||
        (closeOut.sendClaim !== undefined &&
          input.now - closeOut.sendClaim.at < input.claimMs)
      ) {
        return undefined;
      }
      return { ...closeOut, sendClaim: { at: input.now } };
    }
    const ours = closeOut.sendClaim?.at === input.settle.claimedAt;
    return {
      ...closeOut,
      sentAt: input.settle.sent ? input.now : closeOut.sentAt,
      sendClaim: ours ? undefined : closeOut.sendClaim,
    };
  });
}

/** One write to a closed watch's close-out, under its row lock; undefined where `next` says none. */
async function changeErrandCloseOut<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly scope: AccessScope;
    readonly id: string;
    readonly now: number;
  },
  next: (closeOut: ErrandCloseOut) => ErrandCloseOut | undefined
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(monitors)
      .where(
        and(
          ownedBy(input.scope),
          eq(monitors.id, input.id),
          eq(monitors.status, "done")
        )
      )
      .for("update");
    const monitor = row && parseMonitor(row);
    const target = monitor?.target;
    if (target?.kind !== "reply" || target.closeOut === undefined) {
      return undefined;
    }
    const changed = next(target.closeOut);
    if (changed === undefined) return undefined;
    const [updated] = await transaction
      .update(monitors)
      .set({
        target: monitorTargetSchema.parse({ ...target, closeOut: changed }),
        updatedAt: new Date(input.now),
      })
      .where(eq(monitors.id, input.id))
      .returning();
    return updated && parseMonitor(updated);
  });
}
