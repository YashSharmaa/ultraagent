/**
 * A beta invite through the real iMessage channel, gate and database: someone off the list is
 * turned away, the same person sending an invite code is let in once, a second person with it is
 * not, and a founder's /invite answers with a code and no model. Fake Linq, fake OpenAI, made-up
 * numbers. Decision LB2.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type * as EveChannels from "eve/channels";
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
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import { readEverySignoff } from "@tests/helpers/compliance";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import {
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
  startFakeLinq,
} from "@tests/helpers/fake-linq";
import type { FakeEnvelope, FakeLinq } from "@tests/helpers/fake-linq";
import { auditEvents } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import { controlPlaneOverrides } from "@db/schema/control-plane";
import { consentRecords } from "@db/schema/rights";
import { user } from "@db/schema/auth";
import {
  channelDeclines,
  channelDoorEvents,
  channelIdentities,
  channelOnboarding,
  conversationMessages,
  conversations,
  conversationTurns,
} from "@db/schema/messaging";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { readAuditKeyring } from "@db/services/audit/keys";
import {
  acceptBetaInvite,
  acceptFromWaitlist,
  issueBetaInvite,
  revokeBetaInvite,
} from "@db/services/beta";
import { listControlPlaneOverrides } from "@db/services/control-plane";
import { inviteCodeHash } from "@db/services/beta";
import {
  ensurePersonalLink,
  renewPersonalLink,
} from "@db/services/personal-links";
import { recordPortalVisit } from "@db/services/portal";
import { portalSessions } from "@db/schema/portal";
import {
  numberHashOf,
  refHashOf,
  startHashOf,
  watchHashOf,
} from "@agent/lib/messaging/portal";
import { subjectHash } from "@agent/lib/messaging/subject";
import { subjectHash as keyedHash } from "@shared/identity/subject-hash";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const { keyring } = readAuditKeyring(() => undefined, false);

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
}
const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
  ledgerKeyring: () => readAuditKeyring(() => undefined, false).keyring,
}));

const { default: imessage } = await import("@agent/channels/imessage");

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    handler(
      request: Request,
      args: ReturnType<typeof routeArgs>
    ): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const channel = imessage as unknown as CapturedDefinition;

const founder = "+12025550100";
const tester = "+12025550777";
const second = "+12025550778";
const sent: { address: string; text: string }[] = [];
const pending: Promise<void>[] = [];

/** Where the US market stands: `beta` for LB2's invites, `internal` for the closed beta (CBT1). */
let usStanding: "beta" | "internal" = "beta";

/** The closed beta's market of places alone, at `internal` as the host's derive states it (CBA5). */
function homeAtInternal() {
  const home = controlPlane.markets["closed-beta"];
  if (!home) throw new Error("The config has no closed-beta market.");
  return { "closed-beta": { ...home, status: "internal" as const } };
}

function plane(): ControlPlane {
  const us = controlPlane.markets.us;
  if (!us) throw new Error("The config has no US market.");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      ...homeAtInternal(),
      us: {
        ...us,
        status: usStanding,
        beta: { allowlist: [subjectHash("imessage", founder)], inviteCap: 3 },
        channels: { ...us.channels, imessage: { enabled: true, rcs: false } },
      },
    },
  };
}

let linq: FakeLinq;
let model: FakeOpenai;

function composition() {
  return createComposition({
    readSignoffs: readEverySignoff,
    readDbOverrides: () => listControlPlaneOverrides(testDb),
    file: plane(),
    registry: adapterRegistry,
    production: false,
    decisionSink: () => Promise.resolve(),
    readEnv: (name) => {
      switch (name) {
        case "LINQ_API_KEY":
          return "test-linq-key";
        case "LINQ_WEBHOOK_SECRET":
          return fakeWebhookSecret;
        case "OPENAI_API_KEY":
          return "test-key";
        case "INTERNAL_SUBJECTS":
          return `imessage:${founder}`;
        default:
          return undefined;
      }
    },
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      return url.hostname === "api.openai.com"
        ? model.fetch(input, init)
        : linq.fetch(input, init);
    },
  });
}

/** Nothing is waiting on the person in these tests. */
async function* nothingOpen() {
  /* Nothing is open. */
}

function routeArgs() {
  return {
    from: (address: string) => ({
      send: (text: string) => {
        sent.push({ address, text });
        return Promise.resolve();
      },
      respond: () => Promise.resolve(),
      compact: () => Promise.resolve(),
      end: () => Promise.resolve(),
    }),
    resolveSession: () => Promise.resolve({ stream: nothingOpen }),
    waitUntil: (task: Promise<void>) => {
      pending.push(task);
    },
    params: {},
    requestIp: null,
  };
}

