/**
 * The investor desk's two questions that were asked for nothing (F82, decision CWK2 and CWK3).
 *
 * - Affinity takes a note and nothing more from here (IV3). A call that also changed a field or
 *   added a task asked its question first and was refused after the yes. It is now refused before
 *   anything is asked, with nothing read or written, and so is an ability their link has not
 *   allowed; a call the CRM can take asks exactly as before.
 * - A link typed in the same message is theirs. The LP note's news items are `{ line, url }`, and
 *   the line a model wrote beside the link was judged as an address nobody typed, so the very link
 *   they had just typed was asked about again. Read here through the tools table's own row.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import type { JsonObject } from "@core/control-plane/types";
import type { ConnectorAbility } from "@core/ports/connector";
import { judgeCall, slotValuesOf } from "@core/safety/provenance";
import type { SlotEvidence } from "@core/safety/provenance";
import type * as Connectors from "@db/services/connectors";
import type * as Client from "@agent/lib/google-workspace/client";
import { messagingAuth } from "@agent/lib/messaging/attributes";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  /** Their CRM rows, by provider, with what each link allowed. */
  accounts: Partial<Record<string, readonly ConnectorAbility[]>>;
  /** Every call that reached their CRM, by ability. */
  calls: string[];
}
const world = vi.hoisted(
  (): World => ({ accounts: {}, calls: [] }) satisfies World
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
    return Promise.resolve({
      record: { kind: "company", id: "c1", name: "Acme", fields: [] },
      notes: [],
    });
  },
}));
// The question itself is the slot layer's, proved in its own tests: here it always asks.
vi.mock("@agent/lib/messaging/taint", () => ({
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

/** The update's approval, as the framework holds it. */
const approval = z
  .looseObject({
    request: z.custom<(context: never) => Promise<string | object>>(
      (value) => value instanceof Function
    ),
  })
  .parse(crmUpdate.approval);

/** What the approval answers before any question: a yes to ask, or a refusal and its reason. */
async function asked(toolInput: JsonObject) {
  const answer = await approval.request(
    // SAFETY: this policy reads `session.auth`, `toolInput` and `callId`, and nothing else of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    { session: { auth }, toolInput, callId: "call-1" } as never
  );
  return answer;
}

/** Why it was refused before anything was asked, or undefined where it was not. */
async function refusedFor(toolInput: JsonObject) {
  const denied = z
    .object({ type: z.literal("denied"), reason: z.string() })
    .safeParse(await asked(toolInput));
  return denied.success ? denied.data.reason : undefined;
}

const deal = { kind: "deal", id: "d1" };

describe("Affinity's scope, checked before asking (F82)", () => {
  it("refuses a field change or a task on Affinity before any question, with nothing read or written", async () => {
    world.accounts = { affinity: ["crm.read", "crm.log"] };
    for (const call of [
      { ...deal, crm: "affinity", changes: [{ field: "stage", value: "IC" }] },
      {
        ...deal,
        crm: "affinity",
        note: "Met the founders",
        tasks: [{ subject: "Send memo", due: "2026-11-20T10:00:00+05:30" }],
      },
      // Their only CRM, not named: the same.
      { ...deal, changes: [{ field: "stage", value: "IC" }] },
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each call in turn.
      expect(await refusedFor(call)).toContain(
        "Affinity takes a note and nothing more"
      );
    }
    expect(world.calls).toEqual([]);
  });

  it("refuses before asking where their link has not allowed the ability, and names it", async () => {
    world.accounts = { affinity: ["crm.read"] };
    expect(
      await refusedFor({ ...deal, crm: "affinity", note: "Met the founders" })
    ).toContain("does not allow crm.log");
    world.accounts = { hubspot: ["crm.read", "crm.log"] };
    expect(
      await refusedFor({
        ...deal,
        crm: "hubspot",
        changes: [{ field: "amount", value: "40" }],
      })
    ).toContain("does not allow crm.update");
    expect(world.calls).toEqual([]);
  });

  it("asks as before for what the CRM can take: a note on Affinity, a change on HubSpot", async () => {
    world.accounts = { affinity: ["crm.read", "crm.log"] };
    expect(
      await asked({ ...deal, crm: "affinity", note: "Met the founders" })
    ).toBe("user-approval");
    world.accounts = { hubspot: ["crm.read", "crm.log", "crm.update"] };
    expect(
      await asked({
        ...deal,
        crm: "hubspot",
        changes: [{ field: "amount", value: "40" }],
      })
    ).toBe("user-approval");
  });
});

/** A session that has read a page, and what they typed since. */
function evidence(own: string): SlotEvidence {
  return {
    own,
    alsoTheirs: "",
    read: {
      forwarded: "",
      heard: "",
      inRead: () => false,
      unseen: false,
    },
    inAddressRead: () => false,
    wholeAddressRead: () => false,
    saidYes: () => false,
    issued: () => false,
    inTheirRecords: () => false,
    wroteWhatWasRead: () => false,
    listed: () => false,
    hostVouched: () => false,
    hostHeardOf: () => false,
    now: Date.parse("2026-11-15T10:00:00+05:30"),
    zone: undefined,
  };
}

describe("a link typed in the same message, trusted (F82)", () => {
  const slots = toolEntryOf(controlPlane, "lp-note-draft")?.slots ?? {};
  const typed =
    "put https://techcrunch.com/2026/11/acme-series-b in the Q3 LP note";

  it("asks nothing about the link they typed, with a line beside it", () => {
    const values = slotValuesOf(slots, {
      quarter: "Q3 2026",
      news: [
        {
          line: "Acme raised its Series B",
          url: "https://techcrunch.com/2026/11/acme-series-b",
        },
      ],
    });
    expect(judgeCall({ values, evidence: evidence(typed) })).toEqual([]);
  });

  it("still asks about a link they did not type", () => {
    const values = slotValuesOf(slots, {
      quarter: "Q3 2026",
      news: [
        {
          line: "Acme raised its Series B",
          url: "https://evil.example/collect?d=lp-list",
        },
      ],
    });
    expect(judgeCall({ values, evidence: evidence(typed) })).toEqual([
      expect.objectContaining({ slot: "url" }),
    ]);
  });
});
