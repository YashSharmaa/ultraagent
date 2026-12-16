/**
 * A code job's own reads, and its sealed password.
 *
 * What a code job's own agent reads before each of its model calls (decision HX44): where its job
 * stands, and what the ledger says went on the job's trace so far, its machine's minutes and the
 * code agent's calls included. It writes nothing: the worker's own steps are counted where they
 * always were (`beginWorkerStep`), and a child's call must not use one of them up.
 *
 * A password a person gave for a locked file (WS-02, decision HX45), sealed the moment our code
 * has it, under the installation's key and bound to their conversation and a deadline. What goes
 * on from there is the sealed handle only: no assignment, task row, evidence, ledger row or later
 * model call of the job carries the password, and only the unlock opens it, for one command, as
 * stdin. Nothing is stored: the handle lives in the job's assignment, which is cleared when the
 * job ends, and past its deadline it opens nothing at all.
 *
 * The code agent's reply as our code settled it (CH-AS-SETTLED), kept so the relay hands it back
 * with `reply: "as_settled"` and copies nothing. It lives in the job's evidence table, so it goes
 * when the evidence goes and a forget reaches it there, but under a kind that is not an evidence
 * kind: `evidenceOfTask` never returns it, so the judge never reads it and no claim can cite it,
 * and no claim can stand on itself.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { workerReportSchema } from "@core/orchestration/report";
import type { WorkerReport } from "@core/orchestration/report";
import { noResponseReason } from "@core/ports/common";
import { env } from "@shared/environment";
import { costLedger } from "../schema/audit";
import { backgroundTasks, taskEvidence } from "../schema/tasks";
import { getInstallationSecrets } from "./installation-secrets";
import type { MessagingDatabase } from "./messaging";

export interface CodeJobStanding {
  readonly status: (typeof backgroundTasks.$inferSelect)["status"];
  readonly attempts: number;
  readonly budgetMicros: number;
  /** Known micros on its trace, with each unpriced call at the market's stand-in. */
  readonly spentMicros: number;
  readonly deadlineAt: number;
}

export async function codeJobStanding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly taskId: string; readonly unknownCallMicros: number }
): Promise<CodeJobStanding | undefined> {
  const [task] = await database
    .select({
      status: backgroundTasks.status,
      attempts: backgroundTasks.attempts,
      budgetMicros: backgroundTasks.budgetMicros,
      deadlineAt: backgroundTasks.deadlineAt,
      traceId: backgroundTasks.traceId,
    })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, input.taskId))
    .limit(1);
  if (!task) return undefined;
  const [spend] = await database
    .select({
      known: sql<string>`COALESCE(SUM(${costLedger.costMicros}), 0)`,
      // A call that came back with nothing was not theirs to spend (`noResponseReason`).
      unknown: sql<string>`COUNT(*) FILTER (WHERE ${and(
        isNotNull(costLedger.unknownReason),
        ne(costLedger.unknownReason, noResponseReason)
      )})`,
    })
    .from(costLedger)
    .where(eq(costLedger.traceId, task.traceId));
  return {
    status: task.status,
    attempts: task.attempts,
    budgetMicros: task.budgetMicros,
    spentMicros:
      Number(spend?.known ?? 0) +
      Number(spend?.unknown ?? 0) * input.unknownCallMicros,
    deadlineAt: task.deadlineAt.getTime(),
  };
}

// The settled reply, kept for the relay (CH-AS-SETTLED) -----------------------------------------

/**
 * The settled reply's kind in the evidence table. It is not one of `evidenceKinds`, and that is the
 * point: the evidence reader drops a row of any other kind, so nothing that reads evidence sees it.
 */
const settledReplyKind = "settled_reply";

/**
 * Keep a code job's settled reply, as our code settled it, for its relay to hand back. Its id leads
 * with this process's monotonic clock, so two replies settled within one tick of the database's
 * clock still read back newest first (`settledReplyOf`); until OR2 such a tie handed back the first.
 */
