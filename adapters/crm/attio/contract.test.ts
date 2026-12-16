import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeAttio } from "@tests/helpers/fake-attio";
import type { FakeAttioSeed } from "@tests/helpers/fake-attio";
import { PortError } from "@core/ports/common";
import type { CrmPort } from "@core/ports/crm";
import { attioCrmDefinition } from "./definition";

const env = {
  ATTIO_OAUTH_CLIENT_ID: "contract-attio-client",
  ATTIO_OAUTH_CLIENT_SECRET: "contract-attio-secret",
};

const day = 86_400_000;
const now = Date.parse("2026-11-10T03:00:00.000Z");
const ago = (days: number) => new Date(now - days * day).toISOString();

/** A seed fund's workspace: two people called Neha, and deals some of which went quiet. */
const seed: FakeAttioSeed = {
  companies: [
    { id: "c-northwind", name: "Northwind", domain: "northwind.example" },
    { id: "c-acme", name: "Acme", domain: "acme.example" },
  ],
  people: [
    {
      id: "p-neha-rao",
      firstName: "Neha",
      lastName: "Rao",
      email: "neha@northwind.example",
      companyId: "c-northwind",
      jobTitle: "Head of IT",
      lastInteractionAt: ago(2),
    },
    {
      id: "p-neha-kapoor",
      firstName: "Neha",
      lastName: "Kapoor",
      email: "neha.k@acme.example",
      companyId: "c-acme",
    },
  ],
  deals: [
    {
      id: "d-northwind",
      name: "Northwind enterprise",
      stage: "In Progress",
      amount: 48_000,
      peopleIds: ["p-neha-rao"],
      companyId: "c-northwind",
      custom: { seats: 25, close_date: "2026-12-31" },
      changedAt: ago(1),
    },
    { id: "d-acme", name: "Acme renewal", stage: "Lead", amount: 12_000 },
    { id: "d-globex", name: "Globex pilot", stage: "Lead" },
    { id: "d-initech", name: "Initech", stage: "Won 🎉", changedAt: ago(40) },
  ],
  notes: [
    {
      id: "n-1",
      parent: { object: "deals", id: "d-acme" },
      title: "Security review",
      content: "Security review pending & waiting on legal",
      createdAt: ago(21),
    },
    {
      id: "n-2",
      parent: { object: "deals", id: "d-northwind" },
      title: "Call",
      content: "Pricing call went well",
      createdAt: ago(3),
    },
  ],
  customAttributes: {
    deals: [
      { title: "Seats", slug: "seats", type: "number" },
      { title: "Close date", slug: "close_date", type: "date" },
    ],
  },
};

function connected(scopes?: readonly string[]) {
  const fake = new FakeAttio(
    {
      clientId: env.ATTIO_OAUTH_CLIENT_ID,
      clientSecret: env.ATTIO_OAUTH_CLIENT_SECRET,
    },
    seed,
    scopes
  );
  const port: CrmPort = attioCrmDefinition.create({
    env,
    now: () => now,
    routeFor: () => ({ model: "none" }),
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      fake.handle(new Request(input, init)),
  });
  const ctl = { market: "us", signal: new AbortController().signal };
  return {
    fake,
    port,
    ctl,
    access: { accessToken: fake.issueToken("ana"), provider: "attio" as const },
  };
}

