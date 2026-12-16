/**
 * The CRM tools read in depth (DCRM1 to DCRM5), through the real HubSpot adapter on the fake's
 * wire: crm-find's list gives the pipeline by stage and by owner with each currency's totals kept
 * apart, says how much of it was read, marks a deal past its close date, narrows to the person's
 * own deals by the address their link named, and lists their own open tasks with the overdue ones
 * marked; crm-read gives a record's timeline and marks its overdue tasks. Only the connection's
 * lookup, the turn's zone and the read framing are stood in for; every byte to HubSpot is real.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as Connectors from "@db/services/connectors";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Read from "@agent/lib/google-workspace/read";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { CrmPort } from "@core/ports/crm";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { hubspotCrmDefinition } from "@adapters/crm/hubspot/definition";
import { FakeHubspot } from "@tests/helpers/fake-hubspot";
import type { FakeHubspotSeed } from "@tests/helpers/fake-hubspot";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

/** The real adapter on the fake, and the token it issued, once the fake is up. */
interface Wired {
  port?: CrmPort;
  accessToken?: string;
  abilities: readonly string[];
}
const wired = vi.hoisted(
  (): Wired => ({ abilities: ["crm.read"] }) satisfies Wired
);

vi.mock("@db/services/connectors", async (importOriginal) => ({
  ...(await importOriginal<typeof Connectors>()),
  readConnectorAccount: (_userId: string, provider: string) =>
    Promise.resolve(
      provider === "hubspot"
        ? {
            provider,
            status: "active",
            // What HubSpot's link names when they connect (the connector's accountShown).
            account: "priya@acme-sales.example (acme-sales.example)",
            abilities: wired.abilities,
          }
        : undefined
    ),
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  withConnectedAccount: <T>(
    _ctx: Parameters<typeof Client.withConnectedAccount>[0],
    _provider: string,
    _port: string,
    _ability: string,
    execute: (
      stack: { readonly crm: CrmPort },
      access: ConnectorAccess,
      ctl: Ctl
    ) => Promise<T>
  ) => {
    if (!wired.port || wired.accessToken === undefined) {
      throw new Error("not wired");
    }
    return execute(
      { crm: wired.port },
      { accessToken: wired.accessToken, provider: "hubspot" },
      { market: "us", signal: new AbortController().signal }
    );
  },
}));
// The read as the tool hands it to the framing: its JSON, parsed. Framing has its own tests.
vi.mock("@agent/lib/google-workspace/read", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  asConnectorRead: (
    _ctx: Parameters<typeof Read.asConnectorRead>[0],
    text: string
  ) =>
    Promise.resolve(z.record(z.string(), z.unknown()).parse(JSON.parse(text))),
}));
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  zoneFactsOf: () => Promise.resolve(undefined),
}));

const { crmFind, crmRead } = await import("@agent/tools/crm");

const day = 86_400_000;
const now = Date.now();
const at = (days: number) => new Date(now + days * day).toISOString();
const today = new Date(now).toISOString().slice(0, 10);

// A key-shaped value and a card number, built at run time, as a logged email or a task might carry.
const plantedKey = ["sk", "proj", "y".repeat(24)].join("-");
const plantedCard = ["4111", "1111", "1111", "1111"].join(" ");

