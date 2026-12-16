/**
 * The rows in `schema/status.ts`: checks and their days, incidents and their timelines, the
 * public feed a status page front end reads, and the people who asked to be emailed (decisions
 * MS2 to MS8). It takes its database handle, as the other services do. Nothing here sends mail:
 * the status job in `compose/status.ts` does, and only to a confirmed address.
 */
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { canMove, failed, statusComponentSchema } from "@core/status/model";
import type {
  DayOfChecks,
  IncidentStatus,
  OpenIncident,
  StatusCheck,
  StatusComponent,
} from "@core/status/model";
import { subjectHash } from "@shared/identity/subject-hash";
import { telemetrySpans } from "../schema/audit";
import {
  statusChecks,
  statusDays,
  statusIncidents,
  statusIncidentUpdates,
  statusNotices,
  statusSubscribers,
} from "../schema/status";
import { openDetail, sealDetail } from "./audit/keys";
import type { AuditDatabase } from "./audit/ledger";

const dayMs = 24 * 60 * 60 * 1000;
/** Raw checks are for the five-minute rule and a look back; the days are for the bars. */
const checksKeptMs = 2 * dayMs;
const daysKept = 92;
/** An address nobody confirmed goes after this. */
const unconfirmedKeptMs = 7 * dayMs;
/** A confirmation link works this long after it was sent. */
const confirmLinkMs = 2 * dayMs;

// Checks -------------------------------------------------------------------------------------

/** One check, and its day's counts with it. */
async function recordStatusCheck<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, check: StatusCheck) {
  const day = new Date(check.at).toISOString().slice(0, 10);
  const down = failed(check.severity) ? 1 : 0;
  await database.transaction(async (transaction) => {
    await transaction.insert(statusChecks).values({
      component: check.component,
      at: new Date(check.at),
      severity: check.severity,
      code: check.code,
    });
    await transaction
      .insert(statusDays)
      .values({
        component: check.component,
        day,
        checks: 1,
        failed: down,
        worst: check.severity,
      })
      .onConflictDoUpdate({
        target: [statusDays.component, statusDays.day],
        set: {
          checks: sql`${statusDays.checks} + 1`,
          failed: sql`${statusDays.failed} + ${down}`,
          worst: sql`CASE
            WHEN ${statusDays.worst} = 'down' OR excluded.worst = 'down' THEN 'down'
            WHEN ${statusDays.worst} = 'partial' OR excluded.worst = 'partial' THEN 'partial'
            WHEN ${statusDays.worst} = 'degraded' OR excluded.worst = 'degraded' THEN 'degraded'
            ELSE 'ok' END`,
        },
      });
  });
}

/** A component's checks since a moment, newest first. */
export async function recentStatusChecks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  component: StatusComponent,
  since: number
): Promise<readonly StatusCheck[]> {
  const rows = await database
    .select()
    .from(statusChecks)
    .where(
      and(
        eq(statusChecks.component, component),
        gte(statusChecks.at, new Date(since))
      )
    )
    .orderBy(desc(statusChecks.at))
    .limit(500);
  return rows.map((row) => ({
    component,
    at: row.at.getTime(),
    severity: row.severity,
    code: row.code,
  }));
}

/**
 * How the calls our own telemetry saw for one component went, since a moment: every span that
 * matches, and those that failed. A refusal by policy is not a fault, so only `failed` counts.
 */
export async function callsSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly since: number;
    /** The moment the check stands for. Nothing after it counts. */
    readonly until: number;
    readonly name?: string | undefined;
    readonly port?: string | undefined;
    readonly adapter?: string | undefined;
  }
) {
  const [row] = await database
    .select({
      calls: sql<number>`count(*)::int`,
      failures: sql<number>`count(*) FILTER (WHERE ${telemetrySpans.outcome} = 'failed')::int`,
    })
    .from(telemetrySpans)
    .where(
      and(
        gte(telemetrySpans.startedAt, new Date(input.since)),
        lte(telemetrySpans.startedAt, new Date(input.until)),
        input.name === undefined
          ? undefined
          : eq(telemetrySpans.name, input.name),
        input.port === undefined
          ? undefined
          : sql`${telemetrySpans.attributes}->>'port' = ${input.port}`,
        input.adapter === undefined
          ? undefined
          : sql`${telemetrySpans.attributes}->>'adapter' = ${input.adapter}`
      )
    );
  return { calls: row?.calls ?? 0, failures: row?.failures ?? 0 };
}

