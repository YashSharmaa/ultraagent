/**
 * Errands with businesses, in the person's own chat (agents round 2, s2; AGR-s2-1 to AGR-s2-3,
 * AGR-s2-5). A business's own AI agent is looked for first, its
 * card verified on its own origin, else the card its UCP profile names on that domain; a quote
 * errand asks at least three businesses and shows nothing until three were asked and two quoted,
 * then every quote side by side, never one alone; a refund goes to the business's agent first with
 * its email kept as the fallback in the same errand, which comes next when the agent cannot help;
 * nothing is sent by the errand itself, and each route's send moves its one status. A table's
 * booking asks the place's own agent first, as the one question agent_ask asks, and goes on to the
 * next route once that agent was asked. None of it answers in a group, for a worker, or where a
 * switch is off. On real SQL; the gate, the peers' cards and profiles are stood in for at their
 * owning modules. Made-up names and domains.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type * as Buyer from "@agent/lib/commerce/buyer";
import type * as Fields from "@agent/lib/decisions/fields";
import type * as Trace from "@agent/lib/messaging/trace";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { verification } from "@db/schema/auth";
import type { CommerceProfile, VerifiedPeer } from "@core/ports/agent-peers";
import { PortError } from "@core/ports/common";
import { toolContextFor } from "@tests/helpers/tool-context";

interface World {
  database: object | undefined;
  features: Set<string>;
  /** The domains a card verifies at. */
  cards: Set<string>;
  /** The UCP profile each domain serves. */
  profiles: Map<string, CommerceProfile>;
  /** Every domain a card was read at, and a profile. */
  found: string[];
  profiled: string[];
}

