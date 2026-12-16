import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import {
  FakeSalesforce,
  fakeSalesforceInstance,
  parseSoql,
} from "@tests/helpers/fake-salesforce";
import type { FakeSalesforceSeed } from "@tests/helpers/fake-salesforce";
import { PortError } from "@core/ports/common";
import type { CrmPort } from "@core/ports/crm";
import { salesforceCrmDefinition } from "./definition";
import { soqlQuoted } from "./port";

const env = {
  SALESFORCE_OAUTH_CLIENT_ID: "contract-client-id",
  SALESFORCE_OAUTH_CLIENT_SECRET: ["contract", "secret", "x".repeat(8)].join(
    "-"
  ),
};

const day = 86_400_000;
const now = Date.parse("2026-11-21T03:00:00.000Z");
const dayAgo = (days: number) =>
  new Date(now - days * day).toISOString().slice(0, 10);
const id = (prefix: string, n: number) =>
  `${prefix}5g0000000000${String(n).padStart(3, "0")}`;

const northwind = id("001", 1);
const acme = id("001", 2);
const nehaRao = id("003", 1);
const nehaKapoor = id("003", 2);
const oneil = id("003", 3);
const enterprise = id("006", 1);
const renewal = id("006", 2);
const pilot = id("006", 3);
const initech = id("006", 4);

/** Northwind and Acme, two contacts called Neha, and deals some of which went quiet. */
const seed: FakeSalesforceSeed = {
  Account: [
    {
      Id: northwind,
      Name: "Northwind",
      Website: "https://www.northwind.example",
    },
    { Id: acme, Name: "Acme", Website: "acme.example" },
  ],
  Contact: [
    {
      Id: nehaRao,
      FirstName: "Neha",
      LastName: "Rao",
      Email: "neha@northwind.example",
      Title: "Head of IT",
      AccountId: northwind,
    },
    {
      Id: nehaKapoor,
      FirstName: "Neha",
      LastName: "Kapoor",
      Email: "neha.k@acme.example",
      AccountId: acme,
    },
    {
      Id: oneil,
      FirstName: "Sean",
      LastName: "O'Neil",
      Email: "o'neil@acme.example",
      AccountId: acme,
    },
  ],
  Opportunity: [
    {
      Id: enterprise,
      Name: "Northwind enterprise",
      StageName: "Proposal/Price Quote",
      Amount: 48_000,
      CloseDate: "2026-12-31",
      AccountId: northwind,
      Seats__c: 25,
      Score__c: 80,
    },
    {
      Id: renewal,
      Name: "Acme renewal",
      StageName: "Negotiation/Review",
      Amount: 12_000,
      AccountId: acme,
    },
    { Id: pilot, Name: "Globex pilot", StageName: "Qualification" },
    {
      Id: initech,
      Name: "Initech",
      StageName: "Closed Won",
      LastActivityDate: dayAgo(40),
    },
  ],
  OpportunityContactRole: [{ OpportunityId: enterprise, ContactId: nehaRao }],
  Task: [
    {
      Subject: "Pricing",
      Description: "They want 25 seats and SSO.",
      ActivityDate: dayAgo(3),
      Status: "Completed",
      WhatId: enterprise,
      WhoId: nehaRao,
    },
    {
      Subject: "Re: renewal",
      ActivityDate: dayAgo(21),
      Status: "Completed",
      TaskSubtype: "Email",
      WhatId: renewal,
    },
    {
      Subject: "Send the SOC 2 report",
      ActivityDate: "2026-11-25",
      Status: "Not Started",
      WhatId: enterprise,
    },
  ],
};

const ctl = { market: "us", signal: new AbortController().signal };

function org() {
  const fake = new FakeSalesforce(
    {
      clientId: env.SALESFORCE_OAUTH_CLIENT_ID,
      clientSecret: env.SALESFORCE_OAUTH_CLIENT_SECRET,
    },
    seed,
    () => now
  );
  const sent: string[] = [];
  const port: CrmPort = salesforceCrmDefinition.create({
    env,
    now: () => now,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => {
      const request = new Request(input, init);
      sent.push(`${request.method} ${request.url}`);
      return fake.handle(request);
    },
  });
  const access = {
    accessToken: `${fakeSalesforceInstance} ${fake.session()}`,
    provider: "salesforce" as const,
  };
  return { fake, port, access, sent };
}

