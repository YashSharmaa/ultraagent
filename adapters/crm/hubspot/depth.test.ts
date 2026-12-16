/**
 * HubSpot read in depth (DCRM1 to DCRM6), on the fake's wire with the real adapter: deals by
 * filter with every page followed up to the cap, owners by name, "mine" by the address the link
 * named, the person's own tasks due by a day with the record each is on, and a record's whole
 * timeline. What HubSpot does not keep here (leads) is said as that, never as none.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FakeHubspot } from "@tests/helpers/fake-hubspot";
import type { FakeHubspotSeed } from "@tests/helpers/fake-hubspot";
import { PortError } from "@core/ports/common";
import type { CrmPort } from "@core/ports/crm";
import { hubspotCrmDefinition } from "./definition";

const env = {
  HUBSPOT_OAUTH_CLIENT_ID: "depth-client-id",
  HUBSPOT_OAUTH_CLIENT_SECRET: "depth-client-secret",
};

const day = 86_400_000;
const now = Date.parse("2026-11-21T03:00:00.000Z");
const at = (days: number) => new Date(now + days * day).toISOString();
const me = "priya@acme-sales.example";

/** 250 open deals, half each owner's, so a full list takes two of HubSpot's pages. */
const many = Array.from({ length: 250 }, (_, n) => ({
  id: String(1000 + n),
  type: "deals" as const,
  properties: {
    dealname: `Deal ${String(n)}`,
    amount: "1000",
    deal_currency_code: "USD",
    dealstage: n % 2 === 0 ? "contractsent" : "qualifiedtobuy",
    closedate: at(10 + (n % 30)),
    hubspot_owner_id: n % 2 === 0 ? "71" : "72",
    notes_last_updated: at(-2),
    hs_lastmodifieddate: at(-5),
  },
}));

const seed: FakeHubspotSeed = {
  owners: [
    { id: "71", email: me, firstName: "Priya", lastName: "Shah" },
    {
      id: "72",
      email: "sam@acme-sales.example",
      firstName: "Sam",
      lastName: "Lee",
    },
  ],
  objects: [
    ...many,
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
        notes_last_updated: at(-30),
        hs_lastmodifieddate: at(-1),
      },
    },
    {
      id: "404",
      type: "deals",
      properties: {
        dealname: "Initech",
        amount: "9000",
        dealstage: "closedwon",
        hubspot_owner_id: "71",
      },
    },
    {
      id: "405",
      type: "deals",
      properties: {
        dealname: "Globex",
        amount: "5000",
        dealstage: "closedlost",
        hubspot_owner_id: "72",
      },
    },
    {
      id: "301",
      type: "contacts",
      properties: { firstname: "Neha", lastname: "Rao" },
    },
    {
      id: "501",
      type: "notes",
      properties: { hs_timestamp: at(-9), hs_note_body: "<p>Kickoff</p>" },
    },
    {
      id: "601",
      type: "emails",
      properties: { hs_timestamp: at(-4), hs_email_subject: "Pricing" },
    },
    {
      id: "701",
      type: "calls",
      properties: { hs_timestamp: at(-6), hs_call_title: "Discovery call" },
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
        hs_timestamp: at(5),
        hs_task_subject: "Renewal call",
        hs_task_status: "NOT_STARTED",
        hubspot_owner_id: "71",
      },
    },
    {
      id: "803",
      type: "tasks",
      properties: {
        hs_timestamp: at(-8),
        hs_task_subject: "Security questionnaire",
        hs_task_status: "COMPLETED",
        hubspot_owner_id: "71",
      },
    },
    {
      id: "804",
      type: "tasks",
      properties: {
        hs_timestamp: at(-1),
        hs_task_subject: "Sam's own follow-up",
        hs_task_status: "NOT_STARTED",
        hubspot_owner_id: "72",
      },
    },
  ],
  links: [
    ["deals:401", "contacts:301"],
    ["notes:501", "deals:401"],
    ["emails:601", "deals:401"],
    ["calls:701", "deals:401"],
    ["tasks:801", "deals:401"],
    ["tasks:803", "deals:401"],
    ["tasks:802", "contacts:301"],
  ],
};

