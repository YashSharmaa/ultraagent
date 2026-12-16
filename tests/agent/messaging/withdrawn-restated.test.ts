/**
 * A question of ours that has settled loses its buttons (W8, ruling K7). In the acceptance run of
 * 2026-11-20 a tap on a question that had already closed heard "That question has already closed.".
 * An approval a new message withdrew is not said back (decision KX13): any message withdraws one, a
 * typed "no", a correction or a crisis message among them, and code cannot tell which, so a line
 * offering it again could follow "i want to die" or their own no. Real SQL on PGlite; the channel
 * is a stand-in that edits in place, or cannot. Made-up people and bills.
 */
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
import * as Database from "@db";
import { conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import type { EditOptions } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  readonly said: { readonly key: string; readonly body: string }[];
  readonly edits: {
    readonly messageId: string;
    readonly text: string;
    readonly buttons: EditOptions["buttons"];
  }[];
  editSupport: "native" | "none";
}
const seen = vi.hoisted((): Seen => ({
  said: [],
  edits: [],
  editSupport: "native",
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      stackFor: () => ({
        channel: {
          capabilities: async () => ({
            edit: { support: seen.editSupport },
            choices: { support: "native" },
          }),
          edit: async (
            message: { readonly messageId: string },
            text: string,
            _ctl: Ctl,
            options: EditOptions = {}
          ) => {
            seen.edits.push({
              messageId: message.messageId,
              text,
              buttons: options.buttons,
            });
            return { mode: "native" };
          },
        },
      }),
      telemetry: { metric: () => undefined },
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: async (input: { readonly key: string; readonly body: string }) => {
    seen.said.push({ key: input.key, body: input.body });
    return "landed";
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { settleAsk } = await import("@agent/lib/messaging/outbound");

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
  seen.edits.length = 0;
  seen.editSupport = "native";
});

let count = 0;

const split = {
  kind: "approval",
  prompt: "Okay to split Saffron Table bill 4417?",
  options: [
    { id: "approve", label: "Approve" },
    { id: "deny", label: "Deny" },
  ],
} as const;

/** A person's chat with our approval in it, asked with buttons, as `askWithButtons` keeps it. */
async function anAsk(interactionId: string) {
  count += 1;
  const externalId = String(91_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `settled-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "in",
  });
  const turnKey = `settled-turn-${String(count)}`;
  await database.insert(conversationMessages).values({
    conversationId,
    direction: "out",
    channel: "telegram",
    body: [split.prompt, "Approve", "Deny"].join("\n"),
    status: "sent",
    providerMessageId: `ask-${String(count)}`,
    idempotencyKey: `${turnKey}:ask:${interactionId}`,
    turnKey,
  });
  const auth = messagingAuth({
    userId: identity.userId,
    channel: "telegram",
    conversationId,
    conversation: { channel: "telegram", conversationId: externalId },
    market: "in",
    route: "tools",
    turnKey,
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  });
  const turn = turnAttributes({ current: auth, initiator: null });
  if (!turn) throw new Error("No turn.");
  return { turn, messageId: `ask-${String(count)}` };
}

describe("a question of ours that has settled (W8)", () => {
  it("loses its buttons in place once it is answered, and says nothing more", async () => {
    const { turn, messageId } = await anAsk("int-answered");
    await settleAsk(turn, {
      interactionId: "int-answered",
      outcome: "accepted",
      request: split,
    });
    expect(seen.edits).toEqual([
      { messageId, text: split.prompt, buttons: [] },
    ]);
    expect(seen.said).toEqual([]);
  });

  it("where the channel cannot edit in place, sends nothing again", async () => {
    seen.editSupport = "none";
    const { turn } = await anAsk("int-no-edit");
    await settleAsk(turn, {
      interactionId: "int-no-edit",
      outcome: "accepted",
      request: split,
    });
    expect(seen.edits).toEqual([]);
    expect(seen.said).toEqual([]);
  });
});

describe("an approval a new message withdrew (W8, KX13)", () => {
  it("loses its buttons and says nothing: the message that withdrew it may be their no or a crisis", async () => {
    const { turn, messageId } = await anAsk("int-withdrawn");
    await settleAsk(turn, {
      interactionId: "int-withdrawn",
      outcome: "withdrawn",
      request: split,
    });
    expect(seen.said).toEqual([]);
    expect(seen.edits).toEqual([
      { messageId, text: split.prompt, buttons: [] },
    ]);
  });

  it("says nothing for a question that was not an approval either", async () => {
    const { turn } = await anAsk("int-question");
    await settleAsk(turn, {
      interactionId: "int-question",
      outcome: "withdrawn",
      request: { kind: "question", prompt: "Which one?" },
    });
    expect(seen.said).toEqual([]);
  });
});