/** One message from `from`, in its own chat where one is named (each person's thread is theirs). */
async function deliver(from: string, text: string, chatId?: string) {
  const payload: FakeEnvelope = messageReceived({
    from,
    text,
    at: Date.now(),
    chatId,
  });
  const delivery = signedWebhook(payload, { at: Date.now() });
  const route = channel.routes[0];
  if (!route) throw new Error("The channel has no webhook route.");
  await route.handler(
    new Request("https://agent.example/webhooks/imessage", {
      method: "POST",
      headers: delivery.headers,
      body: new Uint8Array(delivery.body),
    }),
    routeArgs()
  );
  await Promise.all(pending.splice(0));
  await state.composition?.flushDecisions();
}

const allTexts = () =>
  linq.delivered.flatMap((message) => message.parts.map((part) => part.value));

const chatTriage: FakeReply = {
  kind: "json",
  body: {
    answers: [
      { type: "choice", name: "route", choice: "chat", confidence: 1 },
      { type: "choice", name: "reaction", choice: "none", confidence: 1 },
    ],
  },
};
const inviteOnly =
  "UltraAgent is an AI agent. Access is opening gradually, by invite for now, and this number isn't in yet.";

async function newInvite() {
  const result = await issueBetaInvite(testDb, {
    ceiling: 50,
    market: "us",
    issuedBy: "test-founder",
    hours: 48,
    now: Date.now(),
    keyring,
    actor: { kind: "operator", id: "test-founder" },
    refusal: () => undefined,
  });
  if (result.invite === undefined) throw new Error(result.refused);
  return result.invite.code;
}

beforeAll(async () => {
  // The migrations, then the tree's schema beyond them, as the round's one migration will be (WX1).
  await applyTreeSchema(pglite, testDb);
  state.database = testDb;
  model = await startFakeOpenai();
  linq = await startFakeLinq();
});

beforeEach(async () => {
  await testDb.delete(consentRecords);
  await testDb.delete(betaInvites);
  await testDb.delete(controlPlaneOverrides);
  // In order, because later tables are referred to by earlier ones.
  await testDb.delete(conversationTurns);
  await testDb.delete(conversationMessages);
  await testDb.delete(conversations);
  await testDb.delete(channelIdentities);
  await testDb.delete(channelDeclines);
  await testDb.delete(channelOnboarding);
  await testDb.delete(channelDoorEvents);
  await testDb.delete(workspaceMemberships);
  await testDb.delete(workspaces);
  await testDb.delete(user);
  sent.length = 0;
  pending.length = 0;
  model.requests.length = 0;
  await linq.close();
  linq = await startFakeLinq();
  model.script(chatTriage);
  state.composition = composition();
  // The founder said yes long ago, as the sign-up page's tap records it.
  await testDb.insert(consentRecords).values({
    subjectHash: subjectHash("imessage", founder),
    channel: "imessage",
    scope: "ai_processing",
    action: "given",
    source: "portal_tap",
  });
});

afterAll(async () => {
  await model.close();
  await linq.close();
  await pglite.close();
});

