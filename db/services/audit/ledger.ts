/**
 * Writing to the ledger, and reading it back. Each write takes a lock on its chain's head,
 * so two writers can never read the same head and fork a chain, on one process or on many.
 * It takes a database handle, so a caller can write a row in the same transaction as the
 * change the row is about.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { chainIdFor, genesisHash, rowHashOf } from "@core/audit/chain";
import type { ChainedFields } from "@core/audit/chain";
import { auditEventSchema, auditTierOf } from "@core/audit/events";
import type {
  AuditDetail,
  AuditEvent,
  AuditEventInput,
  AuditEventType,
} from "@core/audit/events";
import { auditExpiresAt } from "@core/audit/retention";
import {
  auditChainHeads,
  auditEventDetails,
  auditEvents,
  auditSubjectKeys,
  auditSubjects,
} from "../../schema/audit";
import {
  detailCommitOf,
  keyedRef,
  newDetailSalt,
  newSubjectKeys,
  openDetail,
  sealDetail,
  sha256Hex,
  subjectLinkOf,
  systemRefKey,
  unwrapSubjectKeys,
  wrapSubjectKeys,
} from "./keys";
import type { AuditKeyring, SubjectKeys } from "./keys";

export type AuditDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

class AuditKeyMissingError extends Error {
  readonly code = "audit.key_missing";

  constructor() {
    super("The ledger's keys are not available here.");
    this.name = "AuditKeyMissingError";
  }
}

function requireKeyring(keyring: AuditKeyring | undefined) {
  if (!keyring) throw new AuditKeyMissingError();
  return keyring;
}

/** One person's random id and their keys, made the first time anything is written for them. */
async function subjectRow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  subjectHash: string,
  keyring: AuditKeyring
): Promise<{ readonly subjectId: string; readonly keys: SubjectKeys }> {
  const newId = randomUUID();
  await database
    .insert(auditSubjects)
    .values({
      subjectHash,
      subjectId: newId,
      linkProof: subjectLinkOf(keyring, subjectHash, newId),
    })
    .onConflictDoNothing({ target: auditSubjects.subjectHash });
  const [row] = await database
    .select({ subjectId: auditSubjects.subjectId })
    .from(auditSubjects)
    .where(eq(auditSubjects.subjectHash, subjectHash))
    .limit(1);
  if (!row) throw new Error("The subject row did not stick.");
  const { subjectId } = row;
  await database
    .insert(auditSubjectKeys)
    .values({
      subjectId,
      wrappedKeys: wrapSubjectKeys(keyring, subjectId, newSubjectKeys()),
    })
    .onConflictDoNothing({ target: auditSubjectKeys.subjectId });
  const [stored] = await database
    .select({ wrappedKeys: auditSubjectKeys.wrappedKeys })
    .from(auditSubjectKeys)
    .where(eq(auditSubjectKeys.subjectId, subjectId))
    .limit(1);
  if (!stored) throw new Error("The subject keys did not stick.");
  return {
    subjectId,
    keys: unwrapSubjectKeys(keyring, subjectId, stored.wrappedKeys),
  };
}

/**
 * A detail's keys in one order on every machine: English collation, pinned, as every hash so far
 * was made under it, never the process's locale (cold audit 277).
 */
function canonicalDetail(detail: AuditDetail) {
  return JSON.stringify(
    Object.entries(detail).toSorted(([left], [right]) =>
      left.localeCompare(right, "en")
    )
  );
}

interface Refs {
  readonly actorRef: string | null;
  readonly targetRef: string | null;
}

function refsFor(event: AuditEvent, key: Buffer | undefined): Refs {
  const needs = event.actor.id !== undefined || event.target !== undefined;
  if (needs && !key) throw new AuditKeyMissingError();
  return {
    actorRef:
      event.actor.id !== undefined && key
        ? keyedRef(key, "actor", event.actor.id)
        : null,
    targetRef:
      event.target && key
        ? keyedRef(key, event.target.kind, event.target.id)
        : null,
  };
}

export interface AppendedEvent {
  readonly id: string;
  readonly chainId: string;
  readonly seq: number;
  readonly rowHash: string;
  /** This event was already on the ledger, so nothing was written. */
  readonly duplicate: boolean;
}

/**
 * One row, at the end of its chain. Anything on the event that is not a code is refused
 * here, before any database is touched, and the database then refuses it again.
 */
