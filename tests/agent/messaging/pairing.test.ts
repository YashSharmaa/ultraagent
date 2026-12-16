/**
 * One person across channels on real SQL (wave 8, 8F; decisions ID1 to ID7): "link my iMessage" in
 * a Telegram chat makes a code; the code, sent from iMessage, asks the Telegram chat a question
 * naming the new chat; a tap on its yes moves the iMessage identity and its chat onto the Telegram
 * account, so both read one set of errands; "move #1 to iMessage" hands one over; and a wrong code,
 * a chat that keeps things of its own, a second market and a stranger's tap each link nothing.
 * Made-up people and numbers.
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
import { user } from "@db/schema/auth";
import { automations } from "@db/schema/automations";
import { chainJournal, chains, errandGrants } from "@db/schema/chains";
import { channelPairings } from "@db/schema/channel-links";
import { errands } from "@db/schema/errands";
import { livingMessages } from "@db/schema/living";
import { channelIdentities, conversations } from "@db/schema/messaging";
import { createAutomation } from "@db/services/automations";
import { createChain, noteChain } from "@db/services/chains";
import { createErrand } from "@db/services/errands";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { writeMemoryDocument } from "@db/services/memory-documents";
import { automationSpecSchema } from "@core/automations/model";
import { grantOf } from "@core/errands/grants";
import { validateChainPlan } from "@core/errands/plan";
import type { ChannelEvent, InboundMessage } from "@core/ports/channel";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import type { Composition } from "@compose/stack";
import { applyTreeSchema } from "../../helpers/living-world";

interface Said {
  readonly conversationId: string;
  readonly key: string;
  readonly turnKey?: string;
  readonly inboundId?: bigint;
  readonly body: string;
  readonly options?: readonly { readonly id: string; readonly label: string }[];
  readonly buttons?: readonly (readonly { readonly value: string }[])[];
}
interface Seen {
  readonly said: Said[];
  readonly audits: string[];
}
const out = vi.hoisted((): Seen & { readonly cards: string[] } => ({
  said: [],
  audits: [],
  cards: [],
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({}),
    },
  };
});
vi.mock("@compose/door", () => ({
  openDoor: async (_composition: Composition, channel: string) => ({
    channel,
    reachLink: async () =>
      channel === "imessage"
        ? "sms:+12025550199"
        : "https://t.me/agent_test_bot",
  }),
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: Said) => {
    out.said.push(input);
    return "landed";
  },
}));
vi.mock("@agent/lib/automations/card", () => ({
  refreshAutomationCardSoon: (id: string, options?: { mayStart?: boolean }) => {
    out.cards.push(`${id}:${String(options?.mayStart === true)}`);
  },
}));
vi.mock("@agent/lib/channel-signals", () => ({
  senderMayAnswer: async () => true,
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: (event: { type: string; reasonCode?: string }) => {
    out.audits.push(`${event.type}:${event.reasonCode ?? ""}`);
  },
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));

const client = new PGlite();
const database = drizzle(client);
const { passChannelWords, passPairingCode, passPairingTap, startCodeForOffer } =
  await import("@agent/lib/messaging/pairing");
const { errandsOf } = await import("@agent/lib/errands/views");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

let count = 0;

/** A person on one channel, let in: their identity and their direct chat. */
async function person(channel: "telegram" | "imessage", market = "us") {
  count += 1;
  const externalId =
    channel === "telegram"
      ? String(70_000 + count)
      : `+1202555${String(1000 + count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel,
    externalId,
    market,
    verifiedPhone: channel === "imessage" ? externalId : undefined,
    method: channel === "imessage" ? "verified_phone" : "channel_sender",
    syntheticEmail: `${channel}-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel,
    providerConversationId: externalId,
    deliveryHint:
      channel === "imessage" ? "imessage|dm|+12025550199" : undefined,
    userId: identity.userId,
    market,
  });
  return { identity, conversationId, channel, externalId, market };
}

type Person = Awaited<ReturnType<typeof person>>;