/** Each component's days since a moment, for the bars. */
export async function statusDaysSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: number) {
  const rows = await database
    .select()
    .from(statusDays)
    .where(gte(statusDays.day, new Date(since).toISOString().slice(0, 10)));
  const byComponent = new Map<string, DayOfChecks[]>();
  for (const row of rows) {
    const list = byComponent.get(row.component) ?? [];
    list.push({
      day: row.day,
      checks: row.checks,
      failed: row.failed,
      worst: row.worst,
    });
    byComponent.set(row.component, list);
  }
  return byComponent;
}

// Incidents ----------------------------------------------------------------------------------

/** The open incident for a component, if any. One at a time per component. */
async function openIncidentFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  component: StatusComponent
): Promise<OpenIncident | undefined> {
  const [row] = await database
    .select()
    .from(statusIncidents)
    .where(
      and(
        ne(statusIncidents.status, "resolved"),
        sql`${component} = ANY(${statusIncidents.components})`
      )
    )
    .orderBy(desc(statusIncidents.openedAt))
    .limit(1);
  if (!row || row.status === "resolved") return undefined;
  return {
    id: row.id,
    status: row.status,
    automatic: row.automatic,
    touched: row.touched,
    movedAt: row.movedAt.getTime(),
  };
}

/** A new incident and its first line, together. */
export async function openStatusIncident<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly components: readonly StatusComponent[];
    readonly impact: "degraded_performance" | "partial_outage" | "major_outage";
    readonly automatic: boolean;
    readonly body: string;
    readonly by: string;
    readonly at: number;
  }
) {
  return database.transaction(async (transaction) => {
    const [incident] = await transaction
      .insert(statusIncidents)
      .values({
        components: [...input.components],
        status: "investigating",
        impact: input.impact,
        automatic: input.automatic,
        touched: !input.automatic,
        openedAt: new Date(input.at),
        movedAt: new Date(input.at),
      })
      .returning({ id: statusIncidents.id });
    if (!incident) throw new Error("The incident did not stick.");
    const [update] = await transaction
      .insert(statusIncidentUpdates)
      .values({
        incidentId: incident.id,
        at: new Date(input.at),
        status: "investigating",
        body: input.body,
        by: input.by,
      })
      .returning({ id: statusIncidentUpdates.id });
    return { id: incident.id, updateId: update?.id };
  });
}

/**
 * An incident moves, with a line on its timeline, only from where the mover saw it: two
 * replicas running the same check move it once. A person's update marks it as theirs to close.
 * The same status again is a new line with no move, which is how a person posts an update.
 */
export async function moveStatusIncident<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly to: IncidentStatus;
    readonly body: string;
    readonly by: string;
    readonly at: number;
    /** Only move it if it still stands here, for a mover that read it first. */
    readonly from?: IncidentStatus | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select({ status: statusIncidents.status })
      .from(statusIncidents)
      .where(eq(statusIncidents.id, input.id))
      .for("update");
    if (!row || row.status === "resolved") return undefined;
    if (input.from !== undefined && row.status !== input.from) return undefined;
    const person = input.by !== "system";
    if (!person && !canMove(row.status, input.to)) return undefined;
    await transaction
      .update(statusIncidents)
      .set({
        status: input.to,
        movedAt: new Date(input.at),
        resolvedAt: input.to === "resolved" ? new Date(input.at) : null,
        // Left as it was by our own checks, and set by a person's post.
        touched: person ? true : undefined,
      })
      .where(eq(statusIncidents.id, input.id));
    const [update] = await transaction
      .insert(statusIncidentUpdates)
      .values({
        incidentId: input.id,
        at: new Date(input.at),
        status: input.to,
        body: input.body,
        by: input.by,
      })
      .returning({ id: statusIncidentUpdates.id });
    return update?.id;
  });
}

/** Open incidents, and those resolved since a moment, each with its timeline, newest first. */
export async function statusIncidentsSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: number) {
  const incidents = await database
    .select()
    .from(statusIncidents)
    .where(
      or(
        ne(statusIncidents.status, "resolved"),
        gte(statusIncidents.resolvedAt, new Date(since))
      )
    )
    .orderBy(desc(statusIncidents.openedAt))
    .limit(50);
  if (incidents.length === 0) return [];
  const updates = await database
    .select()
    .from(statusIncidentUpdates)
    .where(
      inArray(
        statusIncidentUpdates.incidentId,
        incidents.map((incident) => incident.id)
      )
    )
    .orderBy(desc(statusIncidentUpdates.at));
  return incidents.map((incident) =>
    Object.assign(incident, {
      updates: updates.filter((update) => update.incidentId === incident.id),
    })
  );
}

// Subscribers --------------------------------------------------------------------------------