const readScopes = [
  "oauth",
  "crm.objects.contacts.read",
  "crm.objects.companies.read",
  "crm.objects.deals.read",
  "crm.schemas.contacts.read",
  "crm.schemas.deals.read",
];

async function connected(scopes: readonly string[]) {
  const fake = new FakeHubspot(
    {
      clientId: env.HUBSPOT_OAUTH_CLIENT_ID,
      clientSecret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
    },
    seed
  );
  const port: CrmPort = hubspotCrmDefinition.create({
    env,
    now: () => now,
    routeFor: () => ({ model: "none" }),
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      fake.handle(new Request(input, init)),
  });
  const { code } = fake.consent(
    `https://app.hubspot.com/oauth/authorize?scope=${encodeURIComponent(scopes.join(" "))}`
  );
  const answer: unknown = await fake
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
    .json();
  const accessToken = z
    .object({ access_token: z.string() })
    .parse(answer).access_token;
  return {
    fake,
    port,
    ctl: { market: "us", signal: new AbortController().signal },
    access: { accessToken, provider: "hubspot" as const },
  };
}

const withOwners = [...readScopes, "crm.objects.owners.read"];
const open = {
  status: "open",
  mine: false,
  stages: [],
} as const;

const isCode = (code: string) => (error: Error) =>
  error instanceof PortError && error.code === code;

