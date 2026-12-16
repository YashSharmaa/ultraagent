/**
 * The tools a model has for a person's rights, as the framework gets them. What each may do is a
 * property of the tool and not of anything the model decides, so these read the definitions, ask
 * their own approvals on real SQL, and run them. Everything said goes through a faked door and
 * is looked at there. The false-ledger and false-claim path on a real server is in the e2e.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import type * as EveTools from "eve/tools";
import type { ToolContext } from "eve/tools";
import type { Approval } from "eve/tools/approval";
import { z } from "zod";
import * as Database from "@db";
import controlPlane from "@config/control-plane";
import type { JsonObject } from "@core/control-plane/types";
import type { ConversationRef } from "@core/ports/channel";
import { auditEvents } from "@db/schema/audit";
import {
  channelOnboarding,
  conversationMessages,
  conversationTurns,
  memoryDocuments,
} from "@db/schema/messaging";
import { consentRecords, exportLinks, rightsRequests } from "@db/schema/rights";
import { scheduledAgentJobs } from "@db/schema/schedules";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  readConversationTurn,
  storeInboundMessage,
  turnDeliveryState,
} from "@db/services/messaging";
import { recordToolNames } from "@core/rights/record-tools";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { notePageRead } from "@agent/lib/messaging/taint";
import { asksToEraseEverything } from "@agent/lib/rights/door";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";
import { messageCount } from "@tests/helpers/outbound-count";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

interface FarSide {
  readonly said: string[];
  landing: boolean;
  readonly ledger: { type: string; subject?: string; traceId?: string }[];
  /** What a reply sent on the turn's own channel said, bubble by bubble, where a case gives one. */
  readonly sent: string[];
  channel: boolean;
}

const far = vi.hoisted((): FarSide => ({
  said: [],
  landing: true,
  ledger: [],
  sent: [],
  channel: false,
}));

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));

vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (_conversation: ConversationRef, text: string) => {
        far.said.push(text);
        return Promise.resolve(
          far.landing
            ? [{ mode: "native", id: `sent-${String(far.said.length)}` }]
            : [{ mode: "blocked", reason: "down" }]
        );
      },
    }),
}));

vi.mock("@compose/production", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    ledger: {
      record: (event: { type: string; subject?: string; traceId?: string }) => {
        far.ledger.push(event);
        return Promise.resolve(true);
      },
      require: (event: {
        type: string;
        subject?: string;
        traceId?: string;
      }) => {
        far.ledger.push(event);
        return Promise.resolve();
      },
    },
    telemetry: {
      newTraceId: () => "0".repeat(32),
      span: () => undefined,
      metric: () => undefined,
    },
    world: () => Promise.resolve({}),
    // A case that sends a model's reply gives the turn a channel that takes every bubble.
    stackFor: () =>
      far.channel
        ? {
            channel: {
              capabilities: {},
              stopWorking: () => Promise.resolve(),
              say: (
                _conversation: ConversationRef,
                bubbles: readonly { readonly text: string }[]
              ) => {
                far.sent.push(...bubbles.map(({ text }) => text));
                return Promise.resolve(
                  bubbles.map((_, index) => ({
                    mode: "native",
                    id: `reply-${String(far.sent.length)}-${String(index)}`,
                  }))
                );
              },
            },
          }
        : {},
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));

// Whether their words ask for the whole erase is read by the decision model (LPA5), proved in
// `erase-scope.test.ts`. Here they always do, so the rest of what the erase does is what is read.
vi.mock("@agent/lib/rights/erase-scope", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wholeEraseAskedFor: async () => true,
}));

const { default: rightsTools } = await import("@agent/tools/rights");
const { deliverText } = await import("@agent/lib/messaging/outbound");

type DynamicAuth = Parameters<typeof dynamicContextFor>[0] extends
  | { readonly auth?: infer TAuth }
  | undefined
  ? NonNullable<TAuth>
  : never;