/** Under this deployment's encryption secret, on a key used for nothing else. */
function addressKey(secretEncryptionKey: string) {
  return createHmac("sha256", Buffer.from(secretEncryptionKey, "base64"))
    .update("status-email-v1")
    .digest();
}

function leaveKey(secretEncryptionKey: string) {
  return createHmac("sha256", Buffer.from(secretEncryptionKey, "base64"))
    .update("status-leave-v1")
    .digest();
}

const tokenHashOf = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/** The same keyed hash everywhere an address is looked up. */
function statusEmailHash(email: string) {
  return subjectHash("status-email", email.trim().toLowerCase());
}

/** What an address looks like. Anything else is refused before it is kept. */
export function typedEmail(raw: string | null) {
  const email = (raw ?? "").trim().toLowerCase();
  return email.length <= 254 &&
    /^[^\s@<>"(),;:]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(email)
    ? email
    : undefined;
}

/**
 * Someone asked to be emailed. Nothing is sent from here and nothing goes until they confirm: the
 * status job mails them a link. Asking again while a link is out changes nothing, so a form posted
 * over and over sends one mail; once that link has run out, asking again sends one more; once
 * confirmed it stays as it is.
 */
export async function requestStatusEmails<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly email: string;
    readonly list: "updates" | "operators";
    readonly consentWording: string;
    readonly secretEncryptionKey: string;
    readonly now: number;
  }
) {
  const emailHash = statusEmailHash(input.email);
  const id = randomUUID();
  await database
    .insert(statusSubscribers)
    .values({
      id,
      list: input.list,
      emailHash,
      sealedEmail: sealDetail(
        addressKey(input.secretEncryptionKey),
        `${input.list}:${emailHash}`,
        input.email
      ),
      consentWording: input.consentWording,
      createdAt: new Date(input.now),
    })
    .onConflictDoUpdate({
      target: [statusSubscribers.list, statusSubscribers.emailHash],
      // Asked again once its link has run out, a waiting address is owed one new link.
      set: { confirmSentAt: null, confirmTokenHash: null },
      setWhere: and(
        isNull(statusSubscribers.confirmedAt),
        lt(statusSubscribers.confirmSentAt, new Date(input.now - confirmLinkMs))
      ),
    });
}

function openAddress(
  row: {
    readonly list: string;
    readonly emailHash: string;
    readonly sealedEmail: string;
  },
  secretEncryptionKey: string
) {
  return openDetail(
    addressKey(secretEncryptionKey),
    `${row.list}:${row.emailHash}`,
    row.sealedEmail
  );
}

/**
 * The founders' confirmed alert list (`pnpm ctl status alerts add`), each address opened for the
 * one page it is about to carry, for the alert job's mail path (decision OV13). An address that
 * never confirmed is never on it.
 */
export async function confirmedOperatorAddresses<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, secretEncryptionKey: string) {
  const rows = await database
    .select({
      list: statusSubscribers.list,
      emailHash: statusSubscribers.emailHash,
      sealedEmail: statusSubscribers.sealedEmail,
    })
    .from(statusSubscribers)
    .where(
      and(
        eq(statusSubscribers.list, "operators"),
        isNotNull(statusSubscribers.confirmedAt)
      )
    );
  return rows.map((row) => openAddress(row, secretEncryptionKey));
}

/** Who is owed a confirmation mail, with their address opened for the one mail it is. */
async function confirmationsOwed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, secretEncryptionKey: string) {
  const rows = await database
    .select()
    .from(statusSubscribers)
    .where(
      and(
        isNull(statusSubscribers.confirmedAt),
        isNull(statusSubscribers.confirmSentAt)
      )
    )
    .orderBy(asc(statusSubscribers.createdAt))
    .limit(50);
  return rows.map((row) => ({
    id: row.id,
    list: row.list,
    email: openAddress(row, secretEncryptionKey),
  }));
}

/**
 * The token for one confirmation mail, kept only as its hash, and only once the mail is on its
 * way: a second job that got here first wins, and this one sends nothing.
 */
async function claimConfirmation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string, now: number) {
  const token = randomBytes(32).toString("base64url");
  const [claimed] = await database
    .update(statusSubscribers)
    .set({
      confirmSentAt: new Date(now),
      confirmTokenHash: tokenHashOf(token),
    })
    .where(
      and(eq(statusSubscribers.id, id), isNull(statusSubscribers.confirmSentAt))
    )
    .returning({ id: statusSubscribers.id });
  return claimed ? token : undefined;
}

/** A confirmation mail did not go, so it is owed again on the next run. */
async function releaseConfirmation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string) {
  await database
    .update(statusSubscribers)
    .set({ confirmSentAt: null, confirmTokenHash: null })
    .where(
      and(eq(statusSubscribers.id, id), isNull(statusSubscribers.confirmedAt))
    );
}

