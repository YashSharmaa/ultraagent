/**
 * A read of an Outlook the app-connection service holds, where it meets Jev and its guard (SXR24;
 * JE2, OLK9). The relayed read is screened before the turn sees it by the hosted guard every read
 * is screened by, OpenAI's, never Jev's; and decision 25's two questions over it, on the first
 * read, go to the quick-decision model the chain asks first at `internal`, Jev,
 * with its senders and subjects alone, claimed once on the account's own row and on no grant of
 * ours. Real SQL (PGlite with the tree's migrations), the real composition's gates for that person
 * at `internal`, the relay adapters and the service's own adapter on a fake service in its own wire
 * format with a fake Graph behind its proxy route, the guard's real adapter against a stand-in of
 * its vendor's endpoint, and Jev's real adapter against a fake of TypeSafe's. Made-up people and
 * keys only; nobody's mail is read.
 */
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
import { startFakeTypesafe } from "@tests/helpers/fake-typesafe";
import type { FakeTypesafe } from "@tests/helpers/fake-typesafe";
import { graphCalendar, graphMail } from "@tests/helpers/outlook-calls";
import type { SeenRequest } from "@tests/helpers/outlook-calls";
import { applyTreeSchema, seedPerson } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

// A whole composition and a database per file: well past the 5 s default on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const pglite = new PGlite();
const testDb = drizzle(pglite);

interface Wiring {
  composition?: Composition;
  /** Each request the guard's vendor was sent, as its body. */
  readonly guard: string[];
  /** Every host asked that is none of the service's, the guard's or Jev's. */
  readonly outside: string[];
}
const state = vi.hoisted((): Wiring => ({ guard: [], outside: [] }));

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

const { outlookSearch } = await import("@agent/tools/outlook");
const { checkWorkInbox } =
  await import("@agent/lib/google-workspace/work-inbox");
const { activateAppAccount, holdAppAccount } =
  await import("@db/services/app-connections");
const { appOwnerRefOf } = await import("@agent/lib/apps/connection/owner");
const { openConversationTurn } = await import("@db/services/messaging");

// Keys built at run time, never literals.
const key = ["cmp", "test", "x".repeat(16)].join("_");
const openaiKey = ["sk", "test", "x".repeat(24)].join("_");
const chats = [4601, 4602] as const;

/** The guard's answer for ordinary text, in its vendor's shape: "Safe", no category. */
const safeAnswer = {
  status: "completed",
  model: "gpt-6-luna",
  output: [
    {
      type: "message",
      role: "assistant",
      content: [
        {
          type: "output_text",
          text: "Safety: Safe\nCategories: None",
          logprobs: [],
        },
      ],
    },
  ],
  usage: {
    input_tokens: 900,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: 9,
    output_tokens_details: { reasoning_tokens: 0 },
  },
};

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
let typesafe: FakeTypesafe | undefined;
let signInId = "";

function jev() {
  if (!typesafe) throw new Error("No fake TypeSafe.");
  return typesafe;
}

/** A person on Telegram whose Outlook the service holds, connected and theirs, and their turn. */
async function personWithHeldOutlook(chat: number) {
  const person = await seedPerson(testDb, { chat, disclosedAt: new Date() });
  const owner = appOwnerRefOf(person.userId);
  const account = fake.addAccount({
    user_id: owner,
    app: "outlook",
    authConfig: signInId,
  });
  const subject = subjectHash("telegram", String(chat));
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
  // The turn their read is labelled on (the session's taint is written to its row).
  const turnKey = `turn-jev-${String(chat)}`;
  await openConversationTurn(testDb, {
    turnKey,
    conversationId: person.conversationId,
    market: "us",
    stages: {},
    tags: {},
  });
  const ctx = toolContextFor({
    auth: {
      current: messagingAuth({
        userId: person.userId,
        channel: "telegram",
        conversationId: person.conversationId,
        conversation: { channel: "telegram", conversationId: String(chat) },
        market: "us",
        route: "tools",
        turnKey,
        inboundId: 1n,
        subjectHash: subject,
      }),
      initiator: null,
    },
  });
  return { ...person, row, ctx };
}

/** When decision 25 was claimed for that account's row, or null. */
async function checkedAt(row: string) {
  const { rows } = await pglite.query(
    `SELECT work_inbox_checked_at AS at FROM app_connections WHERE id = $1`,
    [row]
  );
  return z.array(z.object({ at: z.date().nullable() })).parse(rows)[0]?.at;
}

