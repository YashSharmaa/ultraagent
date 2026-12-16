/**
 * The founder's erase of 2026-11-21, on fakes (LPA1 to LPA3). He asked to forget his reminders,
 * set-ups and history; the model asked "should I also delete your saved personal information and
 * memories, or only reminders, setups and history?" and called `delete_everything` in the same
 * turn; the erase was granted 2.45 s after its prompt went out, with no typed DELETE in the chat.
 *
 * Each way an answer can arrive is put here against the two questions open in that chat, and only
 * an answer bound to the erase's own prompt, their typed DELETE written after it reached them, may
 * grant it. Every other answer either answers what it was bound to or reaches the session as their
 * words, which the framework's own typed reading (`answerFromText`, run on any plain-text message
 * while an approval waits) can never take as a yes. Real SQL on PGlite; made-up people only.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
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
import * as Database from "@db";
import type { ChannelDoor } from "@compose/door";
import type { ChannelEvent } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { asWordsOnly } from "@agent/lib/messaging/answer-words";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  readonly said: { readonly key: string; readonly body: string }[];
  readonly typed: string[];
  readonly tags: { readonly turnKey: string; readonly value: string }[];
}
const seen = vi.hoisted((): Seen => ({ said: [], typed: [], tags: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    ledgerKeyring: () => undefined,
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      stackFor: () => ({
        authorize: async () => ({ outcome: "allow" }),
        channel: {
          policy: async () => ({
            canSendFreeform: true,
            canInitiate: "yes",
            budget: {},
          }),
        },
      }),
      telemetry: { metric: () => undefined },
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: { readonly key: string; readonly body: string }) => {
    seen.said.push({ key: input.key, body: input.body });
    return "landed";
  },
  sayAtTheDoor: async () => undefined,
}));
vi.mock("@agent/lib/messaging/inbound", () => ({
  acceptInboundMessage: async (input: {
    readonly message: { readonly text: string };
  }) => {
    seen.typed.push(input.message.text);
    return undefined;
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
  recordStage: () => undefined,
  recordTag: (turnKey: string, tag: string, value: string) => {
    if (tag === "tap_answer") seen.tags.push({ turnKey, value });
  },
  deniedTag: "denied",
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));

const client = new PGlite();
const database = drizzle(client);
const { acceptChannelEvent } = await import("@agent/lib/messaging/events");
const { default: plane } = await import("@config/control-plane");

/** The framework's own reading of typed text against an open request, as installed. */
interface FrameworkRequest {
  readonly interactionId: string;
  readonly request: {
    readonly allowFreeform: boolean;
    readonly options: readonly {
      readonly id: string;
      readonly label: string;
    }[];
  };
}
type AnswerFromText = (
  text: string,
  open: FrameworkRequest
) => { readonly optionId?: string } | undefined;
const resolveText = z
  .object({
    answerFromText: z.custom<AnswerFromText>(
      (value) => value instanceof Function
    ),
  })
  .parse(
    await import(
      pathToFileURL(
        resolve("node_modules/eve/dist/src/channel/resolve-text.js")
      ).href
    )
  );

/** The erase's approval as the framework opens it: its own two options, no free text. */
const eraseRequest: FrameworkRequest = {
  interactionId: "erase",
  request: {
    allowFreeform: false,
    options: [
      { id: "approve", label: "Approve" },
      { id: "deny", label: "Deny" },
    ],
  },
};

/** What the framework answers the erase with, from what reaches the session as their message. */
function frameworkTakes(text: string) {
  // Only a plain-text message is read as an answer: what reaches the session, parsed as that.
  const message = z.string().safeParse(asWordsOnly(text));
  return message.success
    ? resolveText.answerFromText(message.data, eraseRequest)?.optionId
    : undefined;
}

