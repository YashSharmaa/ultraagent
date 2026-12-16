/**
 * Outlook connected through the app-connection service, from the tool to Graph in one process
 * (OLK1 to OLK11, OLK16). The cold check of 2026-11-27 found that nothing drove an outlook-* tool through
 * the whole path: the agent's own test stubbed the call, the gate's test called the port as the
 * deployment, and no real-stack lane runs the relay, since every lane's server either registers
 * our own Microsoft app (which switches the relay off) or never names the relay. Here the real
 * `outlook-search`, `outlook-read-thread`, `outlook-calendar-list-events` and `outlook-draft` run
 * on a person's own turn at `internal`, never as the deployment: `withConnectedAccount` and
 * `onHeldOutlook` on a real `app_connections` row and the real relay hold on the real counters
 * (PGlite with the tree's migrations), the real composition's gates for that person, the relay
 * adapters, the service's own adapter on a fake service in its own wire format, and a fake Graph
 * behind its proxy route. The content screen and decision 25's question each need a model, so
 * they are stood in for at their own modules. No request leaves the process, and nobody's mail is
 * read: the mailbox and calendar are made up.
 */
import type { ToolContext } from "eve/tools";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { subjectHash } from "@shared/identity/subject-hash";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { readEverySignoff } from "@tests/helpers/compliance";
import { FakeComposio, fakeComposioHost } from "@tests/helpers/fake-composio";
import { graphCalendar, graphMail } from "@tests/helpers/outlook-calls";
import type { SeenRequest } from "@tests/helpers/outlook-calls";
import { applyTreeSchema, seedPerson } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

// A whole composition and a database per file: well past the 5 s default on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const pglite = new PGlite();
const testDb = drizzle(pglite);

/** The composition the production one stands for here, and every read the screen was handed. */
interface Wiring {
  composition?: Composition;
  screened: string[];
}

const state = vi.hoisted((): Wiring => ({ screened: [] }));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return testDb;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));
// The content screen reads each item with a model, as decision 25's question does: stood in for.
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (_ctx: Pick<ToolContext, "session">, read: string) => {
    state.screened.push(read);
    return Promise.resolve(z.json().parse(JSON.parse(read)));
  },
}));
vi.mock("@agent/lib/google-workspace/work-inbox", () => ({
  checkWorkInbox: () => Promise.resolve(),
}));

const {
  outlookCalendarListEvents,
  outlookDraft,
  outlookReadThread,
  outlookSearch,
} = await import("@agent/tools/outlook");
const { activateAppAccount, holdAppAccount } =
  await import("@db/services/app-connections");
const { appOwnerRefOf } = await import("@agent/lib/apps/connection/owner");

// Keys built at run time, never literals.
const key = ["cmp", "test", "x".repeat(16)].join("_");
const chat = 4242;

const isCalendar = (url: string) =>
  /\/(?:calendarView|events|calendar|calendars)(?:\/|$|\?)/u.test(
    new URL(url).pathname
  );

async function seen(request: Request): Promise<SeenRequest> {
  const text = await request.text();
  return {
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: text === "" ? undefined : text,
  };
}

const answerFor = (request: SeenRequest) =>
  isCalendar(request.url) ? graphCalendar(request) : graphMail(request);

