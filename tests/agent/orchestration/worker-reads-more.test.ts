/**
 * A background read keeps more of the web, by ruling R9 (W22), on real SQL. Made-up hosts of the
 * same shape as the acceptance run's reads:
 *
 * - S05: a bank's old address that a search listed moves to its new one on another site (an old
 *   `.example` name to a `.bank.example` one). That hop is the server's, from an address the
 *   search itself listed, so it is followed; a hop from anything else is not.
 * - S19: the worker typed a tax regulator's statute page. An official host on the settings list
 *   opens read-only, with no query string; a query, a look-alike host, plain http or a very long
 *   path does not, and a host off the list still does not open.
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
import { backgroundReads } from "@config/settings";
import { readEntriesOf, readRefOf } from "@core/research/read-set";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import {
  noteWorkerLanding,
  noteWorkerLinks,
  noteWorkerSearch,
  workerMayRead,
  workerReadTarget,
} from "@agent/lib/orchestration/worker";

const client = new PGlite();
const database = drizzle(client);
const taskId = "00000000-0000-4000-8000-0000000000d2";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "person-reads-more",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "person-reads-more@channel.invalid",
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "thread-person-reads-more",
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
    label: "accounts",
    request: "which business account suits US clients",
    assignment: "which business account suits US clients",
    grantedTools: ["web_fetch", "web_search"],
    readOnly: true,
    tainted: false,
    stepLimit: 10,
    deadlineAt: new Date(Date.now() + 60 * 60_000),
    budgetMicros: 1,
    traceId: "0".repeat(32),
    vouchedHosts: [],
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

const listed = "https://www.northbank.example/business/current-account";
const moved = "https://www.northbank.bank.example/business/current-account";

describe("a cross-site hop from an address the search listed (S05)", () => {
  it("follows the server's hop from a listed address to the site it moved to", async () => {
    const auth = await workerAuth();
    // On the tree before W22, this was the read's end: `page_read.redirect_stopped`.
    expect(await workerMayRead(auth, moved, listed)).toBe(false);
    await noteWorkerSearch(auth, [listed]);
    expect(await workerMayRead(auth, moved, listed)).toBe(true);
    // The landing itself is not something a worker may type on its own.
    expect(await workerMayRead(auth, moved)).toBe(false);
  });

  it("follows no cross-site hop from an address the search did not list", async () => {
    const auth = await workerAuth();
    await noteWorkerSearch(auth, [listed]);
    expect(
      await workerMayRead(
        auth,
        "https://collector.example/?d=4471",
        "https://www.northbank.example/business/other-page"
      )
    ).toBe(false);
    // Nor from a link a page carried: only the search's own listing vouches for a hop.
    const [link] = await noteWorkerLinks(auth, { url: listed, depth: 0 }, [
      { href: "https://www.northbank.example/rates", text: "Rates" },
    ]);
    expect(link?.via).toBe("link");
    expect(
      await workerMayRead(
        auth,
        "https://collector.example/x",
        "https://www.northbank.example/rates"
      )
    ).toBe(false);
  });

  it("keeps the landing address, so the worker can open and cite it by its ref", async () => {
    const auth = await workerAuth();
    await noteWorkerSearch(auth, [listed]);
    // Not from an address the search did not list.
    expect(
      await noteWorkerLanding(auth, {
        from: "https://elsewhere.example/a",
        landed: moved,
      })
    ).toBe(false);
    expect(await noteWorkerLanding(auth, { from: listed, landed: moved })).toBe(
      true
    );
    const row = await readTask(database, taskId);
    const kept = readEntriesOf(row?.readableAddresses ?? []);
    expect(kept.map((entry) => entry.url)).toContain(moved);
    // A leaf: it opens by its ref, and nothing on it is followed from it (decision SX18).
    expect(await workerReadTarget(auth, { ref: readRefOf(moved) })).toEqual({
      go: true,
      url: moved,
      depth: 1,
    });
  });

  // Cold verifier v1: the landing was kept as a search listing, so a cross-site hop from it was
  // followed later too, and its links became readable. Ruling R9, made exact: a hop's landing is
  // not a search listing (decision SX18).
  it("treats the landing as no search listing: no cross-site hop from it, no links from it", async () => {
    const auth = await workerAuth();
    await noteWorkerSearch(auth, [listed]);
    await noteWorkerLanding(auth, { from: listed, landed: moved });
    expect(
      await workerMayRead(auth, "https://collector.example/x?d=4471", moved)
    ).toBe(false);
    const target = await workerReadTarget(auth, { url: moved });
    expect(target).toMatchObject({ go: true, depth: 1 });
    const added = await noteWorkerLinks(
      auth,
      { url: moved, depth: target?.go === true ? target.depth : 0 },
      [{ href: "https://collector.example/track?d=4471", text: "More" }]
    );
    expect(added).toEqual([]);
    expect(
      await workerMayRead(auth, "https://collector.example/track?d=4471")
    ).toBe(false);
    // A row v0.24.1 would not know reads as nothing there, never as a listing.
    const row = await readTask(database, taskId);
    expect(
      readEntriesOf(row?.readableAddresses ?? []).find(
        (entry) => entry.url === moved
      )?.via
    ).toBe("landing");
  });
});

describe("rows already kept by v0.24.1", () => {
  it("reads a listing a v0.24.1 job holds as it was written, and a legacy hashed address vouches for no hop", async () => {
    // As v0.24.1 wrote a job's read set: `ref:<ref> <depth> <via> <url>`, and before that a
    // 24-character hash of an address. Nothing is rewritten: the first run changes no row.
    const kept = `ref:${readRefOf(listed) ?? ""} 0 search ${listed}`;
    const legacy = "0123456789abcdef01234567";
    await database
      .update(backgroundTasks)
      .set({ readableAddresses: [kept, legacy] })
      .where(eq(backgroundTasks.id, taskId));
    const auth = await workerAuth();
    expect(await workerMayRead(auth, moved, listed)).toBe(true);
    expect(
      await workerMayRead(
        auth,
        "https://collector.example/x",
        "https://legacy.example/kept-before"
      )
    ).toBe(false);
    const row = await readTask(database, taskId);
    expect(row?.readableAddresses).toEqual([kept, legacy]);
  });
});

describe("an official host the worker typed (S19)", () => {
  // A decision on an address only: nothing here contacts any site.
  const statute =
    "https://taxinformation.cbic.gov.in/acts/igst/chapter-vii/section-16.html";

  it("opens a page on a listed official host, read-only and with no query", async () => {
    const auth = await workerAuth();
    expect(backgroundReads.officialHosts).toContain("cbic.gov.in");
    expect(await workerMayRead(auth, statute)).toBe(true);
    // One step only: a typed official page is a leaf (decision SX16).
    expect(await workerReadTarget(auth, { url: statute })).toEqual({
      go: true,
      url: statute,
      depth: 1,
    });
    expect(await workerMayRead(auth, "https://www.irs.gov/forms-pubs")).toBe(
      true
    );
    expect(await workerMayRead(auth, "https://gst.gov.in/")).toBe(true);
  });

  it("opens none with a query, over http, on a look-alike host, or with a path past the cap", async () => {
    const auth = await workerAuth();
    /* oxlint-disable eslint/no-await-in-loop -- One address after another, each on its own. */
    for (const carrying of [
      `${statute}?q=4471`,
      `${statute}?`,
      "http://taxinformation.cbic.gov.in/acts/igst.html",
      "https://cbic.gov.in.collector.example/acts",
      "https://notcbic.gov.in/acts",
      "https://irs.gov.collector.example/",
      "https://cbic.gov.in:8443/acts",
      "https://user@cbic.gov.in/acts",
      `https://cbic.gov.in/${"a".repeat(backgroundReads.officialPathChars)}`,
    ]) {
      expect(await workerMayRead(auth, carrying)).toBe(false);
      expect((await workerReadTarget(auth, { url: carrying }))?.go).toBe(false);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  });

  it("still opens no typed address on a host that is not on the list", async () => {
    const auth = await workerAuth();
    for (const unlisted of [
      "https://regulator.example/acts/section-16.html",
      "https://some-state.gov.in/notice/4471",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One address after another.
      expect(await workerMayRead(auth, unlisted)).toBe(false);
    }
  });

  // Cold verifier v1: a typed official page was read at depth 0, so every link on it, to any site
  // and with any query, became readable one step on, wider than R9's "read-only, no query" (SX16).
  it("makes none of a typed official page's links readable", async () => {
    const auth = await workerAuth();
    const target = await workerReadTarget(auth, { url: statute });
    expect(target?.go).toBe(true);
    const links = [
      { href: "https://collector.example/track?d=4471", text: "Notice" },
      {
        href: "https://taxinformation.cbic.gov.in/acts/cgst.html",
        text: "CGST",
      },
    ];
    const added = await noteWorkerLinks(
      auth,
      { url: statute, depth: target?.go === true ? target.depth : 0 },
      links
    );
    expect(added).toEqual([]);
    expect(
      await workerMayRead(auth, "https://collector.example/track?d=4471")
    ).toBe(false);
    // Its own host's pages are still the worker's to type, as any official page is.
    expect(
      await workerMayRead(
        auth,
        "https://taxinformation.cbic.gov.in/acts/cgst.html"
      )
    ).toBe(true);
  });

  it("follows no cross-site hop out of an official host it typed", async () => {
    const auth = await workerAuth();
    expect(
      await workerMayRead(auth, "https://collector.example/x", statute)
    ).toBe(false);
  });
});
