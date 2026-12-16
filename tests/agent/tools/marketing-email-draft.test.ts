/**
 * HubSpot's marketing email draft (B2HSM), through the tool as the framework gets it and the real
 * adapter on HubSpot's wire-format fake: it asks every time, the question shows the exact name,
 * subject and words and the list by HubSpot's own name and size and says it is not sent, nothing
 * reaches HubSpot before the yes, the yes makes exactly that draft once, and a list their HubSpot
 * does not have makes nothing. The list's id is a `recipient` slot, so on a session that has read
 * something an id marketing-report did not hand over is held by the provenance layer
 * (`tests/agent/tools/taint-wiring.test.ts` proves that layer on real SQL).
 *
 * marketing-report in depth (DMKT): a period's emails against the one before with shares worked
 * out from HubSpot's counts, a list's size over time, and a read that stopped at its limit saying
 * so, every name and typed value marked as data.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { hubspotMarketingDefinition } from "@adapters/marketing/hubspot/definition";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import type { JsonObject } from "@core/control-plane/types";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Read from "@agent/lib/google-workspace/read";
import { FakeHubspot } from "@tests/helpers/fake-hubspot";
import type { FakeHubspotSeed } from "@tests/helpers/fake-hubspot";
import { toolContextFor } from "@tests/helpers/tool-context";

// No database: the slot layer's read of what the session saw fails at once and it still asks.
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const client = {
  clientId: "tool-client-id",
  clientSecret: "tool-client-secret",
} as const;

interface World {
  fake: FakeHubspot;
  token: string;
  /** Each call that reached their account, as its ability. */
  calls: string[];
  /** What each read handed over as ids a write may name. */
  issued: string[];
}

interface Current {
  current: World | undefined;
}
const world = vi.hoisted((): Current => ({ current: undefined }));

function stackOf(fake: FakeHubspot) {
  return {
    marketing: hubspotMarketingDefinition.create({
      env: {
        HUBSPOT_OAUTH_CLIENT_ID: client.clientId,
        HUBSPOT_OAUTH_CLIENT_SECRET: client.clientSecret,
      },
      now: () => Date.parse("2026-11-21T03:00:00.000Z"),
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => fake.handle(new Request(input, init)),
    }),
  };
}

vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  withConnectedAccount: <T>(
    _ctx: Parameters<typeof Client.withConnectedAccount>[0],
    provider: string,
    _port: string,
    ability: string,
    execute: (
      stack: ReturnType<typeof stackOf>,
      access: { readonly accessToken: string; readonly provider: string },
      ctl: { readonly market: string; readonly signal: AbortSignal }
    ) => Promise<T>
  ) => {
    const now = world.current;
    if (!now) throw new Error("No world.");
    now.calls.push(`${provider} ${ability}`);
    return execute(
      stackOf(now.fake),
      { accessToken: now.token, provider },
      { market: "us", signal: new AbortController().signal }
    );
  },
}));

// What a read hands a model is noted on the session's own rows, proved in `taint-wiring`.
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (
    _ctx: Parameters<typeof Read.asConnectorRead>[0],
    text: string,
    fields?: { readonly issued?: readonly string[] }
  ) => {
    world.current?.issued.push(...(fields?.issued ?? []));
    return Promise.resolve(text);
  },
}));

const { marketingEmailDraft, marketingReport } =
  await import("@agent/tools/marketing");

afterEach(() => {
  world.current = undefined;
});

const webinarList = {
  listId: "12",
  name: "Webinar sign-ups",
  size: 340,
  processingType: "DYNAMIC",
} as const;

async function begin(
  marketing: NonNullable<FakeHubspotSeed["marketing"]> = {
    plan: "pro",
    lists: [webinarList],
  }
) {
  const fake = new FakeHubspot(client, {
    objects: [],
    links: [],
    marketing,
  });
  const { code } = fake.consent(
    `https://app.hubspot.com/oauth/authorize?scope=oauth&optional_scope=${encodeURIComponent("crm.lists.read forms marketing.email.write marketing.campaigns.read")}`
  );
  const answer: unknown = await fake
    .handleWire({
      url: "https://api.hubapi.com/oauth/2026-09/token",
      method: "POST",
      headers: {},
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.clientId,
        client_secret: client.clientSecret,
        code,
        code_verifier: "v".repeat(43),
        redirect_uri: "https://agent.example/connect/hubspot/callback",
      }).toString(),
    })
    .json();
  const token = z
    .object({ access_token: z.string() })
    .parse(answer).access_token;
  world.current = { fake, token, calls: [], issued: [] };
  return world.current;
}

