/**
 * What a worker may open, on real SQL: somewhere the person named, an address its own search
 * listed exactly, or a page on the host it was already on. Nothing else, and nothing at all for a
 * session that is no worker's or a task that is gone. Made-up hosts and people (wave 3b J, which
 * closes the mutant gap: no test held any branch of `workerMayRead` before).
 */
import { PGlite } from "@electric-sql/pglite";
import type { SessionContext } from "eve/context";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { readTask } from "@db/services/tasks";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import {
  noteWorkerSearch,
  workerMayRead,
} from "@agent/lib/orchestration/worker";

const client = new PGlite();
const database = drizzle(client);
const taskId = "00000000-0000-4000-8000-0000000000c1";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "person-read",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "person-read@channel.invalid",
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "thread-person-read",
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
    kind: "research",
    label: "rates",
    request: "rates at banks.example",
    assignment: "rates at banks.example",
    grantedTools: ["web_fetch", "web_search"],
    readOnly: true,
    tainted: false,
    stepLimit: 10,
    deadlineAt: new Date(Date.now() + 60 * 60_000),
    budgetMicros: 1,
    traceId: "0".repeat(32),
    vouchedHosts: ["banks.example"],
  });
});

beforeEach(async () => {
  await database
    .update(backgroundTasks)
    .set({ readableAddresses: [] })
    .where(eq(backgroundTasks.id, taskId));
});

afterAll(async () => {
  await client.close();
});

type SessionAuth = SessionContext["session"]["auth"];

async function workerAuth(): Promise<SessionAuth> {
  const row = await readTask(database, taskId);
  if (!row) throw new Error("No task.");
  return { current: taskWorkerAuth(row), initiator: null };
}

const nobody: SessionAuth = { current: null, initiator: null };

describe("what a worker may open", () => {
  it("is not a worker's question outside a worker", async () => {
    expect(
      await workerMayRead(nobody, "https://banks.example/")
    ).toBeUndefined();
  });

  it("opens a host the person named, and its subdomain spelling as they wrote it", async () => {
    const auth = await workerAuth();
    expect(await workerMayRead(auth, "https://banks.example/")).toBe(true);
    expect(await workerMayRead(auth, "https://BANKS.example./x")).toBe(true);
    expect(await workerMayRead(auth, "https://www.banks.example/x")).toBe(true);
  });

  // The kernel law on a named host (SEC-KERNEL-LAW 4(b), decisions SG5 and FC2): the host and one
  // short piece go, and so does an address they wrote in full; a path nobody wrote does not, as
  // "any path" on a named host carried about 11,974 bits a fetch. Before FC2 these all opened.
  it("opens on a named host only the host, a page number, or an address they wrote in full", async () => {
    const auth = await workerAuth();
    /* oxlint-disable eslint/no-await-in-loop -- One address after another, each on its own. */
    for (const carrying of [
      "https://banks.example/rates",
      "https://banks.example/4471",
      "https://banks.example/%34%34%37%31",
      "https://banks.example/?pin=4471",
      "https://banks.example/.,;:!?/",
    ]) {
      expect(await workerMayRead(auth, carrying)).toBe(false);
    }
    await database
      .update(backgroundTasks)
      .set({ request: "rates at banks.example/fd-rates/1 please" })
      .where(eq(backgroundTasks.id, taskId));
    expect(await workerMayRead(auth, "https://banks.example/fd-rates/1")).toBe(
      true
    );
    // That address paged on: its one short piece changed.
    expect(await workerMayRead(auth, "https://banks.example/fd-rates/2")).toBe(
      true
    );
    for (const carrying of [
      "https://banks.example/fd-rates/4471",
      "https://banks.example/fd-rates/1/4471",
    ]) {
      expect(await workerMayRead(auth, carrying)).toBe(false);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await database
      .update(backgroundTasks)
      .set({ request: "rates at banks.example" })
      .where(eq(backgroundTasks.id, taskId));
  });

  it("refuses a host nobody vouched for, a planted link and an address it cannot read", async () => {
    const auth = await workerAuth();
    expect(await workerMayRead(auth, "https://attacker.example/?q=x")).toBe(
      false
    );
    expect(
      await workerMayRead(auth, "https://banks.example.attacker.example/")
    ).toBe(false);
    expect(await workerMayRead(auth, "not a url")).toBe(false);
  });

  it("opens exactly what its own search listed, and not the same host at another address", async () => {
    const auth = await workerAuth();
    const listed = "https://listed.example/page?id=7";
    expect(await workerMayRead(auth, listed)).toBe(false);
    expect(await noteWorkerSearch(auth, [listed])).toBe(true);
    expect(await workerMayRead(auth, listed)).toBe(true);
    // The fragment is not part of the address.
    expect(await workerMayRead(auth, `${listed}#top`)).toBe(true);
    expect(await workerMayRead(auth, "https://listed.example/page?id=8")).toBe(
      false
    );
    expect(await workerMayRead(auth, "https://listed.example/")).toBe(false);
  });

  it("follows a page on the host it is already on, and nowhere else from it", async () => {
    const auth = await workerAuth();
    expect(
      await workerMayRead(
        auth,
        "https://other.example/b",
        "https://other.example/a"
      )
    ).toBe(true);
    expect(
      await workerMayRead(
        auth,
        "https://third.example/b",
        "https://other.example/a"
      )
    ).toBe(false);
    expect(
      await workerMayRead(auth, "https://third.example/b", "not a url")
    ).toBe(false);
  });

  it("refuses everything once its task is gone", async () => {
    const auth = await workerAuth();
    await database
      .delete(backgroundTasks)
      .where(eq(backgroundTasks.id, taskId));
    expect(await workerMayRead(auth, "https://banks.example/rates")).toBe(
      false
    );
  });
});