const seed: FakeHubspotSeed = {
  owners: [
    {
      id: "71",
      email: "priya@acme-sales.example",
      firstName: "Priya",
      lastName: "Shah",
    },
    {
      id: "72",
      email: "sam@acme-sales.example",
      firstName: "Sam",
      lastName: "Lee",
    },
  ],
  objects: [
    {
      id: "401",
      type: "deals",
      properties: {
        dealname: "Northwind enterprise",
        amount: "48000",
        deal_currency_code: "USD",
        dealstage: "contractsent",
        closedate: at(-3),
        hubspot_owner_id: "71",
      },
    },
    {
      id: "402",
      type: "deals",
      properties: {
        dealname: "Acme renewal",
        amount: "12000",
        deal_currency_code: "EUR",
        dealstage: "contractsent",
        closedate: at(20),
        hubspot_owner_id: "72",
      },
    },
    {
      id: "403",
      type: "deals",
      properties: {
        dealname: "Globex pilot",
        amount: "2000",
        deal_currency_code: "USD",
        dealstage: "qualifiedtobuy",
        closedate: at(9),
        hubspot_owner_id: "71",
      },
    },
    {
      id: "404",
      type: "deals",
      properties: {
        dealname: "Hooli",
        dealstage: "qualifiedtobuy",
        closedate: at(30),
      },
    },
    {
      id: "601",
      type: "emails",
      properties: { hs_timestamp: at(-4), hs_email_subject: "Pricing" },
    },
    {
      id: "602",
      type: "emails",
      properties: {
        hs_timestamp: at(-5),
        hs_email_subject: `Access: ${plantedKey}`,
      },
    },
    {
      id: "803",
      type: "tasks",
      properties: {
        hs_timestamp: at(10),
        hs_task_subject: `Charge card ${plantedCard}`,
        hs_task_status: "NOT_STARTED",
        hubspot_owner_id: "71",
      },
    },
    {
      id: "501",
      type: "notes",
      properties: { hs_timestamp: at(-9), hs_note_body: "<p>Kickoff</p>" },
    },
    {
      id: "801",
      type: "tasks",
      properties: {
        hs_timestamp: at(-2),
        hs_task_subject: "Send the order form",
        hs_task_status: "NOT_STARTED",
        hubspot_owner_id: "71",
      },
    },
    {
      id: "802",
      type: "tasks",
      properties: {
        hs_timestamp: at(3),
        hs_task_subject: "Renewal call",
        hs_task_status: "NOT_STARTED",
        hubspot_owner_id: "71",
      },
    },
  ],
  links: [
    ["emails:601", "deals:401"],
    ["notes:501", "deals:401"],
    ["tasks:801", "deals:401"],
    ["tasks:802", "deals:402"],
    ["emails:602", "deals:403"],
    ["tasks:803", "deals:403"],
  ],
};

const env = {
  HUBSPOT_OAUTH_CLIENT_ID: "depth-client-id",
  HUBSPOT_OAUTH_CLIENT_SECRET: "depth-client-secret",
};

const fake = new FakeHubspot(
  {
    clientId: env.HUBSPOT_OAUTH_CLIENT_ID,
    clientSecret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
  },
  seed
);
wired.port = hubspotCrmDefinition.create({
  env,
  now: () => now,
  routeFor: () => ({ model: "none" }),
  fetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fake.handle(new Request(input, init)),
});
const { code } = fake.consent(
  `https://app.hubspot.com/oauth/authorize?scope=${encodeURIComponent(
    [
      "oauth",
      "crm.objects.contacts.read",
      "crm.objects.companies.read",
      "crm.objects.deals.read",
      "crm.objects.owners.read",
    ].join(" ")
  )}`
);
wired.accessToken = z.object({ access_token: z.string() }).parse(
  await fake
    .handleWire({
      url: "https://api.hubapi.com/oauth/2026-09/token",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: env.HUBSPOT_OAUTH_CLIENT_ID,
        client_secret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
        code,
        code_verifier: "v".repeat(43),
        redirect_uri: "https://agent.example/connect/hubspot/callback",
      }).toString(),
    })
    .json()
).access_token;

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

type FindInput = Parameters<typeof crmFind.execute>[0];
type ListArgs = NonNullable<FindInput["list"]>;

/** A list call as the schema leaves it once its defaults are filled. */
const listInput = (
  list: Partial<ListArgs> & Pick<ListArgs, "of">
): FindInput => ({
  crm: "hubspot",
  kinds: ["contact", "company", "deal"],
  maxResults: 5,
  list: { mine: false, status: "open", stages: [], show: 20, ...list },
});

const answerSchema = z.record(z.string(), z.unknown());

