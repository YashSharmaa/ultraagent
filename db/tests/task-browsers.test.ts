/**
 * The browsers a task's workers opened, found by the task on real SQL, so the step that lets a
 * task's sessions go can close them. The second recheck (2026-11-07) found a finished job's
 * browsers held until the idle reaper, so a fifth could not start on a host.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { backgroundTasks } from "../schema/tasks";
import {
  browserHeldByPerson,
  browserSessionsOfTask,
  createBrowserSession,
  setBrowserHolder,
  forgetTaskBrowserSession,
  listBrowserSessions,
} from "../services/browsers";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "../services/messaging";
import { ensureScope } from "../services/scope";
import { accessScopeForUser } from "@shared/identity/access-scope";

const client = new PGlite();
const database = drizzle(client);
const taskId = "00000000-0000-4000-8000-000000000007";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

afterAll(async () => {
  await client.close();
});

describe("a task's browsers", () => {
  it("are found by the task, with its market, and forgotten once closed", async () => {
    const { identity } = await provisionChannelIdentity(database, {
      channel: "simulator",
      externalId: "person-1",
      market: "dev",
      method: "channel_sender",
      syntheticEmail: "person-1@channel.invalid",
    });
    const conversationId = await ensureConversation(database, {
      channel: "simulator",
      providerConversationId: "thread-person-1",
      userId: identity.userId,
      market: "dev",
    });
    await database.insert(backgroundTasks).values({
      id: taskId,
      rootId: taskId,
      conversationId,
      userId: identity.userId,
      market: "dev",
      channel: "simulator",
      subjectHash: "h",
      originTurnKey: "turn",
      kind: "browser",
      label: "shoes",
      request: "shoes",
      assignment: "shoes",
      grantedTools: [],
      readOnly: false,
      tainted: false,
      stepLimit: 10,
      deadlineAt: new Date(Date.now() + 60_000),
      budgetMicros: 0,
      traceId: "0".repeat(32),
    });
    const scope = accessScopeForUser(identity.userId);
    await ensureScope(scope);
    await createBrowserSession(scope, {
      createdAt: new Date().toISOString(),
      sessionId: "local-chromium~a",
      workerSessionId: "worker-1",
      taskId,
    });
    await createBrowserSession(scope, {
      createdAt: new Date().toISOString(),
      sessionId: "local-chromium~b",
      workerSessionId: "worker-2",
    });
    expect(await browserSessionsOfTask(taskId)).toEqual([
      { sessionId: "local-chromium~a", market: "dev" },
    ]);
    await forgetTaskBrowserSession(taskId, "local-chromium~a");
    expect(await browserSessionsOfTask(taskId)).toEqual([]);
    expect(
      (await listBrowserSessions(scope)).map(({ sessionId }) => sessionId)
    ).toEqual(["local-chromium~b"]);

    // Who holds it is on the row, for the agent's own stop (plan 3.5), and only `person` is kept.
    expect(await browserHeldByPerson(scope, "local-chromium~b")).toBe(false);
    await setBrowserHolder("local-chromium~b", "person");
    expect(await browserHeldByPerson(scope, "local-chromium~b")).toBe(true);
    await setBrowserHolder("local-chromium~b", "agent");
    expect(await browserHeldByPerson(scope, "local-chromium~b")).toBe(false);
    expect(await browserHeldByPerson(scope, "nobody~x")).toBe(false);
    await expect(
      database.execute(
        "update browser_sessions set held_by = 'model' where session_id = 'local-chromium~b'"
      )
    ).rejects.toThrow("Failed query");
  });
});