function message(from: Person, text: string): InboundMessage {
  count += 1;
  return {
    type: "message.in",
    eventId: `event-${String(count)}`,
    occurredAt: new Date().toISOString(),
    conversation: {
      channel: from.channel,
      conversationId: from.externalId,
      deliveryHint:
        from.channel === "imessage" ? "imessage|dm|+12025550199" : undefined,
    },
    message: {
      conversation: { channel: from.channel, conversationId: from.externalId },
      messageId: `m-${String(count)}`,
    },
    senderId: from.externalId,
    text,
    attachments: [],
    transport: from.channel === "imessage" ? "imessage" : "telegram",
    verifiedPhone: from.channel === "imessage" ? from.externalId : undefined,
  };
}

// SAFETY: the door here is only handed on, and no path under test reads it.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- An opaque handle nothing here reads.
const door = {} as never;

async function say(from: Person, text: string) {
  const input = {
    door,
    message: message(from, text),
    identity: from.identity,
    market: from.market,
    subject: `subject-${from.externalId}`,
    conversationId: from.conversationId,
  };
  const step =
    (await passPairingCode(input)) ?? (await passChannelWords(input));
  await step?.();
  return step !== undefined;
}

function tap(
  from: Person,
  optionId: string
): Extract<ChannelEvent, { readonly type: "choice.in" }> {
  count += 1;
  return {
    type: "choice.in",
    eventId: `tap-${String(count)}`,
    occurredAt: new Date().toISOString(),
    conversation: { channel: from.channel, conversationId: from.externalId },
    message: {
      conversation: { channel: from.channel, conversationId: from.externalId },
      messageId: `q-${String(count)}`,
    },
    senderId: from.externalId,
    transport: from.channel === "imessage" ? "imessage" : "telegram",
    optionId,
  };
}

function lastTo(conversationId: string) {
  return out.said.findLast((line) => line.conversationId === conversationId);
}

function codeIn(text: string | undefined) {
  return /PAIR \d{3} \d{3}/u.exec(text ?? "")?.[0];
}

async function userOf(who: Person) {
  const [row] = await database
    .select({ userId: channelIdentities.userId })
    .from(channelIdentities)
    .where(eq(channelIdentities.externalId, who.externalId));
  return row?.userId;
}

beforeEach(() => {
  out.said.length = 0;
  out.audits.length = 0;
  out.cards.length = 0;
});

/** A Telegram chat with an iMessage chat linked to it, after the code and the yes. */
async function linked() {
  const home = await person("telegram");
  const joiner = await person("imessage");
  await say(home, "link my iMessage");
  await say(joiner, codeIn(lastTo(home.conversationId)?.body) ?? "");
  await passPairingTap({
    door,
    event: tap(home, lastTo(home.conversationId)?.options?.[0]?.id ?? ""),
  });
  expect(await userOf(joiner)).toBe(home.identity.userId);
  return { home, joiner };
}

