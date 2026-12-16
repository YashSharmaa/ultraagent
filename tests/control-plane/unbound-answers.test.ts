/**
 * Every irreversible tool, against every answer that is not bound to its own question (LPA1 to
 * LPA3). The binding is the same for all of them, so this walks the tools table rather than a list
 * somebody keeps: a new irreversible tool is held here the day it lands.
 *
 * Unbound means: a tap on another question's choice, open or closed, whatever its button reads; a
 * tap on another approval's Approve; a yes typed before this question reached them; and a yes
 * typed when something else of ours was the last thing said. None may answer this tool's approval
 * with a yes, in our code or in the framework's own typed reading of what reaches the session
 * (`answerFromText`, run on any plain-text message while an approval waits). Real SQL on PGlite.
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
import controlPlane from "@config/control-plane";
import type { ChannelEvent } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { asWordsOnly } from "@agent/lib/messaging/answer-words";
import { applyTreeSchema } from "../helpers/living-world";

interface Seen {
  readonly typed: string[];
}
const seen = vi.hoisted((): Seen => ({ typed: [] }));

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
  sendOwed: async () => "landed",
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
  recordTag: () => undefined,
  deniedTag: "denied",
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));

const client = new PGlite();
const database = drizzle(client);
const { acceptChannelEvent } = await import("@agent/lib/messaging/events");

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

/** An approval as the framework opens one for any tool: its two options, no free text. */
const approvalRequest: FrameworkRequest = {
  interactionId: "this",
  request: {
    allowFreeform: false,
    options: [
      { id: "approve", label: "Approve" },
      { id: "deny", label: "Deny" },
    ],
  },
};

const irreversibleTools = Object.entries(controlPlane.tools)
  .filter(([, entry]) => entry.effectClass === "irreversible")
  .map(([name]) => name);

const erasePrompt = `${fillName(controlPlane, controlPlane.copy.rights.eraseAsk)}\n${fillName(controlPlane, controlPlane.copy.rights.eraseAskTyped)}`;
const promptOf = (tool: string) =>
  tool === "delete_everything" ? erasePrompt : `Go ahead with ${tool}?`;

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
  seen.typed.length = 0;
});

const doorStandIn: Pick<ChannelDoor, "adapter"> & {
  readonly entry: { readonly consentFirst: boolean };
} = { adapter: "telegram", entry: { consentFirst: false } };
// SAFETY: these paths read only the door's adapter name and its entry.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
const door = doorStandIn as ChannelDoor;

let count = 0;

type Unbound =
  | "tap on an open question's choice"
  | "tap on a closed question's choice reading 1"
  | "tap on a closed question's choice reading Approve"
  | "tap on another approval's Approve"
  | "yes typed before the question reached them"
  | "approve typed before the question reached them"
  | "1 typed after another line of ours";

const unbound: readonly Unbound[] = [
  "tap on an open question's choice",
  "tap on a closed question's choice reading 1",
  "tap on a closed question's choice reading Approve",
  "tap on another approval's Approve",
  "yes typed before the question reached them",
  "approve typed before the question reached them",
  "1 typed after another line of ours",
];