describeAdapterContract("attio", {
  definition: attioCrmDefinition,
  env,
  expectedHost: "api.attio.com",
  market: "us",
  respond: (() => {
    const fake = new FakeAttio(
      {
        clientId: env.ATTIO_OAUTH_CLIENT_ID,
        clientSecret: env.ATTIO_OAUTH_CLIENT_SECRET,
      },
      seed
    );
    fake.issueToken("contract");
    return (request) => fake.handleWire(request);
  })(),
  exercise: async (port, ctl) => {
    const access = {
      accessToken: "attio-fake-token-1-contract",
      provider: "attio" as const,
    };
    await port.find(
      { access, text: "Neha", kinds: ["contact", "deal"], maxResults: 5 },
      ctl
    );
    await port.read(
      { access, record: { kind: "deal", id: "d-northwind" }, maxNotes: 3 },
      ctl
    );
    await port.quietDeals({ access, quietSince: ago(14), maxResults: 10 }, ctl);
    await port.update(
      {
        access,
        record: { kind: "deal", id: "d-northwind" },
        changes: [{ field: "Seats", value: "40" }],
      },
      ctl
    );
    await port.logNote(
      {
        access,
        on: [{ kind: "deal", id: "d-northwind" }],
        body: "Call done.",
        at: new Date(now).toISOString(),
      },
      ctl
    );
    await port.addTask(
      {
        access,
        on: [{ kind: "deal", id: "d-northwind" }],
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

describe("attio on the wire", () => {
  it("finds both people called Neha, each with their company, and a deal with its stage as Attio titles it", async () => {
    const { port, access, ctl } = connected();
    const found = await port.find(
      { access, text: "Neha", kinds: ["contact"], maxResults: 10 },
      ctl
    );
    expect(
      found
        .map((record) => [
          record.name,
          record.kind === "contact" ? record.company : "",
        ])
        .toSorted((left, right) =>
          String(left[0]).localeCompare(String(right[0]))
        )
    ).toEqual([
      ["Neha Kapoor", "Acme"],
      ["Neha Rao", "Northwind"],
    ]);
    const deals = await port.find(
      { access, text: "Northwind", kinds: ["deal"], maxResults: 5 },
      ctl
    );
    expect(deals[0]).toEqual(
      expect.objectContaining({
        kind: "deal",
        name: "Northwind enterprise",
        stage: "In Progress",
        open: true,
      })
    );
  });

  it("reads a deal with its people, its company, its own fields, its newest note and a link to it", async () => {
    const { port, access, ctl } = connected();
    const read = await port.read(
      { access, record: { kind: "deal", id: "d-northwind" }, maxNotes: 5 },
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
      "https://app.attio.com/seed-fund/deal/d-northwind"
    );
    expect(read.related.map((record) => record.name).toSorted()).toEqual([
      "Neha Rao",
      "Northwind",
    ]);
    expect(read.notes[0]?.body).toBe("Pricing call went well");
    expect(read.lastTouch).toEqual(
      expect.objectContaining({ kind: "note", at: ago(3) })
    );
    expect(read.writableFields).toEqual([
      { label: "Seats", kind: "number" },
      { label: "Close date", kind: "date" },
    ]);
  });

  it("finds the open deals with nothing logged in 14 days, never touched first, and counts the open ones", async () => {
    const { port, access, ctl } = connected();
    const quiet = await port.quietDeals(
      { access, quietSince: ago(14), maxResults: 10 },
      ctl
    );
    expect(quiet.openDeals).toBe(3);
    expect(quiet.deals.map((deal) => deal.name)).toEqual([
      "Globex pilot",
      "Acme renewal",
    ]);
    expect(quiet.deals[1]?.lastTouch).toEqual({
      kind: "note",
      at: ago(21),
      summary: "Security review pending & waiting on legal",
    });
  });

  it("changes a field by its label, a stage by its title, and hands back what it could not change", async () => {
    const { port, access, ctl, fake } = connected();
    const done = await port.update(
      {
        access,
        record: { kind: "deal", id: "d-northwind" },
        changes: [
          { field: "Seats", value: "40" },
          { field: "closeDate", value: "2026-12-15" },
          { field: "stage", value: "won 🎉" },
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
    const patch = fake.writes.find((write) => write.method === "PATCH");
    const sent: unknown = JSON.parse(patch?.body ?? "{}");
    expect(sent).toEqual({
      data: {
        values: { seats: 40, close_date: "2026-12-15", stage: "Won 🎉" },
      },
    });
    expect(done.record).toEqual(
      expect.objectContaining({
        closeDate: "2026-12-15",
        open: false,
        fields: { Seats: "40" },
      })
    );
  });

  it("logs a note in the exact words, once per record named, as plain text", async () => {
    const { port, access, ctl, fake } = connected();
    const at = new Date(now).toISOString();
    await port.logNote(
      {
        access,
        on: [
          { kind: "deal", id: "d-northwind" },
          { kind: "contact", id: "p-neha-rao" },
        ],
        body: "40 seats <maybe 45> & a decision by 15 Dec",
        at,
      },
      ctl
    );
    expect(
      fake.notesOn("deals", "d-northwind").map((note) => note.content)
    ).toContain("40 seats <maybe 45> & a decision by 15 Dec");
    expect(fake.notesOn("people", "p-neha-rao")).toHaveLength(1);
  });

  it("names an existing person by email instead of making a second one, and links a company only when one has that name", async () => {
    const { port, access, ctl, fake } = connected();
    const again = await port.createContact(
      {
        access,
        contact: { firstName: "Neha", email: "neha@northwind.example" },
      },
      ctl
    );
    expect(again.existed).toBe(true);
    expect(again.contact.id).toBe("p-neha-rao");
    const made = await port.createContact(
      {
        access,
        contact: { firstName: "Priya", lastName: "Shah", company: "Acme" },
      },
      ctl
    );
    expect(made.existed).toBe(false);
    expect(made.contact).toEqual(
      expect.objectContaining({ name: "Priya Shah", company: "Acme" })
    );
    expect(fake.recordsOf("people")).toHaveLength(3);
  });

  it("waits out a 429 and goes once more, and never retries a create Attio may have made", async () => {
    const { port, access, ctl, fake } = connected();
    fake.rateLimitNext(1);
    const found = await port.find(
      { access, text: "Acme", kinds: ["company"], maxResults: 5 },
      ctl
    );
    expect(found).toHaveLength(1);
    await expect(
      port.addTask(
        {
          access,
          on: [{ kind: "deal", id: "no-such-deal" }],
          subject: "Nope",
          dueAt: new Date(now).toISOString(),
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) => error instanceof PortError && !error.retryable
    );
    expect(fake.writes).toHaveLength(0);
  });

  it("says a write the app was not allowed is forbidden, so the person is asked for that ability", async () => {
    const { port, access, ctl } = connected([
      "record_permission:read",
      "object_configuration:read",
      "note:read",
      "task:read",
    ]);
    await expect(
      port.logNote(
        {
          access,
          on: [{ kind: "deal", id: "d-northwind" }],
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
