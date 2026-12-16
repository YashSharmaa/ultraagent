/**
 * The one path on which the beta says anything to a tester unasked (B6; decision TV5): a window's
 * heads-up a week before its end and its last day's line. Invites exist and windows owe their lines,
 * yet nothing goes until a founder says go in that market, and then each line goes once, to the
 * tester's own thread, found by their keyed hash. Real SQL with the tree's schema, the real gate and
 * the real identity lookup, with the proactive send caught at its own boundary (`reachPerson`, whose
 * quiet hours and stops have their own tests). Made-up people.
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
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import { user } from "@db/schema/auth";
import { betaInvites } from "@db/schema/beta";
import { channelIdentities, conversations } from "@db/schema/messaging";
import { acceptBetaInvite, issueBetaInvite } from "@db/services/beta";
import { readAuditKeyring } from "@db/services/audit/keys";
import { everySignoff } from "@tests/helpers/compliance";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { subjectHash } from "@agent/lib/messaging/subject";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const { keyring } = readAuditKeyring(() => undefined, false);

interface Reach {
  readonly kind: string;
  readonly conversationId: string;
  readonly key: string;
  readonly text: string;
  readonly askedForThisTime: boolean;
}

interface HoistedWiring {
  database?: typeof testDb;
  plane?: ControlPlane;
  readonly reached: Reach[];
  readonly founders: Set<string>;
}
const state = vi.hoisted((): HoistedWiring => ({
  reached: [],
  founders: new Set(),
}));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({ plane: state.plane, signoffs: everySignoff }),
    },
    internalSubjects: () => ({ hashes: state.founders }),
  },
  ledgerKeyring: () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  reachPerson: (request: Reach) => {
    state.reached.push(request);
    return Promise.resolve({ outcome: "sent" });
  },
}));

const { sendBetaNotices } = await import("@agent/lib/messaging/invites");
const { welcomeLine } = await import("@agent/lib/messaging/welcome-line");

const day = 24 * 60 * 60 * 1000;
const joined = Date.parse("2026-12-01T09:30:00Z");
const telegramId = "777001";
const tester = subjectHash("telegram", telegramId);

function planeWith(go: boolean): ControlPlane {
  const au = controlPlane.markets.au;
  if (!au) throw new Error("no au market");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      au: {
        ...au,
        status: "beta",
        features: { ...au.features, betaNotices: go },
      },
    },
  };
}

/** An investor's 30-day window, spent on the day they joined, and their own thread. */
async function testerWithWindow() {
  const made = await issueBetaInvite(testDb, {
    ceiling: 50,
    market: "au",
    issuedBy: "founder-test",
    hours: 48,
    now: joined - 3_600_000,
    keyring,
    actor: { kind: "operator", id: "founder-test" },
    refusal: () => undefined,
    cohort: "investor",
    windowDays: 30,
  });
  if (made.invite === undefined) throw new Error(made.refused);
  await acceptBetaInvite(testDb, {
    ceiling: 50,
    subject: tester,
    market: "au",
    channel: "telegram",
    code: made.invite.code,
    now: joined,
    keyring,
    running: [],
    refusal: () => undefined,
  });
  await testDb.insert(user).values({
    id: "user-tester",
    name: "Tester",
    email: "tester@example.invalid",
  });
  await testDb.insert(channelIdentities).values([
    {
      channel: "telegram",
      externalId: telegramId,
      userId: "user-tester",
      market: "au",
      method: "channel_sender",
      timezone: "Australia/Sydney",
    },
  ]);
  const [thread] = await testDb
    .insert(conversations)
    .values({
      channel: "telegram",
      providerConversationId: telegramId,
      userId: "user-tester",
      market: "au",
    })
    .returning({ id: conversations.id });
  return { invite: made.invite.id, thread: thread?.id };
}

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  state.database = testDb;
});

beforeEach(async () => {
  await testDb.delete(conversations);
  await testDb.delete(channelIdentities);
  await testDb.delete(user);
  await testDb.delete(betaInvites);
  state.reached.length = 0;
});

afterAll(async () => {
  await pglite.close();
});