describe("a beta invite on iMessage", () => {
  it("lets in the one person who sends the code, and nobody after them", async () => {
    const code = await newInvite();
    await deliver(tester, "hello");
    expect(allTexts()).toEqual([inviteOnly]);
    expect(sent).toEqual([]);

    linq.delivered.length = 0;
    await deliver(tester, `hi, my invite is ${code}`);
    expect(allTexts()).not.toContain(inviteOnly);
    // Let in, and, having texted first, asked their yes before anything they write is read (ID11).
    expect(allTexts().join(" ")).toContain(
      "reply yes and tell me what to call you"
    );
    expect(sent).toEqual([]);
    const [stored] = await testDb.select().from(controlPlaneOverrides);
    expect(stored?.path).toBe("markets.us.beta.allowlist");
    expect(stored?.value).toEqual([
      subjectHash("imessage", founder),
      subjectHash("imessage", tester),
    ]);
    const types = (
      await testDb.select({ type: auditEvents.type }).from(auditEvents)
    ).map((row) => row.type);
    expect(types).toContain("beta.invite_accepted");

    // The same code from someone else is turned away, with no model call, in the invite's own
    // words rather than the plain beta line, which reads as a mistake to someone holding one (TV6).
    linq.delivered.length = 0;
    sent.length = 0;
    model.requests.length = 0;
    await deliver(second, code);
    expect(allTexts()).toEqual([controlPlane.copy.beta.inviteUsed]);
    expect(sent).toEqual([]);
    expect(model.requests).toEqual([]);
  });

  it("says an invite has run out, rather than that the number is not on the list (TV6)", async () => {
    const stale = await issueBetaInvite(testDb, {
      ceiling: 50,
      market: "us",
      issuedBy: "test-founder",
      hours: 48,
      now: Date.now() - 72 * 60 * 60 * 1000,
      keyring,
      actor: { kind: "operator", id: "test-founder" },
      refusal: () => undefined,
    });
    if (stale.invite === undefined) throw new Error(stale.refused);
    await deliver(tester, `my invite is ${stale.invite.code}`);
    expect(allTexts()).toEqual([controlPlane.copy.beta.inviteExpired]);
    expect(model.requests).toEqual([]);
  }, 30_000);

  it("tells a tester whose window ended and whose access came off that their beta ended (TV6)", async () => {
    const day = 24 * 60 * 60 * 1000;
    const made = await issueBetaInvite(testDb, {
      ceiling: 50,
      market: "us",
      issuedBy: "test-founder",
      hours: 48,
      now: Date.now() - 32 * day,
      keyring,
      actor: { kind: "operator", id: "test-founder" },
      refusal: () => undefined,
      cohort: "investor",
      windowDays: 30,
    });
    if (made.invite === undefined) throw new Error(made.refused);
    const subject = subjectHash("imessage", tester);
    await acceptBetaInvite(testDb, {
      ceiling: 50,
      subject,
      market: "us",
      channel: "imessage",
      code: made.invite.code,
      now: Date.now() - 31 * day,
      keyring,
      running: [],
      refusal: () => undefined,
    });
    await revokeBetaInvite(testDb, {
      id: made.invite.id,
      by: "test-founder",
      reason: "Beta ended",
      now: Date.now(),
      keyring,
      running: () => [subject],
      windowEnded: true,
    });
    await deliver(tester, "hello again");
    expect(allTexts()).toEqual([controlPlane.copy.beta.ended]);
    expect(model.requests).toEqual([]);
  }, 30_000);

  it("answers a founder's /invite with a code and no model, and refuses a market not at beta", async () => {
    await deliver(founder, "/invite us");
    const reply = allTexts().join(" ");
    expect(reply).toMatch(/single-use invite for US/u);
    expect(reply).toMatch(/inv-[a-z2-9]{12}/u);
    expect(model.requests).toEqual([]);
    expect(sent).toEqual([]);
    expect(await testDb.select().from(betaInvites)).toHaveLength(1);

    linq.delivered.length = 0;
    await deliver(founder, "/invite au");
    expect(allTexts().join(" ")).toContain("isn't open in beta");
    expect(await testDb.select().from(betaInvites)).toHaveLength(1);
  });
});

describe("a place from the waitlist on iMessage (FD2, CBT10, CBT12)", () => {
  async function accepted(number: string) {
    const given = await acceptFromWaitlist(testDb, {
      testerDayMicros: 3_000_000,
      numberHash: keyedHash("waitlist", number),
      market: "us",
      issuedBy: "test-founder",
      days: 30,
      now: Date.now(),
      keyring,
      refusal: () => undefined,
      how: "by_ref",
    });
    if (given.granted === undefined) throw new Error("No place was given.");
    return given.granted.id;
  }

  it("lets in the accepted number on its own first message, with no code, once", async () => {
    await accepted(tester);
    await deliver(tester, "hello");
    expect(allTexts()).not.toContain(inviteOnly);
    expect(allTexts().join(" ")).toContain(
      "reply yes and tell me what to call you"
    );
    const stored = (await testDb.select().from(controlPlaneOverrides)).find(
      (row) => row.path === "markets.us.beta.allowlist"
    );
    expect(stored?.value).toEqual([
      subjectHash("imessage", founder),
      subjectHash("imessage", tester),
    ]);
    const rows = await testDb.select().from(auditEvents);
    expect(
      rows
        .filter((row) => row.type === "beta.invite_accepted")
        .map((row) => row.reasonCode)
    ).toContain("number_grant");
  }, 30_000);

  it("keeps today's way for a number nobody accepted", async () => {
    await accepted(tester);
    await deliver(second, "hello");
    expect(allTexts()).toEqual([inviteOnly]);
    const [row] = await testDb.select().from(betaInvites);
    expect(row?.acceptedAt).toBeNull();
  }, 30_000);

  it("turns them away again the moment their place is taken back", async () => {
    const id = await accepted(tester);
    await deliver(tester, "hello");
    await revokeBetaInvite(testDb, {
      id,
      by: "test-founder",
      reason: "Test over",
      now: Date.now(),
      keyring,
      running: () => [
        subjectHash("imessage", founder),
        subjectHash("imessage", tester),
      ],
    });
    await state.composition?.source.refresh();
    linq.delivered.length = 0;
    await deliver(tester, "are you there?");
    expect(allTexts()).toEqual([inviteOnly]);
  }, 30_000);
});

