/**
 * An Approve tap that lands nowhere is never silent (W8, the acceptance run of 2026-11-20). Five
 * taps reached the bot in that run, each closed as "turn skipped" in 6 to 35 ms, and nothing was
 * said and nothing ran: the asking turns never got their `answered` stage, so the session was never
 * told, and the approvals waited 193 s and 304 s until the next message withdrew them. What is held
 * here: a tap on a message we cannot tie to a question of ours, and a tap whose session cannot be
 * read before its answer, each get one plain line, and none of them goes on as a typed "Approve"
 * (the framework would give that to whatever approval is oldest, HX183). A tap that was answered
 * says nothing more, however long the session takes to settle it: only positive proof that a tap
 * matched no open question is ever said (the taps ruling, decision SX20). A typed yes
 * after each line answers nothing in code, so an approved action runs once at most. Real SQL on
 * PGlite; made-up people only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import type { ChannelDoor } from "@compose/door";
import type { ChannelEvent } from "@core/ports/channel";
import { conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "../../helpers/living-world";

interface Line {
  readonly key: string;
  readonly body: string;
  readonly conversationId: string;
}
interface Seen {
  readonly said: { readonly key: string; readonly body: string }[];
  readonly typed: string[];
  readonly tags: { readonly turnKey: string; readonly value: string }[];
  /** Keeps a line said as the real send does: the newest line of ours in their chat. */
  keep?: (line: Line) => Promise<void>;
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
  sendOwed: async (input: Line) => {
    seen.said.push({ key: input.key, body: input.body });
    await seen.keep?.(input);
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

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  seen.keep = async (line) => {
    await database.insert(conversationMessages).values({
      conversationId: line.conversationId,
      direction: "out",
      channel: "telegram",
      body: line.body,
      status: "sent",
      providerMessageId: `line-${line.key}`,
      idempotencyKey: line.key,
    });
  };
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  seen.said.length = 0;
  seen.typed.length = 0;
  seen.tags.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

const doorStandIn: Pick<ChannelDoor, "adapter"> & {
  readonly entry: { readonly consentFirst: boolean };
} = { adapter: "telegram", entry: { consentFirst: false } };
// SAFETY: these paths read only the door's adapter name and its entry.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
const door = doorStandIn as ChannelDoor;

let count = 0;

/** A founder-like person with a chat, and a line of ours in it under `key`. */
async function chatWithLine(key: string | null) {
  count += 1;
  const externalId = String(81_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `tapper-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "in",
  });
  const messageId = `m-${String(count)}`;
  await database.insert(conversationMessages).values({
    conversationId,
    direction: "out",
    channel: "telegram",
    body: "Okay to remove this from what I remember?",
    status: "sent",
    providerMessageId: messageId,
    idempotencyKey: key,
    turnKey: key === null ? null : `turn-${String(count)}`,
  });
  return {
    externalId,
    conversationId,
    messageId,
    turnKey: `turn-${String(count)}`,
  };
}

function tap(
  who: { readonly externalId: string; readonly messageId: string },
  optionId: string
): Extract<ChannelEvent, { readonly type: "choice.in" }> {
  const conversation = {
    channel: "telegram" as const,
    conversationId: who.externalId,
  };
  return {
    type: "choice.in",
    conversation,
    eventId: `tap-${who.messageId}-${optionId}`,
    occurredAt: new Date().toISOString(),
    message: { conversation, messageId: who.messageId },
    senderId: who.externalId,
    transport: "telegram",
    optionId,
    label: optionId === "approve" ? "Approve" : "Deny",
  };
}

interface Answered {
  readonly interactionId: string;
  readonly optionId: string;
}

async function accept(
  event: ChannelEvent,
  session: {
    readonly respond: (address: string, answer: Answered) => Promise<void>;
    readonly open: () => Promise<
      | { kind: string; prompt: string; tool?: string; answered?: boolean }
      | undefined
    >;
  }
) {
  const later = await acceptChannelEvent({
    door,
    event,
    sender: () => {
      throw new Error("A tap here starts no turn.");
    },
    respond: session.respond,
    readOpenRequest: session.open,
    receivedAt: Date.now(),
    // SAFETY: nothing on these paths schedules anything.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
    to: (() => undefined) as never,
  });
  return later;
}

const asked = {
  kind: "approval",
  prompt: "Okay to remove this from what I remember?",
};
const notTaken = plane.copy.tasks.tapNotTaken;
const denyLost = plane.copy.tasks.tapUnplacedDeny;
// Cold verifier v2: on a message code cannot place (a weeks-old prompt whose row is gone, or a line
// that asked nothing), "Say yes and I'll try again" promised a retry code could not name (SX14).
const unplaced = plane.copy.tasks.tapUnplaced;

describe("an Approve tap that lands nowhere (W8)", () => {
  it("on a message we cannot tie to a question of ours gets a plain line, not silence", async () => {
    const who = await chatWithLine("turn-x:reply");
    const answered: Answered[] = [];
    const later = await accept(tap(who, "approve"), {
      respond: async (_address, answer) => {
        answered.push(answer);
      },
      open: async () => asked,
    });
    await later?.();
    expect(answered).toEqual([]);
    expect(seen.typed).toEqual([]);
    expect(seen.said.map(({ body }) => body)).toEqual([unplaced]);
    // Which way it missed is on the record, with no words of theirs (pass 2): the run's records
    // narrow the five lost taps to this branch, and this tells its two halves apart next time.
    expect(seen.said.map(({ key }) => key)).toEqual([
      `tap:tap-${who.messageId}-approve:lost:not_asked`,
    ]);
    expect(seen.tags).toEqual([{ turnKey: who.turnKey, value: "not_asked" }]);
  });

  it("on a message we hold no line for gets the line too, and the record says so", async () => {
    const who = await chatWithLine("turn-v:reply");
    const nowhere = { ...who, messageId: "m-never-sent" };
    const later = await accept(tap(nowhere, "approve"), {
      respond: async () => undefined,
      open: async () => asked,
    });
    await later?.();
    expect(seen.typed).toEqual([]);
    expect(seen.said).toEqual([
      {
        key: `tap:tap-m-never-sent-approve:lost:unknown_message`,
        body: unplaced,
      },
    ]);
    expect(seen.tags).toEqual([]);
  });

  it("a Deny tap there hears that nothing happens without their yes", async () => {
    const who = await chatWithLine(null);
    const later = await accept(tap(who, "deny"), {
      respond: async () => undefined,
      open: async () => asked,
    });
    await later?.();
    expect(seen.typed).toEqual([]);
    expect(seen.said.map(({ body }) => body)).toEqual([denyLost]);
  });

  it("whose answer fails is never called lost, even still open, and never goes on as a typed Approve", async () => {
    vi.useFakeTimers();
    const who = await chatWithLine("turn-y:ask:int-fail");
    const later = await accept(tap(who, "approve"), {
      respond: async () => {
        throw new Error("The session refused the answer.");
      },
      open: async () => asked,
    });
    const settling = later?.();
    await vi.advanceTimersByTimeAsync(30_000);
    await settling;
    expect(seen.typed).toEqual([]);
    // It can have reached the session before it failed: nothing proves it went nowhere (SX20).
    expect(seen.said).toEqual([]);
    expect(seen.tags.map(({ value }) => value)).toEqual([
      "answer_failed",
      "still_open",
    ]);
  });

  it("whose session cannot be read before the answer is told at once, and nothing is answered", async () => {
    const who = await chatWithLine("turn-z:ask:int-unreadable");
    const answered: Answered[] = [];
    const later = await accept(tap(who, "approve"), {
      respond: async (_address, answer) => {
        answered.push(answer);
      },
      open: async () => {
        throw new Error("The session could not be read.");
      },
    });
    await later?.();
    expect(answered).toEqual([]);
    expect(seen.typed).toEqual([]);
    // Nothing was answered from here, so the line says that and asks for the tap again, which
    // answers the question once or hears it is closed. It never says "didn't go through" (SX20).
    expect(seen.said).toEqual([
      {
        key: `tap:tap-${who.messageId}-approve:lost:unreadable`,
        body: notTaken,
      },
    ]);
  });

  it("someone else's Approve on a message we cannot place hears nothing and answers nothing", async () => {
    const who = await chatWithLine("turn-w:reply");
    const stranger = { ...who, externalId: "99999999" };
    const later = await accept(
      {
        ...tap(who, "approve"),
        senderId: stranger.externalId,
      },
      { respond: async () => undefined, open: async () => asked }
    );
    await later?.();
    expect(seen.said).toEqual([]);
    expect(seen.typed).toEqual([]);
  });

  it("that the session has not settled when the wait is over is never called lost", async () => {
    vi.useFakeTimers();
    const who = await chatWithLine(`turn-${String(count + 1)}:ask:int-stuck`);
    const answered: Answered[] = [];
    const later = await accept(tap(who, "approve"), {
      respond: async (_address, answer) => {
        answered.push(answer);
      },
      // The request stays open whatever it is told, as the two in the run did.
      open: async () => asked,
    });
    expect(answered).toEqual([
      expect.objectContaining({
        interactionId: "int-stuck",
        optionId: "approve",
      }),
    ]);
    expect(later).toBeTypeOf("function");
    const settling = later?.();
    await vi.advanceTimersByTimeAsync(30_000);
    await settling;
    // Cold verifiers v1 and v2: an answer the session took but settled after 9 s was called lost,
    // and "Say yes and I'll try again" could run the action twice. Only the record says it now.
    expect(seen.said).toEqual([]);
    expect(seen.tags.map(({ value }) => value)).toEqual([
      "answered",
      "still_open",
    ]);
  });

  it("that the session holds for the rest of its step is taken, not stuck (OQ1)", async () => {
    vi.useFakeTimers();
    const who = await chatWithLine(`turn-${String(count + 1)}:ask:int-step`);
    let taken = false;
    const later = await accept(tap(who, "approve"), {
      respond: async () => {
        taken = true;
      },
      // Open until the other approvals of its step have their answers, with this one's kept.
      open: async () => (taken ? { ...asked, answered: true } : asked),
    });
    const settling = later?.();
    await vi.advanceTimersByTimeAsync(30_000);
    await settling;
    expect(seen.said).toEqual([]);
    expect(seen.typed).toEqual([]);
    expect(seen.tags.map(({ value }) => value)).toEqual([
      "answered",
      "answered_in_step",
    ]);
  });

  it("that the session takes says nothing more", async () => {
    vi.useFakeTimers();
    const who = await chatWithLine(`turn-${String(count + 1)}:ask:int-taken`);
    let taken = false;
    const later = await accept(tap(who, "approve"), {
      respond: async () => {
        taken = true;
      },
      open: async () => (taken ? undefined : asked),
    });
    const settling = later?.();
    await vi.advanceTimersByTimeAsync(30_000);
    await settling;
    expect(seen.said).toEqual([]);
    expect(seen.typed).toEqual([]);
    expect(seen.tags.map(({ value }) => value)).toEqual(["answered"]);
  });

  it("whose session cannot be read after the answer claims nothing either way", async () => {
    vi.useFakeTimers();
    const who = await chatWithLine(`turn-${String(count + 1)}:ask:int-unread`);
    let answeredOnce = false;
    const later = await accept(tap(who, "approve"), {
      respond: async () => {
        answeredOnce = true;
      },
      open: async () => {
        if (answeredOnce) throw new Error("The session could not be read.");
        return asked;
      },
    });
    const settling = later?.();
    await vi.advanceTimersByTimeAsync(30_000);
    await settling;
    expect(seen.said).toEqual([]);
    expect(seen.tags.map(({ value }) => value)).toEqual([
      "answered",
      "unconfirmed",
    ]);
  });
});

/** Their typed "yes", the next thing they send after a tap. */
function typedYes(who: {
  readonly externalId: string;
  readonly messageId: string;
}): ChannelEvent {
  const conversation = {
    channel: "telegram" as const,
    conversationId: who.externalId,
  };
  return {
    type: "message.in",
    conversation,
    eventId: `yes-${who.messageId}`,
    occurredAt: new Date().toISOString(),
    message: { conversation, messageId: `yes-${who.messageId}` },
    senderId: who.externalId,
    transport: "telegram",
    text: "yes",
    attachments: [],
  };
}

// The taps ruling: nothing in this phase may make an approved action run twice. A typed
// yes is planted after each line a tap can now get, and after a tap taken late with nothing said,
// and code answers the question once at most: the yes goes on as their words (SX20).
describe("a typed yes after a tap", () => {
  it.each([
    ["a line that asked nothing", "turn-p:reply", "approve", "unplaced"],
    ["a line that asked nothing, on Deny", "turn-q:reply", "deny", "deny"],
    ["a session that could not be read", "turn-r:ask:int-r", "approve", "not"],
  ] as const)(
    "after the line for %s answers nothing in code",
    async (_label, key, option, line) => {
      const who = await chatWithLine(key);
      const answered: Answered[] = [];
      const session = {
        respond: async (_address: string, answer: Answered) => {
          answered.push(answer);
        },
        open: async () => {
          if (line === "not") throw new Error("The session could not be read.");
          return asked;
        },
      };
      await (
        await accept(tap(who, option), session)
      )?.();
      expect(seen.said.map(({ body }) => body)).toEqual([
        line === "unplaced" ? unplaced : line === "deny" ? denyLost : notTaken,
      ]);
      await (
        await accept(typedYes(who), session)
      )?.();
      expect(answered).toEqual([]);
      expect(seen.typed).toEqual(["yes"]);
    }
  );

  it("after one the session took late runs it once: the answer once, the yes as words", async () => {
    vi.useFakeTimers();
    const who = await chatWithLine(`turn-${String(count + 1)}:ask:int-late`);
    const answered: Answered[] = [];
    let settledAt: number | undefined;
    const session = {
      respond: async (_address: string, answer: Answered) => {
        answered.push(answer);
        // Taken, and settled 12 s on: past the six looks.
        settledAt = Date.now() + 12_000;
      },
      open: async () =>
        settledAt !== undefined && Date.now() >= settledAt ? undefined : asked,
    };
    const settling = (await accept(tap(who, "approve"), session))?.();
    await vi.advanceTimersByTimeAsync(30_000);
    await settling;
    expect(seen.said).toEqual([]);
    await (
      await accept(typedYes(who), session)
    )?.();
    expect(answered).toHaveLength(1);
    expect(seen.typed).toEqual(["yes"]);
  });
});

describe("a tap that arrives before the id of the message it is on (W8, ruling K7)", () => {
  it("is answered once the id is kept, and never called lost", async () => {
    vi.useFakeTimers();
    const who = await chatWithLine(`turn-${String(count + 1)}:ask:int-late`);
    // The send has not returned yet: the line is reserved, its id not kept.
    const { eq } = await import("drizzle-orm");
    await database
      .update(conversationMessages)
      .set({ providerMessageId: null })
      .where(eq(conversationMessages.providerMessageId, who.messageId));
    const answered: Answered[] = [];
    let taken = false;
    const later = await accept(tap(who, "approve"), {
      respond: async (_address, answer) => {
        answered.push(answer);
        taken = true;
      },
      open: async () => (taken ? undefined : asked),
    });
    expect(answered).toEqual([]);
    const settling = later?.();
    // The id lands 400 ms after the tap, as a slow send returns.
    await vi.advanceTimersByTimeAsync(400);
    await database
      .update(conversationMessages)
      .set({ providerMessageId: who.messageId })
      .where(
        eq(
          conversationMessages.idempotencyKey,
          `turn-${String(count)}:ask:int-late`
        )
      );
    await vi.advanceTimersByTimeAsync(30_000);
    await settling;
    expect(answered).toEqual([
      expect.objectContaining({
        interactionId: "int-late",
        optionId: "approve",
      }),
    ]);
    expect(seen.said).toEqual([]);
    expect(seen.typed).toEqual([]);
  });

  it("is called lost only once the id has had time to come, and the record says which way", async () => {
    vi.useFakeTimers();
    const who = await chatWithLine("turn-z:reply");
    const nowhere = { ...who, messageId: "m-still-never-sent" };
    const later = await accept(tap(nowhere, "approve"), {
      respond: async () => undefined,
      open: async () => asked,
    });
    const settling = later?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen.said).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    await settling;
    expect(seen.said.map(({ key }) => key)).toEqual([
      "tap:tap-m-still-never-sent-approve:lost:unknown_message",
    ]);
  });
});