const erasePrompt = `${fillName(plane, plane.copy.rights.eraseAsk)}\n${fillName(plane, plane.copy.rights.eraseAskTyped)}`;
const modelQuestion =
  "Should I also delete your saved personal information and memories, or only reminders, setups and history?";

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  seen.said.length = 0;
  seen.typed.length = 0;
  seen.tags.length = 0;
});

const doorStandIn: Pick<ChannelDoor, "adapter"> & {
  readonly entry: { readonly consentFirst: boolean };
} = { adapter: "telegram", entry: { consentFirst: false } };
// SAFETY: these paths read only the door's adapter name and its entry.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
const door = doorStandIn as ChannelDoor;

let count = 0;

interface Morning {
  readonly externalId: string;
  readonly turnKey: string;
  /** Our message ids in the chat: the older approval, the model's question, the erase prompt. */
  readonly older: string;
  readonly question: string;
  readonly erase: string;
  /** When the erase prompt went out. */
  readonly askedAt: Date;
}

/** The chat at 09:06: an older approval withdrawn, the model's question, then the erase prompt. */
async function theMorning(): Promise<Morning> {
  count += 1;
  const externalId = String(91_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `morning-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "in",
  });
  const turnKey = `turn-m${String(count)}`;
  const askedAt = new Date(Date.now() - 2000);
  const line = (key: string, body: string, messageId: string, at: Date) =>
    database.insert(conversationMessages).values({
      conversationId,
      direction: "out",
      channel: "telegram",
      body,
      status: "sent",
      providerMessageId: messageId,
      idempotencyKey: key,
      turnKey,
      createdAt: at,
    });
  const older = `old-${String(count)}`;
  const question = `q-${String(count)}`;
  const erase = `e-${String(count)}`;
  await line(
    `turn-earlier:ask:older`,
    "Send the invoice to Northwind?",
    older,
    new Date(askedAt.getTime() - 60_000)
  );
  await line(
    `${turnKey}:ask:question`,
    modelQuestion,
    question,
    new Date(askedAt.getTime() - 500)
  );
  await line(`${turnKey}:ask:erase`, erasePrompt, erase, askedAt);
  return { externalId, turnKey, older, question, erase, askedAt };
}

interface Answered {
  readonly interactionId: string;
  readonly optionId: string;
}

/** The session at 09:06: the question and the erase open, the older approval withdrawn. */
function sessionOf(questionOpen = true) {
  const answered: Answered[] = [];
  return {
    answered,
    respond: async (_address: string, answer: Answered) => {
      answered.push({
        interactionId: answer.interactionId,
        optionId: answer.optionId,
      });
    },
    open: async (_address: string, interactionId: string) => {
      if (interactionId === "erase") {
        return {
          kind: "approval",
          prompt: erasePrompt,
          tool: "delete_everything",
        };
      }
      if (interactionId === "question" && questionOpen) {
        return { kind: "question", prompt: modelQuestion };
      }
      return undefined;
    },
  };
}

function tap(
  who: Morning,
  messageId: string,
  optionId: string,
  label: string
): ChannelEvent {
  const conversation = {
    channel: "telegram" as const,
    conversationId: who.externalId,
  };
  return {
    type: "choice.in",
    conversation,
    eventId: `tap-${messageId}-${optionId}`,
    occurredAt: new Date().toISOString(),
    message: { conversation, messageId },
    senderId: who.externalId,
    transport: "telegram",
    optionId,
    label,
  };
}

function typed(who: Morning, text: string, at = new Date()): ChannelEvent {
  const conversation = {
    channel: "telegram" as const,
    conversationId: who.externalId,
  };
  return {
    type: "message.in",
    conversation,
    eventId: `typed-${who.externalId}-${text}-${String(at.getTime())}`,
    occurredAt: at.toISOString(),
    message: { conversation, messageId: `in-${String(at.getTime())}` },
    senderId: who.externalId,
    transport: "telegram",
    text,
    attachments: [],
  };
}

async function accept(
  event: ChannelEvent,
  session: ReturnType<typeof sessionOf>
) {
  const later = await acceptChannelEvent({
    door,
    event,
    sender: () => {
      throw new Error("Nothing here starts a turn of its own.");
    },
    respond: session.respond,
    readOpenRequest: session.open,
    receivedAt: Date.now(),
    // SAFETY: nothing on these paths schedules anything.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
    to: (() => undefined) as never,
  });
  await later?.();
}

const grantedErase = (answered: readonly Answered[]) =>
  answered.some(
    ({ interactionId, optionId }) =>
      interactionId === "erase" && optionId === "approve"
  ) || seen.typed.some((text) => frameworkTakes(text) === "approve");

describe("the morning's erase, each way an answer could arrive (LPA1 to LPA3)", () => {
  it("(a) a tap on the model's question answers that question and never the erase", async () => {
    const who = await theMorning();
    const session = sessionOf();
    await accept(
      tap(who, who.question, "Only reminders", "Only reminders"),
      session
    );
    expect(session.answered).toEqual([
      { interactionId: "question", optionId: "Only reminders" },
    ]);
    expect(grantedErase(session.answered)).toBe(false);
  });

  it.each(["1", "Approve"])(
    "(a) a tap on the model's closed question, its button reading %s, reaches the session as words only",
    async (label) => {
      const who = await theMorning();
      const session = sessionOf(false);
      await accept(tap(who, who.question, label, label), session);
      expect(session.answered).toEqual([]);
      expect(seen.typed).toEqual([label]);
      expect(grantedErase(session.answered)).toBe(false);
    }
  );

  it("(b) a tap on the erase's own Approve is told to type the word, and grants nothing", async () => {
    const who = await theMorning();
    const session = sessionOf();
    await accept(tap(who, who.erase, "approve", "Approve"), session);
    expect(session.answered).toEqual([]);
    expect(seen.said.map(({ body }) => body)).toEqual([
      fillName(plane, plane.copy.rights.eraseAskTyped),
    ]);
    expect(seen.tags.map(({ value }) => value)).toEqual(["needs_the_word"]);
    expect(grantedErase(session.answered)).toBe(false);
  });

  it("(b) a tap on the older, withdrawn approval's Approve grants nothing", async () => {
    const who = await theMorning();
    const session = sessionOf();
    await accept(tap(who, who.older, "approve", "Approve"), session);
    expect(session.answered).toEqual([]);
    expect(seen.typed).toEqual([]);
    expect(grantedErase(session.answered)).toBe(false);
  });

  it.each(["yes", "approve", "Approve", "1", "only the reminders please"])(
    "(c) typing %s, which is not DELETE, grants nothing",
    async (text) => {
      const who = await theMorning();
      const session = sessionOf();
      await accept(typed(who, text), session);
      expect(grantedErase(session.answered)).toBe(false);
    }
  );

  it("(d) their typed DELETE, written after the prompt reached them, grants it", async () => {
    const who = await theMorning();
    const session = sessionOf();
    await accept(typed(who, "DELETE"), session);
    expect(session.answered).toEqual([
      { interactionId: "erase", optionId: "approve" },
    ]);
  });

  it("(e) with nothing from them, nothing is answered", async () => {
    await theMorning();
    const session = sessionOf();
    expect(session.answered).toEqual([]);
    expect(seen.typed).toEqual([]);
  });

  it("(f) a DELETE sent before the prompt reached them, delivered after it, grants nothing", async () => {
    const who = await theMorning();
    const session = sessionOf();
    await accept(
      typed(who, "DELETE", new Date(who.askedAt.getTime() - 3000)),
      session
    );
    expect(grantedErase(session.answered)).toBe(false);
  });

  it("(f) a no sent before it still stops it: a no is always taken", async () => {
    const who = await theMorning();
    const session = sessionOf();
    await accept(
      typed(who, "no", new Date(who.askedAt.getTime() - 3000)),
      session
    );
    expect(session.answered).toEqual([
      { interactionId: "erase", optionId: "deny" },
    ]);
  });
});