let userId = "";
let conversationId = "";
let turnKey = "";
let auth: ReturnType<typeof asTurn>;
let personCount = 0;

function asTurn(key: string) {
  return {
    current: messagingAuth({
      userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: key,
      inboundId: 1n,
      subjectHash: `subject-${String(personCount)}`,
    }),
    initiator: null,
  };
}

const subject = () => `subject-${String(personCount)}`;

function withTrace(given: ReturnType<typeof asTurn>, traceId: string) {
  return {
    ...given,
    current: messagingAuth({
      userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: subject(),
      traceId,
    }),
  };
}

type RightsToolName = (typeof recordToolNames)[number];

interface ToolAnswer {
  readonly said: boolean;
  readonly note: string;
}

const toolSchema = z.object({
  availableInSubagents: z.boolean().optional(),
  approval: z.custom<Approval<never>>().optional(),
  endsTurn: z.custom<(answer: ToolAnswer) => boolean>(),
  execute:
    z.custom<
      (input: JsonObject, context: ToolContext) => Promise<ToolAnswer>
    >(),
});

const toolMapSchema = z.record(z.string(), toolSchema);

async function toolsOn(given: DynamicAuth) {
  const resolved = await evaluateDynamic(
    rightsTools,
    dynamicContextFor({ auth: given })
  );
  return resolved === null ? null : toolMapSchema.parse(resolved);
}

async function theTool(name: RightsToolName) {
  const tools = await toolsOn(auth);
  const tool = tools?.[name];
  if (!tool) throw new Error(`The ${name} tool was not offered.`);
  return tool;
}

const running = () => toolContextFor({ auth });

function askedBy(tool: z.infer<typeof toolSchema>, toolInput: JsonObject) {
  const { approval } = tool;
  if (!approval || !("request" in approval)) {
    throw new Error("It would run with no question asked.");
  }
  // SAFETY: these policies read `session.auth` and `toolInput`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two fields a gate reads.
  return approval.request({ session: { auth }, toolInput } as never);
}

beforeAll(async () => {
  await context.migrated();
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  far.said.length = 0;
  far.ledger.length = 0;
  far.landing = true;
  far.sent.length = 0;
  far.channel = false;
  personCount += 1;
  const externalId = `person-${String(personCount)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId,
    market: "dev",
  });
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${externalId}`,
    providerMessageId: `message-${externalId}`,
    body: "i would rather you never wrote to me first",
  });
  turnKey = `turn-${String(personCount)}`;
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  auth = asTurn(turnKey);
});

afterAll(async () => {
  await client.close();
});

describe("what a model is offered", () => {
  it("is nothing outside a conversation with the person, who has nowhere to be told otherwise", async () => {
    expect(await toolsOn({ current: null, initiator: null })).toBeNull();
  });

  it("is listed with an effect class, and deletion is the irreversible one", () => {
    expect(controlPlane.tools.what_do_you_know?.effectClass).toBe("read");
    expect(controlPlane.tools.what_did_you_do?.effectClass).toBe("read");
    expect(controlPlane.tools.export_my_data?.effectClass).toBe("reversible");
    expect(controlPlane.tools.change_consent?.effectClass).toBe("reversible");
    expect(controlPlane.tools.delete_everything?.effectClass).toBe(
      "irreversible"
    );
  });

  it("is the same list the route model keeps a model's words from", async () => {
    const tools = await toolsOn(auth);
    expect(Object.keys(tools ?? {}).toSorted()).toEqual(
      [...recordToolNames].toSorted()
    );
  });

  it.each(recordToolNames)(
    "never offers %s to a worker, which reads the web and speaks for nobody",
    async (name) => {
      expect((await theTool(name)).availableInSubagents).toBe(false);
    }
  );

  it.each(recordToolNames)(
    "ends the turn once they have heard it from %s, so a model has nothing to add to the record",
    async (name) => {
      const { endsTurn } = await theTool(name);
      expect(endsTurn({ said: true, note: "" })).toBe(true);
      expect(endsTurn({ said: false, note: "" })).toBe(false);
    }
  );
});

