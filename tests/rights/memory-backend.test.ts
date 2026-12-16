/**
 * A fact past its end date is not read back from the day after it ends, on real SQL and through
 * the same backend the framework uses, and a document says whose it is, since its key cannot.
 * With no owner to say where they are, the day is anywhere on Earth's (UTC−12, decision MF9), so a
 * line is never hidden, and then written away, early. The clock is set, so the day line falls
 * where each case says at whatever hour this runs (decision B2Y1: read on the UTC day, this
 * failed every morning from 05:30 to 17:30 in India).
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import * as Database from "@db";
import { memoryDocuments } from "@db/schema/messaging";
import { freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

const { memoryBackendFor } = await import("@agent/lib/memory-backend");

const signal = new AbortController().signal;

/** A document with a line for good, one whose last day was the 19th, and one ending the 20th. */
const dated = `<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->\n1: for good\n2: over [until 2026-11-19]\n3: last day [until 2026-11-20]`;

/** Read the document at this instant, with no owner, so on anywhere on Earth's day. */
async function readAt(instant: string) {
  vi.setSystemTime(new Date(instant));
  await database.insert(memoryDocuments).values({ key: "k", content: dated });
  return (await memoryBackendFor(undefined).read({ key: "k", signal }))
    ?.content;
}

beforeAll(async () => {
  await context.migrated();
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  await client.query(
    `INSERT INTO workspaces (id) VALUES ('owner') ON CONFLICT DO NOTHING`
  );
});

beforeEach(async () => {
  await database.delete(memoryDocuments);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await client.close();
});

describe("reading a memory document", () => {
  it("leaves out what ended yesterday everywhere on Earth and keeps what ends today", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 18:00 UTC on the 20th is 06:00 on the 20th at UTC−12: the 19th has ended everywhere.
    const read = await readAt("2026-11-20T18:00:00.000Z");
    expect(read).toContain("for good");
    expect(read).toContain("last day");
    expect(read).not.toContain("over");
  });

  it("keeps a line whose last day has ended in UTC but not yet everywhere on Earth", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 06:00 UTC on the 21st is still 18:00 on the 20th at UTC−12, so the 20th is not over.
    const onTheLine = await readAt("2026-11-21T06:00:00.000Z");
    expect(onTheLine).toContain("last day");
    expect(onTheLine).not.toContain("over");
    // 12:01 UTC on the 21st is the 21st everywhere: now it goes.
    await database.delete(memoryDocuments);
    const after = await readAt("2026-11-21T12:01:00.000Z");
    expect(after).toContain("for good");
    expect(after).not.toContain("last day");
  });

  it("has nothing for a document nobody wrote", async () => {
    expect(
      await memoryBackendFor(undefined).read({ key: "none", signal })
    ).toBeNull();
  });
});

describe("writing a memory document", () => {
  it("writes down whose it is, which is how a deletion finds it", async () => {
    await memoryBackendFor("owner").write({
      key: "k",
      content: "1: a fact",
      expectedVersion: null,
      signal,
    });
    const [row] = await database
      .select()
      .from(memoryDocuments)
      .where(eq(memoryDocuments.key, "k"));
    expect(row?.workspaceId).toBe("owner");
  });

  it("does not forget whose it is when something with no owner to say writes to it", async () => {
    await memoryBackendFor("owner").write({
      key: "k",
      content: "1: a fact",
      expectedVersion: null,
      signal,
    });
    await memoryBackendFor(undefined).write({
      key: "k",
      content: "1: another",
      expectedVersion: "1",
      signal,
    });
    const [row] = await database
      .select()
      .from(memoryDocuments)
      .where(eq(memoryDocuments.key, "k"));
    expect(row?.workspaceId).toBe("owner");
  });
});
