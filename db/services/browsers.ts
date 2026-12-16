import { and, desc, eq } from "drizzle-orm";
import type { AccessScope } from "@shared/identity/access-scope";
import { backgroundTasks, browserSessions, db } from "@db";

interface BrowserSessionRecord {
  readonly createdAt: string;
  readonly sessionId: string;
  readonly workerSessionId: string | null;
  /** The background task whose worker opened it, when one did. */
  readonly taskId?: string | undefined;
}

export async function createBrowserSession(
  scope: AccessScope,
  record: BrowserSessionRecord
) {
  await db.insert(browserSessions).values({
    createdAt: new Date(record.createdAt),
    createdByUserId: scope.userId,
    sessionId: record.sessionId,
    workerSessionId: record.workerSessionId,
    workspaceId: scope.workspaceId,
    taskId: record.taskId ?? null,
  });
}

/**
 * The browsers a task's workers opened, with the market to close them in. For the step that lets
 * a task's sessions go, which runs for the system and not for a person.
 */
export async function browserSessionsOfTask(taskId: string) {
  return db
    .select({
      sessionId: browserSessions.sessionId,
      market: backgroundTasks.market,
    })
    .from(browserSessions)
    .innerJoin(backgroundTasks, eq(backgroundTasks.id, browserSessions.taskId))
    .where(eq(browserSessions.taskId, taskId));
}

/** Forget a browser a task opened, once it is closed or nobody can reach it any more. */
export async function forgetTaskBrowserSession(
  taskId: string,
  sessionId: string
) {
  await db
    .delete(browserSessions)
    .where(
      and(
        eq(browserSessions.taskId, taskId),
        eq(browserSessions.sessionId, sessionId)
      )
    );
}

export async function listWorkerBrowserSessions(
  scope: AccessScope,
  workerSessionId: string
) {
  const rows = await db
    .select({
      createdAt: browserSessions.createdAt,
      sessionId: browserSessions.sessionId,
    })
    .from(browserSessions)
    .where(
      and(
        eq(browserSessions.workspaceId, scope.workspaceId),
        eq(browserSessions.workerSessionId, workerSessionId)
      )
    )
    .orderBy(desc(browserSessions.createdAt));
  return rows.map(serializeBrowserSession);
}

export async function listBrowserSessions(scope: AccessScope) {
  const rows = await db
    .select({
      createdAt: browserSessions.createdAt,
      sessionId: browserSessions.sessionId,
    })
    .from(browserSessions)
    .where(eq(browserSessions.workspaceId, scope.workspaceId))
    .orderBy(desc(browserSessions.createdAt));
  return rows.map(serializeBrowserSession);
}

export async function readBrowserSession(
  scope: AccessScope,
  sessionId: string
) {
  const rows = await db
    .select({
      createdAt: browserSessions.createdAt,
      sessionId: browserSessions.sessionId,
      workerSessionId: browserSessions.workerSessionId,
      // Who holds it, so the agent's own tools refuse it while the person does (plan 3.5).
      heldBy: browserSessions.heldBy,
    })
    .from(browserSessions)
    .where(
      and(
        eq(browserSessions.workspaceId, scope.workspaceId),
        eq(browserSessions.sessionId, sessionId)
      )
    )
    .limit(1);
  return rows[0] ? serializeBrowserSession(rows[0]) : undefined;
}

function serializeBrowserSession<T extends { createdAt: Date }>(record: T) {
  const { createdAt, ...session } = record;
  return { ...session, createdAt: createdAt.toISOString() };
}

export async function deleteBrowserSession(
  scope: AccessScope,
  sessionId: string
) {
  const rows = await db
    .delete(browserSessions)
    .where(
      and(
        eq(browserSessions.workspaceId, scope.workspaceId),
        eq(browserSessions.sessionId, sessionId)
      )
    )
    .returning({ sessionId: browserSessions.sessionId });
  return rows.length > 0;
}

/**
 * Who drives a browser, on its row, so the agent's own tools refuse it while the person holds it
 * as well as the adapter (plan 3.5, the third stop). Set beside `BrowserPort.control`.
 */
export async function setBrowserHolder(
  sessionId: string,
  holder: "agent" | "person"
) {
  await db
    .update(browserSessions)
    .set({ heldBy: holder === "person" ? "person" : null })
    .where(eq(browserSessions.sessionId, sessionId));
}

/** Whether the person holds it now. A browser with no row is not theirs. */
export async function browserHeldByPerson(
  scope: AccessScope,
  sessionId: string
) {
  const rows = await db
    .select({ heldBy: browserSessions.heldBy })
    .from(browserSessions)
    .where(
      and(
        eq(browserSessions.workspaceId, scope.workspaceId),
        eq(browserSessions.sessionId, sessionId)
      )
    )
    .limit(1);
  return rows[0]?.heldBy === "person";
}
