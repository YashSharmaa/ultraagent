/**
 * The CRM a write's question names is the one the write goes to (B2BX2). The question names the
 * record as the CRM names it, read under the call's own id; when that read failed or ran out of
 * time, the question fell back to "HubSpot" while the write went to the CRM they have, such as
 * Salesforce. Now the CRM comes from their own rows whatever the read does, and when even that
 * cannot say, the question says "CRM" and names no vendor.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import type { ConnectorAbility } from "@core/ports/connector";
import type * as Connectors from "@db/services/connectors";
import type * as Client from "@agent/lib/google-workspace/client";
import { messagingAuth } from "@agent/lib/messaging/attributes";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  accounts: Partial<Record<string, readonly ConnectorAbility[]>>;
  /** How their CRM answers a read: by name, with an error, or never. */
  read: "answers" | "fails" | "hangs";
  /** Whether their rows can be read at all. */
  rows: "read" | "fail";
}
const world = vi.hoisted(
  (): World => ({ accounts: {}, read: "answers", rows: "read" }) satisfies World
);

vi.mock("@db/services/connectors", async (importOriginal) => ({
  ...(await importOriginal<typeof Connectors>()),
  readConnectorAccount: (_userId: string, provider: string) => {
    if (world.rows === "fail") {
      return Promise.reject(new Error("the database is away"));
    }
    const abilities = world.accounts[provider];
    return Promise.resolve(
      abilities === undefined
        ? undefined
        : { provider, status: "active", account: "primary", abilities }
    );
  },
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  withConnectedAccount: () => {
    if (world.read === "fails") {
      return Promise.reject(new Error("REQUEST_LIMIT_EXCEEDED"));
    }
    if (world.read === "hangs") return new Promise(() => undefined);
    return Promise.resolve({
      record: { kind: "deal", id: "d1", name: "Acme renewal", fields: [] },
      notes: [],
    });
  },
}));
// The slot layer's own decision is proved in its tests: here it asks, in the tool's own words.
vi.mock("@agent/lib/messaging/taint", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  slotApproval: (
    _tool: string,
    asking: { readonly ask: (input: never, notes: string) => string }
  ) => ({
    request: () => Promise.resolve("user-approval"),
    prompt: ({ input }: { readonly input: never }) => asking.ask(input, ""),
  }),
}));
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  zoneFactsOf: () => Promise.resolve(undefined),
}));

const { crmCreateContact, crmUpdate } = await import("@agent/tools/crm");

afterEach(() => {
  world.accounts = {};
  world.read = "answers";
  world.rows = "read";
  vi.useRealTimers();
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

const policySchema = z.looseObject({
  request: z.custom<(call: never) => Promise<string | object>>(
    (value) => value instanceof Function
  ),
  prompt: z.custom<(call: never) => string>(
    (value) => value instanceof Function
  ),
});

/** The question a call gets, asked and then worded as the framework does, under one id. */
async function questionOf(
  policy: z.infer<typeof policySchema>,
  toolInput: JsonObject,
  callId: string,
  wait?: () => Promise<void>
) {
  const call = { session: { auth }, toolInput, callId };
  // SAFETY: the policies read `session.auth`, `toolInput` and `callId`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
  const asking = policy.request(call as never);
  await wait?.();
  expect(await asking).toBe("user-approval");
  // SAFETY: as above, with the input the framework hands the prompt.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a prompt reads.
  return policy.prompt({ callId, input: toolInput } as never);
}

const updatePolicy = policySchema.parse(crmUpdate.approval);
const contactPolicy = policySchema.parse(crmCreateContact.approval);

const allowed: readonly ConnectorAbility[] = [
  "crm.read",
  "crm.log",
  "crm.update",
];
const dealChange = {
  kind: "deal",
  id: "d1",
  changes: [{ field: "amount", value: "40000" }],
  tasks: [],
};

describe("crm-update's question names the CRM the write goes to (B2BX2)", () => {
  it("names the record and Salesforce when the read answers", async () => {
    world.accounts = { salesforce: allowed };
    const question = await questionOf(updatePolicy, dealChange, "c-1");
    expect(question).toContain('the Salesforce deal "Acme renewal"');
  });

  it("names Salesforce, never HubSpot, when Salesforce refuses the read", async () => {
    world.accounts = { salesforce: allowed };
    world.read = "fails";
    const question = await questionOf(updatePolicy, dealChange, "c-2");
    expect(question).toContain("that Salesforce deal");
    expect(question).not.toContain("HubSpot");
  });

  it("names Salesforce, never HubSpot, when the read runs out of time", async () => {
    vi.useFakeTimers();
    world.accounts = { salesforce: allowed };
    world.read = "hangs";
    const question = await questionOf(
      updatePolicy,
      dealChange,
      "c-3",
      async () => {
        await vi.advanceTimersByTimeAsync(6000);
      }
    );
    expect(question).toContain("that Salesforce deal");
    expect(question).not.toContain("HubSpot");
  });

  it("names no vendor when even their rows cannot be read", async () => {
    world.rows = "fail";
    const question = await questionOf(updatePolicy, dealChange, "c-4");
    expect(question).toContain("that CRM deal");
    expect(question).not.toContain("HubSpot");
  });
});

describe("crm-create-contact's question names the CRM the contact goes to (B2BX2)", () => {
  it("names Salesforce when that is the CRM they have", async () => {
    world.accounts = { salesforce: allowed };
    const question = await questionOf(
      contactPolicy,
      { firstName: "Neha" },
      "c-5"
    );
    expect(question).toContain("add a new contact to your Salesforce?");
  });

  it("names no vendor when their rows cannot be read", async () => {
    world.rows = "fail";
    const question = await questionOf(
      contactPolicy,
      { firstName: "Neha" },
      "c-6"
    );
    expect(question).toContain("add a new contact to your CRM?");
    expect(question).not.toContain("HubSpot");
  });
});
