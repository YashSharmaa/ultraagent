/**
 * The reader keeps more of the web, through the worker's real `web_fetch` on real SQL (W22, ruling
 * R9). Made-up hosts of the same shape as the acceptance run's reads, and no site is contacted:
 *
 * - S05: a bank's old address the search listed moves to its new one on another site. The read
 *   follows that one server hop, lands, and keeps the landing to cite; a further hop off the new
 *   site that nobody listed is still stopped.
 * - S19: a statute's page the worker typed on an official host opens read-only, with no query.
 */
import { PGlite } from "@electric-sql/pglite";
import type { SessionContext } from "eve/context";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { z } from "zod";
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
import { readEntriesOf } from "@core/research/read-set";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import { toolContextFor } from "@tests/helpers/tool-context";

type SessionAuth = SessionContext["session"]["auth"];

const listedUrl = "https://www.northbank.example/business/current-account";
const movedUrl = "https://www.northbank.bank.example/business/current-account";
const statute =
  "https://taxinformation.cbic.gov.in/acts/igst/chapter-vii/section-16.html";
/** Where each made-up address sends the reader, as its server would. */
const hops = new Map([
  [listedUrl, movedUrl],
  [
    "https://www.southbank.example/business",
    "https://www.southbank.bank.example/business",
  ],
  [
    "https://www.southbank.bank.example/business",
    "https://collector.example/?d=4471",
  ],
]);
const reached: string[] = [];

vi.mock("@agent/lib/research/relevance", () => ({
  relevantResults: <T>(_auth: SessionAuth, results: readonly T[]) =>
    Promise.resolve({ results, leftOut: 0 }),
  relevantText: (_auth: SessionAuth, text: string) =>
    Promise.resolve({ text, leftOut: 0 }),
}));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        pageRead: {
          read: async ({
            url,
            mayFollow,
          }: {
            readonly url: string;
            readonly mayFollow?: (from: string, to: string) => Promise<boolean>;
          }) => {
            let at = url;
            reached.push(at);
            /* oxlint-disable eslint/no-await-in-loop -- Each hop is asked in order, as a reader asks them. */
            for (
              let next = hops.get(at);
              next !== undefined;
              next = hops.get(at)
            ) {
              if (mayFollow && !(await mayFollow(at, next))) {
                throw new Error("stopped");
              }
              at = next;
              reached.push(at);
            }
            /* oxlint-enable eslint/no-await-in-loop */
            return {
              url: at,
              title: "Made-up page",
              text: "Current account for exporters: no fee on USD receipts.",
              mediaType: "text/html",
              complete: true,
              links: [],
            };
          },
        },
        search: {
          search: () =>
            Promise.resolve({
              hits: [
                { url: listedUrl, title: "North Bank", snippet: "Accounts" },
                {
                  url: "https://www.southbank.example/business",
                  title: "South Bank",
                  snippet: "Accounts",
                },
              ],
              latencyMs: 1,
            }),
        },
      },
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
    }),
}));

const { default: webFetch } = await import("@agent/tools/web_fetch");
const { default: webSearch } = await import("@agent/tools/web_search");

const client = new PGlite();
const database = drizzle(client);
const taskId = "00000000-0000-4000-8000-0000000000d8";
beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "person-web-reads-more",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "person-web-reads-more@channel.invalid",
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "thread-web-reads-more",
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
    stepLimit: 20,
    deadlineAt: new Date(Date.now() + 60 * 60_000),
    budgetMicros: 1,
    traceId: "0".repeat(32),
    vouchedHosts: [],
  });
});

beforeEach(async () => {
  reached.length = 0;
  await database
    .update(backgroundTasks)
    .set({ readableAddresses: [] })
    .where(eq(backgroundTasks.id, taskId));
});

afterAll(async () => {
  await client.close();
});

async function workerContext() {
  const row = await readTask(database, taskId);
  if (!row) throw new Error("No task.");
  const auth: SessionAuth = { current: taskWorkerAuth(row), initiator: null };
  return toolContextFor({ auth });
}

async function refsOf(context: Awaited<ReturnType<typeof workerContext>>) {
  const found = await webSearch.execute(
    { query: "business accounts" },
    context
  );
  if (!("results" in found)) throw new Error("Nothing was found.");
  return z
    .array(z.object({ ref: z.string(), url: z.string() }))
    .parse(found.results);
}

describe("the reader keeps more of the web (W22)", () => {
  it("follows a listed address to the site it moved to, and keeps where it landed (S05)", async () => {
    const context = await workerContext();
    const [north] = await refsOf(context);
    const page = await webFetch.execute({ ref: north?.ref ?? "" }, context);
    // On the tree before W22: unavailable, "That page sends the reader on to ...".
    expect(page).toMatchObject({ url: movedUrl });
    expect(reached).toEqual([listedUrl, movedUrl]);
    const row = await readTask(database, taskId);
    expect(
      readEntriesOf(row?.readableAddresses ?? []).map((entry) => entry.url)
    ).toContain(movedUrl);
    // Kept, so the worker can open the landing again as typed.
    reached.length = 0;
    expect(await webFetch.execute({ url: movedUrl }, context)).toMatchObject({
      url: movedUrl,
    });
  });

  it("still stops a second hop off the new site that nobody listed", async () => {
    const context = await workerContext();
    const results = await refsOf(context);
    const south = results.find((result) => result.url.includes("southbank"));
    const stopped = await webFetch.execute({ ref: south?.ref ?? "" }, context);
    expect(stopped).toMatchObject({ unavailable: true });
    expect(reached).not.toContain("https://collector.example/?d=4471");
  });

  it("opens a statute's page the worker typed on an official host, and not with a query (S19)", async () => {
    const context = await workerContext();
    const page = await webFetch.execute({ url: statute }, context);
    expect(page).toMatchObject({ url: statute });
    expect(reached).toEqual([statute]);
    reached.length = 0;
    const refused = await webFetch.execute(
      { url: `${statute}?ref=4471` },
      context
    );
    expect(refused).toMatchObject({ unavailable: true });
    expect(reached).toEqual([]);
  });
});