const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;

/** Whether a confirmation link is still good, without spending it, for its page. */
export async function confirmationOpen<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, token: string, now: number) {
  if (!tokenPattern.test(token)) return false;
  const [row] = await database
    .select({ id: statusSubscribers.id })
    .from(statusSubscribers)
    .where(
      and(
        eq(statusSubscribers.confirmTokenHash, tokenHashOf(token)),
        isNull(statusSubscribers.confirmedAt),
        gte(statusSubscribers.confirmSentAt, new Date(now - confirmLinkMs))
      )
    )
    .limit(1);
  return row !== undefined;
}

/** The link in their mail, pressed. Good once, inside its time. */
export async function confirmStatusEmails<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, token: string, now: number) {
  if (!tokenPattern.test(token)) return false;
  const [row] = await database
    .update(statusSubscribers)
    .set({ confirmedAt: new Date(now), confirmTokenHash: null })
    .where(
      and(
        eq(statusSubscribers.confirmTokenHash, tokenHashOf(token)),
        isNull(statusSubscribers.confirmedAt),
        gte(statusSubscribers.confirmSentAt, new Date(now - confirmLinkMs))
      )
    )
    .returning({ id: statusSubscribers.id });
  return row !== undefined;
}

/** The leave link every mail carries: the subscriber and a keyed check of it, kept nowhere. */
export function leaveToken(id: string, secretEncryptionKey: string) {
  const mac = createHmac("sha256", leaveKey(secretEncryptionKey))
    .update(id)
    .digest("base64url");
  return `${id}.${mac}`;
}

/**
 * The keys a leave link may be checked under: the one in use, then the one before it while a
 * rotation is under way, so a link mailed before the rotation still takes them off (cold audit
 * 152's sibling). New links are made under the first.
 */
type LeaveKeys = string | readonly (string | undefined)[];

function subscriberOfLeaveToken(token: string, keys: LeaveKeys) {
  const [id, mac] = token.split(".");
  if (!id || !mac || !/^[0-9a-f-]{36}$/u.test(id)) return undefined;
  const given = Buffer.from(mac);
  for (const key of [keys].flat()) {
    if (key === undefined || key === "") continue;
    const wanted = Buffer.from(leaveToken(id, key).split(".")[1] ?? "");
    if (given.length === wanted.length && timingSafeEqual(given, wanted)) {
      return id;
    }
  }
  return undefined;
}

/**
 * What a leave link names, for its page: someone still on a list (`open`), a link of ours whose
 * subscriber is already off every list (`absent`), or a link that is not ours (`invalid`). A read
 * that fails throws, so the page never says someone left when nobody could look (cold audit 257).
 */
export async function leaveOpen<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, token: string, keys: LeaveKeys) {
  const id = subscriberOfLeaveToken(token, keys);
  if (!id) return "invalid" as const;
  const [row] = await database
    .select({ id: statusSubscribers.id })
    .from(statusSubscribers)
    .where(eq(statusSubscribers.id, id))
    .limit(1);
  return row === undefined ? ("absent" as const) : ("open" as const);
}

/** One click and they are off, address and all. Whether they were on it says nothing. */
export async function leaveStatusEmails<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, token: string, keys: LeaveKeys) {
  const id = subscriberOfLeaveToken(token, keys);
  if (!id) return false;
  await database.delete(statusSubscribers).where(eq(statusSubscribers.id, id));
  return true;
}

/** An address taken off a list by an operator, whether it was ever on it or not. */
export async function removeStatusEmail<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly email: string; readonly list: "updates" | "operators" }
) {
  const removed = await database
    .delete(statusSubscribers)
    .where(
      and(
        eq(statusSubscribers.list, input.list),
        eq(statusSubscribers.emailHash, statusEmailHash(input.email))
      )
    )
    .returning({ id: statusSubscribers.id });
  return removed.length > 0;
}

/** How many are on each list, confirmed or waiting, for `pnpm ctl status`. No addresses. */
export async function statusListCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  return database
    .select({
      list: statusSubscribers.list,
      confirmed: sql<number>`count(*) FILTER (WHERE ${statusSubscribers.confirmedAt} IS NOT NULL)::int`,
      waiting: sql<number>`count(*) FILTER (WHERE ${statusSubscribers.confirmedAt} IS NULL)::int`,
    })
    .from(statusSubscribers)
    .groupBy(statusSubscribers.list);
}

/**
 * The updates each confirmed subscriber is owed: every one posted since they confirmed, on
 * either list, each once, whoever sends it. Older ones are history, not news.
 */