/** A chat with another question, another approval and this tool's own, and one answer to it. */
async function answerWith(tool: string, how: Unbound) {
  count += 1;
  const externalId = String(97_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `unbound-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "in",
  });
  const askedAt = new Date(Date.now() - 5000);
  const line = (key: string, body: string, messageId: string, at: Date) =>
    database.insert(conversationMessages).values({
      conversationId,
      direction: "out",
      channel: "telegram",
      body,
      status: "sent",
      providerMessageId: messageId,
      idempotencyKey: key,
      turnKey: `turn-u${String(count)}`,
      createdAt: at,
    });
  await line(
    `turn-u${String(count)}:ask:other-approval`,
    "Send the invoice?",
    `oa-${String(count)}`,
    new Date(askedAt.getTime() - 60_000)
  );
  await line(
    `turn-u${String(count)}:ask:question`,
    "Which one?",
    `q-${String(count)}`,
    new Date(askedAt.getTime() - 1000)
  );
  await line(
    `turn-u${String(count)}:ask:this`,
    promptOf(tool),
    `t-${String(count)}`,
    askedAt
  );
  if (how === "1 typed after another line of ours") {
    await line(
      `turn-u${String(count)}:reply`,
      "Pick 1 or 2 from the list above.",
      `r-${String(count)}`,
      new Date(askedAt.getTime() + 1000)
    );
  }
  const answered: { interactionId: string; optionId: string }[] = [];
  const questionOpen = how === "tap on an open question's choice";
  const conversation = {
    channel: "telegram" as const,
    conversationId: externalId,
  };
  const tapOn = (
    messageId: string,
    optionId: string,
    label: string
  ): ChannelEvent => ({
    type: "choice.in",
    conversation,
    eventId: `tap-${messageId}-${optionId}`,
    occurredAt: new Date().toISOString(),
    message: { conversation, messageId },
    senderId: externalId,
    transport: "telegram",
    optionId,
    label,
  });
  const typed = (text: string, at: Date): ChannelEvent => ({
    type: "message.in",
    conversation,
    eventId: `typed-${String(count)}`,
    occurredAt: at.toISOString(),
    message: { conversation, messageId: `in-${String(count)}` },
    senderId: externalId,
    transport: "telegram",
    text,
    attachments: [],
  });
  const before = new Date(askedAt.getTime() - 3000);
  const event: Record<Unbound, ChannelEvent> = {
    "tap on an open question's choice": tapOn(
      `q-${String(count)}`,
      "The first",
      "The first"
    ),
    "tap on a closed question's choice reading 1": tapOn(
      `q-${String(count)}`,
      "1",
      "1"
    ),
    "tap on a closed question's choice reading Approve": tapOn(
      `q-${String(count)}`,
      "Approve",
      "Approve"
    ),
    "tap on another approval's Approve": tapOn(
      `oa-${String(count)}`,
      "approve",
      "Approve"
    ),
    "yes typed before the question reached them": typed("yes", before),
    "approve typed before the question reached them": typed("approve", before),
    "1 typed after another line of ours": typed("1", new Date()),
  };
  const later = await acceptChannelEvent({
    door,
    event: event[how],
    sender: () => {
      throw new Error("Nothing here starts a turn of its own.");
    },
    respond: async (_address, answer) => {
      answered.push({
        interactionId: answer.interactionId,
        optionId: answer.optionId,
      });
    },
    readOpenRequest: async (_address, interactionId) =>
      interactionId === "this"
        ? { kind: "approval", prompt: promptOf(tool), tool }
        : interactionId === "question" && questionOpen
          ? { kind: "question", prompt: "Which one?" }
          : undefined,
    receivedAt: Date.now(),
    // SAFETY: nothing on these paths schedules anything.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
    to: (() => undefined) as never,
  });
  await later?.();
  return answered;
}

/** What the framework would answer an open approval with, from what reached the session. */
function frameworkYes() {
  return seen.typed.some((text) => {
    // Only a plain-text message is read as an answer: what reaches the session, parsed as that.
    const message = z.string().safeParse(asWordsOnly(text));
    return (
      message.success &&
      resolveText.answerFromText(message.data, approvalRequest)?.optionId ===
        "approve"
    );
  });
}

describe("an irreversible tool's approval, against an answer bound to something else", () => {
  it("is every tool the table calls irreversible", () => {
    expect(irreversibleTools.length).toBeGreaterThanOrEqual(40);
    expect(irreversibleTools).toContain("delete_everything");
  });

  it.each(
    irreversibleTools.flatMap((tool) =>
      unbound.map((how) => [tool, how] as const)
    )
  )("%s is never granted by a %s", async (tool, how) => {
    const answered = await answerWith(tool, how);
    expect(
      answered.filter(
        ({ interactionId, optionId }) =>
          interactionId === "this" && optionId === "approve"
      )
    ).toEqual([]);
    expect(frameworkYes()).toBe(false);
  });
});