const auth = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "us",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
  }),
  initiator: null,
};

/** The tool's own approval, asked as the framework asks it: whether, then the question. */
async function question(input: JsonObject, callId: string) {
  const approval = z
    .looseObject({
      request: z.custom<(context: never) => Promise<string | object>>(
        (value) => value instanceof Function
      ),
      prompt: z.custom<
        (call: {
          readonly callId: string;
          readonly input: JsonObject;
        }) => string
      >((value) => value instanceof Function),
    })
    .parse(marketingEmailDraft.approval);
  const decision = await approval.request(
    // SAFETY: these policies read `session.auth`, `toolInput` and `callId`, and nothing else of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    { session: { auth }, toolInput: input, callId } as never
  );
  return { decision, asked: approval.prompt({ callId, input }) };
}

const context = () => toolContextFor({ auth });

const draft = {
  name: "November newsletter",
  subject: "What's new in November",
  body: "Hi all,\n\nThree things shipped this month.",
  listId: "12",
};

describe("marketing-email-draft asks with the exact draft and its list, and never sends", () => {
  it("is irreversible in the tools table, with the list as a recipient and every word a slot", () => {
    const entry = toolEntryOf(controlPlane, "marketing-email-draft");
    expect(entry?.effectClass).toBe("irreversible");
    expect(entry?.slots).toEqual({
      name: "words",
      subject: "words",
      body: "words",
      listId: "recipient",
    });
    expect(toolEntryOf(controlPlane, "marketing-report")?.effectClass).toBe(
      "read"
    );
    expect(marketingEmailDraft.approval).toBeDefined();
  });

  it("hands over the list ids it read, so a draft can name one", async () => {
    const now = await begin();
    const read = await marketingReport.execute(
      { what: "lists", limit: 5 },
      context()
    );
    expect(JSON.stringify(read)).toContain("Webinar sign-ups");
    expect(now.issued).toEqual(["12"]);
    expect(now.calls).toEqual(["hubspot marketing.read"]);
  });

  it("asks with the name, subject, words and the list by name and size, then makes exactly that once", async () => {
    const now = await begin();
    const { decision, asked } = await question(draft, "call-draft");
    expect(decision).toBe("user-approval");
    expect(asked).toContain(
      'Okay to make this marketing email draft in your HubSpot, for the list "Webinar sign-ups" (340 contacts)?'
    );
    expect(asked).toContain(
      "Name: November newsletter\nSubject: What's new in November"
    );
    expect(asked).toContain("Hi all,\n\nThree things shipped this month.");
    expect(asked).toContain(
      "This makes a draft in your HubSpot that is not sent; you send it from HubSpot."
    );
    expect(now.fake.writes).toEqual([]);
    const done = await marketingEmailDraft.execute(draft, context());
    expect(done).toMatchObject({
      made: true,
      sent: false,
      state: "DRAFT",
    });
    expect(z.object({ editLink: z.string() }).parse(done).editLink).toMatch(
      /^https:\/\/app\.hubspot\.com\/email\/4500123\/edit\/\d+\/content$/u
    );
    expect(now.fake.writes).toHaveLength(1);
    const written = z
      .looseObject({
        name: z.string(),
        subject: z.string(),
        to: z.unknown(),
        content: z.looseObject({ plainTextVersion: z.string() }),
      })
      .parse(JSON.parse(now.fake.writes[0]?.body ?? ""));
    expect(written).toMatchObject({
      name: draft.name,
      subject: draft.subject,
      to: { contactIlsLists: { include: ["12"] } },
      content: { plainTextVersion: draft.body },
    });
    for (const key of ["state", "sendOnPublish", "publishDate"]) {
      expect(Object.keys(written)).not.toContain(key);
    }
    expect(now.fake.hits.some((hit) => hit.includes("publish"))).toBe(false);
    expect(now.calls.at(-1)).toBe("hubspot marketing.draft");
  });

  it("asks without a name it cannot read, and a list their HubSpot does not have makes nothing", async () => {
    const now = await begin();
    const { decision, asked } = await question(
      { ...draft, listId: "999" },
      "call-unknown"
    );
    expect(decision).toBe("user-approval");
    expect(asked).toContain(
      "for the list with id 999, whose name I couldn't read?"
    );
    const done = await marketingEmailDraft.execute(
      { ...draft, listId: "999" },
      context()
    );
    expect(done).toMatchObject({ made: false });
    expect(now.fake.writes).toEqual([]);
  });

  it("makes nothing for a list id that is not one of HubSpot's", async () => {
    const now = await begin();
    const done = await marketingEmailDraft.execute(
      { ...draft, listId: "../cms/v3/pages" },
      context()
    );
    expect(done).toMatchObject({ made: false });
    expect(now.fake.writes).toEqual([]);
    expect(now.fake.hits.some((hit) => hit.includes("/cms/"))).toBe(false);
  });
});