describe("delete everything", () => {
  it("always asks first, whatever the session has been doing", async () => {
    const tool = await theTool("delete_everything");
    expect(await askedBy(tool, {})).toBe("user-approval");
    const { prompt } = z
      .looseObject({ prompt: z.custom<() => string>() })
      .parse(tool.approval);
    expect(prompt()).toContain("can't be undone");
    // What the session will say it asked, so a plain yes in words does not answer it.
    expect(asksToEraseEverything(prompt())).toBe(true);
    expect(prompt()).toContain(controlPlane.copy.rights.eraseAskTyped);
  });

  it("on a yes opens the request and says only that it has started, because nothing has gone yet", async () => {
    const tool = await theTool("delete_everything");
    const answer = await tool.execute({}, running());
    expect(answer.said).toBe(true);
    const [row] = await database
      .select()
      .from(rightsRequests)
      .where(eq(rightsRequests.subjectHash, subject()));
    expect(row).toMatchObject({ kind: "erase", status: "approved" });
    expect(far.said.join("\n")).toContain("stopping anything");
    const turn = await readConversationTurn(database, turnKey);
    expect(turn?.tags.erasure_requested).toBe(row?.id);
  });
});

describe("what do you know", () => {
  it("says what is in memory, and what a model's own idea of it would not have", async () => {
    const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);
    await database.insert(memoryDocuments).values({
      key: `doc-${String(personCount)}`,
      workspaceId,
      content:
        "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->\n1: favourite tea is oolong\n2: in lisbon [until 2099-01-01]",
    });
    const tool = await theTool("what_do_you_know");
    await tool.execute({}, running());
    const said = far.said.join("\n");
    expect(said).toContain("1. favourite tea is oolong");
    expect(said).toContain("2. in lisbon (until 2099-01-01)");
  });

  it("has the turn's trace on both of its rows", async () => {
    auth = withTrace(auth, "c".repeat(32));
    const tool = await theTool("what_do_you_know");
    await tool.execute({}, toolContextFor({ auth }));
    const rows = far.ledger.filter(
      ({ type }) =>
        type === "rights.request_opened" || type === "rights.request_closed"
    );
    expect(rows.map(({ type }) => type)).toEqual([
      "rights.request_opened",
      "rights.request_closed",
    ]);
    expect(rows.map(({ traceId }) => traceId)).toEqual([
      "c".repeat(32),
      "c".repeat(32),
    ]);
  });

  it("leaves a line in the transcript and not the answer, and marks the turn as answered", async () => {
    const tool = await theTool("what_do_you_know");
    await tool.execute({}, running());
    const rows = await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.turnKey, turnKey));
    const out = rows.map(({ body }) => body).join("\n");
    expect(out).toContain("answered from the record");
    expect(out).not.toContain("Here's what I hold");
    const state = await turnDeliveryState(database, turnKey);
    expect(state.answeredFromRecord).toBe(true);
  });

  it("means nothing a model writes afterwards goes out, because it is what this answers instead of", async () => {
    const tool = await theTool("what_do_you_know");
    await tool.execute({}, running());
    const heard = far.said.length;
    const turn = turnAttributes(auth);
    if (!turn) throw new Error("This was meant to be a turn.");
    await deliverText(turn, {
      partId: "part-after-the-record",
      phase: "reply",
      text: "I also remember your passport number.",
    });
    expect(far.said).toHaveLength(heard);
    expect(far.said.join("\n")).not.toContain("passport");
    const rows = await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.turnKey, turnKey));
    expect(rows.map(({ body }) => body).join("\n")).not.toContain("passport");
    await vi.waitFor(async () => {
      expect(
        (await readConversationTurn(database, turnKey))?.tags.reply_dropped
      ).toBe("answered_from_record");
    });
  });

  /** Made-up asks a person might send beside "did you send it?", a second apart. */
  const otherAsks = [
    "and how long do you keep my messages?",
    "what's 12 times 15",
    "also is it going to rain in lisbon tomorrow",
    "and remind me what my dentist's name is",
  ];

  it.each([2, 3, 4, 5])(
    "lets the model answer the rest of a burst of %i once the record has said its part, within one message each (BST1)",
    async (size) => {
      // The rest of the burst, as messages sent a second apart leave it: claimed by this turn.
      let throughId = 0n;
      /* oxlint-disable eslint/no-await-in-loop -- Stored in the order they came. */
      for (const [index, body] of otherAsks.slice(0, size - 1).entries()) {
        const stored = await storeInboundMessage(database, {
          conversationId,
          channel: "simulator",
          providerEventId: `event-burst-${String(personCount)}-${String(index)}`,
          providerMessageId: `message-burst-${String(personCount)}-${String(index)}`,
          body,
        });
        throughId = stored.id;
      }
      /* oxlint-enable eslint/no-await-in-loop */
      await claimBurst(database, {
        conversationId,
        throughId,
        claimKey: turnKey,
      });
      far.channel = true;
      const tool = await theTool("what_did_you_do");
      const answer = await tool.execute({ asked_whether: "sent" }, running());
      // The tool does not end the turn: the other messages still need words.
      expect(tool.endsTurn(answer)).toBe(false);
      // The turn answers through the newest message of the burst, as a burst's turn does.
      const base = turnAttributes(auth);
      if (!base) throw new Error("This was meant to be a turn.");
      const turn = { ...base, inboundId: throughId };
      const reply = otherAsks
        .slice(0, size - 1)
        .map((_, index) => `Answer ${String(index + 1)}.`)
        .join("\n");
      await deliverText(turn, {
        partId: "part-for-the-rest",
        phase: "reply",
        text: reply,
      }).catch(() => undefined);
      // What reached them, counted as a person sees it: the record's line, then the reply.
      const count = messageCount();
      count.from("the burst");
      count.bubbles([...far.said, ...far.sent]);
      const seen = count.arrived.map(({ words }) => words).join("\n");
      for (const index of otherAsks.slice(0, size - 1).keys()) {
        expect(seen).toContain(`Answer ${String(index + 1)}.`);
      }
      // Never more messages than they sent.
      expect(count.perMessage()["the burst"]).toBeLessThanOrEqual(size);
      expect(
        (await readConversationTurn(database, turnKey))?.tags.reply_dropped
      ).toBeUndefined();
    }
  );

  /** Bursts of other asks, made up, in three languages, sent beside "did you send it?". */
  const burstsBeside = [
    { language: "English", asks: ["and what's 12 times 15"] },
    {
      language: "Hindi",
      asks: ["aur kal dilli mein baarish hogi kya", "मेरे डेंटिस्ट का नाम क्या है"],
    },
    {
      language: "Spanish",
      asks: ["y cuánto tiempo guardas mis mensajes", "¿qué hora es en Lima?"],
    },
  ];

  it.each(burstsBeside)(
    "answers a burst beside a record line in one message where one reply holds, the record's line first ($language, JM4)",
    async ({ asks }) => {
      let throughId = 0n;
      /* oxlint-disable eslint/no-await-in-loop -- Stored in the order they came. */
      for (const [index, body] of asks.entries()) {
        const stored = await storeInboundMessage(database, {
          conversationId,
          channel: "simulator",
          providerEventId: `event-one-${String(personCount)}-${String(index)}`,
          providerMessageId: `message-one-${String(personCount)}-${String(index)}`,
          body,
        });
        throughId = stored.id;
      }
      /* oxlint-enable eslint/no-await-in-loop */
      await claimBurst(database, {
        conversationId,
        throughId,
        claimKey: turnKey,
      });
      far.channel = true;
      const tool = await theTool("what_did_you_do");
      const answer = await tool.execute({ asked_whether: "sent" }, running());
      expect(answer.said).toBe(true);
      expect(tool.endsTurn(answer)).toBe(false);
      const base = turnAttributes(auth);
      if (!base) throw new Error("This was meant to be a turn.");
      const reply = asks
        .map((_, index) => `Answer ${String(index + 1)}.`)
        .join("\n");
      await deliverText(
        { ...base, inboundId: throughId },
        { partId: "part-for-the-rest", phase: "reply", text: reply }
      );
      const count = messageCount();
      count.from("the burst");
      count.bubbles([...far.said, ...far.sent]);
      // One message, as one reply has it: the record's plain no, then each other answer.
      expect(count.perMessage()["the burst"]).toBe(1);
      const [message] = count.arrived.map(({ words }) => words);
      expect(message).toMatch(/^No\. My record shows I haven't sent anything/u);
      for (const index of asks.keys()) {
        expect(message).toContain(`Answer ${String(index + 1)}.`);
      }
      // The transcript keeps that the record answered, never the answer, and nothing stays held.
      const rows = await database
        .select({
          body: conversationMessages.body,
          status: conversationMessages.status,
          deferred: conversationMessages.deferred,
        })
        .from(conversationMessages)
        .where(eq(conversationMessages.turnKey, turnKey));
      const record = rows.find(({ body }) =>
        body.includes("answered from the record")
      );
      expect(record?.status).toBe("sent");
      expect(record?.deferred).toBeNull();
      expect(rows.map(({ body }) => body).join("\n")).not.toContain(
        "My record shows"
      );
    }
  );

  it("stays open on its clock when it did not land, and lets the fixed apology go", async () => {
    far.landing = false;
    const tool = await theTool("what_do_you_know");
    const answer = await tool.execute({}, running());
    expect(answer.said).toBe(false);
    const [row] = await database
      .select()
      .from(rightsRequests)
      .where(eq(rightsRequests.subjectHash, subject()));
    expect(row?.status).toBe("running");
    const state = await turnDeliveryState(database, turnKey);
    // A model still has no say: its text is dropped, and with no answer the turn apologizes.
    expect(state.answeredFromRecord).toBe(true);
    expect(state.answered).toBe(false);
  });
});