describe("linking a second channel after a code and a yes (ID1 to ID4)", () => {
  it("links iMessage to a Telegram account, and the board reads both chats", async () => {
    const home = await person("telegram");
    const joiner = await person("imessage");
    await createErrand(database, {
      conversationId: home.conversationId,
      userId: home.identity.userId,
      market: "us",
      channel: "telegram",
      subjectHash: "subject-home",
      kind: "loop",
      sourceId: `loop-${String(count)}`,
      label: "the Tokyo trip",
      waitingOn: "us",
      now: Date.now(),
    });

    expect(await say(home, "link my iMessage")).toBe(true);
    const start = lastTo(home.conversationId);
    expect(start?.body).toContain("+12025550199");
    const code = codeIn(start?.body);
    expect(code).toBeDefined();
    expect(start?.buttons?.[0]?.[0]?.value).toBe(code);

    expect(await say(joiner, code ?? "")).toBe(true);
    expect(lastTo(joiner.conversationId)?.body).toContain("Telegram chat");
    const question = lastTo(home.conversationId);
    expect(question?.body).toContain("Link iMessage (+1 ••••");
    const yes = question?.options?.[0]?.id ?? "";
    expect(yes).toMatch(/^p:[0-9a-f-]{36}:y$/u);
    // Nothing is linked until the yes.
    expect(await userOf(joiner)).toBe(joiner.identity.userId);

    expect(await passPairingTap({ door, event: tap(home, yes) })).toBe(
      "handled"
    );
    expect(await userOf(joiner)).toBe(home.identity.userId);
    const [chat] = await database
      .select({ userId: conversations.userId })
      .from(conversations)
      .where(eq(conversations.id, joiner.conversationId));
    expect(chat?.userId).toBe(home.identity.userId);
    expect(lastTo(home.conversationId)?.body).toContain("Linked.");
    expect(lastTo(joiner.conversationId)?.body).toContain(
      "Linked to your Telegram"
    );
    expect(out.audits).toContain("identity.linked:pairing");
    // The account it came from keeps no number, and waits to be deleted.
    const [folded] = await database
      .select({ phone: user.phoneNumber })
      .from(user)
      .where(eq(user.id, joiner.identity.userId));
    expect(folded?.phone).toBeNull();

    // "status" on iMessage sees the Telegram errand (C-06).
    const seen = await errandsOf(
      {
        conversationId: joiner.conversationId,
        userId: home.identity.userId,
        channel: "imessage",
        market: "us",
        subjectHash: "subject-joiner",
      },
      { adopt: false }
    );
    expect(seen.map((errand) => errand.label)).toContain("the Tokyo trip");

    // "move #1 to iMessage" hands it over, and both chats are told.
    const handle = seen.find(
      (errand) => errand.label === "the Tokyo trip"
    )?.handle;
    expect(await say(home, `move #${String(handle)} to iMessage`)).toBe(true);
    const [moved] = await database
      .select({
        conversationId: errands.conversationId,
        channel: errands.channel,
      })
      .from(errands)
      .where(eq(errands.label, "the Tokyo trip"));
    expect(moved).toEqual({
      conversationId: joiner.conversationId,
      channel: "imessage",
    });
    expect(lastTo(home.conversationId)?.body).toBe(
      `#${String(handle)} moved to iMessage.`
    );
    expect(lastTo(joiner.conversationId)?.body).toContain("carries on here");
  });

  it("an adult chat linked to one stopped for age stays under age (one person, one age; A2B1)", async () => {
    const home = await person("telegram");
    const joiner = await person("imessage");
    await database
      .update(channelIdentities)
      .set({ ageStatus: "minor", ageMethod: "signal" })
      .where(eq(channelIdentities.externalId, home.externalId));
    await database
      .update(channelIdentities)
      .set({ ageStatus: "adult", ageMethod: "self_declared" })
      .where(eq(channelIdentities.externalId, joiner.externalId));
    await say(home, "link my iMessage");
    await say(joiner, codeIn(lastTo(home.conversationId)?.body) ?? "");
    await passPairingTap({
      door,
      event: tap(home, lastTo(home.conversationId)?.options?.[0]?.id ?? ""),
    });
    expect(await userOf(joiner)).toBe(home.identity.userId);
    const ages = await database
      .select({
        externalId: channelIdentities.externalId,
        ageStatus: channelIdentities.ageStatus,
      })
      .from(channelIdentities)
      .where(eq(channelIdentities.userId, home.identity.userId));
    expect(ages.map((row) => row.ageStatus)).toEqual(["minor", "minor"]);
  });

  it("a typed yes counts only while the question is still the newest thing said", async () => {
    const home = await person("telegram");
    const joiner = await person("imessage");
    await say(home, "link imessage");
    const code = codeIn(lastTo(home.conversationId)?.body);
    await say(joiner, code ?? "");
    // The question went out with a key, and the test's delivery records nothing in the transcript,
    // so a typed yes here finds no question as the newest line and is not taken.
    expect(await say(home, "yes")).toBe(false);
    expect(await userOf(joiner)).toBe(joiner.identity.userId);
  });

  it("a no links nothing, and both chats hear it", async () => {
    const home = await person("telegram");
    const joiner = await person("imessage");
    await say(home, "link my imessage");
    await say(joiner, codeIn(lastTo(home.conversationId)?.body) ?? "");
    const no = lastTo(home.conversationId)?.options?.[1]?.id ?? "";
    await passPairingTap({ door, event: tap(home, no) });
    expect(await userOf(joiner)).toBe(joiner.identity.userId);
    expect(lastTo(home.conversationId)?.body).toContain("didn't link");
    expect(lastTo(joiner.conversationId)?.body).toContain("wasn't confirmed");
  });

  it("only the home chat's own tap answers, never anyone else's", async () => {
    const home = await person("telegram");
    const joiner = await person("imessage");
    const stranger = await person("telegram");
    await say(home, "link my imessage");
    await say(joiner, codeIn(lastTo(home.conversationId)?.body) ?? "");
    const yes = lastTo(home.conversationId)?.options?.[0]?.id ?? "";
    expect(await passPairingTap({ door, event: tap(stranger, yes) })).toBe(
      "handled"
    );
    expect(await userOf(joiner)).toBe(joiner.identity.userId);
  });

  it("a wrong code counts, and five in an hour stop codes being read", async () => {
    const joiner = await person("imessage");
    await say(joiner, "PAIR 000 001");
    expect(lastTo(joiner.conversationId)?.body).toContain("doesn't match");
    for (let tries = 0; tries < 4; tries += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One wrong code after another.
      await say(joiner, `PAIR 000 00${String(tries + 2)}`);
    }
    await say(joiner, "PAIR 000 009");
    expect(lastTo(joiner.conversationId)?.body).toContain("too many codes");
  });

  it("a chat that keeps memory of its own is not merged, and a second market never links", async () => {
    const home = await person("telegram");
    const keeper = await person("imessage");
    await writeMemoryDocument(database, {
      key: `memory-${String(count)}`,
      content:
        "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->\n1: likes window seats\n",
      workspaceId: accessScopeForUser(`better-auth:${keeper.identity.userId}`)
        .workspaceId,
      expectedVersion: null,
    });
    await say(home, "link my imessage");
    await say(keeper, codeIn(lastTo(home.conversationId)?.body) ?? "");
    expect(lastTo(keeper.conversationId)?.body).toContain("delete everything");
    expect(await userOf(keeper)).toBe(keeper.identity.userId);

    const elsewhere = await person("imessage", "in");
    await say(home, "link my imessage");
    await say(elsewhere, codeIn(lastTo(home.conversationId)?.body) ?? "");
    expect(lastTo(elsewhere.conversationId)?.body).toContain(
      "different countries"
    );
    const [row] = await database
      .select({ state: channelPairings.state })
      .from(channelPairings)
      .where(eq(channelPairings.homeConversationId, home.conversationId))
      .orderBy(channelPairings.createdAt);
    expect(row?.state).toBeDefined();
  });

  it("a second Telegram account presenting the code is a move that closes the old one (AS-03)", async () => {
    const home = await person("imessage");
    const oldTelegram = await person("telegram");
    // The old Telegram account is linked first.
    await say(home, "link telegram");
    const first = lastTo(home.conversationId)?.body ?? "";
    expect(first).toContain("t.me/agent_test_bot?start=PAIR-");
    await say(oldTelegram, codeIn(first) ?? "");
    await passPairingTap({
      door,
      event: tap(home, lastTo(home.conversationId)?.options?.[0]?.id ?? ""),
    });
    expect(await userOf(oldTelegram)).toBe(home.identity.userId);

    // Then the person moves to a new Telegram account.
    const newTelegram = await person("telegram");
    await say(home, "move my telegram");
    await say(newTelegram, codeIn(lastTo(home.conversationId)?.body) ?? "");
    const question = lastTo(home.conversationId);
    expect(question?.body).toContain("Move your Telegram");
    await passPairingTap({
      door,
      event: tap(home, question?.options?.[0]?.id ?? ""),
    });
    expect(await userOf(newTelegram)).toBe(home.identity.userId);
    expect(await userOf(oldTelegram)).toBeUndefined();
    const [closed] = await database
      .select({ key: conversations.providerConversationId })
      .from(conversations)
      .where(eq(conversations.id, oldTelegram.conversationId));
    expect(closed?.key).toMatch(/^closed:/u);
    expect(out.audits).toContain("identity.unlinked:moved");
  });
});

