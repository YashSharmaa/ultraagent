/**
 * A HubSpot company's fields are refused before anything is asked (the founders' answer F18,
 * decision C3F18, finding 170). The HubSpot link asks for the contacts and deals write scopes
 * and never the companies one, so a change on a company was asked about and then refused by
 * HubSpot with a 403: a question answered for nothing. Now the tool refuses it before the
 * question, and the port refuses it before any request. A note or a task on a company stays as
 * it was (asked, and sent): HubSpot governs those with the contacts write scope (ruling R11).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { ConnectorAbility } from "@core/ports/connector";
import type * as Connectors from "@db/services/connectors";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Read from "@agent/lib/google-workspace/read";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { hubspotCrmDefinition } from "@adapters/crm/hubspot/definition";
import { FakeHubspot } from "@tests/helpers/fake-hubspot";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  accounts: Partial<Record<string, readonly ConnectorAbility[]>>;
  /** Every call that reached their CRM, by ability. */
  calls: string[];
  /** The call, counted from 1, that fails with `failure` (LAH5). */
  failAt: number | undefined;
  failure: Error | undefined;
}
const world = vi.hoisted(
  (): World =>
    ({
      accounts: {},
      calls: [],
      failAt: undefined,
      failure: undefined,
    }) satisfies World
);

vi.mock("@db/services/connectors", async (importOriginal) => ({
  ...(await importOriginal<typeof Connectors>()),
  readConnectorAccount: (_userId: string, provider: string) => {
    const abilities = world.accounts[provider];
    return Promise.resolve(
      abilities === undefined
        ? undefined
        : { provider, status: "active", account: "work", abilities }
    );
  },
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  withConnectedAccount: (
    _ctx: Parameters<typeof Client.withConnectedAccount>[0],
    provider: string,
    _port: string,
    ability: string
  ) => {
    world.calls.push(`${provider} ${ability}`);
    if (world.calls.length === world.failAt && world.failure !== undefined) {
      return Promise.reject(world.failure);
    }
    return Promise.resolve({
      record: { kind: "company", id: "c1", name: "Acme", fields: [] },
      notes: [],
      id: "n1",
    });
  },
}));
// What a write hands back, as it is: the read wrapper's turn lookup is not this test's.
vi.mock("@agent/lib/google-workspace/read", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  asConnectorRead: (
    _ctx: Parameters<typeof Read.asConnectorRead>[0],
    text: string
  ) =>
    Promise.resolve(z.record(z.string(), z.unknown()).parse(JSON.parse(text))),
}));
// The question itself is the slot layer's, proved in its own tests: here it always asks.
vi.mock("@agent/lib/messaging/taint", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  slotApproval: () => ({
    request: () => Promise.resolve("user-approval"),
    prompt: () => "Okay to write this?",
  }),
}));
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  zoneFactsOf: () => Promise.resolve(undefined),
}));

const { crmUpdate } = await import("@agent/tools/crm");

afterEach(() => {
  world.accounts = {};
  world.calls = [];
  world.failAt = undefined;
  world.failure = undefined;
});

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

const tool = z
  .looseObject({
    request: z.custom<(context: never) => Promise<string | object>>(
      (value) => value instanceof Function
    ),
  })
  .parse(crmUpdate.approval);

async function asked(toolInput: JsonObject) {
  return tool.request(
    // SAFETY: this policy reads `session.auth`, `toolInput` and `callId`, and nothing else of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    { session: { auth }, toolInput, callId: "call-1" } as never
  );
}

const company = { kind: "company", id: "c1", crm: "hubspot" };
const allowed: readonly ConnectorAbility[] = [
  "crm.read",
  "crm.log",
  "crm.update",
];

describe("a HubSpot company's fields, refused before asking (F18)", () => {
  it("refuses a change on a HubSpot company before any question, with nothing read or written", async () => {
    world.accounts = { hubspot: allowed };
    const answer = await asked({
      ...company,
      changes: [{ field: "domain", value: "acme.example" }],
    });
    expect(
      z
        .object({ type: z.literal("denied"), reason: z.string() })
        .safeParse(answer).data?.reason ?? JSON.stringify(answer)
    ).toContain(
      "HubSpot doesn't let me change companies from here, so nothing was asked or written."
    );
    expect(world.calls).toEqual([]);
  });

  it("writes nothing for a company change that reaches execute anyway", async () => {
    world.accounts = { hubspot: allowed };
    const done = await crmUpdate.execute(
      {
        ...company,
        kind: "company",
        crm: "hubspot",
        changes: [{ field: "domain", value: "acme.example" }],
        tasks: [],
      },
      toolContextFor({ auth })
    );
    expect(done).toMatchObject({ written: false });
    expect(world.calls).toEqual([]);
  });

  it("still asks for a note on a HubSpot company, and for a change on a deal or contact (R11)", async () => {
    world.accounts = { hubspot: allowed };
    expect(await asked({ ...company, note: "Met the founders" })).toBe(
      "user-approval"
    );
    expect(
      await asked({
        kind: "deal",
        id: "d1",
        crm: "hubspot",
        changes: [{ field: "amount", value: "40" }],
      })
    ).toBe("user-approval");
    expect(
      await asked({
        kind: "contact",
        id: "p1",
        crm: "hubspot",
        changes: [{ field: "title", value: "CTO" }],
      })
    ).toBe("user-approval");
  });
});