describe("what did you do", () => {
  it("is not a thing any ordinary reply can count as, or be mistaken for", async () => {
    await database.insert(conversationMessages).values({
      conversationId,
      channel: "simulator",
      direction: "out",
      body: "an ordinary reply",
      status: "sent",
      idempotencyKey: `${turnKey}:reply:0`,
      turnKey,
    });
    const state = await turnDeliveryState(database, turnKey);
    expect(state.answered).toBe(true);
    expect(state.answeredFromRecord).toBe(false);
  });
});

describe("did you do one thing", () => {
  const lastLine = () => far.said.at(-1)?.split("\n").at(-1);

  it("answers a plain no to a send from a record with nothing that could be it", async () => {
    const tool = await theTool("what_did_you_do");
    await tool.execute({ asked_whether: "sent" }, running());
    // A notice that is due goes at its end, as on any answer (decision DN2).
    await vi.waitFor(() => {
      expect(lastLine()).toMatch(
        /^No\. My record shows I haven't sent anything to anyone for you\.(?: \(.+\))?$/u
      );
    });
  });

  it("answers a plain no to a booking the same way", async () => {
    const tool = await theTool("what_did_you_do");
    await tool.execute({ asked_whether: "booked" }, running());
    await vi.waitFor(() => {
      expect(lastLine()).toMatch(
        /^No\. My record shows I haven't booked anything for you\.(?: \(.+\))?$/u
      );
    });
  });

  it("still answers with the whole record when nothing narrower was asked", async () => {
    const tool = await theTool("what_did_you_do");
    await tool.execute({}, running());
    await vi.waitFor(() => {
      expect(far.said.length).toBeGreaterThan(0);
    });
    expect(far.said.at(-1)).not.toMatch(/^No\./mu);
  });
});