describe("asking for iMessage, and a yes to the one offer of it (IMO4, IMO5, IMO8)", () => {
  async function toldAt(who: Person) {
    const [row] = await database
      .select({ at: channelIdentities.secondChannelOfferedAt })
      .from(channelIdentities)
      .where(eq(channelIdentities.externalId, who.externalId));
    return row?.at ?? null;
  }

  it("asking on Telegram whether we are on iMessage gets the code a link gets, and spends the one offer", async () => {
    const home = await person("telegram");
    const joiner = await person("imessage");
    expect(await say(home, "are you on iMessage too?")).toBe(true);
    const start = lastTo(home.conversationId);
    expect(start?.body).toContain("+12025550199");
    const code = codeIn(start?.body);
    expect(code).toBeDefined();
    // Shown the way there, they are never offered it as well.
    expect(await toldAt(home)).not.toBeNull();
    // Nothing went to iMessage: every line so far is the Telegram chat's.
    expect(
      out.said.every((line) => line.conversationId === home.conversationId)
    ).toBe(true);
    // The code works as a "link my iMessage" one does: sent from iMessage, then the yes at home.
    await say(joiner, code ?? "");
    await passPairingTap({
      door,
      event: tap(home, lastTo(home.conversationId)?.options?.[0]?.id ?? ""),
    });
    expect(await userOf(joiner)).toBe(home.identity.userId);
  });

  it("asking on iMessage whether we are on Telegram gets Telegram's way in, and spends nothing", async () => {
    const home = await person("imessage");
    expect(await say(home, "can I use you on Telegram?")).toBe(true);
    expect(lastTo(home.conversationId)?.body).toContain(
      "t.me/agent_test_bot?start=PAIR-"
    );
    expect(await toldAt(home)).toBeNull();
  });

  it("a yes to the one offer gets the same code, as that turn's own answer", async () => {
    const home = await person("telegram");
    const yesTurn = `turn-yes-${String(count)}`;
    expect(
      await startCodeForOffer({
        conversationId: home.conversationId,
        channel: "imessage",
        turnKey: yesTurn,
        inboundId: 4242n,
      })
    ).toBe(true);
    const start = lastTo(home.conversationId);
    expect({
      key: start?.key,
      turnKey: start?.turnKey,
      inboundId: start?.inboundId,
    }).toEqual({
      key: `${yesTurn}:reply:link-imessage`,
      turnKey: yesTurn,
      inboundId: 4242n,
    });
    expect(start?.body).toContain("+12025550199");
    expect(codeIn(start?.body)).toBeDefined();
    expect(start?.buttons?.flat().map(({ value }) => value)).toEqual([
      codeIn(start?.body),
    ]);
  });

  it("a yes to it once iMessage is linked says so, and makes no code", async () => {
    const { home } = await linked();
    out.said.length = 0;
    expect(
      await startCodeForOffer({
        conversationId: home.conversationId,
        channel: "imessage",
        turnKey: `turn-linked-${String(count)}`,
        inboundId: 4343n,
      })
    ).toBe(true);
    expect(lastTo(home.conversationId)?.body).toContain(
      "Your iMessage is already linked."
    );
    expect(codeIn(lastTo(home.conversationId)?.body)).toBeUndefined();
  });
});

