/**
 * What the memory page reads and changes: one person's saved memory, entry by entry, and what the
 * ledger says was done for them, with the approval each action had. The page is reached only by a
 * one-time link a turn sent them, and its session only counts once its code has come back from
 * their own chat (`web/auth/request-scope.ts`), so everything here takes the scope that session
 * proved and never an id from a request. It takes its database handle, as the other services do.
 */
import { and, eq, sql } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { correctEntry, forgetInDocument } from "@core/memory/edits";
import { checkinsAllowed, consentStanding } from "@core/rights/consent";
import { memoryEntries, memoryToday, plainNote } from "@core/rights/memory";
import type { MemoryEntry } from "@core/rights/memory";
import { foldsInAnswer, recordLine } from "@core/rights/record-words";
import type { AccessScope } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import { channelIdentities, memoryDocuments } from "../schema/messaging";
import { listAuditEventsForSubject } from "./audit/ledger";
import type { AuditDatabase } from "./audit/ledger";
import { zoneOfUser } from "./memory-documents";
import { sweepMemoryVectors } from "./memory-vectors";
import { listConsent } from "./rights";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

/** One entry as the page shows it, with what it needs to be changed and nothing more. */
export interface PageEntry extends MemoryEntry {
  /** The document it is in. A digest nobody can work back from, and checked against the scope. */
  readonly documentKey: string;
}

/**
 * Their own today, for every dated line the page, the app, the export and a correction read
 * (MEM-LOCAL-DAY): on their clock, or anywhere on Earth's where nothing says where they are.
 */
export async function memoryDayOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, scope: AccessScope, now: number) {
  const userId = scope.userId.replace(/^better-auth:/u, "");
  return memoryToday(now, await zoneOfUser(database, userId, now));
}

/** Every entry they have, oldest first, leaving out what ran out before today. */
export async function memoryOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  scope: AccessScope,
  today: string
): Promise<readonly PageEntry[]> {
  const rows = await database
    .select({ key: memoryDocuments.key, content: memoryDocuments.content })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.workspaceId, scope.workspaceId));
  return rows.flatMap((row) =>
    memoryEntries(row.content)
      .filter((entry) => entry.until === undefined || entry.until >= today)
      .map((entry): PageEntry =>
        Object.assign({}, entry, { documentKey: row.key })
      )
  );
}

/**
 * Who the scope is on each channel, as the ledger and the consent record know them, and the time
 * zone their dates are shown in, which is UTC when none is known.
 */
export async function identityOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, scope: AccessScope) {
  const userId = scope.userId.replace(/^better-auth:/u, "");
  const identities = await database
    .select({
      channel: channelIdentities.channel,
      externalId: channelIdentities.externalId,
      timezone: channelIdentities.timezone,
    })
    .from(channelIdentities)
    .where(eq(channelIdentities.userId, userId));
  return {
    subjects: identities.map((identity) =>
      subjectHash(identity.channel, identity.externalId)
    ),
    timeZone:
      identities.find((identity) => identity.timezone !== null)?.timezone ??
      "UTC",
  };
}

/**
 * Whether a short line after something big may go to them unasked: their `checkins` yes, across
 * every way of reaching them, as the follow-ups read it (decision EQ7). What the page says beside
 * each moment they did not ask a check-in for.
 */
export async function checkInsOnFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, scope: AccessScope) {
  const { subjects } = await identityOfPerson(database, scope);
  const records = await Promise.all(
    subjects.map((subject) => listConsent(database, subject))
  );
  return checkinsAllowed(consentStanding(records.flat()));
}

/** How a change from the page ended. */
export type PageEdit = "saved" | "deleted" | "unchanged" | "missing" | "busy";

/** Tries before a change gives up, when a turn keeps writing the same document. */
const editTries = 5;

/**
 * One change to one of their documents, the way the framework makes its own: read, change, write
 * only if nobody wrote first, and go round again if they did. A document that is not theirs is the
 * same as one that does not exist.
 */