describe("crm-find lists in depth", () => {
  it("gives the pipeline by stage and by owner, each currency apart, and how much it read", async () => {
    const answer = answerSchema.parse(
      await crmFind.execute(
        listInput({ of: "deals", show: 2 }),
        toolContextFor({ auth })
      )
    );
    expect(answer).toMatchObject({
      crm: "HubSpot",
      list: "deals",
      matched: 4,
      totalsCover: "all 4",
      rowsShown: 2,
      pipeline: {
        all: {
          deals: 4,
          amounts: [
            { currency: "USD", total: 50_000 },
            { currency: "EUR", total: 12_000 },
          ],
          noAmount: 1,
        },
        byStage: [
          {
            stage: "Qualified to buy",
            deals: 2,
            amounts: [{ currency: "USD", total: 2000 }],
            noAmount: 1,
          },
          {
            stage: "Proposal",
            deals: 2,
            amounts: [
              { currency: "USD", total: 48_000 },
              { currency: "EUR", total: 12_000 },
            ],
            noAmount: 0,
          },
        ],
        byOwner: [
          { owner: "Priya Shah", deals: 2 },
          { owner: "Sam Lee", deals: 1 },
          { owner: null, deals: 1 },
        ],
      },
      notStages: [],
    });
    expect(answer.deals).toEqual([
      expect.objectContaining({
        id: "401",
        name: "Northwind enterprise",
        pastClose: true,
        owner: "Priya Shah",
      }),
      expect.objectContaining({ id: "403", pastClose: false }),
    ]);
  });

  it("narrows to their own deals by the address their link named, and names a stage the CRM does not have", async () => {
    const mine = answerSchema.parse(
      await crmFind.execute(
        listInput({ of: "deals", mine: true }),
        toolContextFor({ auth })
      )
    );
    expect(
      z
        .array(z.object({ name: z.string() }))
        .parse(mine.deals)
        .map((deal) => deal.name)
    ).toEqual(["Northwind enterprise", "Globex pilot"]);
    const odd = answerSchema.parse(
      await crmFind.execute(
        listInput({ of: "deals", stages: ["Signed"] }),
        toolContextFor({ auth })
      )
    );
    expect(odd).toMatchObject({ matched: 0, notStages: ["Signed"] });
  });

  it("lists their own open tasks due by a day, overdue ones marked, each with what it is on", async () => {
    const answer = answerSchema.parse(
      await crmFind.execute(
        listInput({ of: "tasks", dueBy: at(5).slice(0, 10) }),
        toolContextFor({ auth })
      )
    );
    expect(answer).toMatchObject({
      list: "tasks",
      today,
      matched: 2,
      overdue: 1,
      tasks: [
        {
          id: "801",
          subject: "Send the order form",
          overdue: true,
          on: { kind: "deal", id: "401", name: "Northwind enterprise" },
        },
        {
          id: "802",
          overdue: false,
          on: { kind: "deal", id: "402", name: "Acme renewal" },
        },
      ],
    });
  });

  it("reads nothing for a call with neither a query nor a list", async () => {
    const hits = fake.hits.length;
    await expect(
      crmFind.execute(
        {
          crm: "hubspot",
          kinds: ["contact", "company", "deal"],
          maxResults: 5,
        },
        toolContextFor({ auth })
      )
    ).rejects.toThrow("Nothing was read.");
    expect(fake.hits).toHaveLength(hits);
  });
});

describe("crm-read in depth", () => {
  it("gives a deal's timeline newest first and marks an overdue task", async () => {
    const answer = answerSchema.parse(
      await crmRead.execute(
        {
          crm: "hubspot",
          kind: "deal",
          id: "401",
          maxNotes: 3,
          maxActivities: 15,
        },
        toolContextFor({ auth })
      )
    );
    expect(answer).toMatchObject({
      record: { name: "Northwind enterprise", owner: "Priya Shah" },
      timeline: [
        { kind: "email", summary: "Pricing" },
        { kind: "note", summary: "Kickoff" },
      ],
      openTasks: [{ id: "801", subject: "Send the order form", overdue: true }],
    });
  });
});

describe("what other people wrote is screened before the model reads it (DLX4)", () => {
  it("takes a key out of a logged email's subject on a record's timeline", async () => {
    const answer = JSON.stringify(
      await crmRead.execute(
        {
          crm: "hubspot",
          kind: "deal",
          id: "403",
          maxNotes: 3,
          maxActivities: 15,
        },
        toolContextFor({ auth })
      )
    );
    expect(answer).toContain("Access: [api key taken out]");
    expect(answer).not.toContain(plantedKey);
  });

  it("takes a card number out of a task's subject in a list", async () => {
    const answer = JSON.stringify(
      await crmFind.execute(
        listInput({ of: "tasks", dueBy: at(12).slice(0, 10) }),
        toolContextFor({ auth })
      )
    );
    expect(answer).toContain("Charge card [card number taken out]");
    expect(answer).not.toContain(plantedCard);
  });
});