const isCode = (code: string) => (error: Error) =>
  error instanceof PortError && error.code === code;

describeAdapterContract("salesforce", {
  definition: salesforceCrmDefinition,
  env,
  expectedHost: new URL(fakeSalesforceInstance).host,
  market: "us",
  now,
  respond: (() => {
    const fake = new FakeSalesforce(
      {
        clientId: env.SALESFORCE_OAUTH_CLIENT_ID,
        clientSecret: env.SALESFORCE_OAUTH_CLIENT_SECRET,
      },
      seed,
      () => now
    );
    const token = fake.session();
    return (request) =>
      fake.handleWire({
        ...request,
        // The contract's port is built with its own access; the fake knows this one.
        headers: { ...request.headers, authorization: `Bearer ${token}` },
      });
  })(),
  exercise: async (port, contractCtl) => {
    const access = { accessToken: `${fakeSalesforceInstance} contract-token` };
    await port.find(
      { access, text: "Northwind", kinds: ["company", "deal"], maxResults: 5 },
      contractCtl
    );
    await port.read(
      { access, record: { kind: "deal", id: enterprise }, maxNotes: 3 },
      contractCtl
    );
    await port.quietDeals(
      {
        access,
        quietSince: new Date(now - 14 * day).toISOString(),
        maxResults: 5,
      },
      contractCtl
    );
  },
});