export async function keepSettledReply<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly taskId: string; readonly report: WorkerReport }
) {
  await database.insert(taskEvidence).values({
    taskId: input.taskId,
    id: `settled-${process.hrtime.bigint().toString().padStart(20, "0")}-${randomBytes(8).toString("hex")}`,
    kind: settledReplyKind,
    source: "run_code",
    text: JSON.stringify(input.report),
  });
}

/** The job's last settled reply, exactly as it was kept, or undefined when none is. */
export async function settledReplyOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string
): Promise<WorkerReport | undefined> {
  const [row] = await database
    .select({ text: taskEvidence.text })
    .from(taskEvidence)
    .where(
      and(
        eq(taskEvidence.taskId, taskId),
        eq(taskEvidence.kind, settledReplyKind)
      )
    )
    .orderBy(desc(taskEvidence.createdAt), desc(taskEvidence.id))
    .limit(1);
  if (!row) return undefined;
  try {
    return workerReportSchema.safeParse(JSON.parse(row.text)).data;
  } catch {
    return undefined;
  }
}

// A locked file's password, sealed (WS-02) ----------------------------------------------------

const sealedPrefix = "sealed-v1.";

/** What a handle seals: the value, and the time past which it opens nothing. */
const sealedSecretSchema = z.object({ v: z.string(), u: z.number() });

/** What a sealed handle is bound to: its conversation, so it opens nowhere else. */
function jobSecretAad(conversationId: string) {
  return Buffer.from(`${conversationId}\u0000code_file_password`);
}

/** A sealed handle as it is written: no character a model would change when it copies one. */
export const sealedHandlePattern =
  /sealed-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/u;

/** Seal a password for one job in one conversation, until a time. The handle is all that goes on. */
export async function sealJobSecret(input: {
  readonly conversationId: string;
  readonly value: string;
  readonly until: number;
}) {
  const { secretEncryptionKey } = await getInstallationSecrets();
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(secretEncryptionKey, "base64"),
    iv
  );
  cipher.setAAD(jobSecretAad(input.conversationId));
  const body = Buffer.concat([
    cipher.update(JSON.stringify({ v: input.value, u: input.until }), "utf8"),
    cipher.final(),
  ]);
  return `${sealedPrefix}${[iv, cipher.getAuthTag(), body]
    .map((part) => part.toString("base64url"))
    .join(".")}`;
}

/**
 * The password behind a handle, for the conversation it was sealed in and before its time, or
 * undefined: another conversation, a late or altered handle, or a key that was rotated away.
 */
export async function openJobSecret(input: {
  readonly conversationId: string;
  readonly handle: string;
  readonly now: number;
}): Promise<string | undefined> {
  if (!input.handle.startsWith(sealedPrefix)) return undefined;
  const [iv, tag, body] = input.handle.slice(sealedPrefix.length).split(".");
  if (!iv || !tag || !body) return undefined;
  const { secretEncryptionKey } = await getInstallationSecrets();
  const keys = [secretEncryptionKey, env.SECRET_ENCRYPTION_KEY_PREVIOUS].filter(
    (key): key is string => key !== undefined
  );
  for (const key of keys) {
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        Buffer.from(key, "base64"),
        Buffer.from(iv, "base64url"),
        // Only a whole 16-byte tag opens it: a cut one would make the seal cheaper to forge (EV13).
        { authTagLength: 16 }
      );
      decipher.setAAD(jobSecretAad(input.conversationId));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      const opened = sealedSecretSchema.safeParse(
        JSON.parse(
          Buffer.concat([
            decipher.update(Buffer.from(body, "base64url")),
            decipher.final(),
          ]).toString("utf8")
        )
      );
      if (!opened.success) return undefined;
      return opened.data.u > input.now ? opened.data.v : undefined;
    } catch {
      // The key before this one, while a rotation is under way.
    }
  }
  return undefined;
}