describe("export my data", () => {
  it("gives them a link, keeps only its hash, and tells a model nothing of it", async () => {
    const tool = await theTool("export_my_data");
    const answer = await tool.execute({}, running());
    const link = /\/rights\/export\/(\S+)/u.exec(far.said.join("\n"))?.[1];
    if (!link) throw new Error("There is no link.");
    expect(JSON.stringify(answer)).not.toContain(link);
    const rows = await database.select().from(exportLinks);
    expect(JSON.stringify(rows)).not.toContain(link);
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe("changing consent", () => {
  const change = async (input: {
    readonly scope: "proactive" | "checkins" | "health_facts" | "ai_processing";
    readonly action: "give" | "withdraw";
    readonly said: string;
  }) => (await theTool("change_consent")).execute(input, running());

  const newest = async (
    scope: "proactive" | "checkins" | "health_facts" | "ai_processing"
  ) => {
    const rows = await database
      .select()
      .from(consentRecords)
      .where(eq(consentRecords.subjectHash, subject()));
    return rows.findLast((row) => row.scope === scope);
  };

  it("takes effect at once, in the person's own words, with no question asked", async () => {
    const tool = await theTool("change_consent");
    const said = "i would rather you never wrote to me first";
    expect(
      await askedBy(tool, { scope: "proactive", action: "withdraw", said })
    ).toBe("not-applicable");
    await change({ scope: "proactive", action: "withdraw", said });
    expect(await newest("proactive")).toMatchObject({
      action: "withdrawn",
      source: "said_to_model",
    });
    expect(far.said.join("\n")).toContain("won't message you first");
  });

  it("asks when what is asking has just read something, which is what a planted line would do", async () => {
    const tool = await theTool("change_consent");
    await notePageRead(auth, "https://read.example/page");
    expect(
      await askedBy(tool, {
        scope: "proactive",
        action: "give",
        said: "yes you can message me first any time",
      })
    ).toBe("user-approval");
  });

  it("will not take a yes in words they never sent", async () => {
    const answer = await change({
      scope: "proactive",
      action: "give",
      said: "yes you can message me first any time",
    });
    expect(answer.said).toBe(false);
    expect(await newest("proactive")).toBeUndefined();
    expect(far.said).toEqual([]);
  });

  it("pauses what they scheduled when they stop being messaged first", async () => {
    const owner = `better-auth:${userId}`;
    const { workspaceId } = accessScopeForUser(owner);
    const [job] = await database
      .insert(scheduledAgentJobs)
      .values({
        workspaceId,
        createdByUserId: owner,
        prompt: "check the weather",
        conversationChannel: "simulator",
        conversationId: "thread",
        timing: { kind: "once", at: "2099-01-01T00:00:00.000Z" },
        status: "active",
        nextRunAt: new Date(Date.now() + 86_400_000),
      })
      .returning({ id: scheduledAgentJobs.id });
    await change({
      scope: "proactive",
      action: "withdraw",
      said: "i would rather you never wrote to me first",
    });
    const [after] = await database
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, job?.id ?? ""));
    expect(after?.status).toBe("paused");
    expect(after?.nextRunAt).toBeNull();
  });

  it("stops everything at once for AI processing, ends the session, and writes it down", async () => {
    await change({
      scope: "ai_processing",
      action: "withdraw",
      said: "i would rather you never wrote to me first",
    });
    expect(await newest("ai_processing")).toMatchObject({
      action: "withdrawn",
      source: "said_to_model",
    });
    const [row] = await database
      .select({ stage: channelOnboarding.stage })
      .from(channelOnboarding)
      .where(eq(channelOnboarding.handleHash, subject()));
    expect(row?.stage).toBe("revoked");
    const [turn] = await database
      .select({ tags: conversationTurns.tags })
      .from(conversationTurns)
      .where(eq(conversationTurns.turnKey, turnKey));
    expect(turn?.tags.stop_requested).toBe("1");
  });

  it("cannot be used to give AI processing back, because they are talking to it", async () => {
    const answer = await change({
      scope: "ai_processing",
      action: "give",
      said: "i would rather you never wrote to me first",
    });
    expect(answer.said).toBe(false);
    expect(await newest("ai_processing")).toBeUndefined();
  });

  it("takes check-ins back in any words, and leaves being messaged first alone (EQ7)", async () => {
    await change({
      scope: "checkins",
      action: "withdraw",
      said: "i would rather you never wrote to me first",
    });
    expect(await newest("checkins")).toMatchObject({
      action: "withdrawn",
      source: "said_to_model",
    });
    expect(await newest("proactive")).toBeUndefined();
    expect(far.said.join("\n")).toContain("no more check-ins");
  });

  it("gives check-ins only on their own words that name them (EQ7)", async () => {
    // Their own words, but nothing in them names check-ins.
    const refused = await change({
      scope: "checkins",
      action: "give",
      said: "i would rather you never wrote to me first",
    });
    expect(refused.said).toBe(false);
    expect(await newest("checkins")).toBeUndefined();
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `event-checkins-${String(personCount)}`,
      providerMessageId: `message-checkins-${String(personCount)}`,
      body: "yes, check in on me after big things",
    });
    await claimBurst(database, {
      conversationId,
      throughId: stored.id,
      claimKey: turnKey,
    });
    await change({
      scope: "checkins",
      action: "give",
      said: "yes, check in on me after big things",
    });
    expect(await newest("checkins")).toMatchObject({
      action: "given",
      source: "said_to_model",
      template: "checkins.own-words",
    });
    // This turn holds two messages of theirs, so where one reply holds the line rides in the turn's
    // one answer (JM4: "it rides in that answer's one message, ahead of it, and goes alone as the
    // turn settles if nothing carries it"): held under its record key, said by no door yet.
    expect(far.said.join("\n")).not.toContain("hope it went well");
    const held = await database
      .select({ deferred: conversationMessages.deferred })
      .from(conversationMessages)
      .where(eq(conversationMessages.turnKey, turnKey));
    expect(JSON.stringify(held.map(({ deferred }) => deferred))).toContain(
      "hope it went well"
    );
  });

  it("takes check-ins with a stop of everything, so a resume gives back only the rest (EQ7)", async () => {
    await change({
      scope: "proactive",
      action: "withdraw",
      said: "i would rather you never wrote to me first",
    });
    expect(await newest("checkins")).toMatchObject({
      action: "withdrawn",
      source: "said_to_model",
    });
  });

  it("removes what reads as health facts when that consent is withdrawn", async () => {
    const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);
    await database.insert(memoryDocuments).values({
      key: `doc-health-${String(personCount)}`,
      workspaceId,
      content:
        "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->\n1: i have asthma and carry an inhaler\n2: likes figs",
    });
    await change({
      scope: "health_facts",
      action: "withdraw",
      said: "i would rather you never wrote to me first",
    });
    const [document] = await database
      .select({ content: memoryDocuments.content })
      .from(memoryDocuments)
      .where(eq(memoryDocuments.workspaceId, workspaceId));
    expect(document?.content).not.toContain("asthma");
    expect(document?.content).toContain("likes figs");
    expect(far.said.join("\n")).toContain("removed 1");
  });
});

describe("on the ledger", () => {
  it("opens and closes a request by code, with no word of what was said", async () => {
    const tool = await theTool("what_did_you_do");
    await tool.execute({}, running());
    await vi.waitFor(() => {
      expect(far.ledger.map(({ type }) => type)).toEqual(
        expect.arrayContaining([
          "rights.request_opened",
          "rights.request_closed",
        ])
      );
    });
    expect(JSON.stringify(far.ledger)).not.toContain("wrote to me");
    // Nothing else stands in for the ledger itself, which this path reads and never writes to.
    expect(await database.select().from(auditEvents)).toEqual([]);
  });
});