export async function noticesOwed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly secretEncryptionKey: string; readonly since: number }
) {
  const rows = await database
    .select({
      subscriber: statusSubscribers,
      update: statusIncidentUpdates,
      components: statusIncidents.components,
      automatic: statusIncidents.automatic,
    })
    .from(statusIncidentUpdates)
    .innerJoin(
      statusIncidents,
      eq(statusIncidents.id, statusIncidentUpdates.incidentId)
    )
    .innerJoin(
      statusSubscribers,
      and(
        isNotNull(statusSubscribers.confirmedAt),
        gte(statusIncidentUpdates.at, statusSubscribers.confirmedAt)
      )
    )
    .leftJoin(
      statusNotices,
      and(
        eq(statusNotices.subscriberId, statusSubscribers.id),
        eq(statusNotices.updateId, statusIncidentUpdates.id)
      )
    )
    .where(
      and(
        isNull(statusNotices.subscriberId),
        gte(statusIncidentUpdates.at, new Date(input.since))
      )
    )
    .orderBy(asc(statusIncidentUpdates.at))
    .limit(200);
  return rows.map((row) => ({
    subscriberId: row.subscriber.id,
    list: row.subscriber.list,
    email: openAddress(row.subscriber, input.secretEncryptionKey),
    update: row.update,
    components: row.components.flatMap((component) => {
      const parsed = statusComponentSchema.safeParse(component);
      return parsed.success ? [parsed.data] : [];
    }),
    automatic: row.automatic,
  }));
}

/** One notice on its way. Undefined when another job already sent it. */
export async function claimNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly subscriberId: string;
    readonly updateId: string;
    readonly now: number;
  }
) {
  const [row] = await database
    .insert(statusNotices)
    .values({
      subscriberId: input.subscriberId,
      updateId: input.updateId,
      sentAt: new Date(input.now),
    })
    .onConflictDoNothing()
    .returning({ subscriberId: statusNotices.subscriberId });
  return row !== undefined;
}

/** A notice that did not go is owed again. */
export async function releaseNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly subscriberId: string; readonly updateId: string }
) {
  await database
    .delete(statusNotices)
    .where(
      and(
        eq(statusNotices.subscriberId, input.subscriberId),
        eq(statusNotices.updateId, input.updateId)
      )
    );
}

/** What has had its time: checks past two days, days past 92, and addresses nobody confirmed. */
async function purgeStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  const checks = await database
    .delete(statusChecks)
    .where(lt(statusChecks.at, new Date(now - checksKeptMs)))
    .returning({ id: statusChecks.id });
  const days = await database
    .delete(statusDays)
    .where(
      lt(
        statusDays.day,
        new Date(now - daysKept * dayMs).toISOString().slice(0, 10)
      )
    )
    .returning({ day: statusDays.day });
  const unconfirmed = await database
    .delete(statusSubscribers)
    .where(
      and(
        isNull(statusSubscribers.confirmedAt),
        lt(statusSubscribers.createdAt, new Date(now - unconfirmedKeptMs))
      )
    )
    .returning({ id: statusSubscribers.id });
  return checks.length + days.length + unconfirmed.length;
}

/** Every query the status job runs, bound to one database, for the composition root. */
export function statusQueries<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  return {
    recordCheck: (check: StatusCheck) => recordStatusCheck(database, check),
    recentChecks: (component: StatusComponent, since: number) =>
      recentStatusChecks(database, component, since),
    callsSince: (input: Parameters<typeof callsSince>[1]) =>
      callsSince(database, input),
    openIncidentFor: (component: StatusComponent) =>
      openIncidentFor(database, component),
    openIncident: (input: Parameters<typeof openStatusIncident>[1]) =>
      openStatusIncident(database, input),
    moveIncident: (input: Parameters<typeof moveStatusIncident>[1]) =>
      moveStatusIncident(database, input),
    confirmationsOwed: (key: string) => confirmationsOwed(database, key),
    claimConfirmation: (id: string, now: number) =>
      claimConfirmation(database, id, now),
    releaseConfirmation: (id: string) => releaseConfirmation(database, id),
    noticesOwed: (input: Parameters<typeof noticesOwed>[1]) =>
      noticesOwed(database, input),
    claimNotice: (input: Parameters<typeof claimNotice>[1]) =>
      claimNotice(database, input),
    releaseNotice: (input: Parameters<typeof releaseNotice>[1]) =>
      releaseNotice(database, input),
    purge: (now: number) => purgeStatus(database, now),
  };
}

export type StatusQueries = ReturnType<typeof statusQueries>;