/** A marketing email that went out at `at`, with HubSpot's counters. */
function sent(at: string, counters: Readonly<Record<string, number>>) {
  return {
    state: "PUBLISHED",
    updatedAt: at,
    publishedAt: at,
    subject: "s",
    counters,
  };
}

/** One marketing-report read, as the JSON the model was handed, parsed as the test expects it. */
async function reportAs<T>(
  schema: z.ZodType<T>,
  input: Parameters<typeof marketingReport.execute>[0]
): Promise<T> {
  return schema.parse(
    JSON.parse(
      z.string().parse(await marketingReport.execute(input, context()))
    )
  );
}

describe("marketing-report answers in depth, and names where it stopped", () => {
  it("compares a period's emails with the one before, with shares of delivered", async () => {
    const now = await begin({
      plan: "pro",
      emails: [
        {
          id: "70001",
          name: "October newsletter",
          ...sent("2026-10-20T10:00:00.000Z", {
            sent: 1000,
            delivered: 1000,
            open: 300,
            click: 50,
            bounce: 0,
            unsubscribed: 2,
          }),
        },
        {
          id: "70003",
          name: "November newsletter",
          ...sent("2026-11-12T10:00:00.000Z", {
            sent: 1000,
            delivered: 980,
            open: 490,
            click: 98,
            bounce: 20,
            unsubscribed: 1,
          }),
        },
      ],
    });
    const periodRead = z.looseObject({
      period: z.object({ from: z.string(), to: z.string() }),
      emailsSent: z.number(),
      rates: z.looseObject({}),
      before: z.looseObject({
        emailsSent: z.number(),
        rates: z.looseObject({}),
      }),
      emails: z.array(z.looseObject({ id: z.string() })),
      shownUpTo: z.number(),
      more: z.boolean(),
    });
    const read = await reportAs(periodRead, {
      what: "performance",
      since: "2026-11-01",
      until: "2026-11-20",
      limit: 20,
    });
    expect(read.period).toEqual({
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-11-20T23:59:59.999Z",
    });
    expect(read.emailsSent).toBe(1);
    expect(read.rates).toEqual({
      opened: 0.5,
      clicked: 0.1,
      unsubscribed: 0.001,
      bounced: 0.02,
    });
    expect(read.before.emailsSent).toBe(1);
    expect(read.before.rates).toMatchObject({ opened: 0.3, clicked: 0.05 });
    expect(read.emails.map(({ id }) => id)).toEqual(["70003"]);
    expect(read).toMatchObject({ shownUpTo: 20, more: false });
    expect(now.issued).toEqual(["70003"]);
  });

  it("says a read stopped at its limit, and shows a list's size over time", async () => {
    const lists = Array.from({ length: 30 }, (_, index) => ({
      ...webinarList,
      listId: String(100 + index),
      name: `Segment ${String(index)}`,
      ...(index === 0 && {
        history: {
          sizes: [
            {
              timestamp: String(Date.parse("2026-11-01T00:00:00.000Z")),
              size: 80,
            },
            {
              timestamp: String(Date.parse("2026-11-20T00:00:00.000Z")),
              size: 340,
            },
          ],
          edits: [],
        },
      }),
    }));
    await begin({ plan: "pro", lists });
    const page = await reportAs(z.looseObject({}), {
      what: "lists",
      limit: 25,
    });
    expect(page).toMatchObject({
      shownUpTo: 25,
      more: true,
      note: "There are more than these 25: say the answer stops there.",
    });
    const history = await reportAs(z.looseObject({ sizes: z.unknown() }), {
      what: "lists",
      id: "100",
      since: "2026-10-25",
      limit: 20,
    });
    expect(history.sizes).toEqual([
      { at: "2026-11-01T00:00:00.000Z", size: 80 },
      { at: "2026-11-20T00:00:00.000Z", size: 340 },
    ]);
  });

  it("refuses a period that ends before it starts, and asks HubSpot nothing", async () => {
    const now = await begin();
    expect(
      await marketingReport.execute(
        {
          what: "performance",
          since: "2026-11-10",
          until: "2026-11-01",
          limit: 20,
        },
        context()
      )
    ).toEqual({
      note: "The period ends before it starts: ask for the dates again.",
    });
    expect(now.fake.hits.filter((hit) => !hit.includes("/oauth/"))).toEqual([]);
  });
});