export async function appendAuditEvent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  given: AuditEventInput,
  options: {
    readonly keyring: AuditKeyring | undefined;
    readonly now: () => number;
    /** Where a market's own rule ends a row sooner than its tier would. */
    readonly endsAt?:
      | ((market: string | undefined, at: number, tierEnd: number) => number)
      | undefined;
  }
): Promise<AppendedEvent> {
  const event = auditEventSchema.parse(given);
  const tier = auditTierOf(event.type, { money: event.money });
  const atMs = event.at ?? options.now();
  const at = new Date(atMs);
  const tierEnd = auditExpiresAt(atMs, tier);
  const expiresAt = new Date(
    options.endsAt?.(event.market, atMs, tierEnd) ?? tierEnd
  );
  return database.transaction(async (transaction) => {
    const subject = event.subject
      ? await subjectRow(
          transaction,
          event.subject,
          requireKeyring(options.keyring)
        )
      : undefined;
    const chainId = chainIdFor(subject?.subjectId, tier);
    await transaction
      .insert(auditChainHeads)
      .values({
        chainId,
        tier,
        headHash: genesisHash(chainId, sha256Hex),
      })
      .onConflictDoNothing({ target: auditChainHeads.chainId });
    // Everyone writing to this chain queues here, on any replica, until this commits.
    const [head] = await transaction
      .select()
      .from(auditChainHeads)
      .where(eq(auditChainHeads.chainId, chainId))
      .for("update");
    if (!head) throw new Error("The chain head did not stick.");

    const dedupeKey = event.dedupeKey ? sha256Hex(event.dedupeKey) : null;
    if (dedupeKey) {
      const [seen] = await transaction
        .select({
          id: auditEvents.id,
          seq: auditEvents.seq,
          rowHash: auditEvents.rowHash,
        })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.chainId, chainId),
            eq(auditEvents.dedupeKey, dedupeKey)
          )
        )
        .limit(1);
      if (seen) return { ...seen, chainId, duplicate: true };
    }

    const key =
      subject?.keys.hash ??
      (options.keyring ? systemRefKey(options.keyring) : undefined);
    const { actorRef, targetRef } = refsFor(event, key);
    const id = randomUUID();
    const salt = event.detail ? newDetailSalt() : undefined;
    const detailText = event.detail ? canonicalDetail(event.detail) : undefined;
    const fields: ChainedFields = {
      chainId,
      seq: head.headSeq + 1,
      at: at.toISOString(),
      type: event.type,
      actorKind: event.actor.kind,
      actorRef,
      subjectRef: subject?.subjectId ?? null,
      targetKind: event.target?.kind ?? null,
      targetRef,
      market: event.market ?? null,
      subnational: event.subnational ?? null,
      channel: event.channel ?? null,
      adapter: event.adapter ?? null,
      rule: event.rule ?? null,
      decision: event.decision ?? null,
      effectClass: event.effectClass ?? null,
      approvalId: event.approvalId ?? null,
      traceId: event.traceId ?? null,
      policyVersion: event.policyVersion ?? null,
      reasonCode: event.reasonCode ?? null,
      itemCount: event.itemCount ?? null,
      detailCommit:
        salt !== undefined && detailText !== undefined
          ? detailCommitOf(salt, detailText)
          : null,
      tier,
      expiresAt: expiresAt.toISOString(),
      dedupeKey,
    };
    const rowHash = rowHashOf(head.headHash, fields, sha256Hex);
    await transaction.insert(auditEvents).values({
      ...fields,
      id,
      at,
      expiresAt,
      tier,
      actorKind: event.actor.kind,
      prevHash: head.headHash,
      rowHash,
      dedupeKey,
    });
    if (salt !== undefined && detailText !== undefined) {
      // A detail with no subject has nobody's key to go under, so it goes under the system's.
      const dataKey = subject?.keys.data ?? key;
      if (!dataKey) throw new AuditKeyMissingError();
      await transaction.insert(auditEventDetails).values({
        eventId: id,
        subjectRef: subject?.subjectId ?? null,
        salt,
        ciphertext: sealDetail(dataKey, id, detailText),
        expiresAt,
      });
    }
    await transaction
      .update(auditChainHeads)
      .set({ headSeq: fields.seq, headHash: rowHash, headAt: at })
      .where(eq(auditChainHeads.chainId, chainId));
    return { id, chainId, seq: fields.seq, rowHash, duplicate: false };
  });
}

/**
 * The newest system row of each of these types, one for each scope (market, adapter and rule), for
 * what a deployment says of itself as it starts (cold audit 93): a fact is a change when it differs
 * from the newest row of its kind, not when its key was never seen, so a change back to an earlier
 * prompt or model is a row again. A row written before this read existed reads the same: its type,
 * scope, code and policy version are the columns it always had.
 */
