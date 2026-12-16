import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeAffinity } from "@tests/helpers/fake-affinity";
import type { FakeAffinitySeed } from "@tests/helpers/fake-affinity";
import { PortError } from "@core/ports/common";
import type { CrmPort } from "@core/ports/crm";
import { affinityCrmDefinition } from "./definition";

const key = "affinity-contract-key-0123456789abcdef";
const day = 86_400_000;
const now = Date.parse("2026-11-10T03:00:00.000Z");
const ago = (days: number) => new Date(now - days * day).toISOString();

const seed: FakeAffinitySeed = {
  organizations: [
    { id: 11, name: "Northwind", domain: "northwind.example" },
    { id: 12, name: "Acme", domain: "acme.example" },
  ],
  persons: [
    {
      id: 21,
      firstName: "Neha",
      lastName: "Rao",
      email: "neha@northwind.example",
      organizationIds: [11],
      lastEmailAt: ago(4),
    },
    {
      id: 22,
      firstName: "Neha",
      lastName: "Kapoor",
      email: "neha.k@acme.example",
      organizationIds: [12],
    },
  ],
  opportunities: [
    {
      id: 31,
      name: "Northwind seed",
      listId: 9001,
      status: "Diligence",
      amount: 250_000,
      personIds: [21],
      organizationIds: [11],
    },
    { id: 32, name: "Acme pre-seed", listId: 9001, status: "Contacted" },
    { id: 33, name: "Globex", listId: 9001, status: "New" },
    { id: 34, name: "Initech", listId: 9001, status: "Passed" },
  ],
  notes: [
    {
      id: 41,
      content: "Founder call: strong team & early revenue",
      createdAt: ago(20),
      opportunityIds: [32],
    },
    {
      id: 42,
      content: "Partner meeting booked",
      createdAt: ago(2),
      opportunityIds: [31],
    },
  ],
};

function connected() {
  const fake = new FakeAffinity(key, seed);
  const port: CrmPort = affinityCrmDefinition.create({
    env: {},
    now: () => now,
    routeFor: () => ({ model: "none" }),
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      fake.handle(new Request(input, init)),
  });
  return {
    fake,
    port,
    ctl: { market: "us", signal: new AbortController().signal },
    access: { accessToken: key, provider: "affinity" as const },
  };
}

describeAdapterContract("affinity", {
  definition: affinityCrmDefinition,
  env: {},
  expectedHost: "api.affinity.co",
  market: "us",
  respond: (() => {
    const fake = new FakeAffinity(key, seed);
    return (request) => fake.handleWire(request);
  })(),
  exercise: async (port, ctl) => {
    const access = { accessToken: key, provider: "affinity" as const };
    await port.find(
      { access, text: "Neha", kinds: ["contact", "deal"], maxResults: 5 },
      ctl
    );
    await port.read(
      { access, record: { kind: "deal", id: "31" }, maxNotes: 3 },
      ctl
    );
    await port.quietDeals({ access, quietSince: ago(14), maxResults: 10 }, ctl);
    await port.logNote(
      {
        access,
        on: [{ kind: "deal", id: "31" }],
        body: "Call done.",
        at: new Date(now).toISOString(),
      },
      ctl
    );
  },
});

describe("affinity on the wire", () => {
  it("finds both people called Neha with their companies, and a deal with its status", async () => {
    const { port, access, ctl } = connected();
    const people = await port.find(
      { access, text: "Neha", kinds: ["contact"], maxResults: 10 },
      ctl
    );
    expect(
      people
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
        name: "Northwind seed",
        stage: "Diligence",
        open: true,
        amount: { amount: 250_000, currency: undefined },
      })
    );
  });

  it("reads a deal with its people, its company and its newest note as the last touch", async () => {
    const { port, access, ctl } = connected();
    const read = await port.read(
      { access, record: { kind: "deal", id: "31" }, maxNotes: 5 },
      ctl
    );
    expect(read.record).toEqual(
      expect.objectContaining({
        name: "Northwind seed",
        url: "https://app.affinity.co/opportunities/31",
      })
    );
    expect(read.related.map((record) => record.name).toSorted()).toEqual([
      "Neha Rao",
      "Northwind",
    ]);
    expect(read.lastTouch).toEqual({
      kind: "note",
      at: ago(2),
      summary: "Partner meeting booked",
    });
    expect(read.writableFields).toEqual([]);
    expect(read.openTasks).toEqual([]);
  });

  it("reads a person's last email from Affinity's own interaction dates", async () => {
    const { port, access, ctl } = connected();
    const read = await port.read(
      { access, record: { kind: "contact", id: "21" }, maxNotes: 3 },
      ctl
    );
    expect(read.lastTouch).toEqual({
      kind: "email",
      at: ago(4),
      summary: "an email",
    });
  });

  it("finds the open deals with nothing logged in 14 days, never touched first", async () => {
    const { port, access, ctl } = connected();
    const quiet = await port.quietDeals(
      { access, quietSince: ago(14), maxResults: 10 },
      ctl
    );
    expect(quiet.openDeals).toBe(3);
    expect(quiet.deals.map((deal) => deal.name)).toEqual([
      "Globex",
      "Acme pre-seed",
    ]);
  });

  it("writes a note in the exact words on the records it names, and nothing else at all", async () => {
    const { port, access, ctl, fake } = connected();
    await port.logNote(
      {
        access,
        on: [
          { kind: "deal", id: "31" },
          { kind: "contact", id: "21" },
        ],
        body: "Term sheet <draft> & next steps",
        at: new Date(now).toISOString(),
      },
      ctl
    );
    expect(JSON.parse(fake.writes[0]?.body ?? "{}")).toEqual({
      content: "Term sheet <draft> & next steps",
      person_ids: [21],
      organization_ids: [],
      opportunity_ids: [31],
      created_at: new Date(now).toISOString(),
    });
    await expect(
      port.update(
        {
          access,
          record: { kind: "deal", id: "31" },
          changes: [{ field: "stage", value: "Passed" }],
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
    await expect(
      port.addTask(
        {
          access,
          on: [{ kind: "deal", id: "31" }],
          subject: "x",
          dueAt: new Date(now).toISOString(),
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
    await expect(
      port.createContact({ access, contact: { firstName: "Priya" } }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
    expect(fake.writes).toHaveLength(1);
  });

  it("waits out a 429, and says a refused key is unauthorized", async () => {
    const { port, access, ctl, fake } = connected();
    fake.rateLimitNext(1);
    const found = await port.find(
      { access, text: "Acme", kinds: ["company"], maxResults: 5 },
      ctl
    );
    expect(found).toHaveLength(1);
    await expect(
      port.find(
        {
          access: { ...access, accessToken: "wrong" },
          text: "Acme",
          kinds: ["company"],
          maxResults: 5,
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
  });
});
