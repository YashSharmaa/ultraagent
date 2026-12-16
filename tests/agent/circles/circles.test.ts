/**
 * Circles and care on real SQL (wave 9, 9A; GAP-52, CR-01, CR-02, MC-05; decisions CR1 to CR14), with
 * the tree's schema, fixed words from the config, and the channel, the proactive gate, the ledger
 * and the vendors stood in for at their boundaries:
 * - an invite asks each line one way, the person invited keeps or drops each in their own chat and
 *   agrees, and only the inviter's "that's her" makes anything live;
 * - a care reminder goes to Mum on her own clock, in Hindi with big buttons, and with no tap for an
 *   hour reaches her son only because she agreed; a tap after says so;
 * - a spend over a couple's cap waits for the partner's tap in their own chat, is bound to the store
 *   and the total, carries on once, and a decline stands;
 * - two people find a time where neither calendar is shown, and one yes puts it in both;
 * - "tell Mum when I'm 10 minutes away" says its line once, from the presence store;
 * - a scam check never says safe, and tells the circle the signs and never the message;
 * - taking a line back stops what it carried, and forgetting someone reaches every copy.
 * Made-up people only.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import { PortError } from "@core/ports/common";
import {
  careReminders,
  circleLines,
  circleScopeRows,
} from "@db/schema/circles";
import { monitors } from "@db/schema/monitors";
import { conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
  reserveOutboundMessage,
} from "@db/services/messaging";
import { linksOf } from "@db/services/circles";
import { setCallName } from "@db/services/portal";
import { savePresence } from "@db/services/presence";
import type { ToolContext } from "eve/tools";
import type { ConversationRef, MessageRef } from "@core/ports/channel";
import type { DecideAnswer, DecideQuestion } from "@core/ports/llm";
import { monitorTargetSchema } from "@core/monitors/model";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { readCircleKey } from "@core/circles/keys";
import { scamQuestionId } from "@core/circles/scam";
import { applyTreeSchema } from "../../helpers/living-world";
import { seedRegistry } from "@tests/helpers/prompts";

interface Said {
  readonly conversationId: string;
  readonly key: string;
  readonly body: string;
  readonly buttons?: readonly (readonly {
    readonly label: string;
    readonly value: string;
  }[])[];
}
interface Reached {
  readonly conversationId: string;
  readonly key: string;
  readonly text: string;
  readonly kind: string;
  readonly askedForThisTime?: boolean;
  readonly buttons?: readonly (readonly {
    readonly label: string;
    readonly value: string;
  }[])[];
}
interface Seen {
  said: Said[];
  reached: Reached[];
  edits: { readonly text: string }[];
  decide: (questions: readonly DecideQuestion[]) => readonly DecideAnswer[];
  busy: Map<string, readonly { start: string; end: string }[]>;
  events: {
    readonly userId: string;
    readonly summary: string;
    readonly location?: string | undefined;
  }[];
  me: string;
  /** Keys whose first try the gate holds, as quiet hours would. */
  holdOnce: Set<string>;
  /** A browser job's own row, as the press gate reads its chat from it. */
  tasks: Map<string, { readonly conversationId: string }>;
  /** UPI payments handed to someone's own app. */
  handed: { readonly payee: string; readonly amountMinor: number }[];
  /** What each person's calendar's create fails with, by their user id (ONP10). */
  eventFails: Map<string, Error>;
  /** Each create tried, by whose calendar and which provider. */
  tried: string[];
}
interface FakeCalendar {
  readonly calendar: {
    readonly freeBusy: () => Promise<
      readonly {
        calendar: string;
        busy: readonly { start: string; end: string }[];
      }[]
    >;
    readonly createEvent: (request: {
      readonly event: {
        readonly summary: string;
        readonly location?: string | undefined;
      };
    }) => Promise<{ readonly id: string; readonly videoLink: string }>;
  };
}
type FakeExecute<T> = (
  stack: FakeCalendar,
  access: { readonly accessToken: string; readonly provider: string },
  ctl: Record<string, never>
) => Promise<T>;
const out = vi.hoisted((): Seen => ({
  said: [],
  reached: [],
  edits: [],
  decide: () => [],
  busy: new Map(),
  events: [],
  me: "",
  holdOnce: new Set(),
  tasks: new Map(),
  handed: [],
  eventFails: new Map(),
  tried: [],
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({
        channel: {
          edit: async (_message: MessageRef, text: string) => {
            out.edits.push({ text });
            return { mode: "native" };
          },
          capabilities: async () => ({
            group: { member: false },
            voiceNote: { out: "none", formats: [], captions: false },
          }),
          unsendMany: async (
            _conversation: ConversationRef,
            ids: readonly string[]
          ) => ({
            unsent: ids.length,
            kept: 0,
          }),
        },
        authorize: async () => ({ outcome: "deny" }),
        available: async () => false,
      }),
      ledger: { record: async () => undefined, require: async () => undefined },
    },
  };
});
vi.mock("@compose/door", () => ({
  openDoor: async () => ({
    reachLink: async () => "https://t.me/circle_test_bot",
  }),
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: Said) => {
    out.said.push(input);
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  reachPerson: async (input: Reached) => {
    if (out.holdOnce.delete(input.key)) {
      return {
        action: "hold",
        until: Date.now() + 1000,
        reason: "quiet_hours",
      };
    }
    out.reached.push(input);
    return { outcome: "sent" };
  },
  mayWorkFor: async () => ({ action: "send" }),
}));
vi.mock("@db/services/tasks", async (original) => ({
  ...(await original<object>()),
  readTask: async (_database: typeof database, taskId: string) =>
    out.tasks.get(taskId),
}));
vi.mock("@agent/lib/commerce/pay-links", () => ({
  handUpiPayment: async (input: {
    readonly payment: {
      readonly payeeAddress: string;
      readonly amountMinor: number;
    };
  }) => {
    out.handed.push({
      payee: input.payment.payeeAddress,
      amountMinor: input.payment.amountMinor,
    });
    return { sent: true, via: "button" };
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  traceMetric: () => undefined,
  currentTrace: () => undefined,
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => ({
    stack: {
      llm: {
        decide: async (request: {
          readonly questions: readonly DecideQuestion[];
        }) => ({
          answers: out.decide(request.questions),
          usage: {},
        }),
      },
    },
    ctl: () => ({ market: "in", signal: AbortSignal.timeout(5000) }),
  }),
}));
vi.mock("@agent/lib/google-workspace/client", () => {
  const calendarFor = (userId: string): FakeCalendar => ({
    calendar: {
      freeBusy: async () => [
        { calendar: "primary", busy: out.busy.get(userId) ?? [] },
      ],
      createEvent: async (request) => {
        out.tried.push(userId);
        const fails = out.eventFails.get(userId);
        if (fails !== undefined) throw fails;
        out.events.push({
          userId,
          summary: request.event.summary,
          location: request.event.location,
        });
        return {
          id: `event-${String(out.events.length)}`,
          videoLink: "https://meet.example/abc-defg-hij",
        };
      },
    },
  });
  return {
    withConnectedAccount: async <T>(
      _context: ToolContext,
      provider: string,
      _port: string,
      _ability: string,
      execute: FakeExecute<T>
    ) => {
      if (provider !== "google") throw new Error("Not connected.");
      return execute(calendarFor(out.me), { accessToken: "t", provider }, {});
    },
    onConnectedAccount: async <T>(input: {
      readonly userId: string;
      readonly provider: string;
      readonly execute: FakeExecute<T>;
    }) => {
      if (input.provider !== "google") throw new Error("Not connected.");
      return input.execute(
        calendarFor(input.userId),
        { accessToken: "t", provider: input.provider },
        {}
      );
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { makeInvite, presentInviteCode, tapInvite, tapConfirm } =
  await import("@agent/lib/circles/invites");
const { setCareReminder, sweepCare, tapCare, lookUnconfirmed } =
  await import("@agent/lib/circles/care");
const { secondYesFor, secondYesForPress, tapSpend, goAheadWords } =
  await import("@agent/lib/circles/approvals");
const { payByUpi } = await import("@agent/tools/pay");
const { messagingAuth } = await import("@agent/lib/messaging/attributes");
const { toolContextFor } = await import("../../helpers/tool-context");
const { watchEta, checkEtaWatches } = await import("@agent/lib/circles/eta");
const { checkForScam } = await import("@agent/lib/circles/scam");
const { endScopeWith, personNamed, circleView } =
  await import("@agent/lib/circles/scopes");
const { findTimeWith, proposeTime, tapTime } =
  await import("@agent/lib/circles/time");
const { forgetCircleCopiesOf } = await import("@agent/lib/circles/forget");
const { setSimpleMode } = await import("@agent/lib/circles/parent");
const { chatOf, reachMember, retryHeldLines } =
  await import("@agent/lib/circles/reach");

beforeAll(async () => {
  // The tree's schema, as the wave's one migration (XI1) has it.
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.said = [];
  out.reached = [];
  out.edits = [];
  out.events = [];
  out.busy = new Map();
  out.handed = [];
  out.eventFails = new Map();
  out.tried = [];
});

let count = 0;

async function someone(name: string, zone = "Asia/Kolkata") {
  count += 1;
  const externalId = String(91_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    timezone: zone,
    timezoneSource: "stated",
    method: "channel_sender",
    syntheticEmail: `circle-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "in",
  });
  await setCallName(database, {
    channel: "telegram",
    externalId,
    name,
    source: "stated",
  });
  const chat = await chatOf(conversationId);
  if (!chat) throw new Error("No chat.");
  return {
    name,
    externalId,
    userId: identity.userId,
    conversationId,
    chat,
    tapper: {
      userId: identity.userId,
      conversationId,
      market: "in",
      subjectHash: chat.subjectHash,
    },
  };
}

type Person = Awaited<ReturnType<typeof someone>>;

function message(who: Person, text: string, senderName = who.name) {
  count += 1;
  return {
    type: "message.in" as const,
    eventId: `circle-event-${String(count)}`,
    occurredAt: new Date().toISOString(),
    conversation: {
      channel: "telegram" as const,
      conversationId: who.externalId,
    },
    message: {
      conversation: {
        channel: "telegram" as const,
        conversationId: who.externalId,
      },
      messageId: `circle-m-${String(count)}`,
    },
    senderId: who.externalId,
    senderName,
    text,
    attachments: [],
    transport: "telegram" as const,
  };
}

function tapOn(who: Person, value: string) {
  count += 1;
  return {
    type: "choice.in" as const,
    eventId: `circle-tap-${String(count)}`,
    occurredAt: new Date().toISOString(),
    conversation: {
      channel: "telegram" as const,
      conversationId: who.externalId,
    },
    message: {
      conversation: {
        channel: "telegram" as const,
        conversationId: who.externalId,
      },
      messageId: `circle-card-${String(count)}`,
    },
    senderId: who.externalId,
    transport: "telegram" as const,
    optionId: value,
  };
}

/** The button with this label, as its key read back. */
function buttonOf(rows: Said["buttons"], label: RegExp) {
  const button = rows?.flat().find((each) => label.test(each.label));
  if (!button) throw new Error(`No button ${String(label)}.`);
  const tap = readCircleKey(button.value);
  if (!tap) throw new Error(`Not a circle key: ${button.value}`);
  return { value: button.value, tap };
}

/** A tool's context, which nothing on these paths reads: its vendors are stood in for above. */
function toolContext(
  callId: string
): Parameters<typeof findTimeWith>[0]["ctx"] {
  // SAFETY: `findTimeWith` and `checkForScam` hand this only to `withConnectedAccount` and
  // `turnStack`, both stood in for above, and neither reads it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A context nothing reads.
  return { abortSignal: AbortSignal.timeout(5000), callId } as never;
}

function codeIn(text: string) {
  const found = /CIRCLE (\d{4}) (\d{4})/u.exec(text);
  if (!found) throw new Error(`No code in: ${text}`);
  return `${found[1] ?? ""}${found[2] ?? ""}`;
}

/** An invite made, opened by the joiner, its lines kept as given, agreed, and confirmed. */
async function joinedCircle(input: {
  readonly inviter: Person;
  readonly joiner: Person;
  readonly called: string;
  readonly asks: Parameters<typeof makeInvite>[0]["asks"];
  readonly relation?: Parameters<typeof makeInvite>[0]["relation"];
  readonly drop?: readonly number[];
}) {
  const now = Date.now();
  const made = await makeInvite({
    conversationId: input.inviter.conversationId,
    userId: input.inviter.userId,
    called: input.called,
    relation: input.relation ?? "family",
    asks: input.asks,
    subjectHash: input.inviter.chat.subjectHash,
    now,
  });
  if (!made.made) throw new Error("No invite.");
  const sent = out.said.find((said) => said.key === `circle-invite:${made.id}`);
  const code = codeIn(sent?.body ?? "");
  await presentInviteCode({
    here: input.joiner.chat,
    message: message(input.joiner, `/start CIRCLE-${code}`),
    code,
    now,
  });
  const card = out.said.at(-1);
  /* oxlint-disable eslint/no-await-in-loop -- Each tap in order, as a person makes them. */
  for (const line of input.drop ?? []) {
    const toggle = buttonOf(
      card?.buttons,
      new RegExp(`^✅ ${String(line + 1)}\\. `, "u")
    );
    if (toggle.tap.kind !== "invite_toggle") throw new Error("Not a toggle.");
    await tapInvite({
      tap: toggle.tap,
      event: tapOn(input.joiner, toggle.value),
      tapper: input.joiner.tapper,
      now,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const agree = buttonOf(card?.buttons, /^(?:Agree|मंज़ूर है)$/u);
  if (agree.tap.kind !== "invite_yes") throw new Error("Not agree.");
  await tapInvite({
    tap: agree.tap,
    event: tapOn(input.joiner, agree.value),
    tapper: input.joiner.tapper,
    now,
  });
  const question = out.said.find((said) =>
    said.key.startsWith("circle-confirm:")
  );
  const yes = buttonOf(question?.buttons, /^Yes, that's /u);
  if (yes.tap.kind !== "confirm_yes") throw new Error("Not confirm.");
  await tapConfirm({
    tap: yes.tap,
    event: tapOn(input.inviter, yes.value),
    tapper: input.inviter.tapper,
    now,
  });
  return { code, card, question };
}

describe("an invite", () => {
  it("shares nothing until the person invited agrees and the inviter confirms it's them", async () => {
    const yash = await someone("Yash");
    const mum = await someone("Sunita");
    const now = Date.now();
    const made = await makeInvite({
      conversationId: yash.conversationId,
      userId: yash.userId,
      called: "Mum",
      relation: "family",
      asks: [
        { scope: "care_reminders", whose: "theirs" },
        { scope: "escalate", whose: "theirs" },
        { scope: "eta", whose: "mine" },
      ],
      subjectHash: yash.chat.subjectHash,
      now,
    });
    expect(made.made).toBe(true);
    const sent = out.said.at(-1);
    expect(sent?.body).toContain("https://t.me/circle_test_bot?start=CIRCLE-");
    expect(sent?.buttons?.flat()[0]?.label).toBe("Copy the code");
    const code = codeIn(sent?.body ?? "");

    await presentInviteCode({
      here: mum.chat,
      message: message(mum, `/start CIRCLE-${code}`),
      code,
      now,
    });
    const card = out.said.at(-1);
    expect(card?.conversationId).toBe(mum.conversationId);
    expect(card?.body).toContain("Yash asks to add you to their circle");
    expect(card?.body).toContain(
      "✅ 1. Yash can set reminders that come to you."
    );
    expect(card?.body).toContain(
      "✅ 2. Yash is told if you don't tap a reminder within an hour."
    );
    expect(card?.body).toContain(
      "✅ 3. Yash can send you about how far away they are."
    );
    // One button a row: big, and each says what it does.
    expect(card?.buttons?.every((row) => row.length === 1)).toBe(true);
    expect(await database.select().from(circleScopeRows)).toHaveLength(0);

    // Shown in Hindi, at a tap.
    const hindi = buttonOf(card?.buttons, /^हिंदी में$/u);
    if (hindi.tap.kind !== "invite_language")
      throw new Error("Not a language tap.");
    await tapInvite({
      tap: hindi.tap,
      event: tapOn(mum, hindi.value),
      tapper: mum.tapper,
      now,
    });
    expect(out.edits.at(-1)?.text).toContain("आपको");

    // She drops the ETA line, and agrees to the rest.
    const toggle = buttonOf(card?.buttons, /^✅ 3\. /u);
    if (toggle.tap.kind !== "invite_toggle") throw new Error("Not a toggle.");
    await tapInvite({
      tap: toggle.tap,
      event: tapOn(mum, toggle.value),
      tapper: mum.tapper,
      now,
    });
    expect(out.edits.at(-1)?.text).toContain("⬜ 3.");
    const agree = buttonOf(card?.buttons, /^Agree$/u);
    if (agree.tap.kind !== "invite_yes") throw new Error("Not agree.");
    await tapInvite({
      tap: agree.tap,
      event: tapOn(mum, agree.value),
      tapper: mum.tapper,
      now,
    });
    // Still nothing shared: the inviter has to say it's her.
    expect(await database.select().from(circleScopeRows)).toHaveLength(0);
    const question = out.said.find((said) =>
      said.key.startsWith("circle-confirm:")
    );
    expect(question?.conversationId).toBe(yash.conversationId);
    expect(question?.body).toContain(
      "Sunita on Telegram opened your invite for Mum"
    );
    expect(question?.body).not.toContain("how far away");

    // Someone else tapping her card, or his question, changes nothing.
    const stranger = await someone("Raj");
    const yes = buttonOf(question?.buttons, /^Yes, that's Mum$/u);
    if (yes.tap.kind !== "confirm_yes") throw new Error("Not confirm.");
    await tapConfirm({
      tap: yes.tap,
      event: tapOn(stranger, yes.value),
      tapper: stranger.tapper,
      now,
    });
    expect(await database.select().from(circleScopeRows)).toHaveLength(0);

    await tapConfirm({
      tap: yes.tap,
      event: tapOn(yash, yes.value),
      tapper: yash.tapper,
      now,
    });
    const scopes = await database.select().from(circleScopeRows);
    expect(scopes.map((scope) => scope.scope).toSorted()).toEqual([
      "care_reminders",
      "escalate",
    ]);
    expect(scopes.every((scope) => scope.subjectUserId === mum.userId)).toBe(
      true
    );
    expect(
      scopes.every((scope) => scope.subjectYesAt && scope.viewerYesAt)
    ).toBe(true);
    // Both told, and she is offered simple mode, once.
    expect(
      out.said.some((said) =>
        said.body.startsWith("Done: Mum is in your circle.")
      )
    ).toBe(true);
    expect(
      out.said.some(
        (said) =>
          said.conversationId === mum.conversationId &&
          said.body.startsWith("हो गया: आप Yash के सर्कल में हैं।")
      )
    ).toBe(true);
    expect(
      out.said.some((said) => said.key.startsWith("circle-simple-offer:"))
    ).toBe(true);

    // The same code again is spent.
    await presentInviteCode({
      here: stranger.chat,
      message: message(stranger, `CIRCLE ${code.slice(0, 4)} ${code.slice(4)}`),
      code,
      now,
    });
    expect(out.said.at(-1)?.body).toBe(
      "That invite has already been used or has run out. Ask for a new one."
    );
    const view = await circleView(yash.userId, yash.conversationId);
    expect(view.text).toContain("Mum:");
    expect(view.text).toContain("You can set reminders that go to Mum.");
  });

  it("turns a wrong code away, and the inviter's own", async () => {
    const yash = await someone("Yash");
    const now = Date.now();
    await presentInviteCode({
      here: yash.chat,
      message: message(yash, "CIRCLE 0000 0001"),
      code: "00000001",
      now,
    });
    expect(out.said.at(-1)?.body).toContain("doesn't match an open invite");
    await makeInvite({
      conversationId: yash.conversationId,
      userId: yash.userId,
      called: "Dhruv",
      relation: "cofounder",
      asks: [{ scope: "free_busy", whose: "both" }],
      subjectHash: yash.chat.subjectHash,
      now,
    });
    const code = codeIn(out.said.at(-1)?.body ?? "");
    await presentInviteCode({
      here: yash.chat,
      message: message(yash, `CIRCLE-${code}`),
      code,
      now,
    });
    expect(out.said.at(-1)?.body).toBe(
      "That's your own invite. Send it to the person you want in your circle."
    );
  });
});

describe("care for a parent (CR-01)", () => {
  it("reminds Mum in Hindi with big buttons, and tells her son of no tap only because she agreed", async () => {
    const dhruv = await someone("Dhruv");
    const mum = await someone("Kamla");
    await joinedCircle({
      inviter: dhruv,
      joiner: mum,
      called: "Mummy",
      asks: [
        { scope: "care_reminders", whose: "theirs" },
        { scope: "escalate", whose: "theirs", windowMinutes: 60 },
      ],
    });
    await setSimpleMode({
      userId: mum.userId,
      conversationId: mum.conversationId,
      on: true,
      language: "hi",
      subjectHash: mum.chat.subjectHash,
      market: "in",
      now: Date.now(),
    });
    const set = await setCareReminder({
      setterUserId: dhruv.userId,
      forUserId: mum.userId,
      linkId: (await personNamed(dhruv.userId, "Mummy"))?.link.id,
      words: "BP की गोली",
      at: "08:00",
      days: [],
      subjectHash: dhruv.chat.subjectHash,
      market: "in",
      now: Date.now(),
    });
    if (!set.set) throw new Error(`Not set: ${set.reason}`);
    expect(set.toldIfNoTap).toEqual(["you"]);

    // Its time comes.
    out.reached = [];
    const sent = await sweepCare(set.firstAt + 1000);
    expect(sent.sent).toBe(1);
    const reminder = out.reached.at(-1);
    expect(reminder?.conversationId).toBe(mum.conversationId);
    expect(reminder?.kind).toBe("reminder");
    expect(reminder?.text).toBe(
      "⏰ BP की गोली का समय हो गया है। (Dhruv ने यह रिमाइंडर लगाया है।)"
    );
    expect(
      reminder?.buttons?.map((row) => row.map((button) => button.label))
    ).toEqual([["✅ हो गया"], ["⏰ 10 मिनट बाद"]]);
    // A second sweep sends nothing more.
    expect((await sweepCare(set.firstAt + 2000)).sent).toBe(0);

    // Her son's missed-tap watch, his own, quiet until the hour is up.
    const [watch] = await database
      .select()
      .from(monitors)
      .where(eq(monitors.kind, "unconfirmed"));
    expect(watch?.createdByUserId).toBe(`better-auth:${dhruv.userId}`);
    expect(watch?.conversationId).toBe(dhruv.conversationId);
    const target = monitorTargetSchema.parse(watch?.target);
    if (target.kind !== "unconfirmed")
      throw new Error("Not a missed-tap watch.");
    expect(
      await lookUnconfirmed({
        target,
        viewerUserId: dhruv.userId,
        now: set.firstAt + 30 * 60_000,
      })
    ).toEqual({ outcome: "quiet", nextAt: target.by });
    const hit = await lookUnconfirmed({
      target,
      viewerUserId: dhruv.userId,
      now: target.by + 1000,
    });
    expect(hit).toEqual({
      outcome: "hit",
      text: "Mummy hasn't tapped their 8:00 am reminder (BP की गोली) yet. It went an hour ago.",
    });

    // She taps done after: the reminder ticks in place, and her son hears it was done.
    const done = buttonOf(reminder?.buttons, /^✅ हो गया$/u);
    if (done.tap.kind !== "care_done") throw new Error("Not done.");
    out.reached = [];
    await tapCare({
      tap: done.tap,
      event: tapOn(mum, done.value),
      tapper: mum.tapper,
      now: target.by + 5 * 60_000,
    });
    expect(out.edits.at(-1)?.text).toMatch(
      /^✅ BP की गोली: \d{2}:\d{2} पर हो गया।$/u
    );
    expect(out.reached.at(-1)?.conversationId).toBe(dhruv.conversationId);
    expect(out.reached.at(-1)?.text).toBe(
      "Update: Mummy tapped done on their 8:00 am reminder (BP की गोली)."
    );
    // Once done, the watch has nothing more to say.
    expect(
      await lookUnconfirmed({
        target,
        viewerUserId: dhruv.userId,
        now: target.by + 10 * 60_000,
      })
    ).toEqual({
      outcome: "ended",
    });
  });

  it("tells nobody of no tap where the parent never agreed to it", async () => {
    const son = await someone("Arjun");
    const dad = await someone("Ramesh");
    await joinedCircle({
      inviter: son,
      joiner: dad,
      called: "Papa",
      asks: [
        { scope: "care_reminders", whose: "theirs" },
        { scope: "escalate", whose: "theirs" },
      ],
      // He keeps reminders, and drops being escalated.
      drop: [1],
    });
    const set = await setCareReminder({
      setterUserId: son.userId,
      forUserId: dad.userId,
      linkId: (await personNamed(son.userId, "Papa"))?.link.id,
      words: "walk",
      at: "07:30",
      days: [],
      subjectHash: son.chat.subjectHash,
      market: "in",
      now: Date.now(),
    });
    if (!set.set) throw new Error("Not set.");
    expect(set.toldIfNoTap).toEqual([]);
    await database.delete(monitors);
    await sweepCare(set.firstAt + 1000);
    expect(
      await database
        .select()
        .from(monitors)
        .where(eq(monitors.kind, "unconfirmed"))
    ).toHaveLength(0);
  });

  it("lets nobody set a reminder for someone who did not let them, and stops theirs when the line goes", async () => {
    const son = await someone("Kabir");
    const mum = await someone("Meena");
    const stranger = await someone("Vikram");
    expect(
      await setCareReminder({
        setterUserId: stranger.userId,
        forUserId: mum.userId,
        linkId: undefined,
        words: "pills",
        at: "09:00",
        days: [],
        subjectHash: stranger.chat.subjectHash,
        market: "in",
        now: Date.now(),
      })
    ).toEqual({ set: false, reason: "not_allowed" });
    await joinedCircle({
      inviter: son,
      joiner: mum,
      called: "Ma",
      asks: [{ scope: "care_reminders", whose: "theirs" }],
    });
    const person = await personNamed(son.userId, "Ma");
    if (!person) throw new Error("No person.");
    const set = await setCareReminder({
      setterUserId: son.userId,
      forUserId: mum.userId,
      linkId: person.link.id,
      words: "pills",
      at: "09:00",
      days: [],
      subjectHash: son.chat.subjectHash,
      market: "in",
      now: Date.now(),
    });
    expect(set.set).toBe(true);
    // She takes it back: his reminders for her stop with it, and he is told.
    const herView = await personNamed(mum.userId, "Kabir");
    if (!herView) throw new Error("No link from her side.");
    out.reached = [];
    const ended = await endScopeWith({
      userId: mum.userId,
      person: herView,
      scope: "care_reminders",
      whose: "mine",
      subjectHash: mum.chat.subjectHash,
      market: "in",
      now: Date.now(),
    });
    expect(ended.outcome).toBe("ended");
    expect(out.reached.at(-1)?.conversationId).toBe(son.conversationId);
    expect(out.reached.at(-1)?.text).toBe(
      "Ma stopped this: You can set reminders that go to Ma."
    );
    expect(
      await database
        .select()
        .from(careReminders)
        .where(eq(careReminders.userId, mum.userId))
    ).toHaveLength(0);
  });
});

describe("two-person approvals (CR-02)", () => {
  it("holds a spend over the couple's cap for the partner's tap, bound to the store and total", async () => {
    const yash = await someone("Yash");
    const priya = await someone("Priya");
    await joinedCircle({
      inviter: yash,
      joiner: priya,
      called: "Priya",
      relation: "partner",
      asks: [
        {
          scope: "spend_approval",
          whose: "both",
          capMinor: 2_000_000,
          currency: "INR",
        },
      ],
    });
    const spend = {
      userId: yash.userId,
      conversationId: yash.conversationId,
      payee: "https://www.amazon.in",
      what: "1 × Stroller X",
      amountMinor: 2_499_900,
      currency: "INR",
      subjectHash: yash.chat.subjectHash,
      market: "in",
    };
    // Under the cap: nothing waits.
    expect(
      await secondYesFor({ ...spend, amountMinor: 1_500_000, now: Date.now() })
    ).toEqual({
      outcome: "clear",
    });
    out.reached = [];
    const waiting = await secondYesFor({ ...spend, now: Date.now() });
    expect(waiting).toMatchObject({
      outcome: "waiting",
      approver: "Priya",
      askedNow: true,
    });
    const ask = out.reached.at(-1);
    expect(ask?.conversationId).toBe(priya.conversationId);
    expect(ask?.text).toBe(
      "Yash wants to spend ₹24,999.00 at https://www.amazon.in: 1 × Stroller X. It's over the ₹20,000.00 you both agreed, so it waits for your tap."
    );
    // Asked once: a retry before her answer asks nobody again.
    expect(await secondYesFor({ ...spend, now: Date.now() })).toMatchObject({
      outcome: "waiting",
      askedNow: false,
    });
    expect(out.reached).toHaveLength(1);
    // Only she can approve it.
    const approve = buttonOf(ask?.buttons, /^Approve ₹24,999\.00$/u);
    if (approve.tap.kind !== "spend_yes") throw new Error("Not approve.");
    await tapSpend({
      tap: approve.tap,
      event: tapOn(yash, approve.value),
      tapper: yash.tapper,
      now: Date.now(),
    });
    expect(await secondYesFor({ ...spend, now: Date.now() })).toMatchObject({
      outcome: "waiting",
    });
    await tapSpend({
      tap: approve.tap,
      event: tapOn(priya, approve.value),
      tapper: priya.tapper,
      now: Date.now(),
    });
    const told = out.reached.at(-1);
    expect(told?.conversationId).toBe(yash.conversationId);
    expect(told?.text).toBe(
      "Priya approved ₹24,999.00 at https://www.amazon.in (1 × Stroller X)."
    );
    const go = buttonOf(told?.buttons, /^Go ahead$/u);
    if (go.tap.kind !== "spend_go") throw new Error("Not go ahead.");
    expect(
      await goAheadWords({ tap: go.tap, tapper: yash.tapper, now: Date.now() })
    ).toBe(
      "Priya approved it. Go ahead with 1 × Stroller X at https://www.amazon.in for ₹24,999.00."
    );
    // Another total, or another store, is not covered.
    expect(
      await secondYesFor({ ...spend, amountMinor: 2_500_000, now: Date.now() })
    ).toMatchObject({ outcome: "waiting", askedNow: true });
    // The approval carries on once, then is spent.
    expect(await secondYesFor({ ...spend, now: Date.now() })).toEqual({
      outcome: "approved",
      approver: "Priya",
    });
    expect(await secondYesFor({ ...spend, now: Date.now() })).toMatchObject({
      outcome: "waiting",
      askedNow: true,
    });
  });

  // Requirement 4 of wave 9 (XJ2): a press that commits on a site is held by its one total, and
  // a UPI link handed to their own app waits as any spend does.
  // C3V16 (cold verifier c3): a trial's press, nothing due now and a charge to come, is measured
  // on the charge to come (C3F5, finding 99): over the cap it sends the other person the card for
  // that amount, and under it the press goes on to their own question.
  it("measures a trial's press on its later charge", async () => {
    const dev = await someone("Dev");
    const meera = await someone("Meera");
    await joinedCircle({
      inviter: dev,
      joiner: meera,
      called: "Meera",
      relation: "partner",
      asks: [
        {
          scope: "spend_approval",
          whose: "both",
          capMinor: 2_000_000,
          currency: "INR",
        },
      ],
    });
    out.tasks.set("task-trial", { conversationId: dev.conversationId });
    const press = {
      taskId: "task-trial",
      userId: dev.userId,
      market: "in",
      subjectHash: dev.chat.subjectHash,
      site: "stream.example",
      button: "Start free trial",
      total: "₹0.00",
      repeat: "₹0.00 today, then ₹24,999.00/year",
      currency: "INR",
    };
    out.reached = [];
    expect(await secondYesForPress(press)).toContain("waits for Meera's tap");
    expect(out.reached.at(-1)?.text).toContain("Dev wants to spend ₹24,999.00");
    expect(
      await secondYesForPress({
        ...press,
        repeat: "₹0.00 today, then ₹1,499.00/year",
      })
    ).toBeUndefined();
  });

  it("holds a press over the cap by its one total, and a UPI link too, until the partner's yes", async () => {
    const dev = await someone("Dev");
    const meera = await someone("Meera");
    await joinedCircle({
      inviter: dev,
      joiner: meera,
      called: "Meera",
      relation: "partner",
      asks: [
        {
          scope: "spend_approval",
          whose: "both",
          capMinor: 2_000_000,
          currency: "INR",
        },
      ],
    });
    out.tasks.set("task-dev", { conversationId: dev.conversationId });
    const press = {
      taskId: "task-dev",
      userId: dev.userId,
      market: "in",
      subjectHash: dev.chat.subjectHash,
      site: "store.example",
      button: "Place order",
      // As the binding holds it: written once on the page, lower case and no spaces.
      total: "₹24,999.00",
      currency: "INR",
    };
    out.reached = [];
    expect(await secondYesForPress(press)).toContain("waits for Meera's tap");
    expect(out.reached.at(-1)?.text).toBe(
      "Dev wants to spend ₹24,999.00 at store.example: Place order. It's over the ₹20,000.00 you both agreed, so it waits for your tap."
    );
    // Under the cap, the press goes on to their own question.
    expect(
      await secondYesForPress({ ...press, total: "₹1,500.00" })
    ).toBeUndefined();
    // With a cap standing, a total that cannot be read as money is held, never let through
    // (cold audit 33), and so is one with digits but no currency it names (cold audit 280).
    expect(await secondYesForPress({ ...press, total: "see page" })).toContain(
      "Nothing was pressed"
    );
    expect(
      await secondYesForPress({ ...press, total: "Total 1,299.00" })
    ).toContain("Nothing was pressed");
    // A job whose row is gone presses nothing.
    expect(
      await secondYesForPress({ ...press, taskId: "task-gone" })
    ).toContain("Nothing was pressed");
    // Her yes lets exactly one press through.
    const approve = buttonOf(out.reached.at(-1)?.buttons, /^Approve /u);
    if (approve.tap.kind !== "spend_yes") throw new Error("Not approve.");
    await tapSpend({
      tap: approve.tap,
      event: tapOn(meera, approve.value),
      tapper: meera.tapper,
      now: Date.now(),
    });
    expect(await secondYesForPress(press)).toBeUndefined();
    expect(await secondYesForPress(press)).toContain("Nothing was pressed");

    // A UPI link for ₹50,000 goes to nobody's app before her yes.
    const auth = messagingAuth({
      userId: dev.userId,
      channel: "telegram",
      conversationId: dev.conversationId,
      conversation: dev.chat.conversation,
      market: "in",
      route: "chat",
      turnKey: "turn-upi",
      inboundId: 1n,
      subjectHash: dev.chat.subjectHash,
    });
    const context = toolContextFor({
      auth: { current: auth, initiator: auth },
    });
    const upi = {
      payee_address: "sunita@okbank",
      payee_name: "Sunita",
      amount_minor: 5_000_000,
      note: "rent",
    };
    out.reached = [];
    const held = await payByUpi.execute(upi, context);
    expect(held).toMatchObject({ handed: false });
    expect(out.handed).toEqual([]);
    expect(out.reached.at(-1)?.text).toBe(
      "Dev wants to spend ₹50,000.00 at sunita@okbank: UPI payment to Sunita for rent. It's over the ₹20,000.00 you both agreed, so it waits for your tap."
    );
    const yes = buttonOf(out.reached.at(-1)?.buttons, /^Approve /u);
    if (yes.tap.kind !== "spend_yes") throw new Error("Not approve.");
    await tapSpend({
      tap: yes.tap,
      event: tapOn(meera, yes.value),
      tapper: meera.tapper,
      now: Date.now(),
    });
    expect(await payByUpi.execute(upi, context)).toMatchObject({
      handed: true,
    });
    expect(out.handed).toEqual([
      { payee: "sunita@okbank", amountMinor: 5_000_000 },
    ]);
  });

  it("lets a decline stand for that spend", async () => {
    const asha = await someone("Asha");
    const ravi = await someone("Ravi");
    await joinedCircle({
      inviter: asha,
      joiner: ravi,
      called: "Ravi",
      relation: "partner",
      asks: [
        {
          scope: "spend_approval",
          whose: "mine",
          capMinor: 500_000,
          currency: "INR",
        },
      ],
    });
    const spend = {
      userId: asha.userId,
      conversationId: asha.conversationId,
      payee: "flipkart.com",
      what: "a phone",
      amountMinor: 1_999_900,
      currency: "INR",
      subjectHash: asha.chat.subjectHash,
      market: "in",
    };
    out.reached = [];
    await secondYesFor({ ...spend, now: Date.now() });
    const decline = buttonOf(out.reached.at(-1)?.buttons, /^Decline$/u);
    if (decline.tap.kind !== "spend_no") throw new Error("Not decline.");
    await tapSpend({
      tap: decline.tap,
      event: tapOn(ravi, decline.value),
      tapper: ravi.tapper,
      now: Date.now(),
    });
    expect(out.reached.at(-1)?.text).toBe(
      "Ravi declined ₹19,999.00 at flipkart.com (a phone), so nothing will be paid."
    );
    expect(await secondYesFor({ ...spend, now: Date.now() })).toEqual({
      outcome: "declined",
      approver: "Ravi",
    });
    // His own spends were never capped: only hers were asked for.
    expect(
      await secondYesFor({
        ...spend,
        userId: ravi.userId,
        conversationId: ravi.conversationId,
        now: Date.now(),
      })
    ).toEqual({ outcome: "clear" });
  });
});

describe("finding a time between two of our people (MC-05)", () => {
  it("shows only slots both have free, and one yes puts it in both calendars", async () => {
    const yash = await someone("Yash", "Asia/Kolkata");
    const dhruv = await someone("Dhruv", "Australia/Sydney");
    await joinedCircle({
      inviter: yash,
      joiner: dhruv,
      called: "Dhruv",
      relation: "cofounder",
      asks: [{ scope: "free_busy", whose: "both" }],
    });
    const person = await personNamed(yash.userId, "Dhruv");
    if (!person) throw new Error("No person.");
    out.me = yash.userId;
    const from = new Date(Date.now() + 24 * 60 * 60_000);
    from.setUTCHours(0, 0, 0, 0);
    const to = new Date(from.getTime() + 2 * 24 * 60 * 60_000);
    // Dhruv's whole first day is busy; neither calendar's events are ever read.
    out.busy.set(dhruv.userId, [
      {
        start: from.toISOString(),
        end: new Date(from.getTime() + 24 * 60 * 60_000).toISOString(),
      },
    ]);
    const found = await findTimeWith({
      ctx: toolContext("find"),
      userId: yash.userId,
      conversationId: yash.conversationId,
      person,
      minutes: 30,
      from: from.toISOString(),
      to: to.toISOString(),
      count: 3,
      now: Date.now(),
    });
    if (!found.found) throw new Error(`Nothing found: ${found.reason}`);
    expect(found.bothSeen).toBe(true);
    expect(
      found.slots.every(
        (slot) => Date.parse(slot.start) >= from.getTime() + 24 * 60 * 60_000
      )
    ).toBe(true);
    expect(JSON.stringify(found)).not.toMatch(/summary|attendee/u);
    const [slot] = found.slots;
    if (!slot) throw new Error("No slot.");
    out.reached = [];
    const asked = await proposeTime({
      userId: yash.userId,
      conversationId: yash.conversationId,
      person,
      start: slot.start,
      minutes: 30,
      title: undefined,
      bothSeen: true,
      subjectHash: yash.chat.subjectHash,
      market: "in",
      now: Date.now(),
    });
    expect(asked.asked).toBe(true);
    const ask = out.reached.at(-1);
    expect(ask?.conversationId).toBe(dhruv.conversationId);
    expect(ask?.text).toContain("Yash asks for 30 minutes with you:");
    expect(ask?.text).toContain("AEDT");
    const yes = buttonOf(ask?.buttons, /^Yes, that works$/u);
    if (yes.tap.kind !== "time_yes") throw new Error("Not yes.");
    await tapTime({
      tap: yes.tap,
      event: tapOn(dhruv, yes.value),
      tapper: dhruv.tapper,
      now: Date.now(),
    });
    expect(out.events.map((event) => event.userId)).toEqual([
      yash.userId,
      dhruv.userId,
    ]);
    // One video link between them.
    expect(out.events[1]?.location).toBe("https://meet.example/abc-defg-hij");
    expect(out.reached.at(-1)?.conversationId).toBe(yash.conversationId);
    expect(out.reached.at(-1)?.text).toContain("Dhruv said yes:");
    // A second tap books nothing more.
    await tapTime({
      tap: yes.tap,
      event: tapOn(dhruv, yes.value),
      tapper: dhruv.tapper,
      now: Date.now(),
    });
    expect(out.events).toHaveLength(2);
  });

  // ONP10: an event whose answer was lost may be on that calendar already. Its line says so, never
  // "I couldn't put it in your calendar"; it is never made on their other calendar too, and nothing
  // of ours makes it again. A clear refusal keeps today's line.
  it.each([
    [
      "lost",
      () =>
        new PortError("connector.outcome_unknown", "Lost.", {
          retryable: true,
        }),
      "I couldn't tell whether it reached your calendar, so it may be there already: check before adding it yourself. I won't add it again unless you ask.",
      "add it there yourself",
    ],
    [
      "refused",
      () => new PortError("connector.bad_request", "Refused."),
      "I couldn't put it in your calendar, so add it there yourself",
      "may be there already",
    ],
  ] as const)(
    "an event whose create is %s is said in its own words, and made nowhere else",
    async (_how, fails, line, never) => {
      const asker = await someone("Asha", "Asia/Kolkata");
      const other = await someone("Kabir", "Asia/Kolkata");
      await joinedCircle({
        inviter: asker,
        joiner: other,
        called: "Kabir",
        relation: "cofounder",
        asks: [{ scope: "free_busy", whose: "both" }],
      });
      const person = await personNamed(asker.userId, "Kabir");
      if (!person) throw new Error("No person.");
      const start = new Date(Date.now() + 2 * 24 * 60 * 60_000);
      start.setUTCHours(6, 0, 0, 0);
      out.reached = [];
      await proposeTime({
        userId: asker.userId,
        conversationId: asker.conversationId,
        person,
        start: start.toISOString(),
        minutes: 30,
        title: undefined,
        bothSeen: true,
        subjectHash: asker.chat.subjectHash,
        market: "in",
        now: Date.now(),
      });
      const yes = buttonOf(out.reached.at(-1)?.buttons, /^Yes, that works$/u);
      if (yes.tap.kind !== "time_yes") throw new Error("Not yes.");
      out.eventFails.set(asker.userId, fails());
      out.eventFails.set(other.userId, fails());
      await tapTime({
        tap: yes.tap,
        event: tapOn(other, yes.value),
        tapper: other.tapper,
        now: Date.now(),
      });
      // Each calendar was tried once, on its own provider alone.
      expect(out.tried).toEqual([asker.userId, other.userId]);
      expect(out.events).toEqual([]);
      const toAsker = out.reached.at(-1);
      expect(toAsker?.conversationId).toBe(asker.conversationId);
      expect(toAsker?.text).toContain(line);
      expect(toAsker?.text).not.toContain(never);
      const toOther = out.said.at(-1)?.body ?? "";
      expect(toOther).toContain(line);
      expect(toOther).not.toContain(never);
    }
  );

  it("finds nothing with someone who doesn't share free and busy times", async () => {
    const a = await someone("Neha");
    const b = await someone("Rohan");
    await joinedCircle({
      inviter: a,
      joiner: b,
      called: "Rohan",
      asks: [{ scope: "free_busy", whose: "mine" }],
    });
    const person = await personNamed(a.userId, "Rohan");
    if (!person) throw new Error("No person.");
    const found = await findTimeWith({
      ctx: toolContext("find"),
      userId: a.userId,
      conversationId: a.conversationId,
      person,
      minutes: 30,
      from: new Date(Date.now() + 86_400_000).toISOString(),
      to: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      count: 3,
      now: Date.now(),
    });
    expect(found).toEqual({ found: false, reason: "not_shared" });
  });
});

describe("a line that can wait", () => {
  it("waits out the other person's quiet hours, then goes once", async () => {
    const dhruv = await someone("Dhruv", "Australia/Sydney");
    out.reached = [];
    out.holdOnce.add("circle-left:held");
    expect(
      await reachMember({
        userId: dhruv.userId,
        key: "circle-left:held",
        text: "Yash left your circle, so nothing is shared between you any more.",
        now: Date.now(),
      })
    ).toBe("held");
    expect(out.reached).toHaveLength(0);
    expect(await retryHeldLines(Date.now() + 2000)).toBe(1);
    expect(out.reached.at(-1)?.conversationId).toBe(dhruv.conversationId);
    // Gone once: nothing is held any more.
    expect(await retryHeldLines(Date.now() + 4000)).toBe(0);
  });

  it("goes at once when it can't wait, still through the person's own gate", async () => {
    const isha = await someone("Isha");
    out.reached = [];
    await reachMember({
      userId: isha.userId,
      key: "urgent-one",
      text: "now",
      urgent: true,
      now: Date.now(),
    });
    await reachMember({
      userId: isha.userId,
      key: "patient-one",
      text: "later",
      now: Date.now(),
    });
    expect(
      out.reached.map((each) => [each.key, each.askedForThisTime])
    ).toEqual([
      ["urgent-one", true],
      ["patient-one", false],
    ]);
  });
});

describe("an ETA to family, and forgetting it", () => {
  it("tells Mum once when he is about 10 minutes away, and her forgetting him takes the copy", async () => {
    const yash = await someone("Yash");
    const mum = await someone("Sunita");
    await joinedCircle({
      inviter: yash,
      joiner: mum,
      called: "Mum",
      asks: [{ scope: "eta", whose: "mine" }],
    });
    const person = await personNamed(yash.userId, "Mum");
    if (!person) throw new Error("No person.");
    const home = { name: "home", latitude: 28.4595, longitude: 77.0266 };
    const now = Date.now();
    const share = async (latitude: number, longitude: number, at: number) =>
      savePresence(database, {
        userId: yash.userId,
        conversationId: yash.conversationId,
        providerMessageId: "live-1",
        latitude,
        longitude,
        at,
        until: now + 60 * 60_000,
      });
    await share(28.56, 77.11, now);
    out.reached = [];
    const watched = await watchEta({
      userId: yash.userId,
      person,
      place: home,
      withinMinutes: 10,
      mode: "drive",
      now,
    });
    expect(watched).toEqual({ set: true, firedAlready: false, sharing: true });
    expect(out.reached).toHaveLength(0);
    await share(28.47, 77.03, now + 60_000);
    expect(await checkEtaWatches(yash.userId, now + 60_000)).toBe(1);
    expect(await checkEtaWatches(yash.userId, now + 120_000)).toBe(0);
    const line = out.reached.find(
      (each) => each.conversationId === mum.conversationId
    );
    expect(line?.text).toMatch(
      /^Yash is about \d+ minutes from home \(\d+(?:\.\d)? km in a straight line\)\. Sent by Yash's AI assistant\.$/u
    );
    expect(
      out.reached.some((each) => each.conversationId === yash.conversationId)
    ).toBe(true);

    // The line about him in her chat is found and taken when he is forgotten.
    const key = line?.key ?? "";
    await reserveOutboundMessage(database, {
      conversationId: mum.conversationId,
      channel: "telegram",
      idempotencyKey: `proactive:${key}`,
      body: line?.text ?? "",
    });
    expect(
      await database
        .select()
        .from(circleLines)
        .where(eq(circleLines.subjectUserId, yash.userId))
    ).toHaveLength(1);
    const forgotten = await forgetCircleCopiesOf(yash.userId);
    expect(forgotten.taken).toBe(1);
    expect(
      await database
        .select()
        .from(conversationMessages)
        .where(eq(conversationMessages.idempotencyKey, `proactive:${key}`))
    ).toHaveLength(0);
  });
});

describe("a scam check", () => {
  it("never says safe, and tells the circle the signs and never the message", async () => {
    const son = await someone("Dev");
    const mum = await someone("Lata");
    await joinedCircle({
      inviter: son,
      joiner: mum,
      called: "Mum",
      asks: [{ scope: "scam_alerts", whose: "theirs" }],
    });
    const words =
      "Dear customer your KYC expired. Share the OTP sent to you and click https://bit.ly/kyc-now";
    out.decide = (questions) =>
      questions.map((question) => ({
        id: question.id,
        value: question.id === scamQuestionId("asks_secret_code"),
        probability:
          question.id === scamQuestionId("asks_secret_code") ? 0.96 : 0.1,
      }));
    out.reached = [];
    const turn: TurnAttributes = {
      channel: "telegram" as const,
      conversationId: mum.conversationId,
      conversation: {
        channel: "telegram" as const,
        conversationId: mum.externalId,
      },
      market: "in",
      route: "tools",
      turnKey: "turn-scam-1",
      inboundId: 1n,
      subjectHash: mum.chat.subjectHash,
    };
    const { reading, alerted } = await checkForScam({
      ctx: toolContext("c1"),
      turn,
      userId: mum.userId,
      message: words,
      now: Date.now(),
    });
    expect(reading.verdict).toBe("scam_signs");
    expect(reading.signs).toEqual(["asks_secret_code", "hidden_link"]);
    const answer = out.said.find((said) => said.key === "scam:turn-scam-1");
    expect(answer?.body).toMatch(
      /^⚠️ This has signs of a scam: it asks for a code, an OTP or a PIN; its link hides where it really goes\./u
    );
    expect(alerted).toBe(1);
    const alert = out.reached.at(-1);
    expect(alert?.conversationId).toBe(son.conversationId);
    expect(alert?.text).toContain(
      "Mum asked me about a message with signs of a scam"
    );
    expect(alert?.text).not.toContain("KYC");
    expect(alert?.text).not.toContain("bit.ly");

    // With every answer a no, it still never says safe.
    out.decide = (questions) =>
      questions.map((question) => ({
        id: question.id,
        value: false,
        probability: 0.02,
      }));
    out.reached = [];
    const calm = await checkForScam({
      ctx: toolContext("c2"),
      turn: { ...turn, turnKey: "turn-scam-2" },
      userId: mum.userId,
      message: "Hi, the plumber will come at 4.",
      now: Date.now(),
    });
    expect(calm.reading.verdict).toBe("no_signs_seen");
    expect(calm.alerted).toBe(0);
    expect(
      out.said.find((said) => said.key === "scam:turn-scam-2")?.body
    ).toContain("I can't tell you it's safe");
    expect(out.reached).toHaveLength(0);
  });
});

// Last in the file: it makes thirteen people, and the cases above count every row.
describe("a full circle", () => {
  // Cold audit 206: the cap was held for the inviter when the invite was made, never for the joiner.
  it("declines the join when the person invited already has a full circle", async () => {
    const yash = await someone("Yash");
    const mum = await someone("Sunita");
    /* oxlint-disable eslint/no-await-in-loop -- Twelve people, one after another. */
    for (let index = 0; index < 12; index += 1) {
      const other = await someone(`Friend ${String(index)}`);
      out.said.length = 0;
      await joinedCircle({
        inviter: other,
        joiner: mum,
        called: "Sunita",
        asks: [{ scope: "care_reminders", whose: "theirs" }],
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(await linksOf(database, mum.userId)).toHaveLength(12);
    out.said.length = 0;
    await joinedCircle({
      inviter: yash,
      joiner: mum,
      called: "Mum",
      asks: [{ scope: "care_reminders", whose: "theirs" }],
    });
    const texts = out.said.map(({ body }) => body).join("\n");
    expect(texts).toContain("Mum couldn't join, so nothing was shared");
    expect(texts).toContain("a circle holds at most 12 people");
    expect(
      (await linksOf(database, yash.userId)).map(
        ({ otherUserId }) => otherUserId
      )
    ).not.toContain(mum.userId);
  });
});