describe("HubSpot's port refuses a company's fields before any request (F18)", () => {
  const env = {
    HUBSPOT_OAUTH_CLIENT_ID: "test-client-id",
    HUBSPOT_OAUTH_CLIENT_SECRET: ["test", "client", "secret"].join("-"),
  };

  it("makes no request for update on a company, and throws crm.kind_not_allowed", async () => {
    const fake = new FakeHubspot(
      {
        clientId: env.HUBSPOT_OAUTH_CLIENT_ID,
        clientSecret: env.HUBSPOT_OAUTH_CLIENT_SECRET,
      },
      {
        objects: [
          { id: "101", type: "companies", properties: { name: "Acme" } },
        ],
        links: [],
      }
    );
    const requests: string[] = [];
    const port = hubspotCrmDefinition.create({
      env,
      now: () => Date.parse("2026-11-19T03:00:00.000Z"),
      routeFor: () => ({ model: "none" }),
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        requests.push(`${request.method} ${new URL(request.url).pathname}`);
        return fake.handle(request);
      },
    });
    const ctl = { market: "us", signal: new AbortController().signal };
    const update = port.update(
      {
        access: { accessToken: "hubspot-made-up-token", provider: "hubspot" },
        record: { kind: "company", id: "101" },
        changes: [{ field: "domain", value: "acme.example" }],
      },
      ctl
    );
    await expect(update).rejects.toBeInstanceOf(PortError);
    await expect(update).rejects.toMatchObject({
      code: "crm.kind_not_allowed",
    });
    expect(requests).toEqual([]);
    expect(fake.object("companies", "101")?.properties).toEqual({
      name: "Acme",
    });
  });
});

// LAH5: a change, its note and its tasks are separate calls, each once. One that fails after another
// went leaves what went standing: the result says what was written, and never invites writing it,
// the note included, a second time.
describe("a write that went in part (LAH5)", () => {
  const deal = {
    kind: "deal",
    id: "d1",
    crm: "hubspot",
    changes: [{ field: "amount", value: "1200" }],
    note: "Spoke to Ana: they want the larger plan.",
    tasks: [{ subject: "Send the order form", due: "2026-12-10" }],
  } as const;

  it("a task whose answer was lost after the change and the note went: what went, and the rest may have", async () => {
    world.accounts = { hubspot: allowed };
    world.failAt = 3;
    world.failure = new PortError(
      "connector.outcome_unknown",
      "The answer to a call that acts was lost: it may have gone through.",
      { retryable: true }
    );
    const done = await crmUpdate.execute(
      { ...deal, changes: [...deal.changes], tasks: [...deal.tasks] },
      toolContextFor({ auth })
    );
    expect(world.calls).toEqual([
      "hubspot crm.update",
      "hubspot crm.log",
      "hubspot crm.log",
    ]);
    expect(done).toMatchObject({
      written: "in part",
      noteLogged: true,
      tasksAdded: 0,
      rest: "may_have_gone",
      note: "Part of this was written: say in one line what was, from this result only. The rest may also have gone through: never write any of it again unless they ask after hearing this.",
    });
  });

  it("a task refused after the change and the note went: what went, and the rest did not", async () => {
    world.accounts = { hubspot: allowed };
    world.failAt = 3;
    world.failure = new PortError("connector.invalid", "Refused.");
    const done = await crmUpdate.execute(
      { ...deal, changes: [...deal.changes], tasks: [...deal.tasks] },
      toolContextFor({ auth })
    );
    expect(done).toMatchObject({
      written: "in part",
      noteLogged: true,
      rest: "not_done",
    });
  });

  it("a first step that fails leaves its failure as it is: nothing went", async () => {
    world.accounts = { hubspot: allowed };
    world.failAt = 1;
    world.failure = new PortError("connector.invalid", "Refused.");
    await expect(
      crmUpdate.execute(
        { ...deal, changes: [...deal.changes], tasks: [...deal.tasks] },
        toolContextFor({ auth })
      )
    ).rejects.toBe(world.failure);
    expect(world.calls).toEqual(["hubspot crm.update"]);
  });
});