describe("salesforce crm on the wire", () => {
  it("finds across all three kinds by Salesforce's search, and an exact email by SOQL with the literal escaped", async () => {
    const { fake, port, access } = org();
    const found = await port.find(
      {
        access,
        text: "Northwind",
        kinds: ["contact", "company", "deal"],
        maxResults: 5,
      },
      ctl
    );
    // Her email is on Northwind's domain, and the search reads every field.
    expect(found.map((one) => [one.kind, one.name])).toEqual([
      ["contact", "Neha Rao"],
      ["company", "Northwind"],
      ["deal", "Northwind enterprise"],
    ]);
    const deal = found.find((one) => one.kind === "deal");
    expect(deal?.kind === "deal" ? deal.stage : undefined).toBe("Proposal");
    expect(deal?.url).toBe(
      `${fakeSalesforceInstance}/lightning/r/Opportunity/${enterprise}/view`
    );
    const company = found.find((one) => one.kind === "company");
    expect(company?.kind === "company" ? company.domain : undefined).toBe(
      "northwind.example"
    );

    const nehas = await port.find(
      { access, text: "Neha", kinds: ["contact"], maxResults: 5 },
      ctl
    );
    expect(
      nehas.map((one) => (one.kind === "contact" ? one.company : ""))
    ).toEqual(expect.arrayContaining(["Northwind", "Acme"]));

    const byEmail = await port.find(
      {
        access,
        text: "O'Neil@acme.example",
        kinds: ["contact", "company", "deal"],
        maxResults: 5,
      },
      ctl
    );
    expect(byEmail.map((one) => one.id)).toEqual([oneil]);
    expect(fake.queries).toContain(
      `SELECT Id, FirstName, LastName, Email, Title, AccountId, Account.Name, LastModifiedDate FROM Contact WHERE Email = 'O\\'Neil@acme.example' ORDER BY LastModifiedDate DESC LIMIT 5`
    );

    // Words that would break out of a literal are only ever a literal.
    const sly = "x' OR Name != 'y";
    expect(
      parseSoql(`SELECT Id FROM Contact WHERE Email = ${soqlQuoted(sly)}`).where
    ).toEqual({
      kind: "cmp",
      path: "Email",
      op: "=",
      value: { kind: "str", v: sly },
    });
    const backslash = String.raw`a\' OR Id != null OR Email = \'`;
    expect(
      parseSoql(`SELECT Id FROM Contact WHERE Email = ${soqlQuoted(backslash)}`)
        .where
    ).toMatchObject({ kind: "cmp", value: { v: backslash } });
    await expect(
      port.find(
        { access, text: "x' OR Name != 'y", kinds: ["contact"], maxResults: 5 },
        ctl
      )
    ).resolves.toEqual([]);
  });

  it("reads a deal with its people, company, notes, open tasks, last touch and custom fields", async () => {
    const { port, access } = org();
    const read = await port.read(
      { access, record: { kind: "deal", id: enterprise }, maxNotes: 3 },
      ctl
    );
    expect(read.record).toMatchObject({
      kind: "deal",
      name: "Northwind enterprise",
      stage: "Proposal",
      amount: { amount: 48_000 },
      closeDate: "2026-12-31",
      open: true,
      lastActivityAt: `${dayAgo(3)}T00:00:00.000Z`,
      fields: { Seats: "25" },
    });
    expect(read.related.map((one) => [one.kind, one.name])).toEqual([
      ["company", "Northwind"],
      ["contact", "Neha Rao"],
    ]);
    expect(read.notes).toEqual([
      expect.objectContaining({ body: "They want 25 seats and SSO." }),
    ]);
    expect(read.openTasks).toEqual([
      expect.objectContaining({
        subject: "Send the SOC 2 report",
        dueAt: "2026-11-25T00:00:00.000Z",
      }),
    ]);
    expect(read.lastTouch).toMatchObject({ kind: "note", summary: "Pricing" });
    // A calculated field is not something a change can name.
    expect(read.writableFields.map(({ label }) => label)).toEqual(["Seats"]);

    const contact = await port.read(
      { access, record: { kind: "contact", id: nehaRao }, maxNotes: 3 },
      ctl
    );
    expect(contact.related.map((one) => one.name)).toEqual([
      "Northwind",
      "Northwind enterprise",
    ]);
  });

  it("lists quiet open deals never touched first, then the oldest touch, with the count of open deals", async () => {
    const { fake, port, access } = org();
    const quiet = await port.quietDeals(
      {
        access,
        quietSince: new Date(now - 14 * day).toISOString(),
        maxResults: 10,
      },
      ctl
    );
    expect(quiet.deals.map((deal) => deal.name)).toEqual([
      "Globex pilot",
      "Acme renewal",
    ]);
    expect(quiet.openDeals).toBe(3);
    expect(quiet.deals[1]?.lastTouch).toMatchObject({
      kind: "email",
      summary: "Re: renewal",
    });
    expect(quiet.deals[0]?.lastTouch).toBeUndefined();
    expect(fake.queries.some((one) => one.includes("NULLS FIRST"))).toBe(true);
  });

  it("updates what describe allows and hands back each change it refused", async () => {
    const { fake, port, access } = org();
    const done = await port.update(
      {
        access,
        record: { kind: "deal", id: enterprise },
        changes: [
          { field: "stage", value: "negotiation" },
          { field: "amount", value: "$52k" },
          { field: "Seats", value: "30" },
          { field: "Score", value: "9" },
          { field: "Colour", value: "blue" },
          { field: "closeDate", value: "soon" },
        ],
      },
      ctl
    );
    expect(done.applied).toEqual(["stage", "amount", "Seats"]);
    expect(done.refused).toEqual([
      { field: "Score", reason: "read_only" },
      { field: "Colour", reason: "no_such_field" },
      { field: "closeDate", reason: "bad_value" },
    ]);
    expect(fake.row("Opportunity", enterprise)).toMatchObject({
      StageName: "Negotiation/Review",
      Amount: 52_000,
      Seats__c: 30,
    });
    expect(done.record).toMatchObject({ stage: "Negotiation" });
    expect(fake.writes).toHaveLength(1);
  });

  it("logs a note as one closed Task per record pair, all or none, and a task as an open one", async () => {
    const { fake, port, access } = org();
    const before = fake.rows("Task").length;
    await port.logNote(
      {
        access,
        on: [
          { kind: "deal", id: enterprise },
          { kind: "deal", id: renewal },
        ],
        body: "Both renewals move to Q1.\nPricing holds.",
        at: new Date(now).toISOString(),
      },
      ctl
    );
    const made = fake.rows("Task").slice(before);
    expect(made).toHaveLength(2);
    expect(made.map((task) => task.WhatId)).toEqual([enterprise, renewal]);
    expect(made[0]).toMatchObject({
      Subject: "Both renewals move to Q1.",
      Description: "Both renewals move to Q1.\nPricing holds.",
      Status: "Completed",
      ActivityDate: "2026-11-21",
    });

    await port.logNote(
      {
        access,
        on: [
          { kind: "contact", id: nehaRao },
          { kind: "deal", id: enterprise },
        ],
        body: "Neha signs Friday.",
        at: new Date(now).toISOString(),
      },
      ctl
    );
    expect(fake.rows("Task").slice(before + 2)).toEqual([
      expect.objectContaining({ WhoId: nehaRao, WhatId: enterprise }),
    ]);

    await port.addTask(
      {
        access,
        on: [{ kind: "deal", id: enterprise }],
        subject: "Send the order form",
        dueAt: "2026-11-28T09:00:00+05:30",
      },
      ctl
    );
    expect(fake.rows("Task").at(-1)).toMatchObject({
      Subject: "Send the order form",
      Status: "Not Started",
      ActivityDate: "2026-11-28",
    });
    await expect(
      port.logNote(
        {
          access,
          on: [{ kind: "deal", id: "006' OR Id != null" }],
          body: "x",
          at: new Date(now).toISOString(),
        },
        ctl
      )
    ).rejects.toSatisfy(isCode("connector.not_found"));
  });

  it("answers a contact it already holds by email or by the org's duplicate rule, and puts a lone name in LastName", async () => {
    const { fake, port, access } = org();
    const byEmail = await port.createContact(
      {
        access,
        contact: {
          firstName: "Neha",
          lastName: "R",
          email: "NEHA@northwind.example",
        },
      },
      ctl
    );
    expect(byEmail).toMatchObject({ existed: true, contact: { id: nehaRao } });
    expect(fake.writes).toEqual([]);

    fake.duplicateRule = true;
    const byRule = await port.createContact(
      { access, contact: { firstName: "Neha", lastName: "Kapoor" } },
      ctl
    );
    expect(byRule).toMatchObject({
      existed: true,
      contact: { id: nehaKapoor },
    });
    expect(fake.writes).toEqual([]);

    fake.duplicateRule = false;
    const made = await port.createContact(
      {
        access,
        contact: { firstName: "Madhu", company: "Acme", title: "CFO" },
      },
      ctl
    );
    expect(made).toMatchObject({
      existed: false,
      contact: { name: "Madhu", company: "Acme", title: "CFO" },
    });
    expect(JSON.parse(fake.writes[0]?.body ?? "{}")).toEqual({
      LastName: "Madhu",
      Title: "CFO",
      AccountId: acme,
    });
  });

  it("says plainly when the edition has no API, the day's calls are used up, access is refused or the session ran out", async () => {
    const { fake, port, access } = org();
    const read = () =>
      port.read(
        { access, record: { kind: "deal", id: enterprise }, maxNotes: 1 },
        ctl
      );
    fake.failNext("API_DISABLED_FOR_ORG", 403);
    await expect(read()).rejects.toSatisfy(isCode("crm.edition"));
    fake.failNext("REQUEST_LIMIT_EXCEEDED", 403);
    await expect(read()).rejects.toSatisfy(isCode("crm.limit"));
    fake.failNext("INSUFFICIENT_ACCESS", 403);
    await expect(read()).rejects.toSatisfy(isCode("crm.no_access"));
    fake.failNext("INSUFFICIENT_ACCESS_OR_READONLY", 400);
    await expect(read()).rejects.toSatisfy(isCode("crm.no_access"));
    fake.expireSessions();
    await expect(read()).rejects.toSatisfy(isCode("connector.unauthorized"));
  });

  it("sends nothing for a grant on a foreign host or an id of the wrong shape", async () => {
    const { port, sent } = org();
    await expect(
      port.find(
        {
          access: { accessToken: "https://evil.example token" },
          text: "Northwind",
          kinds: ["deal"],
          maxResults: 5,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode("connector.host_refused"));
    await expect(
      port.read(
        {
          access: { accessToken: `${fakeSalesforceInstance} t` },
          record: { kind: "deal", id: nehaRao },
          maxNotes: 1,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode("connector.not_found"));
    expect(sent).toEqual([]);
  });
});