const world = vi.hoisted((): World => ({
  database: undefined,
  features: new Set(),
  cards: new Set(),
  profiles: new Map(),
  found: [],
  profiled: [],
}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return world.database;
  },
}));
vi.mock("@agent/lib/commerce/buyer", async (importOriginal) => ({
  ...(await importOriginal<typeof Buyer>()),
  featureOn: (_market: string, feature: string) => world.features.has(feature),
}));
vi.mock("@agent/lib/decisions/fields", async (importOriginal) => ({
  ...(await importOriginal<typeof Fields>()),
  readBookingFields: () => Promise.resolve(),
}));
const key = { kid: "k1", x: "x".repeat(43) };
const cardAt = (domain: string): VerifiedPeer => ({
  domain,
  name: "A business's agent",
  endpoint: `https://${domain}/a2a`,
  binding: "HTTP+JSON",
  version: "1.0",
  skills: [],
  signedWith: key,
  keys: [key],
});
vi.mock("@compose/production", () => ({
  agentIdentity: () => undefined,
  productionComposition: {
    stackFor: () => ({
      // The gate serves the person for each switch the test turns on, as them.
      authorize: (action: { readonly features?: readonly string[] }) =>
        Promise.resolve({
          outcome: (action.features ?? []).every((feature) =>
            world.features.has(feature)
          )
            ? "allow"
            : "deny",
        }),
      agentPeers: {
        find: (request: { readonly domain: string }) => {
          world.found.push(request.domain);
          return world.cards.has(request.domain)
            ? Promise.resolve(cardAt(request.domain))
            : Promise.reject(new PortError("agent_peers.not_found", "none"));
        },
        profile: (request: { readonly domain: string }) => {
          world.profiled.push(request.domain);
          const profile = world.profiles.get(request.domain);
          return profile
            ? Promise.resolve(profile)
            : Promise.reject(new PortError("agent_peers.not_found", "none"));
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<typeof Trace>()),
  auditLater: () => undefined,
  logFailure: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
world.database = database;

const { businessErrandTool } = await import("@agent/tools/business_errand");
const { businessAgentAt, noteBusinessSent } =
  await import("@agent/lib/a2a/business");
const { manageTable } = await import("@agent/tools/reservations");

function persons(inGroup = false, turnKey = "turn-1") {
  return {
    current: messagingAuth({
      userId: "owner",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "au",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      inGroup,
    }),
    initiator: null,
  };
}

const own = () => toolContextFor({ auth: persons(), callId: "call-1" });

const errandSchema = z.looseObject({
  found: z.literal(true),
  errand: z.string(),
  status: z.string(),
  note: z.string(),
  send: z
    .array(
      z.looseObject({
        route: z.enum(["agent", "email"]),
        to: z.string(),
        words: z.string().optional(),
        subject: z.string().optional(),
        body: z.string().optional(),
      })
    )
    .optional(),
  quotes: z
    .array(z.looseObject({ from: z.string(), amount: z.string().optional() }))
    .optional(),
});
const refusal = z.looseObject({ found: z.literal(false), note: z.string() });

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  await database.delete(verification);
  world.features = new Set([
    "a2aOutbound",
    "agentEmail",
    "businessAgents",
    "reservations",
  ]);
  world.cards = new Set();
  world.profiles = new Map();
  world.found = [];
  world.profiled = [];
});

describe("a business's own agent, looked for first (AGR-s2-1)", () => {
  it("is its own card where one verifies, else the card its UCP profile names on its own domain", async () => {
    world.cards.add("plumb.example");
    expect(await businessAgentAt(own(), "https://www.plumb.example/x")).toEqual(
      { domain: "plumb.example", via: "card" }
    );
    world.cards = new Set(["agents.shop.example"]);
    world.profiles.set("shop.example", {
      domain: "shop.example",
      version: "2026-04-08",
      services: ["dev.ucp.shopping"],
      capabilities: ["dev.ucp.shopping.checkout"],
      agentHosts: ["agents.shop.example"],
    });
    expect(await businessAgentAt(own(), "help@shop.example")).toEqual({
      domain: "agents.shop.example",
      via: "ucp",
    });
    // Neither: nothing, after looking at the domain named and nowhere else.
    world.found = [];
    expect(await businessAgentAt(own(), "nobody.example")).toBe(undefined);
    expect(world.found).toEqual(["nobody.example"]);
  });

  it("looks for nobody where finding agents is off, in a group, or at what is not a domain", async () => {
    world.cards.add("plumb.example");
    world.features.delete("a2aOutbound");
    expect(await businessAgentAt(own(), "plumb.example")).toBe(undefined);
    world.features.add("a2aOutbound");
    expect(
      await businessAgentAt(
        toolContextFor({ auth: persons(true), callId: "g" }),
        "plumb.example"
      )
    ).toBe(undefined);
    expect(await businessAgentAt(own(), "localhost")).toBe(undefined);
    expect(world.found).toEqual([]);
  });
});

describe("quotes from at least three, shown at least two at a time (AGR-s2-2, rule 3)", () => {
  it("refuses fewer than three businesses, and fewer than three that can be reached", async () => {
    expect(
      refusal.parse(
        await businessErrandTool.execute(
          {
            kind: "quote",
            what: "fixing the geyser this week",
            at: ["a.example", "b@b.example"],
          },
          own()
        )
      ).note
    ).toContain("at least 3 businesses");
    world.cards.add("a.example");
    expect(
      refusal.parse(
        await businessErrandTool.execute(
          {
            kind: "quote",
            what: "fixing the geyser this week",
            at: ["a.example", "b@b.example", "c.example"],
          },
          own()
        )
      ).note
    ).toContain("Only 2 of these can be asked");
    expect(await database.select().from(verification)).toEqual([]);
  });

  it("asks each by its own agent or email, shows nothing until three were asked and two quoted, then both side by side", async () => {
    world.cards = new Set(["a.example", "c.example"]);
    const started = errandSchema.parse(
      await businessErrandTool.execute(
        {
          kind: "quote",
          what: "fixing the geyser this week",
          at: ["a.example", "b@b.example", "c.example"],
        },
        own()
      )
    );
    expect(started.send?.map((one) => [one.route, one.to])).toEqual([
      ["agent", "a.example"],
      ["email", "b@b.example"],
      ["agent", "c.example"],
    ]);
    // The words are the person's own ask, and nothing else of theirs.
    expect(started.send?.[0]?.words).toContain(
      "a quote for: fixing the geyser this week"
    );
    expect(started.send?.[1]?.subject).toBe("A quote request");
    expect(started.status).toContain("0 of 3 businesses asked");
    expect(started.quotes).toBe(undefined);

    // Two sends went and one quoted: still no quote shown, since three were not asked yet.
    await noteBusinessSent({
      userId: "owner",
      route: "agent",
      target: "a.example",
      peerState: "completed",
    });
    await noteBusinessSent({
      userId: "owner",
      route: "email",
      target: "b@b.example",
    });
    const call = {
      kind: "quote" as const,
      errand: started.errand,
    };
    const oneQuote = errandSchema.parse(
      await businessErrandTool.execute(
        {
          ...call,
          from: "a.example",
          heard: "quoted",
          amount_minor: 450_000,
          currency: "INR",
        },
        own()
      )
    );
    expect(oneQuote.quotes).toBe(undefined);
    expect(oneQuote.note).toContain("send to 1 more first");

    // The third is asked, and the email one quotes: two shown, cheapest first.
    await noteBusinessSent({
      userId: "owner",
      route: "agent",
      target: "c.example",
      peerState: "working",
    });
    const shown = errandSchema.parse(
      await businessErrandTool.execute(
        {
          ...call,
          from: "b@b.example",
          heard: "quoted",
          amount_minor: 380_000,
          currency: "INR",
        },
        own()
      )
    );
    expect(shown.quotes?.map((quote) => quote.from)).toEqual([
      "b@b.example",
      "a.example",
    ]);
    expect(shown.quotes?.[0]?.amount).toContain("3,800");
    expect(shown.note).toContain("never only one");
    expect(shown.status).toContain("3 of 3 businesses asked, 2 quoted");
  });

  it("never shows one quote alone, even once every other business said no", async () => {
    world.cards = new Set(["a.example", "b.example", "c.example"]);
    const started = errandSchema.parse(
      await businessErrandTool.execute(
        {
          kind: "quote",
          what: "a deep clean",
          at: ["a.example", "b.example", "c.example"],
        },
        own()
      )
    );
    for (const target of ["a.example", "b.example", "c.example"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One send at a time, as the person says yes.
      await noteBusinessSent({
        userId: "owner",
        route: "agent",
        target,
        peerState: target === "a.example" ? "completed" : "rejected",
      });
    }
    const after = errandSchema.parse(
      await businessErrandTool.execute(
        {
          kind: "quote",
          errand: started.errand,
          from: "a.example",
          heard: "quoted",
          amount_minor: 9000,
          currency: "AUD",
        },
        own()
      )
    );
    expect(after.quotes).toBe(undefined);
    expect(after.note).toContain("Only 1 of the businesses asked quoted");
  });

  it("counts one business once, whether named by its site, its www name or an address there", async () => {
    world.cards = new Set(["acme.example"]);
    // The cold check's probe: one business three ways was three sends and two quotes "side by side".
    expect(
      refusal.parse(
        await businessErrandTool.execute(
          {
            kind: "quote",
            what: "fixing the geyser",
            at: ["acme.example", "www.acme.example", "sales@acme.example"],
          },
          own()
        )
      ).note
    ).toContain("Only 1 of these can be asked");
    expect(await database.select().from(verification)).toEqual([]);

    world.cards = new Set(["acme.example", "b.example", "c.example"]);
    const started = errandSchema.parse(
      await businessErrandTool.execute(
        {
          kind: "quote",
          what: "fixing the geyser",
          at: [
            "https://www.acme.example/quote",
            "sales@acme.example",
            "b.example",
            "c.example",
          ],
        },
        own()
      )
    );
    // Its address is kept behind its agent, never asked as one more business.
    expect(started.send?.map((one) => [one.route, one.to])).toEqual([
      ["agent", "acme.example"],
      ["agent", "b.example"],
      ["agent", "c.example"],
    ]);
    expect(started.status).toContain("0 of 3 businesses asked");

    // An address there added later is the same business, not a fourth; another business is.
    world.cards.add("d.example");
    const added = errandSchema.parse(
      await businessErrandTool.execute(
        {
          kind: "quote",
          errand: started.errand,
          at: ["info@acme.example", "d.example"],
        },
        own()
      )
    );
    expect(added.send?.map((one) => one.to)).toEqual([
      "acme.example",
      "b.example",
      "c.example",
      "d.example",
    ]);
    expect(added.status).toContain("0 of 4 businesses asked");
  });

  it("counts two people's addresses at an open mailbox as two businesses", async () => {
    world.cards = new Set(["c.example"]);
    const started = errandSchema.parse(
      await businessErrandTool.execute(
        {
          kind: "quote",
          what: "a new hot water tank",
          at: ["joe.plumbing@gmail.com", "ann.fixes@gmail.com", "c.example"],
        },
        own()
      )
    );
    expect(started.send?.map((one) => [one.route, one.to])).toEqual([
      ["email", "joe.plumbing@gmail.com"],
      ["email", "ann.fixes@gmail.com"],
      ["agent", "c.example"],
    ]);
  });

  it("takes no answer from a business that was never sent the ask", async () => {
    world.cards = new Set(["a.example", "b.example", "c.example"]);
    const started = errandSchema.parse(
      await businessErrandTool.execute(
        {
          kind: "quote",
          what: "a deep clean",
          at: ["a.example", "b.example", "c.example"],
        },
        own()
      )
    );
    // The cold check's second probe: answers recorded for three businesses nothing was sent to.
    for (const [from, heard, amount] of [
      ["a.example", "quoted", 100],
      ["b.example", "quoted", 200],
      ["c.example", "declined", undefined],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One answer at a time, as the model records them.
      const refused = await businessErrandTool.execute(
        {
          kind: "quote",
          errand: started.errand,
          from,
          heard,
          amount_minor: amount,
          currency: amount === undefined ? undefined : "AUD",
        },
        own()
      );
      expect(refusal.parse(refused).note).toContain("Nothing was sent");
    }
    const now = errandSchema.parse(
      await businessErrandTool.execute(
        { kind: "quote", errand: started.errand },
        own()
      )
    );
    expect(now.quotes).toBe(undefined);
    expect(now.status).toContain("0 of 3 businesses asked, 0 quoted");
    expect(now.send).toHaveLength(3);

    // A refund's agent never asked: its "no" is refused, and the email stays the fallback.
    world.cards.add("shop.example");
    const refund = errandSchema.parse(
      await businessErrandTool.execute(
        { kind: "refund", what: "order 4471", at: ["help@shop.example"] },
        own()
      )
    );
    expect(
      refusal.parse(
        await businessErrandTool.execute(
          {
            kind: "refund",
            errand: refund.errand,
            from: "shop.example",
            heard: "declined",
          },
          own()
        )
      ).note
    ).toContain("Nothing was sent");
    const still = errandSchema.parse(
      await businessErrandTool.execute(
        { kind: "refund", errand: refund.errand },
        own()
      )
    );
    expect(still.send).toEqual([
      expect.objectContaining({ route: "agent", to: "shop.example" }),
    ]);
  });
});

describe("a refund through the business's agent, with its email next in the same errand (AGR-s2-3)", () => {
  it("asks its agent first, keeps the email as the fallback, and moves to it when the agent can't help", async () => {
    world.cards.add("shop.example");
    const started = errandSchema.parse(
      await businessErrandTool.execute(
        {
          kind: "refund",
          what: "the broken blender, order 4471",
          at: ["help@shop.example"],
        },
        own()
      )
    );
    expect(started.send).toEqual([
      expect.objectContaining({ route: "agent", to: "shop.example" }),
    ]);
    expect(started.status).toBe(
      "A refund for the broken blender, order 4471: ready to send, nothing sent yet, through its AI agent at shop.example. If that doesn't work, email to help@shop.example is next."
    );
    // The agent declines: the same errand says the email is next.
    const moved = await noteBusinessSent({
      userId: "owner",
      route: "agent",
      target: "shop.example",
      peerState: "rejected",
    });
    expect(moved).toMatchObject({
      errand: started.errand,
      fallbackNext: "help@shop.example",
    });
    const fallback = errandSchema.parse(
      await businessErrandTool.execute(
        {
          kind: "refund",
          errand: started.errand,
          from: "shop.example",
          heard: "declined",
        },
        own()
      )
    );
    expect(fallback.errand).toBe(started.errand);
    expect(fallback.send).toEqual([
      expect.objectContaining({
        route: "email",
        to: "help@shop.example",
        subject: "A refund request",
      }),
    ]);
    expect(fallback.send?.[0]?.body).toContain(
      "a refund for: the broken blender, order 4471"
    );
    // The email goes: the one status says so.
    const sent = await noteBusinessSent({
      userId: "owner",
      route: "email",
      target: "help@shop.example",
    });
    expect(sent?.status).toBe(
      "A refund for the broken blender, order 4471: asked, waiting for an answer, by email to help@shop.example."
    );
    expect(
      await database
        .select()
        .from(verification)
        .then((rows) =>
          rows.filter((row) => row.identifier.startsWith("a2a:biz:"))
        )
    ).toHaveLength(1);
  });

  it("asks for a support email where the business has no agent and none was given", async () => {
    expect(
      refusal.parse(
        await businessErrandTool.execute(
          { kind: "cancel", what: "my gym membership", at: ["gym.example"] },
          own()
        )
      ).note
    ).toContain("support email");
  });

  it("answers nobody in a group, for another's errand, or where the switch is off", async () => {
    world.cards.add("shop.example");
    const ask = {
      kind: "order" as const,
      what: "order 99",
      at: ["shop.example"],
    };
    expect(
      await businessErrandTool.execute(
        ask,
        toolContextFor({ auth: persons(true), callId: "g" })
      )
    ).toMatchObject({ found: false });
    world.features.delete("businessAgents");
    expect(await businessErrandTool.execute(ask, own())).toMatchObject({
      found: false,
    });
    world.features.add("businessAgents");
    expect(
      await businessErrandTool.execute(
        { kind: "order", errand: "00000000-0000-4000-8000-000000000000" },
        own()
      )
    ).toMatchObject({ found: false });
    expect(world.found).toEqual([]);
  });
});

describe("a table, asked of the place's own agent first (AGR-s2-1)", () => {
  const gate = () => {
    const approval = manageTable.approval;
    if (!approval || !("request" in approval)) {
      throw new Error("manage_table has no question.");
    }
    return approval;
  };
  const book = {
    action: "book" as const,
    venue: "Thai Garden",
    at: "2026-11-27T20:00",
    party_size: 4,
    venue_page: "https://thaigarden.example/book",
    time_zone: "Australia/Sydney",
    guest_given_name: "Sam",
  };
  const asked = (callId: string, turnKey = "turn-1") =>
    gate().request(
      // SAFETY: the policy reads `session`, `toolInput` and `callId`, and nothing else of it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
      {
        session: { auth: persons(false, turnKey) },
        toolInput: book,
        callId,
      } as never
    );

  it("turns the booking to agent_ask with the exact words, books nothing and asks nothing here", async () => {
    world.cards.add("thaigarden.example");
    const first = z
      .looseObject({ type: z.literal("denied"), reason: z.string() })
      .parse(await asked("t-1"));
    expect(first.reason).toContain(
      'Call agent_ask with recipient "thaigarden.example"'
    );
    expect(first.reason).toContain(
      "Could you book a table at Thai Garden for 4 people on"
    );
    expect(first.reason).toContain("under the name Sam");
    // Never a limit or a deposit they would accept: any money is asked of them first.
    expect(first.reason).toContain(
      "please tell me the amount first and book nothing until they agree"
    );
    expect(first.reason).toContain("Status: Booking Thai Garden");
    // Asked again before the agent was messaged: the same answer, and one errand.
    expect(await asked("t-2")).toMatchObject({ type: "denied" });
    const errands = (await database.select().from(verification)).filter((row) =>
      row.identifier.startsWith("a2a:biz:")
    );
    expect(errands).toHaveLength(1);
  });

  it("goes on to the next route once that agent was asked, or failed, for this table", async () => {
    world.cards.add("thaigarden.example");
    await asked("t-3");
    await noteBusinessSent({
      userId: "owner",
      route: "agent",
      target: "thaigarden.example",
      peerState: "failed",
    });
    expect(await asked("t-4")).not.toMatchObject({ type: "denied" });
  });

  it("asks as before on their next message when the place's agent was never asked, so a no to it is no dead end", async () => {
    world.cards.add("thaigarden.example");
    // The cold check's dead end: once turned to agent_ask, every later call was turned again.
    expect(await asked("t-7")).toMatchObject({ type: "denied" });
    // The same turn: still the agent first, so the model cannot skip it by calling again.
    expect(await asked("t-8")).toMatchObject({ type: "denied" });
    // Their next message (they would rather not message its agent): manage_table's own question.
    const later = await asked("t-9", "turn-2");
    expect(later).not.toMatchObject({ type: "denied" });
    expect(await asked("t-10", "turn-3")).not.toMatchObject({
      type: "denied",
    });
    // Still one errand, and the agent was never sent anything.
    const errands = (await database.select().from(verification)).filter((row) =>
      row.identifier.startsWith("a2a:biz:")
    );
    expect(errands).toHaveLength(1);
  });

  it("asks as before where the place has no agent, or the switch is off", async () => {
    expect(await asked("t-5")).not.toMatchObject({ type: "denied" });
    world.cards.add("thaigarden.example");
    world.features.delete("businessAgents");
    expect(await asked("t-6")).not.toMatchObject({ type: "denied" });
  });
});
