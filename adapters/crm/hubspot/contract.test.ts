import { describe, expect, it } from "vitest";
import { z } from "zod";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeHubspot } from "@tests/helpers/fake-hubspot";
import type { FakeHubspotSeed } from "@tests/helpers/fake-hubspot";
import { PortError } from "@core/ports/common";
import type { CrmPort } from "@core/ports/crm";
import { hubspotCrmDefinition } from "./definition";

const env = {
  HUBSPOT_OAUTH_CLIENT_ID: "contract-client-id",
  HUBSPOT_OAUTH_CLIENT_SECRET: "contract-client-secret",
};

const day = 86_400_000;
const now = Date.parse("2026-11-09T03:00:00.000Z");
const ago = (days: number) => new Date(now - days * day).toISOString();

/** Northwind and Acme, two contacts called Neha, and deals some of which went quiet. */
const seed: FakeHubspotSeed = {
  objects: [
    {
      id: "101",
      type: "companies",
      properties: { name: "Northwind", domain: "northwind.example" },
    },
    {
      id: "102",
      type: "companies",
      properties: { name: "Acme", domain: "acme.example" },
    },
    {
      id: "301",
      type: "contacts",
      properties: {
        firstname: "Neha",
        lastname: "Rao",
        email: "neha@northwind.example",
        company: "Northwind",
        jobtitle: "Head of IT",
      },
    },
    {
      id: "302",
      type: "contacts",
      properties: {
        firstname: "Neha",
        lastname: "Kapoor",
        email: "neha.k@acme.example",
        company: "Acme",
      },
    },
    {
      id: "401",
      type: "deals",
      properties: {
        dealname: "Northwind enterprise",
        amount: "48000",
        deal_currency_code: "USD",
        dealstage: "contractsent",
        pipeline: "default",
        closedate: "2026-12-31T00:00:00.000Z",
        notes_last_updated: ago(3),
        seats: "25",
      },
    },
    {
      id: "402",
      type: "deals",
      properties: {
        dealname: "Acme renewal",
        amount: "12000",
        dealstage: "presentationscheduled",
        notes_last_updated: ago(21),
      },
    },
    {
      id: "403",
      type: "deals",
      properties: { dealname: "Globex pilot", dealstage: "qualifiedtobuy" },
    },
    {
      id: "404",
      type: "deals",
      properties: {
        dealname: "Initech",
        dealstage: "closedwon",
        notes_last_updated: ago(40),
      },
    },
    {
      id: "501",
      type: "notes",
      properties: {
        hs_timestamp: ago(21),
        hs_note_body: "<p>Security review pending &amp; waiting on legal</p>",
      },
    },
  ],
  links: [
    ["deals:401", "contacts:301"],
    ["deals:401", "companies:101"],
    ["contacts:301", "companies:101"],
    ["deals:402", "contacts:302"],
    ["notes:501", "deals:402"],
  ],
  customProperties: {
    deals: [{ name: "seats", label: "Seats", type: "number" }],
  },
};

const allScopes = [
  "oauth",
  "crm.objects.contacts.read",
  "crm.objects.companies.read",
  "crm.objects.deals.read",
  "crm.schemas.contacts.read",
  "crm.schemas.deals.read",
  "crm.objects.contacts.write",
  "crm.objects.deals.write",
];

/** A HubSpot account the person connected, and the adapter on it with a real token. */
/** A token issued the way HubSpot issues one, for the scopes the person agreed to. */
function tokenFrom(fake: FakeHubspot, scopes: readonly string[]) {
  const { code } = fake.consent(
    `https://app.hubspot.com/oauth/authorize?scope=${encodeURIComponent(scopes.join(" "))}`
  );
  const answer = fake.handleWire({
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
  });
  return answer
    .json()
    .then(
      (body) => z.object({ access_token: z.string() }).parse(body).access_token
    );
}

/** A HubSpot account the person connected, and the adapter on it with a real token. */
async function connected(scopes: readonly string[] = allScopes) {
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
  const ctl = { market: "us", signal: new AbortController().signal };
  const accessToken = await tokenFrom(fake, scopes);
  return {
    fake,
    port,
    ctl,
    access: { accessToken, provider: "hubspot" as const },
  };
}