export async function newestSystemFacts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, types: readonly AuditEventType[]) {
  if (types.length === 0) return [];
  return database
    .selectDistinctOn(
      [
        auditEvents.type,
        auditEvents.market,
        auditEvents.adapter,
        auditEvents.rule,
      ],
      {
        id: auditEvents.id,
        type: auditEvents.type,
        market: auditEvents.market,
        adapter: auditEvents.adapter,
        rule: auditEvents.rule,
        reasonCode: auditEvents.reasonCode,
        policyVersion: auditEvents.policyVersion,
      }
    )
    .from(auditEvents)
    .where(
      and(
        inArray(auditEvents.type, [...types]),
        eq(auditEvents.actorKind, "system"),
        isNull(auditEvents.subjectRef)
      )
    )
    .orderBy(
      auditEvents.type,
      auditEvents.market,
      auditEvents.adapter,
      auditEvents.rule,
      desc(auditEvents.at),
      desc(auditEvents.seq)
    );
}

/** What the ledger says happened on one trace, for `pnpm ctl trace`. No details. */
export async function listAuditEventsForTrace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, traceId: string) {
  return database
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.traceId, traceId))
    .orderBy(asc(auditEvents.at), asc(auditEvents.seq));
}

/**
 * What the ledger holds on one person, newest first, for "What did you do?" and for an
 * export. A person whose link has been destroyed has nothing here, and that is the point.
 */
export async function listAuditEventsForSubject<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly subjectHash: string;
    readonly since?: Date | undefined;
    readonly until?: Date | undefined;
    readonly limit?: number | undefined;
    /** Only rows of these types, so a count is not crowded out by every read (decision KT9). */
    readonly types?: readonly string[] | undefined;
  }
) {
  const [subject] = await database
    .select({ subjectId: auditSubjects.subjectId })
    .from(auditSubjects)
    .where(eq(auditSubjects.subjectHash, input.subjectHash))
    .limit(1);
  if (!subject) return [];
  return database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.subjectRef, subject.subjectId),
        input.since ? gte(auditEvents.at, input.since) : undefined,
        input.until ? lt(auditEvents.at, input.until) : undefined,
        input.types && input.types.length > 0
          ? inArray(auditEvents.type, [...input.types])
          : undefined
      )
    )
    .orderBy(desc(auditEvents.at))
    .limit(input.limit ?? 200);
}

/** One person's detail rows, opened, for an export they asked for. Never for a log. */
export async function readSubjectDetails<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly subjectHash: string; readonly keyring: AuditKeyring }
) {
  const [subject] = await database
    .select({
      subjectId: auditSubjects.subjectId,
      wrappedKeys: auditSubjectKeys.wrappedKeys,
    })
    .from(auditSubjects)
    .innerJoin(
      auditSubjectKeys,
      eq(auditSubjects.subjectId, auditSubjectKeys.subjectId)
    )
    .where(eq(auditSubjects.subjectHash, input.subjectHash))
    .limit(1);
  if (!subject) return [];
  const keys = unwrapSubjectKeys(
    input.keyring,
    subject.subjectId,
    subject.wrappedKeys
  );
  const rows = await database
    .select({
      eventId: auditEventDetails.eventId,
      ciphertext: auditEventDetails.ciphertext,
    })
    .from(auditEventDetails)
    .where(eq(auditEventDetails.subjectRef, subject.subjectId));
  return rows.map(({ eventId, ciphertext }) => ({
    eventId,
    detail: Object.fromEntries(
      // SAFETY: this ledger wrote this JSON itself, from `auditDetailSchema`, and sealed it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Read back from our own seal.
      JSON.parse(openDetail(keys.data, eventId, ciphertext)) as [
        string,
        unknown,
      ][]
    ),
  }));
}

/**
 * When someone's link to their rows goes: now, or at the latest legal floor. Live details
 * are not touched here, and the receipt is the caller's to word. Returns the random id, and
 * undefined when the ledger never knew them.
 */
export async function scheduleSubjectKeyDestruction<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly subjectHash: string; readonly destroyAt: Date }
) {
  const [subject] = await database
    .select({ subjectId: auditSubjects.subjectId })
    .from(auditSubjects)
    .where(eq(auditSubjects.subjectHash, input.subjectHash))
    .limit(1);
  if (!subject) return undefined;
  const when = input.destroyAt.toISOString();
  await database
    .update(auditSubjectKeys)
    .set({
      // A later request never brings an agreed destruction date forward past a floor.
      destroyAt: sql`GREATEST(COALESCE(${auditSubjectKeys.destroyAt}, ${when}::timestamptz), ${when}::timestamptz)`,
    })
    .where(eq(auditSubjectKeys.subjectId, subject.subjectId));
  return subject.subjectId;
}