describe("a place from the waitlist where the founders stand, at internal (the founders' answer (a), CBT1, CBT3)", () => {
  async function accepted(number: string) {
    const given = await acceptFromWaitlist(testDb, {
      testerDayMicros: 3_000_000,
      numberHash: keyedHash("waitlist", number),
      market: "us",
      issuedBy: "test-founder",
      days: 30,
      now: Date.now(),
      keyring,
      refusal: () => undefined,
      how: "by_ref",
    });
    if (given.granted === undefined) throw new Error("No place was given.");
    return given.granted.id;
  }

  beforeEach(() => {
    usStanding = "internal";
    state.composition = composition();
  });

  afterEach(() => {
    usStanding = "beta";
  });

  /** What someone nobody accepted hears there today, as one text: the market's own closed line. */
  async function closedLine() {
    await deliver("+12025550779", "hello");
    const heard = said();
    linq.delivered.length = 0;
    return heard;
  }
  const said = () => allTexts().join(" ").replaceAll(/\s+/gu, " ");

  it("lets the accepted number in as a tester on its own first message, beside the founders", async () => {
    const turnedAway = await closedLine();
    expect(turnedAway).toContain("isn't open where you are yet");
    await accepted(tester);
    await deliver(tester, "hello");
    expect(said()).not.toContain("isn't open where you are yet");
    expect(allTexts().join(" ")).toContain(
      "reply yes and tell me what to call you"
    );
    const stored = (await testDb.select().from(controlPlaneOverrides)).find(
      (row) => row.path === "markets.us.beta.allowlist"
    );
    expect(stored?.value).toContain(subjectHash("imessage", tester));
    expect(
      (await testDb.select().from(auditEvents))
        .filter((row) => row.type === "beta.invite_accepted")
        .map((row) => row.reasonCode)
    ).toContain("number_grant");
  }, 30_000);

  it("keeps today's closed line for a number nobody accepted, and spends nothing", async () => {
    const before = await closedLine();
    await accepted(tester);
    await deliver(second, "hello");
    expect(said()).toBe(before);
    const [row] = await testDb.select().from(betaInvites);
    expect(row?.acceptedAt).toBeNull();
  }, 30_000);

  it("turns them away again the moment their place is taken back", async () => {
    const turnedAway = await closedLine();
    const id = await accepted(tester);
    await deliver(tester, "hello");
    await revokeBetaInvite(testDb, {
      id,
      by: "test-founder",
      reason: "Test over",
      now: Date.now(),
      keyring,
      running: () => [
        subjectHash("imessage", founder),
        subjectHash("imessage", tester),
      ],
    });
    await state.composition?.source.refresh();
    linq.delivered.length = 0;
    await deliver(tester, "are you there?");
    expect(said()).toBe(turnedAway);
  }, 30_000);
});

