import { and, eq, sql } from "drizzle-orm";
import type { AccessScope } from "@shared/identity/access-scope";
import { scanForCards } from "@core/safety/card-guard";
import {
  browserTraceDomains,
  browserTraceEvents,
  browserTraces,
  db,
} from "@db";

/**
 * A browser trace is kept for its owner to read back, so a card a page showed, a task named or a
 * tool's input carried is taken out before it is stored (F27, decision KE1). Nothing else is.
 */
const withoutCards = (text: string) => scanForCards(text).scrubbed;

type CompletedBrowserTraceStatus = Exclude<
  typeof browserTraces.$inferSelect.status,
  "running"
>;

export async function beginBrowserTrace(
  scope: AccessScope,
  record: { sessionId: string; task: string; startedAt: string }
) {
  await db
    .insert(browserTraces)
    .values({
      createdByUserId: scope.userId,
      sessionId: record.sessionId,
      startedAt: new Date(record.startedAt),
      status: "running",
      task: withoutCards(record.task),
      workspaceId: scope.workspaceId,
    })
    .onConflictDoUpdate({
      set: { completedAt: null, durationMs: null, status: "running" },
      target: browserTraces.sessionId,
    });
}

export async function completeBrowserTrace(
  scope: AccessScope,
  sessionId: string,
  outcome: {
    completedAt: string;
    resultMessage?: string;
    status: CompletedBrowserTraceStatus;
  }
) {
  await db
    .update(browserTraces)
    .set({
      completedAt: new Date(outcome.completedAt),
      durationMs: sql`GREATEST(0, ROUND(EXTRACT(EPOCH FROM (${new Date(outcome.completedAt)} - ${browserTraces.startedAt})) * 1000))::int`,
      resultMessage:
        outcome.resultMessage === undefined
          ? undefined
          : withoutCards(outcome.resultMessage),
      status: outcome.status,
    })
    .where(
      and(
        eq(browserTraces.workspaceId, scope.workspaceId),
        eq(browserTraces.sessionId, sessionId)
      )
    );
}

export async function recordBrowserTraceEvents(
  scope: AccessScope,
  traceSessionId: string,
  events: readonly {
    at: string;
    detail: string;
    id: string;
    label: string;
    type: string;
  }[]
) {
  if (events.length === 0) return;
  const owned = await db
    .select({ sessionId: browserTraces.sessionId })
    .from(browserTraces)
    .where(
      and(
        eq(browserTraces.workspaceId, scope.workspaceId),
        eq(browserTraces.sessionId, traceSessionId)
      )
    )
    .limit(1);
  if (owned.length === 0) return;

  await db
    .insert(browserTraceEvents)
    .values(
      events.map((event) => ({
        ...event,
        detail: withoutCards(event.detail),
        label: withoutCards(event.label),
        at: new Date(event.at),
        traceSessionId,
      }))
    )
    .onConflictDoNothing({ target: browserTraceEvents.id });
}

export async function recordBrowserTraceDomains(
  scope: AccessScope,
  traceSessionId: string,
  domains: readonly string[]
) {
  if (domains.length === 0) return;
  const owned = await db
    .select({ sessionId: browserTraces.sessionId })
    .from(browserTraces)
    .where(
      and(
        eq(browserTraces.workspaceId, scope.workspaceId),
        eq(browserTraces.sessionId, traceSessionId)
      )
    )
    .limit(1);
  if (owned.length === 0) return;

  const firstSeenAt = new Date();
  await db
    .insert(browserTraceDomains)
    .values(
      [...new Set(domains)].map((domain) => ({
        domain,
        firstSeenAt,
        traceSessionId,
      }))
    )
    .onConflictDoNothing({
      target: [browserTraceDomains.traceSessionId, browserTraceDomains.domain],
    });
}