describeAdapterContract("hubspot", {
  definition: hubspotCrmDefinition,
  env,
  expectedHost: "api.hubapi.com",
  market: "us",
  respond: (() => {
    const fake = new FakeHubspot(
      {
        clientId: env.HUBSPOT_OAUTH_CLIENT_ID,
        clientSecret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
      },
      seed
    );
    const { code } = fake.consent(
      `https://app.hubspot.com/oauth/authorize?scope=${encodeURIComponent(allScopes.join(" "))}`
    );
    // The contract's exercise uses this token, issued the way a real exchange issues one.
    fake.handleWire({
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
    });
    return (request) => fake.handleWire(request);
  })(),
  exercise: async (port, ctl) => {
    const access = {
      accessToken: "hubspot-fake-access-1-person",
      provider: "hubspot" as const,
    };
    await port.find(
      { access, text: "Neha", kinds: ["contact", "deal"], maxResults: 5 },
      ctl
    );
    await port.read(
      { access, record: { kind: "deal", id: "401" }, maxNotes: 3 },
      ctl
    );
    await port.quietDeals({ access, quietSince: ago(14), maxResults: 10 }, ctl);
    await port.update(
      {
        access,
        record: { kind: "deal", id: "401" },
        changes: [{ field: "Seats", value: "40" }],
      },
      ctl
    );
    await port.logNote(
      {
        access,
        on: [{ kind: "deal", id: "401" }],
        body: "Call done.",
        at: new Date(now).toISOString(),
      },
      ctl
    );
    await port.addTask(
      {
        access,
        on: [{ kind: "deal", id: "401" }],
        subject: "Send SOC 2 report",
        dueAt: new Date(now + day).toISOString(),
      },
      ctl
    );
    await port.createContact(
      { access, contact: { firstName: "Priya", lastName: "Shah" } },
      ctl
    );
  },
});