describe("the beta window's lines to a tester (TV5)", () => {
  it("sends nothing while no founder has said go, though the invite exists and its line is due", async () => {
    await testerWithWindow();
    state.plane = planeWith(false);
    const atDay23 = joined + 23 * day;
    expect(await sendBetaNotices(atDay23)).toEqual({
      due: 1,
      refused: 1,
      unreached: 0,
      held: 0,
      sent: 0,
    });
    expect(state.reached).toEqual([]);
    // Nothing is marked, so the line is still owed once a founder says go.
    const [row] = await testDb.select().from(betaInvites);
    expect(row?.noticedSoonAt).toBeNull();
    // The shipped config: no market has the go, so nothing would go anywhere.
    state.plane = controlPlane;
    expect((await sendBetaNotices(atDay23)).sent).toBe(0);
    expect(state.reached).toEqual([]);
  });

  it("sends nothing in a market not at beta, whatever its switch says", async () => {
    await testerWithWindow();
    const au = controlPlane.markets.au;
    if (!au) throw new Error("no au market");
    state.plane = {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        au: {
          ...au,
          status: "internal",
          features: { ...au.features, betaNotices: true },
        },
      },
    };
    expect((await sendBetaNotices(joined + 23 * day)).refused).toBe(1);
    expect(state.reached).toEqual([]);
  });

  it("once a founder says go, sends each line once, to the tester's own thread, as a report", async () => {
    const { invite, thread } = await testerWithWindow();
    state.plane = planeWith(true);
    // Nothing is owed before day 23.
    expect((await sendBetaNotices(joined + 20 * day)).due).toBe(0);
    const atDay23 = joined + 23 * day;
    expect(await sendBetaNotices(atDay23)).toEqual({
      due: 1,
      refused: 0,
      unreached: 0,
      held: 0,
      sent: 1,
    });
    expect(state.reached).toEqual([
      {
        kind: "report",
        conversationId: thread,
        key: `beta-window:${invite}:soon`,
        // The end on the tester's own clock, in Australia's day-first order.
        text: controlPlane.copy.beta.windowSoon.replace(
          "{{date}}",
          "Thursday 31 December"
        ),
        askedForThisTime: false,
      },
    ]);
    // Once: a second run the same day sends nothing more.
    expect((await sendBetaNotices(atDay23 + 3_600_000)).sent).toBe(0);
    const atLastDay = joined + 29.5 * day;
    expect((await sendBetaNotices(atLastDay)).sent).toBe(1);
    expect(state.reached.at(-1)).toMatchObject({
      key: `beta-window:${invite}:last`,
      text: controlPlane.copy.beta.windowLast,
    });
    // And nothing once the window has ended.
    expect((await sendBetaNotices(joined + 31 * day)).due).toBe(0);
    expect(state.reached).toHaveLength(2);
  });

  it("counts a tester it cannot find as unreached, and sends nothing for them", async () => {
    await testerWithWindow();
    await testDb.delete(conversations);
    state.plane = planeWith(true);
    expect((await sendBetaNotices(joined + 23 * day)).unreached).toBe(1);
    expect(state.reached).toEqual([]);
  });

  it("tells a tester in their welcome how many days their beta runs, and nobody else", async () => {
    await testerWithWindow();
    state.plane = planeWith(false);
    const days = controlPlane.copy.beta.windowWelcome.replace("{{days}}", "30");
    expect(await welcomeLine({ market: "au", subject: tester })).toContain(
      days
    );
    expect(
      await welcomeLine({
        market: "au",
        subject: subjectHash("telegram", "999999"),
      })
    ).not.toContain(days);
  });

  it("tells a closed-beta tester at internal that usage is counted, and not the founders (SYN1)", async () => {
    // Testers stand at internal with the founders (CBT1), where FD1's overlay turns usageCounts on.
    const au = controlPlane.markets.au;
    if (!au) throw new Error("no au market");
    const notice = controlPlane.copy.beta.usageNotice;
    if (notice === undefined) throw new Error("no usage notice");
    const founder = subjectHash("telegram", "424242");
    state.founders.add(founder);
    const counting = (on: boolean): ControlPlane => ({
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        au: {
          ...au,
          status: "internal",
          features: { ...au.features, usageCounts: on },
        },
      },
    });
    try {
      state.plane = counting(true);
      expect(await welcomeLine({ market: "au", subject: tester })).toContain(
        notice
      );
      expect(
        await welcomeLine({ market: "au", subject: founder })
      ).not.toContain(notice);
      // Where nothing is counted, nobody hears it.
      state.plane = counting(false);
      expect(
        await welcomeLine({ market: "au", subject: tester })
      ).not.toContain(notice);
    } finally {
      state.founders.clear();
    }
  });
});
