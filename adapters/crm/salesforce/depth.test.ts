/**
 * Salesforce read in depth (DCRM1 to DCRM6), on the fake's wire with the real adapter and its
 * real SOQL parser: deals by filter with the count Salesforce gives, "mine" as `USING SCOPE mine`,
 * owners by name, a stage by the org's own label, the person's own open tasks due by a day with
 * the record each is on, unconverted leads, and a record's whole timeline.
 */
import { describe, expect, it } from "vitest";
import {
  FakeSalesforce,
  fakeSalesforceInstance,
  fakeSalesforceUserId,
} from "@tests/helpers/fake-salesforce";
import type { FakeSalesforceSeed } from "@tests/helpers/fake-salesforce";
import type { CrmPort } from "@core/ports/crm";
import { salesforceCrmDefinition } from "./definition";

const env = {
  SALESFORCE_OAUTH_CLIENT_ID: "depth-client-id",
  SALESFORCE_OAUTH_CLIENT_SECRET: ["depth", "secret", "x".repeat(8)].join("-"),
};

const day = 86_400_000;
const now = Date.parse("2026-11-21T03:00:00.000Z");
const dayAt = (days: number) =>
  new Date(now + days * day).toISOString().slice(0, 10);
const id = (prefix: string, n: number) =>
  `${prefix}5g0000000000${String(n).padStart(3, "0")}`;

const sam = id("005", 2);
const northwind = id("001", 1);
const nehaRao = id("003", 1);
const enterprise = id("006", 1);
const renewal = id("006", 2);
const pilot = id("006", 3);
const won = id("006", 4);

const seed: FakeSalesforceSeed = {
  User: [{ Id: sam, Name: "Sam Lee" }],
  Account: [{ Id: northwind, Name: "Northwind" }],
  Contact: [{ Id: nehaRao, FirstName: "Neha", LastName: "Rao" }],
  Opportunity: [
    {
      Id: enterprise,
      Name: "Northwind enterprise",
      StageName: "Proposal/Price Quote",
      Amount: 48_000,
      CloseDate: dayAt(-3),
      AccountId: northwind,
      OwnerId: fakeSalesforceUserId,
      LastActivityDate: dayAt(-30),
      LastModifiedDate: new Date(now - day).toISOString(),
    },
    {
      Id: renewal,
      Name: "Acme renewal",
      StageName: "Qualification",
      Amount: 12_000,
      CloseDate: dayAt(20),
      OwnerId: sam,
      LastActivityDate: dayAt(-2),
      LastModifiedDate: new Date(now - 10 * day).toISOString(),
    },
    {
      Id: pilot,
      Name: "Globex pilot",
      StageName: "Proposal/Price Quote",
      Amount: 3000,
      CloseDate: dayAt(12),
      OwnerId: fakeSalesforceUserId,
      LastActivityDate: dayAt(-1),
      LastModifiedDate: new Date(now - 10 * day).toISOString(),
    },
    {
      Id: won,
      Name: "Initech",
      StageName: "Closed Won",
      Amount: 9000,
      CloseDate: dayAt(-40),
      OwnerId: fakeSalesforceUserId,
    },
  ],
  Task: [
    {
      Id: id("00T", 1),
      Subject: "Send the order form",
      ActivityDate: dayAt(-2),
      Status: "Not Started",
      WhatId: enterprise,
      OwnerId: fakeSalesforceUserId,
    },
    {
      Id: id("00T", 2),
      Subject: "Renewal call",
      ActivityDate: dayAt(5),
      Status: "Not Started",
      WhoId: nehaRao,
      OwnerId: fakeSalesforceUserId,
    },
    {
      Id: id("00T", 3),
      Subject: "Sam's own follow-up",
      ActivityDate: dayAt(-1),
      Status: "Not Started",
      WhatId: enterprise,
      OwnerId: sam,
    },
    {
      Id: id("00T", 4),
      Subject: "Pricing sent",
      Description: "Sent the pricing sheet",
      ActivityDate: dayAt(-4),
      Status: "Completed",
      TaskSubtype: "Email",
      WhatId: enterprise,
      OwnerId: fakeSalesforceUserId,
    },
    {
      Id: id("00T", 5),
      Subject: "Discovery call",
      ActivityDate: dayAt(-6),
      Status: "Completed",
      TaskSubtype: "Call",
      WhatId: enterprise,
      OwnerId: fakeSalesforceUserId,
    },
  ],
  Lead: [
    {
      Id: id("00Q", 1),
      FirstName: "Ravi",
      LastName: "Menon",
      Company: "Hooli",
      Email: "ravi@hooli.example",
      Status: "Open - Not Contacted",
      LeadSource: "Web",
      IsConverted: false,
      CreatedDate: new Date(now - 2 * day).toISOString(),
      OwnerId: fakeSalesforceUserId,
    },
    {
      Id: id("00Q", 2),
      FirstName: "Lena",
      LastName: "Ortiz",
      Company: "Vandelay",
      Status: "Working - Contacted",
      IsConverted: false,
      CreatedDate: new Date(now - 20 * day).toISOString(),
      OwnerId: sam,
    },
    {
      Id: id("00Q", 3),
      FirstName: "Old",
      LastName: "Lead",
      Company: "Converted Co",
      Status: "Closed - Converted",
      IsConverted: true,
      CreatedDate: new Date(now - 5 * day).toISOString(),
      OwnerId: fakeSalesforceUserId,
    },
  ],
};