describe("a founder's invite link, where the founders stand (WD6, WD18)", () => {
  const friend = "+12025550781";
  const other = "+12025550782";
  const said = () => allTexts().join(" ").replaceAll(/\s+/gu, " ");

  beforeEach(async () => {
    usStanding = "internal";
    state.composition = composition();
    await testDb.delete(portalSessions);
  });

  afterEach(() => {
    usStanding = "beta";
  });

  /** The founder, in through their own chat, and their invite link. */
  async function foundersLink() {
    await deliver(founder, "hello", "chat-founder");
    const [row] = await testDb.select().from(channelIdentities);
    if (row === undefined) throw new Error("The founder is not in.");
    linq.delivered.length = 0;
    model.requests.length = 0;
    const code = await ensurePersonalLink(testDb, {
      kind: "invite",
      userId: row.userId,
      now: new Date(),
      days: 90,
    });
    return { code, founderId: row.userId };
  }

  /** The sign-up page's visit through `/i/<code>`, as `/portal/start` keeps it: the typed number. */
  async function visited(code: string, typed: string, ref: string) {
    await recordPortalVisit(testDb, {
      startHash: startHashOf(`go_${ref}`),
      refHash: refHashOf(ref),
      watchHash: watchHashOf(`w-${ref}`),
      numberHash: numberHashOf(typed),
      market: "us",
      country: "US",
      intent: "join",
      languages: [],
      device: "ios",
      inviteHash: inviteCodeHash(code),
      ageAttested: false,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  }

  const friendPlaces = async () =>
    (await testDb.select().from(betaInvites)).filter((row) =>
      row.issuedBy.startsWith("friends:")
    );

  it("gives the place as the friend's own first message proves the number typed on the visit, and spends it there", async () => {
    const { code } = await foundersLink();
    await visited(code, friend, "K7QF2M");
    // The page's form alone gave nothing: a typed number is anyone's.
    expect(await friendPlaces()).toEqual([]);
    await deliver(friend, "Hi UltraAgent! (ref K7QF2M)");
    expect(said()).not.toContain("isn't open where you are yet");
    expect(allTexts().join(" ")).toContain(
      "reply yes and tell me what to call you"
    );
    const places = await friendPlaces();
    expect(places).toHaveLength(1);
    expect(places[0]?.acceptedAt).toBeInstanceOf(Date);
    expect(places[0]?.numberHash).toBe(keyedHash("waitlist", friend));
    const types = (await testDb.select().from(auditEvents)).map(
      (row) => `${row.type}:${row.reasonCode ?? ""}`
    );
    expect(types).toContain("beta.friend_invited:invite_link");
    expect(types).toContain("beta.invite_accepted:number_grant");
  }, 30_000);

  it("gives nothing to a number that is not the one typed on the visit, nor through a link made new since", async () => {
    const { code, founderId } = await foundersLink();
    await visited(code, friend, "K7QF2M");
    // Another number sending the visit's reference proves only itself.
    await deliver(other, "Hi UltraAgent! (ref K7QF2M)");
    expect(said()).toContain("isn't open where you are yet");
    expect(await friendPlaces()).toEqual([]);
    // The founder makes a new link: a visit of the friend's own that carried the old one, kept
    // before the new link was made, gives nothing. A visit of its own, so only the new link can be
    // what stops it: the one above was the other number's to spend.
    await visited(code, friend, "P3XW9N");
    await renewPersonalLink(testDb, {
      kind: "invite",
      userId: founderId,
      now: new Date(),
      days: 90,
    });
    linq.delivered.length = 0;
    await deliver(friend, "Hi UltraAgent! (ref P3XW9N)");
    expect(said()).toContain("isn't open where you are yet");
    expect(await friendPlaces()).toEqual([]);
  }, 30_000);
});

describe("a seat in the closed beta's market of places alone, on iMessage (CBA4)", () => {
  const ghana = "+233241234567";
  const said = () => allTexts().join(" ").replaceAll(/\s+/gu, " ");

  async function seated(number: string) {
    const given = await acceptFromWaitlist(testDb, {
      testerDayMicros: 3_000_000,
      numberHash: keyedHash("waitlist", number),
      market: "closed-beta",
      issuedBy: "test-founder",
      days: 30,
      now: Date.now(),
      keyring,
      refusal: () => undefined,
      how: "by_ref",
      seatedFrom: "gh",
    });
    if (given.granted === undefined) throw new Error("No place was given.");
    return given.granted.id;
  }

  it("lets a seated +233 number in on its own first message, stored as closed-beta from Ghana", async () => {
    await seated(ghana);
    await deliver(ghana, "hello");
    expect(allTexts().join(" ")).toContain(
      "reply yes and tell me what to call you"
    );
    const subject = subjectHash("imessage", ghana);
    const stored = Object.fromEntries(
      (await testDb.select().from(controlPlaneOverrides)).map((row) => [
        row.path,
        row.value,
      ])
    );
    expect(stored["markets.closed-beta.beta.allowlist"]).toEqual([subject]);
    expect(stored["markets.closed-beta.beta.seats"]).toEqual({
      [subject]: "gh",
    });
    const [identity] = await testDb.select().from(channelIdentities);
    expect(identity?.market).toBe("closed-beta");
    expect(identity?.country).toBe("GH");
  }, 30_000);

  it("gives an unaccepted +233 number Ghana's own line, and spends nothing", async () => {
    await seated(ghana);
    await deliver("+233241234568", "hello");
    expect(said()).not.toBe("");
    expect(said()).not.toContain("reply yes and tell me what to call you");
    expect(
      (await testDb.select().from(channelIdentities)).map((row) => row.market)
    ).not.toContain("closed-beta");
    const [row] = await testDb.select().from(betaInvites);
    expect(row?.acceptedAt).toBeNull();
  }, 30_000);
});