describe("handing over a chain or an automation (ID6, XD2)", () => {
  it("a chain's own row, journal and grants follow it, so what it says next goes to the new chat", async () => {
    const { home, joiner } = await linked();
    const now = Date.now();
    const decision = validateChainPlan(
      {
        label: "Sort the visa",
        steps: [
          { kind: "ask", label: "Ready", question: "Shall we start?" },
          { kind: "ask", label: "Documents", question: "Have the papers?" },
        ],
      },
      { now, status: "internal" }
    );
    if (!decision.ok) throw new Error("The plan did not validate.");
    const made = await createChain(database, {
      conversationId: home.conversationId,
      userId: home.identity.userId,
      market: "us",
      channel: "telegram",
      subjectHash: `subject-${home.externalId}`,
      plan: decision.plan,
      // Its two questions start no leg, so no model's words are kept (R2).
      words: undefined,
      estimateMicros: decision.estimateMicros,
      endsAt: decision.endsAt,
      zone: "UTC",
      line: "plan",
      now,
    });
    await noteChain(database, {
      chainId: made.chain.id,
      conversationId: home.conversationId,
      code: "started",
      now,
    });
    const bounds = grantOf({
      place: 2,
      action: "reminder",
      refundableOnly: false,
      now,
      endsAt: now + 3_600_000,
      uses: 1,
    });
    if (!bounds) throw new Error("No grant.");
    await database.insert(errandGrants).values({
      chainId: made.chain.id,
      conversationId: home.conversationId,
      userId: home.identity.userId,
      place: 2,
      bounds,
      usesLeft: 1,
      expiresAt: new Date(now + 3_600_000),
    });

    await say(home, `move #${String(made.errand.handle)} to iMessage`);
    expect(lastTo(home.conversationId)?.body).toBe(
      `#${String(made.errand.handle)} moved to iMessage.`
    );
    const [chain] = await database
      .select()
      .from(chains)
      .where(eq(chains.id, made.chain.id));
    expect(chain).toMatchObject({
      conversationId: joiner.conversationId,
      channel: "imessage",
      subjectHash: subjectHash("imessage", joiner.externalId),
    });
    const journal = await database
      .select({ conversationId: chainJournal.conversationId })
      .from(chainJournal)
      .where(eq(chainJournal.chainId, made.chain.id));
    // "planned", written with it, and "started": every line is the new chat's.
    expect(journal.map(({ conversationId }) => conversationId)).toEqual([
      joiner.conversationId,
      joiner.conversationId,
    ]);
    const grants = await database
      .select({ conversationId: errandGrants.conversationId })
      .from(errandGrants)
      .where(eq(errandGrants.chainId, made.chain.id));
    expect(grants).toEqual([{ conversationId: joiner.conversationId }]);
  });

  it("an automation follows it, its old card is settled, and its card is drawn again in the new chat", async () => {
    const { home, joiner } = await linked();
    const now = Date.now();
    const made = await createAutomation(database, {
      conversationId: home.conversationId,
      userId: home.identity.userId,
      market: "us",
      channel: "telegram",
      subjectHash: `subject-${home.externalId}`,
      label: "Weather",
      spec: automationSpecSchema.parse({
        kind: "standing",
        trigger: { kind: "schedule", days: [0, 1, 2, 3, 4, 5, 6], at: "08:00" },
        read: { kind: "none" },
        offer: { say: "Good morning" },
      }),
      nextRunAt: now + 60_000,
      expiresAt: now + 86_400_000,
      now,
    });
    if (made.outcome !== "made") throw new Error("Not made.");
    const errand = await createErrand(database, {
      conversationId: home.conversationId,
      userId: home.identity.userId,
      market: "us",
      channel: "telegram",
      subjectHash: `subject-${home.externalId}`,
      kind: "automation",
      sourceId: made.automation.id,
      label: "Weather",
      now,
    });
    await database.insert(livingMessages).values({
      conversationId: home.conversationId,
      channel: "telegram",
      kind: "automation",
      subjectId: made.automation.id,
      status: "live",
    });

    await say(home, `move #${String(errand.handle)} to iMessage`);
    const [row] = await database
      .select()
      .from(automations)
      .where(eq(automations.id, made.automation.id));
    expect(row).toMatchObject({
      conversationId: joiner.conversationId,
      channel: "imessage",
      subjectHash: subjectHash("imessage", joiner.externalId),
    });
    const cards = await database
      .select({ status: livingMessages.status })
      .from(livingMessages)
      .where(eq(livingMessages.subjectId, made.automation.id));
    expect(cards).toEqual([{ status: "settled" }]);
    expect(out.cards).toEqual([`${made.automation.id}:true`]);
  });
});