describe("hubspot on the wire", () => {
  it("finds both people called Neha, each with their company, and says a stage as HubSpot labels it", async () => {
    const { port, access, ctl } = await connected();
    const found = await port.find(
      { access, text: "Neha", kinds: ["contact"], maxResults: 10 },
      ctl
    );
    expect(found.map((record) => record.name).toSorted()).toEqual([
      "Neha Kapoor",
      "Neha Rao",
    ]);
    const deals = await port.find(
      { access, text: "Northwind", kinds: ["deal"], maxResults: 5 },
      ctl
    );
    expect(deals[0]).toEqual(
      expect.objectContaining({
        kind: "deal",
        name: "Northwind enterprise",
        stage: "Proposal",
      })
    );
  });

  it("reads a deal with its people, its company, its custom fields and a link to it", async () => {
    const { port, access, ctl } = await connected();
    const read = await port.read(
      { access, record: { kind: "deal", id: "401" }, maxNotes: 5 },
      ctl
    );
    expect(read.record).toEqual(
      expect.objectContaining({
        name: "Northwind enterprise",
        amount: { amount: 48_000, currency: "USD" },
        closeDate: "2026-12-31",
        open: true,
        fields: { Seats: "25" },
      })
    );
    expect(read.record.url).toBe(
      "https://app.hubspot.com/contacts/4500123/record/0-3/401"
    );
    expect(read.related.map((record) => record.name).toSorted()).toEqual([
      "Neha Rao",
      "Northwind",
    ]);
    expect(read.writableFields).toEqual([{ label: "Seats", kind: "number" }]);
  });

  it("finds the open deals with nothing logged in 14 days, longest quiet first, with the last touch", async () => {
    const { port, access, ctl } = await connected();
    const quiet = await port.quietDeals(
      { access, quietSince: ago(14), maxResults: 10 },
      ctl
    );
    expect(quiet.openDeals).toBe(3);
    // Never touched is the longest quiet of all.
    expect(quiet.deals.map((deal) => deal.name)).toEqual([
      "Globex pilot",
      "Acme renewal",
    ]);
    expect(quiet.deals[1]?.lastTouch).toEqual({
      kind: "note",
      at: ago(21),
      summary: "Security review pending & waiting on legal",
    });
    expect(quiet.deals[0]?.lastTouch).toBeUndefined();
  });

  it("changes a field by its label, a stage by its label, and hands back what it could not change", async () => {
    const { port, access, ctl, fake } = await connected();
    const done = await port.update(
      {
        access,
        record: { kind: "deal", id: "401" },
        changes: [
          { field: "Seats", value: "40" },
          { field: "closeDate", value: "2026-12-15" },
          { field: "stage", value: "Decision maker bought-in" },
          { field: "Discount", value: "10%" },
          { field: "amount", value: "lots" },
        ],
      },
      ctl
    );
    expect(done.applied).toEqual(["Seats", "closeDate", "stage"]);
    expect(done.refused).toEqual([
      { field: "Discount", reason: "no_such_field" },
      { field: "amount", reason: "bad_value" },
    ]);
    expect(fake.object("deals", "401")?.properties).toEqual(
      expect.objectContaining({
        seats: "40",
        closedate: "2026-12-15T00:00:00.000Z",
        dealstage: "decisionmakerboughtin",
      })
    );
    expect(done.record).toEqual(
      expect.objectContaining({
        closeDate: "2026-12-15",
        fields: { Seats: "40" },
      })
    );
  });

  it("logs a note in the exact words, as text and never markup, on the deal it names", async () => {
    const { port, access, ctl, fake } = await connected();
    const at = new Date(now).toISOString();
    const made = await port.logNote(
      {
        access,
        on: [
          { kind: "deal", id: "401" },
          { kind: "contact", id: "301" },
        ],
        body: "40 seats <maybe 45> & a decision by 15 Dec",
        at,
      },
      ctl
    );
    const note = fake.object("notes", made.id);
    expect(note?.properties.hs_note_body).toBe(
      "<p>40 seats &lt;maybe 45&gt; &amp; a decision by 15 Dec</p>"
    );
    expect(fake.linked(`notes:${made.id}`, "deals:401")).toBe(true);
    expect(fake.linked(`notes:${made.id}`, "contacts:301")).toBe(true);
    const read = await port.read(
      { access, record: { kind: "deal", id: "401" }, maxNotes: 1 },
      ctl
    );
    expect(read.notes[0]?.body).toBe(
      "40 seats <maybe 45> & a decision by 15 Dec"
    );
  });

  it("names an existing contact by email instead of making a second one", async () => {
    const { port, access, ctl, fake } = await connected();
    const again = await port.createContact(
      {
        access,
        contact: { firstName: "Neha", email: "neha@northwind.example" },
      },
      ctl
    );
    expect(again.existed).toBe(true);
    expect(again.contact.id).toBe("301");
    expect(fake.objectsOf("contacts")).toHaveLength(2);
  });

  it("waits out a 429 and goes once more, and never retries a create HubSpot may have made", async () => {
    const { port, access, ctl, fake } = await connected();
    fake.rateLimitNext(1);
    const found = await port.find(
      { access, text: "Acme", kinds: ["company"], maxResults: 5 },
      ctl
    );
    expect(found).toHaveLength(1);
    const before = fake.objectsOf("tasks").length;
    await expect(
      port.addTask(
        {
          access,
          on: [{ kind: "deal", id: "999" }],
          subject: "Nope",
          dueAt: new Date(now).toISOString(),
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) => error instanceof PortError && !error.retryable
    );
    expect(fake.objectsOf("tasks")).toHaveLength(before);
  });

  it("says a write it was not allowed is forbidden, so the person is asked for that ability", async () => {
    const { port, access, ctl } = await connected(
      allScopes.filter((scope) => !scope.includes("write"))
    );
    await expect(
      port.logNote(
        {
          access,
          on: [{ kind: "deal", id: "401" }],
          body: "x",
          at: new Date(now).toISOString(),
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.forbidden"
    );
  });
});