describe("hubspot in depth", () => {
  it("follows every page of a deal list up to the cap, with owners by name and the stages in order", async () => {
    const { fake, port, access, ctl } = await connected(withOwners);
    const read = await port.listDeals(
      { access, filter: open, maxResults: 500 },
      ctl
    );
    expect(read.total).toBe(251);
    expect(read.deals).toHaveLength(251);
    expect(
      fake.hits.filter((hit) => hit === "POST /crm/v3/objects/deals/search")
    ).toHaveLength(2);
    expect(read.stages.at(0)).toBe("Appointment scheduled");
    expect(read.stages).toContain("Proposal");
    expect(read.deals.find((deal) => deal.id === "401")).toEqual(
      expect.objectContaining({ owner: "Priya Shah", stage: "Proposal" })
    );
    // Soonest close first: the deal past its close date leads.
    expect(read.deals[0]?.id).toBe("401");

    const capped = await port.listDeals(
      { access, filter: open, maxResults: 120 },
      ctl
    );
    expect([capped.total, capped.deals.length]).toEqual([251, 120]);
  });

  it("narrows to their own deals by the address their link named, a stage by its label, a close window and an amount", async () => {
    const { port, access, ctl } = await connected(withOwners);
    const mine = await port.listDeals(
      {
        access,
        filter: {
          ...open,
          mine: true,
          stages: ["proposal"],
          closeFrom: at(-5).slice(0, 10),
          closeTo: at(40).slice(0, 10),
          minAmount: 10_000,
        },
        maxResults: 500,
        me,
      },
      ctl
    );
    expect(mine.deals.map((deal) => deal.id)).toEqual(["401"]);
    expect(mine.total).toBe(1);

    const won = await port.listDeals(
      { access, filter: { ...open, status: "won" }, maxResults: 50 },
      ctl
    );
    expect(won.deals.map((deal) => deal.name)).toEqual(["Initech"]);
    const lost = await port.listDeals(
      { access, filter: { ...open, status: "lost" }, maxResults: 50 },
      ctl
    );
    expect(lost.deals.map((deal) => deal.name)).toEqual(["Globex"]);
  });

  it("finds what went quiet and what moved since a day", async () => {
    const { port, access, ctl } = await connected(withOwners);
    const quiet = await port.listDeals(
      { access, filter: { ...open, quietSince: at(-14) }, maxResults: 50 },
      ctl
    );
    expect(quiet.deals.map((deal) => deal.id)).toEqual(["401"]);
    const moved = await port.listDeals(
      { access, filter: { ...open, changedSince: at(-3) }, maxResults: 50 },
      ctl
    );
    expect(moved.deals.map((deal) => deal.id)).toEqual(["401"]);
  });

  it("says a stage nobody has matches nothing, and names the stages there are", async () => {
    const { fake, port, access, ctl } = await connected(withOwners);
    const read = await port.listDeals(
      { access, filter: { ...open, stages: ["Signed"] }, maxResults: 50 },
      ctl
    );
    expect(read.deals).toEqual([]);
    expect(read.total).toBe(0);
    expect(read.stages).toContain("Closed won");
    expect(fake.hits).not.toContain("POST /crm/v3/objects/deals/search");
  });

  it("refuses 'mine' without the owners permission rather than listing everyone's as theirs", async () => {
    const { port, access, ctl } = await connected(readScopes);
    await expect(
      port.listDeals(
        { access, filter: { ...open, mine: true }, maxResults: 50, me },
        ctl
      )
    ).rejects.toSatisfy(isCode("crm.no_owner"));
    // Without it a list still reads, its deals with no owner named rather than a wrong one.
    const read = await port.listDeals(
      { access, filter: open, maxResults: 5 },
      ctl
    );
    expect(read.deals[0]?.owner).toBeUndefined();
  });

  it("refuses their tasks without the owners permission rather than listing everyone's as theirs (DLX4)", async () => {
    const { fake, port, access, ctl } = await connected(readScopes);
    await expect(
      port.dueTasks({ access, dueBy: at(7), maxResults: 50, me }, ctl)
    ).rejects.toSatisfy(isCode("crm.no_owner"));
    expect(fake.hits).not.toContain("POST /crm/v3/objects/tasks/search");
  });

  it("refuses a list asking more of HubSpot than one search takes, before any search", async () => {
    const { fake, port, access, ctl } = await connected(withOwners);
    await expect(
      port.listDeals(
        {
          access,
          filter: {
            status: "lost",
            mine: true,
            stages: ["Proposal"],
            closeFrom: "2026-11-01",
            minAmount: 1,
            changedSince: at(-30),
            quietSince: at(-1),
          },
          maxResults: 50,
          me,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode("crm.too_many_filters"));
    expect(fake.hits).not.toContain("POST /crm/v3/objects/deals/search");
  });

  it("lists their own open tasks due by a day, overdue ones included, each with what it is on", async () => {
    const { port, access, ctl } = await connected(withOwners);
    const read = await port.dueTasks(
      { access, dueBy: at(1), maxResults: 50, me },
      ctl
    );
    expect(read.tasks).toEqual([
      expect.objectContaining({
        id: "801",
        subject: "Send the order form",
        on: { kind: "deal", id: "401", name: "Northwind enterprise" },
      }),
    ]);
    const week = await port.dueTasks(
      { access, dueBy: at(7), maxResults: 50, me },
      ctl
    );
    expect(week.tasks.map((task) => [task.id, task.on?.name])).toEqual([
      ["801", "Northwind enterprise"],
      ["802", "Neha Rao"],
    ]);
  });

  it("reads a deal's whole timeline newest first, a done task on it and an open one not", async () => {
    const { port, access, ctl } = await connected(withOwners);
    const read = await port.read(
      {
        access,
        record: { kind: "deal", id: "401" },
        maxNotes: 3,
        maxActivities: 10,
      },
      ctl
    );
    expect(read.timeline?.map((touch) => [touch.kind, touch.summary])).toEqual([
      ["email", "Pricing"],
      ["call", "Discovery call"],
      ["task", "Security questionnaire"],
      ["note", "Kickoff"],
    ]);
    expect(read.record).toEqual(
      expect.objectContaining({ owner: "Priya Shah" })
    );
    expect(read.openTasks.map((task) => task.id)).toEqual(["801"]);
    const plain = await port.read(
      { access, record: { kind: "deal", id: "401" }, maxNotes: 0 },
      ctl
    );
    expect(plain.timeline).toBeUndefined();
  });

  it("says HubSpot's leads are not read here, never that there are none", async () => {
    const { port, access, ctl } = await connected(withOwners);
    await expect(
      port.leads({ access, mine: false, maxResults: 10 }, ctl)
    ).rejects.toSatisfy(isCode("connector.unsupported"));
  });
});