const fake = new FakeComposio({ main: key });
/** Anything that reached Graph with a token, never through the service: none may. */
const byToken: SeenRequest[] = [];
let ctx: ReturnType<typeof toolContextFor>;

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  const person = await seedPerson(testDb, {
    chat,
    disclosedAt: new Date(),
  });
  const owner = appOwnerRefOf(person.userId);
  const signIn = fake.addAuthConfig({
    toolkit: { slug: "outlook" },
    auth_scheme: "OAUTH2",
    is_composio_managed: true,
  });
  const account = fake.addAccount({
    user_id: owner,
    app: "outlook",
    authConfig: signIn.id,
  });
  fake.proxyTarget = async (request) => answerFor(await seen(request));
  const subject = subjectHash("telegram", String(chat));
  // Their Outlook connected through the service: held, then theirs once their code came.
  const row = await holdAppAccount({
    userId: person.userId,
    ownerRef: owner,
    subjectHash: subject,
    market: "us",
    app: "outlook",
    connectKind: "oauth-managed",
    accountId: account.id,
    holdUntil: new Date(Date.now() + 600_000),
  });
  await activateAppAccount({ id: row, userId: person.userId, now: new Date() });
  // Our own Microsoft app is not registered here, as on a hosted server: no Microsoft keys.
  const env = new Map<string, string>([
    ["COMPOSIO_API_KEY", key],
    ["GOOGLE_OAUTH_CLIENT_ID", "made-up-google-client"],
    ["GOOGLE_OAUTH_CLIENT_SECRET", "made-up-google-secret"],
    ["INTERNAL_SUBJECTS", `telegram:${String(chat)}`],
  ]);
  state.composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.now(),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const { host } = new URL(request.url);
      if (host === fakeComposioHost) return fake.handle(request);
      if (host === "graph.microsoft.com") {
        const entry = await seen(request);
        byToken.push(entry);
        return answerFor(entry);
      }
      return new Response(JSON.stringify({ error: { code: 503 } }), {
        status: 503,
      });
    },
    readEnv: (name) => env.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([{ path: "markets.us.status", value: "internal" }]),
  });
  ctx = toolContextFor({
    auth: {
      current: messagingAuth({
        userId: person.userId,
        channel: "telegram",
        conversationId: person.conversationId,
        conversation: { channel: "telegram", conversationId: String(chat) },
        market: "us",
        route: "tools",
        turnKey: "turn-relay-1",
        inboundId: 1n,
        subjectHash: subject,
      }),
      initiator: null,
    },
  });
});

afterAll(async () => {
  await pglite.close();
});

/** What the counters hold for one door this month, across every source. */
async function counted(door: string) {
  const { rows } = await pglite.query(
    `SELECT coalesce(sum(used), 0)::int n FROM request_windows WHERE door = $1`,
    [door]
  );
  return z.array(z.object({ n: z.number() })).parse(rows)[0]?.n ?? 0;
}

const proxiedPaths = () =>
  fake.proxied.map(
    (request) => `${request.method} ${new URL(request.url).pathname}`
  );

describe("Outlook through the service, from the tool on their own turn (OLK1 to OLK11)", () => {
  it("reads their mail, a thread and their calendar, and saves a draft, all through the service on their own account", async () => {
    const found = z
      .object({ messages: z.array(z.object({ subject: z.string() })) })
      .parse(
        await outlookSearch.execute({ query: "lunch", maxResults: 5 }, ctx)
      );
    expect(found.messages.map((message) => message.subject)).toEqual(["lunch"]);
    await outlookReadThread.execute({ threadId: "conv-1" }, ctx);
    const events = z
      .object({ events: z.array(z.object({ summary: z.string() })) })
      .parse(
        await outlookCalendarListEvents.execute(
          {
            calendarId: "primary",
            maxResults: 10,
            timeMin: "2026-11-10T00:00:00Z",
            timeMax: "2026-11-11T00:00:00Z",
          },
          ctx
        )
      );
    expect(events.events.map((event) => event.summary)).toContain("Dentist");
    expect(
      await outlookDraft.execute(
        {
          to: ["ana@example.com"],
          cc: [],
          bcc: [],
          subject: "Lunch",
          body: "Friday works.",
        },
        ctx
      )
    ).toMatchObject({ drafted: true, draftId: "DRAFT1" });
    // Every request went through the service, none by a token of ours, and none named one.
    expect(byToken).toEqual([]);
    expect(proxiedPaths()).toEqual(
      expect.arrayContaining([
        "GET /v1.0/me/messages",
        "GET /v1.0/me/calendarView",
        "POST /v1.0/me/messages",
      ])
    );
    for (const request of fake.proxied) {
      expect(Object.keys(request.headers)).not.toContain("authorization");
    }
    // What the tools read went to the content screen's choke point, as every read does.
    expect(state.screened.length).toBeGreaterThanOrEqual(3);
  });

  it("counts each relayed request on the month a person's own asks use, never on background work's (OLK5)", async () => {
    expect(fake.proxied.length).toBeGreaterThan(0);
    expect(await counted("apps.relay.calls")).toBe(fake.proxied.length);
    expect(await counted("apps.relay.scheduled")).toBe(0);
    expect(await counted("apps.micros")).toBeGreaterThan(0);
  });
});
