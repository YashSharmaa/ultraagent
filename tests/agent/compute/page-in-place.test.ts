/**
 * "Update the dashboard" on a one-off page a job made (F94, R23), on real SQL (PGlite): the page's
 * row is drawn again in place, so its id, its share link and its expiry stay, with the new bytes,
 * title and day; it becomes the new job's and unsent, so it goes with that job's result. A page no
 * job made (their own page, a memory copy) and one they asked to forget are never swapped. And a
 * version their words name comes back by the picker (R18). Made-up person and pages.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { madeFiles } from "@db/schema/files";
import { createMadeFile, unsentFilesOfTasks } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  livePagesOf,
  replaceJobPage,
  shareMadePageById,
} from "@db/services/pages";
import { pickVersion } from "@agent/lib/compute/versions";
import type { FileVersion } from "@agent/lib/compute/versions";
import { freshDatabase } from "../../rights/fixtures";

const { client, database, migrated } = freshDatabase();
const dayMs = 86_400_000;
/** The made-up person the pages are made for, and their chat. */
interface PagesOwner {
  readonly userId: string;
  readonly conversationId: string;
}
let person: PagesOwner;

beforeAll(async () => {
  await migrated();
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: "7711",
    market: "in",
    method: "channel_sender",
    syntheticEmail: "person-7711@channel.invalid",
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: "7711",
    userId: identity.userId,
    market: "in",
  });
  person = { userId: identity.userId, conversationId };
});
afterAll(async () => {
  await client.close();
});

async function page(title: string, taskId: string | undefined) {
  const id = randomUUID();
  const { row } = await createMadeFile(database, {
    id,
    conversationId: person.conversationId,
    userId: person.userId,
    market: "in",
    taskId,
    kind: "page",
    format: "page",
    title,
    name: "page.json",
    mediaType: "application/vnd.page+json",
    bytes: 10,
    blobKey: `made/test/${id}`,
    page: { checkedAt: Date.now() - dayMs, sources: [] },
    expiresAt: new Date(Date.now() + 7 * dayMs),
    linkUntil: new Date(Date.now() + 7 * dayMs),
  });
  return row;
}

const swap = (pageId: string, taskId: string, title: string) =>
  replaceJobPage(database, {
    pageId,
    conversationId: person.conversationId,
    taskId,
    blobKey: `made/test/new-${pageId}`,
    bytes: 42,
    title,
    checkedAt: Date.now(),
    now: new Date(),
  });

describe("a one-off job page, updated in place (F94, R23)", () => {
  it("keeps its id, share link and expiry, takes the new page, and goes with the new job", async () => {
    const firstJob = randomUUID();
    const before = await page("Sales by week", firstJob);
    await database
      .update(madeFiles)
      .set({ sentAt: new Date() })
      .where(eq(madeFiles.id, before.id));
    const shared = await shareMadePageById(
      database,
      { id: before.id, conversationId: person.conversationId },
      new Date()
    );
    expect(shared).toBeDefined();
    const [sharedRow] = await database
      .select()
      .from(madeFiles)
      .where(eq(madeFiles.id, before.id));
    const nextJob = randomUUID();
    const swapped = await swap(before.id, nextJob, "Sales by week, to Friday");
    expect(swapped).toEqual({ replaced: before.blobKey });
    const [after] = await database
      .select()
      .from(madeFiles)
      .where(eq(madeFiles.id, before.id));
    expect(after).toMatchObject({
      id: before.id,
      title: "Sales by week, to Friday",
      blobKey: `made/test/new-${before.id}`,
      bytes: 42,
      taskId: nextJob,
      sentAt: null,
      shareTokenHash: sharedRow?.shareTokenHash,
      expiresAt: before.expiresAt,
    });
    // One page in their list, not two, and it goes with the new job's result.
    const titles = (
      await livePagesOf(database, person.conversationId, new Date())
    ).map((each) => each.title);
    expect(titles.filter((title) => title.startsWith("Sales by week"))).toEqual(
      ["Sales by week, to Friday"]
    );
    expect(
      (await unsentFilesOfTasks(database, [nextJob])).map((row) => row.id)
    ).toEqual([before.id]);
  });

  it("never swaps a page no job made, or one they asked to forget", async () => {
    const theirs = await page("Trip plan", undefined);
    expect(await swap(theirs.id, randomUUID(), "x")).toBeUndefined();
    const forgotten = await page("Old dashboard", randomUUID());
    await database
      .update(madeFiles)
      .set({ forgottenAt: new Date() })
      .where(eq(madeFiles.id, forgotten.id));
    expect(await swap(forgotten.id, randomUUID(), "x")).toBeUndefined();
  });
});

describe("a version their words name (F94, R18)", () => {
  const at = Date.parse("2026-11-15T00:00:00Z");
  const version = (
    name: string,
    n: number,
    of: number,
    hours: number
  ): FileVersion => ({
    id: `${name}-${String(n)}`,
    name,
    title: name,
    version: n,
    of,
    kind: "document",
    format: "xlsx",
    mediaType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes: 100,
    madeAt: at + hours * 3_600_000,
    keptUntil: at + 7 * dayMs,
  });
  const versions = [
    version("budget.xlsx", 1, 3, 8),
    version("budget.xlsx", 2, 3, 10),
    version("Budget Q3.xlsx", 1, 1, 11),
    version("budget.xlsx", 3, 3, 15),
  ];

  it("by its number, how many back, or the newest before a time", () => {
    expect(
      pickVersion(versions, { file: "budget.xlsx", version: 1 })
    ).toMatchObject({ outcome: "picked", version: { id: "budget.xlsx-1" } });
    // "Undo that": the one before the newest.
    expect(
      pickVersion(versions, { file: "BUDGET.XLSX", back: 1 })
    ).toMatchObject({ outcome: "picked", version: { id: "budget.xlsx-2" } });
    // "This morning's": the newest made before noon.
    expect(
      pickVersion(versions, {
        file: "budget.xlsx",
        before: at + 12 * 3_600_000,
      })
    ).toMatchObject({ outcome: "picked", version: { id: "budget.xlsx-2" } });
  });

  it("asks rather than guess: two files that hold the words, no version named, or no file", () => {
    expect(pickVersion(versions, { file: "budget", back: 1 })).toEqual({
      outcome: "which_file",
      names: ["budget.xlsx", "Budget Q3.xlsx"],
    });
    expect(pickVersion(versions, { file: "budget.xlsx" })).toMatchObject({
      outcome: "which_version",
    });
    expect(
      pickVersion(versions, { file: "budget.xlsx", version: 9 })
    ).toMatchObject({ outcome: "which_version" });
    expect(pickVersion(versions, { file: "invoice.pdf", back: 1 })).toEqual({
      outcome: "no_file",
    });
  });
});