function org() {
  const fake = new FakeSalesforce(
    {
      clientId: env.SALESFORCE_OAUTH_CLIENT_ID,
      clientSecret: env.SALESFORCE_OAUTH_CLIENT_SECRET,
    },
    seed,
    () => now
  );
  const port: CrmPort = salesforceCrmDefinition.create({
    env,
    now: () => now,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
  return {
    fake,
    port,
    ctl: { market: "us", signal: new AbortController().signal },
    access: {
      accessToken: `${fakeSalesforceInstance} ${fake.session()}`,
      provider: "salesforce" as const,
    },
  };
}

const open = { status: "open", mine: false, stages: [] } as const;

describe("salesforce in depth", () => {
  it("lists open deals soonest close first with owners by name, the count Salesforce gives and the org's stages", async () => {
    const { port, access, ctl } = org();
    const read = await port.listDeals(
      { access, filter: open, maxResults: 500 },
      ctl
    );
    expect(read.deals.map((deal) => [deal.name, deal.owner])).toEqual([
      ["Northwind enterprise", "Ana Gomez"],
      ["Globex pilot", "Ana Gomez"],
      ["Acme renewal", "Sam Lee"],
    ]);
    expect(read.total).toBe(3);
    expect(read.stages).toEqual([
      "Prospecting",
      "Qualification",
      "Proposal",
      "Negotiation",
      "Closed Won",
      "Closed Lost",
    ]);
    const capped = await port.listDeals(
      { access, filter: open, maxResults: 1 },
      ctl
    );
    expect([capped.deals.length, capped.total]).toEqual([1, 3]);
  });

  it("narrows to their own by USING SCOPE mine, a stage by its label, a close window and an amount", async () => {
    const { fake, port, access, ctl } = org();
    const read = await port.listDeals(
      {
        access,
        filter: {
          ...open,
          mine: true,
          stages: ["Proposal"],
          closeFrom: dayAt(-10),
          closeTo: dayAt(30),
          minAmount: 10_000,
        },
        maxResults: 50,
      },
      ctl
    );
    expect(read.deals.map((deal) => deal.name)).toEqual([
      "Northwind enterprise",
    ]);
    expect(read.total).toBe(1);
    expect(fake.queries.at(-1)).toContain(
      "FROM Opportunity USING SCOPE mine WHERE IsClosed = false AND StageName IN ('Proposal/Price Quote')"
    );
    const wonDeals = await port.listDeals(
      { access, filter: { ...open, status: "won" }, maxResults: 50 },
      ctl
    );
    expect(wonDeals.deals.map((deal) => deal.name)).toEqual(["Initech"]);
  });

  it("finds what went quiet and what moved since a day, and a stage nobody has as none", async () => {
    const { port, access, ctl } = org();
    const quiet = await port.listDeals(
      {
        access,
        // Its last closed activity, the emailed pricing, was four days ago.
        filter: { ...open, quietSince: new Date(now - 3 * day).toISOString() },
        maxResults: 50,
      },
      ctl
    );
    expect(quiet.deals.map((deal) => deal.name)).toEqual([
      "Northwind enterprise",
    ]);
    const moved = await port.listDeals(
      {
        access,
        filter: {
          ...open,
          changedSince: new Date(now - 3 * day).toISOString(),
        },
        maxResults: 50,
      },
      ctl
    );
    expect(moved.deals.map((deal) => deal.name)).toEqual([
      "Northwind enterprise",
    ]);
    const none = await port.listDeals(
      { access, filter: { ...open, stages: ["Signed"] }, maxResults: 50 },
      ctl
    );
    expect([none.deals, none.total]).toEqual([[], 0]);
  });

  it("lists their own open tasks due by a day, each with the record it is on", async () => {
    const { port, access, ctl } = org();
    const today = await port.dueTasks(
      { access, dueBy: new Date(now).toISOString(), maxResults: 50 },
      ctl
    );
    expect(today.tasks).toEqual([
      {
        id: id("00T", 1),
        subject: "Send the order form",
        dueAt: `${dayAt(-2)}T00:00:00.000Z`,
        on: { kind: "deal", id: enterprise, name: "Northwind enterprise" },
      },
    ]);
    const week = await port.dueTasks(
      { access, dueBy: new Date(now + 7 * day).toISOString(), maxResults: 50 },
      ctl
    );
    expect(week.tasks.map((task) => task.on?.name)).toEqual([
      "Northwind enterprise",
      "Neha Rao",
    ]);
    expect(week.total).toBe(2);
  });

  it("lists leads not yet converted, newest first, theirs alone or since a day", async () => {
    const { port, access, ctl } = org();
    const all = await port.leads({ access, mine: false, maxResults: 50 }, ctl);
    expect(
      all.leads.map((lead) => [lead.name, lead.status, lead.owner])
    ).toEqual([
      ["Ravi Menon", "Open", "Ana Gomez"],
      ["Lena Ortiz", "Working", "Sam Lee"],
    ]);
    expect(all.leads[0]?.url).toBe(
      `${fakeSalesforceInstance}/lightning/r/Lead/${id("00Q", 1)}/view`
    );
    const mine = await port.leads(
      {
        access,
        mine: true,
        createdSince: new Date(now - 7 * day).toISOString(),
        maxResults: 50,
      },
      ctl
    );
    expect(mine.leads.map((lead) => lead.company)).toEqual(["Hooli"]);
    expect(mine.total).toBe(1);
  });

  it("reads a deal's timeline newest first, each activity by its kind", async () => {
    const { port, access, ctl } = org();
    const read = await port.read(
      {
        access,
        record: { kind: "deal", id: enterprise },
        maxNotes: 3,
        maxActivities: 10,
      },
      ctl
    );
    expect(read.timeline?.map((touch) => [touch.kind, touch.summary])).toEqual([
      ["email", "Pricing sent"],
      ["call", "Discovery call"],
    ]);
    expect(read.record).toEqual(
      expect.objectContaining({ owner: "Ana Gomez" })
    );
  });
});