async function editTheirs<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  scope: AccessScope,
  documentKey: string,
  edit: (content: string) => {
    readonly document: string;
    readonly found: boolean;
  },
  outcome: Exclude<PageEdit, "missing" | "busy" | "unchanged">
): Promise<PageEdit> {
  /* oxlint-disable eslint/no-await-in-loop -- Each try reads what the last one lost to. */
  for (let attempt = 0; attempt < editTries; attempt += 1) {
    const [row] = await database
      .select({
        content: memoryDocuments.content,
        version: memoryDocuments.version,
      })
      .from(memoryDocuments)
      .where(
        and(
          eq(memoryDocuments.key, documentKey),
          eq(memoryDocuments.workspaceId, scope.workspaceId)
        )
      )
      .limit(1);
    if (!row) return "missing";
    const result = edit(row.content);
    if (!result.found) return "missing";
    if (result.document === row.content) return "unchanged";
    const written = await database.transaction(async (transaction) => {
      const [changed] = await transaction
        .update(memoryDocuments)
        .set({
          content: result.document,
          version: sql`${memoryDocuments.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(memoryDocuments.key, documentKey),
            eq(memoryDocuments.workspaceId, scope.workspaceId),
            eq(memoryDocuments.version, row.version)
          )
        )
        .returning({ version: memoryDocuments.version });
      // What they took out on the page takes its search copies at once, not at their next turn
      // (R3BY2).
      if (changed) {
        await sweepMemoryVectors(transaction, {
          key: documentKey,
          content: result.document,
        });
      }
      return changed;
    });
    if (written) return outcome;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return "busy";
}

/** The framework refuses a document with a line longer than this, so a page edit stops short. */
export const longestPageEntry = 500;

/**
 * They changed what one entry says. The old wording stays on it as history, as a correction in
 * chat keeps it, and what they wrote themselves stops being a guess.
 */
export function correctTheirEntry<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  scope: AccessScope,
  input: {
    readonly documentKey: string;
    readonly index: number;
    readonly text: string;
    readonly today: string;
  }
): Promise<PageEdit> {
  const text = plainNote(input.text.replaceAll("\u0000", "")).slice(
    0,
    longestPageEntry
  );
  if (text === "") return Promise.resolve("unchanged");
  return editTheirs(
    database,
    scope,
    input.documentKey,
    (content) => {
      const corrected = correctEntry(content, {
        index: input.index,
        text,
        today: input.today,
      });
      return {
        document: corrected.document,
        found: corrected.before !== undefined,
      };
    },
    "saved"
  );
}

/**
 * They took one entry out. It goes, rules included, since they pressed delete on that one; what
 * leaned on it stays, as it does when one is removed in chat.
 */
export function deleteTheirEntry<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  scope: AccessScope,
  input: { readonly documentKey: string; readonly index: number }
): Promise<PageEdit> {
  return editTheirs(
    database,
    scope,
    input.documentKey,
    (content) => {
      const forgotten = forgetInDocument(content, {
        indexes: [input.index],
        terms: [],
        namedARule: true,
      });
      return {
        document: forgotten.document,
        found: forgotten.removed.length > 0,
      };
    },
    "deleted"
  );
}

/** How an action that asked first was answered, from the ledger's own approval rows. */
type ApprovalAnswer = "granted" | "denied" | "expired" | "asked";

export interface ActivityItem {
  readonly at: Date;
  /** The ledger's own sentence for the row (`core/rights/record-words.ts`). */
  readonly line: string;
  readonly type: string;
  /** For an action that needed their yes: how that went, and when they answered. */
  readonly approval?:
    | { readonly answer: ApprovalAnswer; readonly at: Date }
    | undefined;
}

const approvalAnswerOf = new Map<string, ApprovalAnswer>([
  ["approval.granted", "granted"],
  ["approval.denied", "denied"],
  ["approval.expired", "expired"],
  ["approval.requested", "asked"],
]);

/** Which answer stands when a row has several: an answer over the question that led to it. */
const answerRank: Readonly<Record<ApprovalAnswer, number>> = {
  asked: 0,
  expired: 1,
  denied: 2,
  granted: 2,
};

/**
 * What was done for them, newest first, from the ledger and nothing else. An approval row that an
 * action on the list carries goes on that action as how it was answered, rather than as a line of
 * its own, so "sent a message for you" reads with "you said yes" beside it.
 */
export async function activityOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  scope: AccessScope,
  limit = 50
): Promise<readonly ActivityItem[]> {
  const { subjects } = await identityOfPerson(database, scope);
  const rows = (
    await Promise.all(
      subjects.map((subject) =>
        listAuditEventsForSubject(database, {
          subjectHash: subject,
          limit: 500,
        })
      )
    )
  )
    .flat()
    .filter((row) => !foldsInAnswer(row.type))
    .toSorted((one, other) => other.at.getTime() - one.at.getTime());
  const answers = new Map<string, { answer: ApprovalAnswer; at: Date }>();
  for (const row of rows) {
    const answer = approvalAnswerOf.get(row.type);
    if (answer === undefined || row.approvalId === null) continue;
    const held = answers.get(row.approvalId);
    if (!held || answerRank[answer] > answerRank[held.answer]) {
      answers.set(row.approvalId, { answer, at: row.at });
    }
  }
  const acted = new Set(
    rows.flatMap((row) =>
      row.approvalId !== null && approvalAnswerOf.get(row.type) === undefined
        ? [row.approvalId]
        : []
    )
  );
  return rows
    .filter(
      (row) =>
        !(
          approvalAnswerOf.get(row.type) !== undefined &&
          row.approvalId !== null &&
          acted.has(row.approvalId)
        )
    )
    .slice(0, limit)
    .map((row) => ({
      at: row.at,
      line: recordLine(row),
      type: row.type,
      approval:
        row.approvalId !== null && approvalAnswerOf.get(row.type) === undefined
          ? answers.get(row.approvalId)
          : undefined,
    }));
}