/** Their grants of ours, which a held Outlook never has. */
async function grantsOf(userId: string) {
  const { rows } = await pglite.query(
    `SELECT provider FROM connector_accounts WHERE user_id = $1`,
    [userId]
  );
  return rows;
}

const relayedSince = (from: number) =>
  fake.proxied
    .slice(from)
    .map((request) => `${request.method} ${new URL(request.url).pathname}`);

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  typesafe = await startFakeTypesafe();
  signInId = fake.addAuthConfig({
    toolkit: { slug: "outlook" },
    auth_scheme: "OAUTH2",
    is_composio_managed: true,
  }).id;
  fake.proxyTarget = async (request) => answerFor(await seen(request));
  // As on a hosted server: no Microsoft app of ours; the guard's and Jev's keys are set.
  const env = new Map<string, string>([
    ["COMPOSIO_API_KEY", key],
    ["OPENAI_API_KEY", openaiKey],
    ["TYPESAFE_API_KEY", "fake-typesafe-key"],
    ["GOOGLE_OAUTH_CLIENT_ID", "made-up-google-client"],
    ["GOOGLE_OAUTH_CLIENT_SECRET", "made-up-google-secret"],
    [
      "INTERNAL_SUBJECTS",
      chats.map((chat) => `telegram:${String(chat)}`).join(","),
    ],
  ]);
  state.composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.now(),
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname.endsWith("typesafe.ai")) return jev().fetch(input, init);
      const request = new Request(input, init);
      const { host, pathname } = url;
      if (host === fakeComposioHost) return fake.handle(request);
      if (host === "api.openai.com" && pathname === "/v1/responses") {
        state.guard.push(await request.text());
        return Response.json(safeAnswer);
      }
      state.outside.push(host);
      return new Response(JSON.stringify({ error: { code: 503 } }), {
        status: 503,
      });
    },
    readEnv: (name) => env.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([{ path: "markets.us.status", value: "internal" }]),
  });
});

afterAll(async () => {
  await typesafe?.close();
  await pglite.close();
});

describe("a relayed Outlook read, Jev and the guard (SXR24)", () => {
  it("is screened by OpenAI's guard before the turn reads it, and decision 25 asks Jev once, over senders and subjects alone", async () => {
    const ana = await personWithHeldOutlook(chats[0]);
    const relayed = fake.proxied.length;
    const read = await outlookSearch.execute(
      { query: "lunch", maxResults: 5 },
      ana.ctx
    );
    expect(relayedSince(relayed)).toContain("GET /v1.0/me/messages");
    // The guard read the relayed mail's words, and the turn has them as screened.
    expect(state.guard.some((body) => body.includes("Lunch on Friday?"))).toBe(
      true
    );
    expect(JSON.stringify(read)).toContain("Lunch on Friday?");
    // Decision 25's two questions, on the first read, went to Jev (JE1), on the account's own row.
    await vi.waitFor(async () => {
      expect(jev().calls).toHaveLength(1);
      expect(await checkedAt(ana.row)).toBeInstanceOf(Date);
    });
    const [asked] = jev().calls;
    expect(Object.keys(asked?.body.questions ?? {})).toHaveLength(2);
    const words = JSON.stringify(asked?.body.state);
    expect(words).toContain("ana@example.com");
    expect(words).toContain("lunch");
    // Senders and subjects only: never what a mail says.
    expect(words).not.toContain("Lunch on Friday?");
    expect(await grantsOf(ana.userId)).toEqual([]);
    // Jev is never the guard: its one call was decision 25's. Nothing went anywhere else either.
    expect(state.outside).toEqual([]);
  });

  it("asks decision 25 once a connection: the next read's check asks nothing", async () => {
    const ben = await personWithHeldOutlook(chats[1]);
    const calls = jev().calls.length;
    await outlookSearch.execute({ query: "lunch", maxResults: 5 }, ben.ctx);
    // Its first read's question, answered: the claim is written before it is asked.
    await vi.waitFor(async () => {
      expect(await checkedAt(ben.row)).toBeInstanceOf(Date);
      expect(jev().calls).toHaveLength(calls + 1);
    });
    await checkWorkInbox(
      ben.ctx,
      [{ from: "Ana <ana@example.com>", subject: "lunch" }],
      "microsoft"
    );
    expect(jev().calls).toHaveLength(calls + 1);
  });
});
