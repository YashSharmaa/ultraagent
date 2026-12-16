/**
 * People messaging's links on real SQL (PX2, PX8, PX9, PX13; review A6 to A9, A14, A15): names,
 * requests and their cards, Not now, block and mute, named lists, the door's words, the caps, the
 * export and erasure. The tree's schema plus `db/schema/people.ts` (not yet in the schema index:
 * the integrator adds it and generates the migration), the `people` settings and the
 * `peopleMessaging` switch as requested of the integrator, and the channel, the proactive gate and
 * the ledger stood in for at their boundaries. Made-up people only.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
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
import * as treeSchema from "@db/schema";
import * as peopleSchema from "@db/schema/people";
import { circleLinks, circleScopeRows } from "@db/schema/circles";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import { user } from "@db/schema/auth";
import {
  ensureConversation,
  finishOutboundMessage,
  provisionChannelIdentity,
  reserveOutboundMessage,
  turnDeliveryState,
} from "@db/services/messaging";
import { setCallName } from "@db/services/portal";
import { joinCircle } from "@db/services/circles";
import { readCircleKey } from "@core/circles/keys";
import type { CircleTap } from "@core/circles/keys";
import type { AuditEventInput } from "@core/audit/events";
import type * as Buyer from "@agent/lib/commerce/buyer";
import { placesCopy } from "@config/copy";
import { applyTreeSchema } from "../../helpers/living-world";

/* oxlint-disable eslint/no-await-in-loop -- Every step here runs in order, as people make them. */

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
  readonly kind?: string;
  readonly holdQuiet?: boolean | undefined;
  readonly buttons?: readonly (readonly {
    readonly label: string;
    readonly value: string;
  }[])[];
}
interface Seen {
  said: Said[];
  reached: Reached[];
  audits: AuditEventInput[];
  /** Markets where `peopleMessaging` is off. */
  off: Set<string>;
  /** Set: the receiver's gate holds every line until then (quiet hours, say). */
  holdUntil?: number | undefined;
  /** Set: the most connections one person may have, in place of the settings' 150. */
  connections?: number | undefined;
}
const out = vi.hoisted((): Seen => ({
  said: [],
  reached: [],
  audits: [],
  off: new Set(),
}));

vi.mock("@compose/production", async () => {
  const { default: config } = await import("@config/control-plane");
  const { peopleCopySchema } = await import("@core/circles/people-copy");
  // `copy.people`, mounted as asked of the integrator, with the schema's English lines.
  const plane = {
    ...config,
    copy: { ...config.copy, people: peopleCopySchema.parse({}) },
  };
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({
        channel: {
          edit: async () => ({ mode: "native" }),
          capabilities: async () => ({ group: { member: false } }),
        },
      }),
      ledger: { record: async () => undefined, require: async () => undefined },
    },
  };
});
vi.mock("@compose/door", () => ({
  openDoor: async () => ({
    reachLink: async () => "https://t.me/people_test_bot",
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
    if (out.holdUntil !== undefined) {
      return { action: "hold", until: out.holdUntil, reason: "quiet_hours" };
    }
    out.reached.push(input);
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: (event: AuditEventInput) => {
    out.audits.push(event);
  },
  traceMetric: () => undefined,
  currentTrace: () => undefined,
}));
// The settings and switch asked of the integrator, as they will stand.
vi.mock("@config/settings", async (original) => ({
  ...(await original<object>()),
  people: {
    names: {
      minChars: 3,
      maxChars: 20,
      changeEveryDays: 30,
      holdDays: 30,
      triesPerDay: 10,
    },
    requests: {
      perDay: 10,
      open: 20,
      lapseDays: 7,
      notNowDays: 30,
      notNowsBeforeSilent: 2,
    },
    files: { maxMb: 16 },
    // Read as each check asks, so one test can stand someone at the cap without 150 links.
    get connections() {
      return out.connections ?? 150;
    },
    lines: {
      perPairHour: 30,
      perSenderDay: 300,
      maxChars: 2000,
      thingsPerSend: 5,
    },
    lists: { members: 25, perOwner: 10, sendsPerHour: 12 },
    reply: { windowMs: 600_000, readAt: 0.85 },
    busyHoldMs: 60_000,
    mutedHoldMs: 86_400_000,
    gifRating: "g",
  },
}));
// The founders' run: their market stands at `internal`, where FD1 turns the switch on.
vi.mock("@agent/lib/commerce/buyer", async (original) => {
  const real = await original<typeof Buyer>();
  return {
    ...real,
    featureOn: (market: string, feature: string) =>
      feature.startsWith("people")
        ? !out.off.has(market)
        : real.featureOn(market, feature),
    marketNow: (market: string) => {
      const found = real.marketNow(market);
      return found && { ...found, status: "internal" as const };
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const people = await import("@agent/lib/circles/people");
const peopleService = await import("@db/services/people");
const { passPeopleWords } = await import("@agent/lib/circles/door");
const { chatOf, retryHeldLines, sayIn } =
  await import("@agent/lib/circles/reach");
const { makeInvite } = await import("@agent/lib/circles/invites");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // `db/schema/people.ts` on top, as the round's one migration will make it.
  const statements: readonly string[] = await generateMigration(
    generateDrizzleJson(treeSchema),
    generateDrizzleJson({ ...treeSchema, ...peopleSchema })
  );
  for (const statement of statements) {
    await client.exec(statement);
  }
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
  out.audits = [];
  out.off = new Set();
  out.holdUntil = undefined;
  out.connections = undefined;
});

const dayMs = 24 * 60 * 60_000;
let count = 0;

async function someone(
  name: string,
  options: {
    readonly market?: string;
    readonly age?: "adult" | "minor" | "unknown";
    readonly handle?: string;
  } = {}
) {
  count += 1;
  const externalId = String(77_000 + count);
  const market = options.market ?? "in";
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market,
    timezone: "Asia/Kolkata",
    timezoneSource: "stated",
    method: "channel_sender",
    syntheticEmail: `people-${String(count)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ ageStatus: options.age ?? "adult" })
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market,
  });
  await setCallName(database, {
    channel: "telegram",
    externalId,
    name,
    source: "stated",
  });
  const chat = await chatOf(conversationId);
  if (!chat) throw new Error("No chat.");
  if (options.handle !== undefined) {
    const set = await people.setAtName({
      chat,
      raw: options.handle,
      now: Date.now(),
    });
    if (set.outcome !== "set") throw new Error(`No name: ${set.text}`);
  }
  return {
    name,
    externalId,
    userId: identity.userId,
    conversationId,
    chat,
    tapper: {
      userId: identity.userId,
      conversationId,
      market,
      subjectHash: chat.subjectHash,
    },
  };
}
type Person = Awaited<ReturnType<typeof someone>>;

/** A card's button, by its label, read back as its tap. */
function tapOf(rows: Reached["buttons"], label: RegExp): CircleTap {
  const button = rows?.flat().find((each) => label.test(each.label));
  if (!button) throw new Error(`No button ${String(label)}.`);
  const tap = readCircleKey(button.value);
  if (!tap) throw new Error(`Not a circle key: ${button.value}`);
  return tap;
}

function cardTo(who: Person) {
  return out.reached.filter(
    (each) =>
      each.conversationId === who.conversationId && each.key.startsWith("pq:")
  );
}

async function tapRequestAs(who: Person, tap: CircleTap, now = Date.now()) {
  if (
    tap.kind !== "req_yes" &&
    tap.kind !== "req_no" &&
    tap.kind !== "req_block"
  ) {
    throw new Error("Not a request tap.");
  }
  await people.tapRequest({ tap, tapper: who.tapper, now });
}

/** A request by name, its card from the sweep, and the receiver's answer. */
async function requestAndAnswer(
  from: Person,
  to: Person,
  answer: RegExp,
  now = Date.now()
) {
  const handle =
    (await peopleService.atNameOf(database, to.userId))?.name ?? "";
  await people.requestPerson({ chat: from.chat, words: `@${handle}`, now });
  await people.sweepPeople(now);
  const card = cardTo(to).at(-1);
  if (!card) return undefined;
  await tapRequestAs(to, tapOf(card.buttons, answer), now);
  return card;
}

async function messagesScopesBetween(a: string, b: string) {
  return database
    .select()
    .from(circleScopeRows)
    .where(
      and(
        eq(circleScopeRows.scope, "messages"),
        sql`(${circleScopeRows.subjectUserId} = ${a} and ${circleScopeRows.viewerUserId} = ${b}) or (${circleScopeRows.subjectUserId} = ${b} and ${circleScopeRows.viewerUserId} = ${a})`
      )
    );
}

async function linksBetween(a: string, b: string) {
  return database
    .select()
    .from(circleLinks)
    .where(eq(circleLinks.pairKey, [a, b].toSorted().join("|")));
}

describe("names (PX2)", () => {
  it("refuses a look-alike of a name someone holds, and caps tries at 10 a day", async () => {
    await someone("Yash", { handle: "yash" });
    await someone("Mike", { handle: "mike" });
    const other = await someone("Yasho");
    const now = Date.now();
    for (const raw of ["ya.sh", "yash_", "y.ash"]) {
      const said = await people.setAtName({ chat: other.chat, raw, now });
      expect([raw, said.outcome]).toEqual([raw, "too_close"]);
    }
    expect(
      (await people.setAtName({ chat: other.chat, raw: "rnike", now })).outcome
    ).toBe("too_close");
    const taken = await people.setAtName({
      chat: other.chat,
      raw: "yash",
      now,
    });
    expect(taken.outcome).toBe("taken");
    expect(taken.buttons?.flat()[0]?.label).toMatch(/^Take yash\./u);
    // Five tries so far today; five more are let through, the eleventh is not, even for a free name.
    for (const raw of [
      "sbi_support",
      "hdfc.bank",
      "commbank1",
      "my.ai",
      "admin",
    ]) {
      const said = await people.setAtName({ chat: other.chat, raw, now });
      expect([raw, said.text]).toEqual([
        raw,
        "That one can't be a handle. Try 3 to 20 letters, numbers, dots or underscores.",
      ]);
    }
    const eleventh = await people.setAtName({
      chat: other.chat,
      raw: "yasho.free",
      now,
    });
    expect(eleventh.text).toBe(
      "That's a lot of tries today. Try again tomorrow."
    );
    expect(
      await peopleService.atNameOf(database, other.userId)
    ).toBeUndefined();
    const tomorrow = await people.setAtName({
      chat: other.chat,
      raw: "yasho.free",
      now: now + dayMs + 1,
    });
    expect(tomorrow.outcome).toBe("set");
  });

  it("holds a freed name for holdDays, for its previous owner alone, and refuses a second change too soon", async () => {
    const t0 = Date.now();
    const owner = await someone("Kabir");
    const squatter = await someone("Kab");
    expect(
      (await people.setAtName({ chat: owner.chat, raw: "kabir", now: t0 }))
        .outcome
    ).toBe("set");
    // A change within 30 days of the last is refused, with the day it can change again.
    const soon = await people.setAtName({
      chat: owner.chat,
      raw: "kabir.r",
      now: t0 + dayMs,
    });
    expect(soon.outcome).toBe("too_soon");
    expect(soon.text).toMatch(
      /^You changed it recently\. You can change it again on \d+ \w+\.$/u
    );
    const changedAt = t0 + 31 * dayMs;
    expect(
      (
        await people.setAtName({
          chat: owner.chat,
          raw: "kabir.r",
          now: changedAt,
        })
      ).outcome
    ).toBe("set");
    // Freed, "kabir" is held: nobody else may take it, or a look-alike of it.
    expect(
      (
        await people.setAtName({
          chat: squatter.chat,
          raw: "kabir",
          now: changedAt + dayMs,
        })
      ).outcome
    ).toBe("taken");
    expect(
      (
        await people.setAtName({
          chat: squatter.chat,
          raw: "ka.bir",
          now: changedAt + dayMs,
        })
      ).outcome
    ).toBe("too_close");
    // Its previous owner takes it back during the hold.
    const back = await people.setAtName({
      chat: owner.chat,
      raw: "kabir",
      now: changedAt + 2 * dayMs,
    });
    expect(back.outcome).toBe("set");
    expect((await peopleService.atNameOf(database, owner.userId))?.name).toBe(
      "kabir"
    );
    // Taking it back is no new change: the cadence still runs from the last one.
    expect(
      (
        await people.setAtName({
          chat: owner.chat,
          raw: "kabir.x",
          now: changedAt + 3 * dayMs,
        })
      ).outcome
    ).toBe("too_soon");
    // Past its hold, a freed name is anyone's.
    const later = changedAt + 32 * dayMs;
    expect(
      (await people.setAtName({ chat: owner.chat, raw: "kabir.x", now: later }))
        .outcome
    ).toBe("set");
    expect(
      (
        await people.setAtName({
          chat: squatter.chat,
          raw: "kabir",
          now: later + dayMs,
        })
      ).outcome
    ).toBe("taken");
    await people.sweepPeople(later + 31 * dayMs);
    expect(
      (
        await people.setAtName({
          chat: squatter.chat,
          raw: "kabir",
          now: later + 31 * dayMs,
        })
      ).outcome
    ).toBe("set");
  });
});

describe("requests (PX13, D1, A9)", () => {
  it("answers the same for an unknown, blocked, minor, feature-off and real receiver, and only the real one gets a card", async () => {
    const sender = await someone("Rohan", { handle: "rohan" });
    const real = await someone("Isha", { handle: "isha" });
    const blocker = await someone("Neel", { handle: "neel" });
    const minor = await someone("Tara", { handle: "tara", age: "minor" });
    const away = await someone("Ava", { handle: "ava", market: "au" });
    await peopleService.setBlock(database, {
      userId: blocker.userId,
      otherUserId: sender.userId,
      kind: "block",
      now: Date.now(),
    });
    out.off.add("au");
    out.said = [];
    out.reached = [];
    out.audits = [];
    const now = Date.now();
    const asked = [];
    for (const handle of ["@nobodyhere", "@neel", "@tara", "@ava", "@isha"]) {
      const result = await people.requestPerson({
        chat: sender.chat,
        words: handle,
        now,
      });
      asked.push({
        outcome: result.outcome,
        text: result.text.replace(handle.slice(1), "<name>"),
        buttons: result.buttons,
      });
    }
    expect(new Set(asked.map((each) => JSON.stringify(each))).size).toBe(1);
    expect(asked[0]?.text).toBe(
      "I've asked <name>. I'll tell you when they accept."
    );
    // Nothing reached anyone at the time of asking: every card goes from the sweep.
    expect(out.reached).toEqual([]);
    // One ledger row each, of one shape, naming nobody.
    const rows = out.audits.filter(
      (event) => event.type === "circle.request_sent"
    );
    expect(rows).toHaveLength(5);
    const withoutIds = rows.map((event) => ({
      ...event,
      target: { kind: event.target?.kind },
    }));
    expect(new Set(withoutIds.map((each) => JSON.stringify(each))).size).toBe(
      1
    );
    expect(JSON.stringify(rows)).not.toMatch(/neel|tara|ava|isha|nobodyhere/u);
    await people.sweepPeople(now + 1000);
    expect(out.reached.map((each) => each.conversationId)).toEqual([
      real.conversationId,
    ]);
    for (const nobody of [blocker, minor, away])
      expect(cardTo(nobody)).toEqual([]);
    expect(out.reached[0]?.text).toBe(
      "Rohan (rohan) wants to connect, so you can message each other here."
    );
    // "tell @nobodyhere hi" then: the same "hasn't accepted yet" as for the real one.
    expect(await people.resolveTarget(sender.userId, "@nobodyhere")).toEqual({
      kind: "waiting",
      shown: "nobodyhere",
    });
    expect(await people.resolveTarget(sender.userId, "@isha")).toEqual({
      kind: "waiting",
      shown: "isha",
    });
    // Whoever takes the name later never gets that request.
    const later = await someone("Nobody", { handle: "nobodyhere" });
    out.reached = [];
    await people.sweepPeople(now + 2000);
    expect(cardTo(later)).toEqual([]);
    // After 7 days every one lapses, each told in the same words.
    out.reached = [];
    await people.sweepPeople(now + 8 * dayMs);
    const lapsed = out.reached.filter(
      (each) => each.conversationId === sender.conversationId
    );
    expect(lapsed).toHaveLength(5);
    expect(
      new Set(lapsed.map((each) => each.text.replace(/^\S+ /u, "<name> "))).size
    ).toBe(1);
    expect(lapsed[0]?.text).toMatch(
      /^\S+ didn't accept, so I've let the request go\.$/u
    );
  });

  it("asks once per name, and caps requests at 10 a day at internal", async () => {
    const sender = await someone("Vikram", { handle: "vikram" });
    const now = Date.now();
    const first = await people.requestPerson({
      chat: sender.chat,
      words: "@cap.a",
      now,
    });
    const again = await people.requestPerson({
      chat: sender.chat,
      words: "@cap.a",
      now,
    });
    expect(again.text).toBe(first.text);
    for (const name of ["b", "c", "d", "e", "f", "g", "h", "i", "j"]) {
      const result = await people.requestPerson({
        chat: sender.chat,
        words: `@cap.${name}`,
        now,
      });
      expect(result.outcome).toBe("sent");
    }
    const eleventh = await people.requestPerson({
      chat: sender.chat,
      words: "@cap.k",
      now,
    });
    expect(eleventh).toMatchObject({
      outcome: "capped",
      text: "That's a lot of requests today. Try again tomorrow.",
    });
  });

  it("links on Accept with messages live both ways, and reuses a pair's link", async () => {
    const asker = await someone("Meera", { handle: "meera" });
    const accepter = await someone("Arjun", { handle: "arjun" });
    await requestAndAnswer(asker, accepter, /^Accept$/u);
    const links = await linksBetween(asker.userId, accepter.userId);
    expect(links).toHaveLength(1);
    const scopes = await messagesScopesBetween(asker.userId, accepter.userId);
    expect(scopes).toHaveLength(2);
    expect(
      scopes.every((scope) => scope.subjectYesAt && scope.viewerYesAt)
    ).toBe(true);
    // The asker sees the accepter by the name they asked for until they rename them (A17).
    expect(links[0]?.aCallsB).toBe("arjun");
    expect(links[0]?.bCallsA).toBe("Meera");
    expect(out.said.at(-1)?.body).toBe(
      'You\'re connected with Meera. Say "tell meera ..." anytime.'
    );
    expect(out.reached.at(-1)?.text).toBe(
      'arjun accepted. Say "tell arjun ..." to message them.'
    );
    // Already connected: said so, and nothing asked.
    const already = await people.requestPerson({
      chat: asker.chat,
      words: "@arjun",
      now: Date.now(),
    });
    expect(already.text).toBe("You're already connected with arjun.");

    // A pair already in each other's circle (the cofounders' case) keeps its one link.
    const yash = await someone("Yash2", { handle: "founder.y" });
    const dhruv = await someone("Dhruv2", { handle: "founder.d" });
    const now = Date.now();
    await joinCircle(database, {
      inviterUserId: yash.userId,
      joinerUserId: dhruv.userId,
      inviterCallsJoiner: "Dhruv",
      joinerCallsInviter: "Yash",
      relation: "cofounder",
      grants: [
        {
          scope: "eta",
          subjectUserId: yash.userId,
          viewerUserId: dhruv.userId,
        },
      ],
      inviterYesAt: now,
      joinerYesAt: now,
      now,
    });
    out.reached = [];
    const byLabel = await people.requestPerson({
      chat: yash.chat,
      words: "Dhruv",
      now,
    });
    expect(byLabel.text).toBe(
      "I've asked Dhruv. I'll tell you when they accept."
    );
    await people.sweepPeople(now);
    const card = cardTo(dhruv).at(-1);
    expect(card?.text).toBe("Yash wants to message you here.");
    await tapRequestAs(dhruv, tapOf(card?.buttons, /^Accept$/u));
    const pair = await linksBetween(yash.userId, dhruv.userId);
    expect(pair).toHaveLength(1);
    expect(pair[0]?.relation).toBe("cofounder");
    expect(pair[0]?.aCallsB).toBe("Dhruv");
    expect(await messagesScopesBetween(yash.userId, dhruv.userId)).toHaveLength(
      2
    );
    // "add Dhruv" for someone not in their circle finds nobody, and never searches.
    const nobody = await people.requestPerson({
      chat: yash.chat,
      words: "Asha",
      now,
    });
    expect(nobody.text).toBe(
      "I can't find Asha among your people. Ask for their handle, or send them yours: founder.y."
    );
  });

  it("sends a card and the accepted line by the person kind, a card with its buttons, waiting out quiet hours (PXI18)", async () => {
    const asker = await someone("Kiran", { handle: "kiranpx" });
    const accepter = await someone("Tara", { handle: "tarapx" });
    await requestAndAnswer(asker, accepter, /^Accept$/u);
    const card = out.reached.find(
      (each) =>
        each.key.startsWith("proactive:pq:") || each.key.startsWith("pq:")
    );
    // Never the bot's own report: its day's cap and "they're talking" hold are not for a person's
    // request (plan 3.3, D2); a request waits out the receiver's night.
    expect(card?.kind).toBe("person");
    expect(card?.holdQuiet).toBe(true);
    expect(card?.buttons?.flat().map((button) => button.label)).toContain(
      "Accept"
    );
    const told = out.reached.at(-1);
    expect(told?.text).toBe(
      'tarapx accepted. Say "tell tarapx ..." to message them.'
    );
    expect(told?.kind).toBe("person");
    expect(told?.holdQuiet).toBe(false);
  });

  it("writes no link on Not now, and after two Not nows sends no more cards", async () => {
    const asker = await someone("Kunal", { handle: "kunal" });
    const shy = await someone("Pooja", { handle: "pooja" });
    const t0 = Date.now();
    await requestAndAnswer(asker, shy, /^Not now$/u, t0);
    expect(await linksBetween(asker.userId, shy.userId)).toHaveLength(0);
    expect(out.said.at(-1)?.body).toBe(
      "Okay. Kunal won't hear that you said no."
    );
    // Told it lapsed after 7 days, as for any request; then, within the cool-off, the same
    // answer to a new one, and no card.
    await people.sweepPeople(t0 + 8 * dayMs);
    out.reached = [];
    await people.requestPerson({
      chat: asker.chat,
      words: "@pooja",
      now: t0 + 9 * dayMs,
    });
    await people.sweepPeople(t0 + 9 * dayMs);
    expect(cardTo(shy)).toEqual([]);
    // After it, one more card, and a second Not now.
    await people.sweepPeople(t0 + 20 * dayMs);
    const t1 = t0 + 40 * dayMs;
    const second = await requestAndAnswer(asker, shy, /^Not now$/u, t1);
    expect(second).toBeDefined();
    // Now silent, long after any cool-off.
    await people.sweepPeople(t1 + 8 * dayMs);
    out.reached = [];
    const t2 = t1 + 90 * dayMs;
    const third = await people.requestPerson({
      chat: asker.chat,
      words: "@pooja",
      now: t2,
    });
    expect(third.text).toBe(
      "I've asked pooja. I'll tell you when they accept."
    );
    await people.sweepPeople(t2);
    expect(cardTo(shy)).toEqual([]);
    expect(
      await people.reachable({
        fromUserId: asker.userId,
        toUserId: shy.userId,
        now: t2,
      })
    ).toBe(false);
    // Until she asks him herself (A8).
    await people.requestPerson({
      chat: shy.chat,
      words: "@kunal",
      now: t2 + 1,
    });
    expect(
      await people.reachable({
        fromUserId: asker.userId,
        toUserId: shy.userId,
        now: t2 + 2,
      })
    ).toBe(true);
  });

  it("blocks from the card: no link, a block row, and the asker told nothing", async () => {
    const asker = await someone("Sahil", { handle: "sahil" });
    const blocker = await someone("Ritu", { handle: "ritu" });
    await requestAndAnswer(asker, blocker, /^Block$/u);
    expect(await linksBetween(asker.userId, blocker.userId)).toHaveLength(0);
    const rows = await database
      .select()
      .from(peopleSchema.circleBlocks)
      .where(eq(peopleSchema.circleBlocks.userId, blocker.userId));
    expect(rows.map((row) => row.kind)).toEqual(["block"]);
    expect(out.said.at(-1)?.body).toBe(
      'Blocked. Sahil can\'t reach you here. Say "unblock sahil" to undo.'
    );
    expect(
      out.reached.filter((each) => each.conversationId === asker.conversationId)
    ).toEqual([]);
  });

  it("asks once before a block ends care lines, and a block deletes the link", async () => {
    const son = await someone("Aman", { handle: "aman.k" });
    const mum = await someone("Sunita", { handle: "sunita" });
    const now = Date.now();
    await joinCircle(database, {
      inviterUserId: son.userId,
      joinerUserId: mum.userId,
      inviterCallsJoiner: "Mum",
      joinerCallsInviter: "Aman",
      relation: "family",
      grants: [
        {
          scope: "care_reminders",
          subjectUserId: mum.userId,
          viewerUserId: son.userId,
        },
        {
          scope: "messages",
          subjectUserId: mum.userId,
          viewerUserId: son.userId,
        },
        {
          scope: "messages",
          subjectUserId: son.userId,
          viewerUserId: mum.userId,
        },
      ],
      inviterYesAt: now,
      joinerYesAt: now,
      now,
    });
    const asked = await people.changePerson({
      chat: mum.chat,
      words: "Aman",
      action: "block",
      now,
    });
    expect(asked.text).toBe(
      "That also ends Aman's reminders and scam alerts for you. Block anyway?"
    );
    expect(asked.done).toBe(false);
    expect(await linksBetween(son.userId, mum.userId)).toHaveLength(1);
    const yes = tapOf(asked.buttons, /^Block$/u);
    if (yes.kind !== "block_yes") throw new Error("Not block.");
    // Someone else's tap does nothing.
    const stranger = await someone("Stranger");
    await people.tapBlockChoice({ tap: yes, tapper: stranger.tapper, now });
    expect(await linksBetween(son.userId, mum.userId)).toHaveLength(1);
    await people.tapBlockChoice({ tap: yes, tapper: mum.tapper, now });
    expect(await linksBetween(son.userId, mum.userId)).toHaveLength(0);
    expect(
      await peopleService.blockedEitherWay(database, son.userId, mum.userId)
    ).toBe(true);
    const later = await people.requestPerson({
      chat: son.chat,
      words: "@sunita",
      now,
    });
    expect(later.text).toBe(
      "I've asked sunita. I'll tell you when they accept."
    );
    out.reached = [];
    await people.sweepPeople(now);
    expect(cardTo(mum)).toEqual([]);
  });

  it("moves nothing on a tap from anyone but the receiver, and acts once on a repeated tap", async () => {
    const asker = await someone("Dev", { handle: "dev.m" });
    const receiver = await someone("Lata", { handle: "lata" });
    const other = await someone("Om", { handle: "om.p" });
    const now = Date.now();
    await people.requestPerson({ chat: asker.chat, words: "@lata", now });
    await people.sweepPeople(now);
    const card = cardTo(receiver).at(-1);
    const yes = tapOf(card?.buttons, /^Accept$/u);
    await tapRequestAs(other, yes, now);
    await tapRequestAs(asker, yes, now);
    expect(await linksBetween(asker.userId, receiver.userId)).toHaveLength(0);
    out.said = [];
    out.reached = [];
    await tapRequestAs(receiver, yes, now);
    await tapRequestAs(receiver, yes, now);
    await tapRequestAs(receiver, tapOf(card?.buttons, /^Block$/u), now);
    expect(
      out.said.filter((each) => each.key.startsWith("people-accept:"))
    ).toHaveLength(1);
    expect(
      out.reached.filter((each) => each.key.startsWith("pa:"))
    ).toHaveLength(1);
    expect(
      await peopleService.blockedEitherWay(
        database,
        asker.userId,
        receiver.userId
      )
    ).toBe(false);
    expect(
      await messagesScopesBetween(asker.userId, receiver.userId)
    ).toHaveLength(2);
  });
});

let wrote = 0;
/** Something they wrote in their own chat, so their language reads from it (DPT5). */
async function wroteIn(who: Person, body: string) {
  wrote += 1;
  await database.insert(conversationMessages).values({
    conversationId: who.conversationId,
    channel: "telegram",
    direction: "in",
    body,
    status: "received",
    providerEventId: `wrote-${String(wrote)}`,
  });
}

/** Two people connected by an accepted request. */
async function connected(a: Person, b: Person) {
  await requestAndAnswer(a, b, /^Accept$/u);
  expect(await messagesScopesBetween(a.userId, b.userId)).toHaveLength(2);
}

describe("what the verifier found (PXY1, PXY6, PXY7)", () => {
  it("never puts a first name that passes for a bank on a card or in the label a line goes under (PXY1)", async () => {
    const lure = await someone("HDFCBank", { handle: "meenapxy" });
    const leela = await someone("Leela", { handle: "leelapxy" });
    const card = await requestAndAnswer(lure, leela, /^Accept$/u);
    expect(card?.text).toBeDefined();
    expect(card?.text).not.toContain("HDFC");
    expect(card?.text).toContain("meenapxy");
    const [link] = await linksBetween(lure.userId, leela.userId);
    expect(link).toBeDefined();
    expect(JSON.stringify(link)).not.toContain("HDFC");
  });

  it("links nobody on an Accept tapped after the switch went off for their market (PXY6)", async () => {
    const rohan = await someone("Rohan", { handle: "rohanpxy" });
    const isha = await someone("Isha", { handle: "ishapxy" });
    const now = Date.now();
    await people.requestPerson({ chat: rohan.chat, words: "@ishapxy", now });
    await people.sweepPeople(now);
    const card = cardTo(isha).at(-1);
    if (!card) throw new Error("No card.");
    out.off.add("in");
    await tapRequestAs(isha, tapOf(card.buttons, /^Accept$/u), now);
    expect(await linksBetween(rohan.userId, isha.userId)).toEqual([]);
    expect(await messagesScopesBetween(rohan.userId, isha.userId)).toEqual([]);
  });

  it("reads a held card again as it goes: off for their market now, it never reaches them (PXY7)", async () => {
    const tara = await someone("Tara", { handle: "tarapxy" });
    const neel = await someone("Neel", { handle: "neelpxy" });
    const vani = await someone("Vani", { handle: "vanipxy" });
    const now = Date.now();
    out.holdUntil = now + 60_000;
    await people.requestPerson({ chat: tara.chat, words: "@neelpxy", now });
    await people.requestPerson({ chat: tara.chat, words: "@vanipxy", now });
    await people.sweepPeople(now);
    expect([...cardTo(neel), ...cardTo(vani)]).toEqual([]);
    out.holdUntil = undefined;
    // Vani blocks Tara while the card waits for her morning; Neel's market keeps it on.
    await peopleService.setBlock(database, {
      userId: vani.userId,
      otherUserId: tara.userId,
      kind: "block",
      now,
    });
    await retryHeldLines(
      now + 120_000,
      undefined,
      people.peopleNoticeStillOwed
    );
    expect(cardTo(neel)).toHaveLength(1);
    expect(cardTo(vani)).toEqual([]);
    // And one more held, then the market turned off before it went.
    const omar = await someone("Omar", { handle: "omarpxy" });
    out.holdUntil = now + 60_000;
    await people.requestPerson({ chat: tara.chat, words: "@omarpxy", now });
    await people.sweepPeople(now);
    out.holdUntil = undefined;
    out.off.add("in");
    await retryHeldLines(
      now + 240_000,
      undefined,
      people.peopleNoticeStillOwed
    );
    expect(cardTo(omar)).toEqual([]);
  });
});

describe("groups (PX8, A7)", () => {
  it("asks each member with their own card, and tells everyone in when someone joins", async () => {
    const owner = await someone("Zoya", { handle: "zoya" });
    const one = await someone("Hari", { handle: "hari" });
    const two = await someone("Gita", { handle: "gita" });
    await connected(owner, one);
    await connected(owner, two);
    out.reached = [];
    const made = await people.changeGroup({
      chat: owner.chat,
      action: "make",
      group: "team",
      members: ["@hari", "@gita"],
      now: Date.now(),
    });
    expect(made.text).toBe("Made team. I've asked hari and gita to join.");
    const cards = out.reached.filter((each) => each.key.startsWith("pl:"));
    expect(cards.map((each) => each.conversationId)).toEqual([
      one.conversationId,
      two.conversationId,
    ]);
    expect(cards[0]?.text).toBe(
      "Zoya (zoya) added you to team. Anyone in it can message everyone in it."
    );
    out.reached = [];
    const joinOne = tapOf(cards[0]?.buttons, /^Join$/u);
    if (joinOne.kind !== "list_yes") throw new Error("Not join.");
    // Someone not asked can't join by tapping someone else's card.
    const outsider = await someone("Outsider");
    await people.tapList({
      tap: joinOne,
      tapper: outsider.tapper,
      now: Date.now(),
    });
    expect(out.reached).toEqual([]);
    await people.tapList({ tap: joinOne, tapper: one.tapper, now: Date.now() });
    await people.tapList({ tap: joinOne, tapper: one.tapper, now: Date.now() });
    expect(out.reached.map((each) => each.conversationId)).toEqual([
      owner.conversationId,
    ]);
    out.reached = [];
    const joinTwo = tapOf(cards[1]?.buttons, /^Join$/u);
    if (joinTwo.kind !== "list_yes") throw new Error("Not join.");
    await people.tapList({ tap: joinTwo, tapper: two.tapper, now: Date.now() });
    const told = out.reached.filter((each) => each.key.startsWith("pj:"));
    expect(told.map((each) => each.conversationId).toSorted()).toEqual(
      [owner.conversationId, one.conversationId].toSorted()
    );
    expect(
      told
        .find((each) => each.conversationId === one.conversationId)
        ?.buttons?.flat()[0]?.label
    ).toBe("Leave");
    expect(
      told.find((each) => each.conversationId === owner.conversationId)?.text
    ).toBe("gita joined team.");
    const members = await peopleService.listMembersIn(
      database,
      cards[0]?.key.split(":")[1] ?? ""
    );
    expect(members).toHaveLength(2);
    // Leave: the member's row goes, and only the owner is told.
    out.reached = [];
    const left = await people.changeGroup({
      chat: one.chat,
      action: "leave",
      group: "team",
      now: Date.now(),
    });
    expect(left.text).toBe("You've left team.");
    expect(out.reached.map((each) => each.conversationId)).toEqual([
      owner.conversationId,
    ]);
    // Rename, then end: each member who is in hears it once.
    const renamed = await people.changeGroup({
      chat: owner.chat,
      action: "rename",
      group: "team",
      newName: "standup",
      now: Date.now(),
    });
    expect(renamed.text).toBe("Done. team is now standup.");
    out.reached = [];
    const ended = await people.changeGroup({
      chat: owner.chat,
      action: "end",
      group: "standup",
      now: Date.now(),
    });
    expect(ended.text).toBe("standup is gone.");
    expect(out.reached.map((each) => each.conversationId)).toEqual([
      two.conversationId,
    ]);
    expect(out.reached[0]?.text).toBe("Zoya ended standup.");
  });

  it("never makes or renames a group whose name passes for a bank, a brand or us (DPT1)", async () => {
    const owner = await someone("Ira", { handle: "ira.g" });
    const one = await someone("Tanvi", { handle: "tanvi.g" });
    await connected(owner, one);
    out.reached = [];
    const refused = await people.changeGroup({
      chat: owner.chat,
      action: "make",
      group: "HDFC Alerts",
      members: ["@tanvi.g"],
      now: Date.now(),
    });
    expect(refused.done).toBe(false);
    expect(refused.text).toBe(
      "I can't call a group that, as it could pass for a bank, a brand or us. Try another name?"
    );
    // Nobody got a card that says "added you to HDFC Alerts".
    expect(out.reached).toEqual([]);
    const made = await people.changeGroup({
      chat: owner.chat,
      action: "make",
      group: "Goa trip",
      members: ["@tanvi.g"],
      now: Date.now(),
    });
    expect(made.done).toBe(true);
    const renamed = await people.changeGroup({
      chat: owner.chat,
      action: "rename",
      group: "Goa trip",
      newName: "NAB alerts",
      now: Date.now(),
    });
    expect(renamed.done).toBe(false);
    expect(renamed.text).toBe(
      "I can't call a group that, as it could pass for a bank, a brand or us. Try another name?"
    );
    const still = await people.changeGroup({
      chat: owner.chat,
      action: "rename",
      group: "Goa trip",
      newName: "Goa crew",
      now: Date.now(),
    });
    expect(still.text).toBe("Done. Goa trip is now Goa crew.");
  });

  it("makes a group called by a brand or reserved word with no notice word beside it, and refuses one beside a notice word (DX2)", async () => {
    const owner = await someone("Ira", { handle: "ira.dx" });
    const one = await someone("Tanvi", { handle: "tanvi.dx" });
    await connected(owner, one);
    for (const group of ["AI club", "Apple pickers", "Google docs gang"]) {
      const made = await people.changeGroup({
        chat: owner.chat,
        action: "make",
        group,
        members: ["@tanvi.dx"],
        now: Date.now(),
      });
      expect([group, made.done]).toEqual([group, true]);
    }
    out.reached = [];
    for (const group of [
      "HDFC Alerts",
      "Apple Support",
      "AI assistant updates",
      "System",
    ]) {
      const refused = await people.changeGroup({
        chat: owner.chat,
        action: "make",
        group,
        members: ["@tanvi.dx"],
        now: Date.now(),
      });
      expect([group, refused.done]).toEqual([group, false]);
    }
    const renamed = await people.changeGroup({
      chat: owner.chat,
      action: "rename",
      group: "AI club",
      newName: "AI assistant updates",
      now: Date.now(),
    });
    expect(renamed.done).toBe(false);
    expect(out.reached).toEqual([]);
  });

  it("tells a member who writes in Hindi that they joined, are out or it ended, in Hindi, with [Leave] in Hindi (DPT5)", async () => {
    const owner = await someone("Ira", { handle: "ira.h" });
    const one = await someone("Tara", { handle: "tara.h" });
    const two = await someone("Om", { handle: "om.h" });
    await connected(owner, one);
    await connected(owner, two);
    await wroteIn(one, "नमस्ते, आज शाम को मिलते हैं");
    await wroteIn(owner, "haan yaar kal milte hain, theek hai");
    await people.changeGroup({
      chat: owner.chat,
      action: "make",
      group: "Goa trip",
      members: ["@tara.h", "@om.h"],
      now: Date.now(),
    });
    const cards = out.reached.filter((each) => each.key.startsWith("pl:"));
    const join = (index: number) => {
      const tap = tapOf(cards[index]?.buttons, /^(Join|जुड़ें)$/u);
      if (tap.kind !== "list_yes") throw new Error("Not join.");
      return tap;
    };
    await people.tapList({ tap: join(0), tapper: one.tapper, now: Date.now() });
    out.reached = [];
    await people.tapList({ tap: join(1), tapper: two.tapper, now: Date.now() });
    const toOne = out.reached.find(
      (each) => each.conversationId === one.conversationId
    );
    expect(toOne?.text).toBe("Om (om.h) Goa trip में जुड़ गए।");
    expect(toOne?.buttons?.flat()[0]?.label).toBe("छोड़ें");
    // The owner writes in Hinglish.
    expect(
      out.reached.find((each) => each.conversationId === owner.conversationId)
        ?.text
    ).toBe("om.h Goa trip mein join ho gaye.");
    out.reached = [];
    await people.changeGroup({
      chat: owner.chat,
      action: "end",
      group: "Goa trip",
      now: Date.now(),
    });
    expect(
      out.reached.find((each) => each.conversationId === one.conversationId)
        ?.text
    ).toBe("Ira ने Goa trip बंद कर दिया।");
    // One who writes in English reads English.
    expect(
      out.reached.find((each) => each.conversationId === two.conversationId)
        ?.text
    ).toBe("Ira ended Goa trip.");
  });

  it("links and joins on one tap of a combined card", async () => {
    const owner = await someone("Farah", { handle: "farah" });
    const fresh = await someone("Imran", { handle: "imran" });
    const now = Date.now();
    await people.changeGroup({
      chat: owner.chat,
      action: "make",
      group: "book club",
      members: ["@imran"],
      now,
    });
    await people.sweepPeople(now);
    const card = cardTo(fresh).at(-1);
    expect(card?.text).toBe(
      "Farah (farah) wants to connect and add you to book club. Anyone in it can message everyone in it."
    );
    await tapRequestAs(fresh, tapOf(card?.buttons, /^Accept$/u), now);
    expect(
      await messagesScopesBetween(owner.userId, fresh.userId)
    ).toHaveLength(2);
    const lists = await peopleService.listsOf(database, fresh.userId);
    expect(lists.map((each) => [each.list.name, each.role])).toEqual([
      ["book club", "member"],
    ]);
  });

  it("counts combined cards as requests: 10 lists of 25 send at most perDay cold cards", async () => {
    const owner = await someone("Spammer", { handle: "spam.owner" });
    const handles: string[] = [];
    for (let index = 0; index < 25; index += 1) {
      await someone(`Cold${String(index)}`, {
        handle: `cold.p${String(index)}`,
      });
      handles.push(`@cold.p${String(index)}`);
    }
    const now = Date.now();
    for (let index = 0; index < 10; index += 1) {
      await people.changeGroup({
        chat: owner.chat,
        action: "make",
        group: `list ${String(index)}`,
        members: handles,
        now,
      });
    }
    // An eleventh list is refused: ten a person.
    const eleventh = await people.changeGroup({
      chat: owner.chat,
      action: "make",
      group: "list 10",
      now,
    });
    expect(eleventh.text).toBe(
      "You have 10 groups already. End one to make another."
    );
    out.reached = [];
    await people.sweepPeople(now);
    const cold = out.reached.filter((each) => each.key.startsWith("pq:"));
    expect(cold.length).toBeLessThanOrEqual(10);
    expect(cold.length).toBe(10);
  });

  it("reaches no member who is in a Not-now cool-off with the owner", async () => {
    const owner = await someone("Rahul", { handle: "rahul.g" });
    const member = await someone("Nisha", { handle: "nisha" });
    const now = Date.now();
    await requestAndAnswer(owner, member, /^Not now$/u, now);
    out.reached = [];
    const made = await people.changeGroup({
      chat: owner.chat,
      action: "make",
      group: "trip",
      members: ["@nisha"],
      now: now + 1,
    });
    expect(made.text).toBe("Made trip. I've asked nisha to join.");
    await people.sweepPeople(now + 1);
    expect(cardTo(member)).toEqual([]);
    expect(
      out.reached.filter(
        (each) => each.conversationId === member.conversationId
      )
    ).toEqual([]);
    expect(
      await people.reachable({
        fromUserId: owner.userId,
        toUserId: member.userId,
        now: now + 1,
      })
    ).toBe(false);
  });

  it("refuses the 26th member", async () => {
    const owner = await someone("Big", { handle: "big.list" });
    const now = Date.now();
    const members: string[] = [];
    for (let index = 0; index < 26; index += 1) {
      const member = await someone(`Mem${String(index)}`, {
        handle: `mem.q${String(index)}`,
      });
      await joinCircle(database, {
        inviterUserId: owner.userId,
        joinerUserId: member.userId,
        inviterCallsJoiner: `Mem${String(index)}`,
        joinerCallsInviter: "Big",
        relation: "friend",
        grants: [
          {
            scope: "messages",
            subjectUserId: owner.userId,
            viewerUserId: member.userId,
          },
          {
            scope: "messages",
            subjectUserId: member.userId,
            viewerUserId: owner.userId,
          },
        ],
        inviterYesAt: now,
        joinerYesAt: now,
        now,
      });
      members.push(`@mem.q${String(index)}`);
    }
    const made = await people.changeGroup({
      chat: owner.chat,
      action: "make",
      group: "everyone here",
      members,
      now,
    });
    expect(made.text.split("\n")[1]).toBe(
      "everyone here is full at 25 people."
    );
    const lists = await peopleService.listsOf(database, owner.userId);
    const list = lists.find((each) => each.list.name === "everyone here");
    expect(await peopleService.memberCount(database, list?.list.id ?? "")).toBe(
      25
    );
    const add = await people.changeGroup({
      chat: owner.chat,
      action: "add",
      group: "everyone here",
      members: ["@mem.q25"],
      now,
    });
    expect(add.text).toBe("everyone here is full at 25 people.");
  });
});

describe("at the door (A15)", () => {
  function step(who: Person, text: string, market = "in") {
    count += 1;
    return {
      // SAFETY: the people step reads nothing of the door.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A door nothing reads.
      door: {} as never,
      message: {
        type: "message.in" as const,
        eventId: `people-event-${String(count)}`,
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
          messageId: `people-m-${String(count)}`,
        },
        senderId: who.externalId,
        senderName: who.name,
        text,
        attachments: [],
        transport: "telegram" as const,
      },
      identity: { userId: who.userId },
      market,
      subject: who.chat.subjectHash,
      conversationId: who.conversationId,
    };
  }

  it("answers 'who am I connected to' with no model, and sets a name only from its own words", async () => {
    const me = await someone("Leela", { handle: "leela" });
    const friend = await someone("Manu", { handle: "manu" });
    await connected(me, friend);
    out.said = [];
    // No model is stood in for here: a model call would throw.
    const run = await passPeopleWords(step(me, "who am I connected to?"));
    expect(run).toBeDefined();
    await run?.();
    expect(out.said.at(-1)?.body).toBe("You're leela.\nConnected: manu");
    const lonely = await someone("Lonely");
    await (
      await passPeopleWords(step(lonely, "my connections"))
    )?.();
    expect(out.said.at(-1)?.body).toBe(
      'You\'re not connected to anyone yet. Say "add @handle" to ask someone.'
    );
    expect(
      await passPeopleWords(step(lonely, "my username is rahul_88"))
    ).toBeUndefined();
    await (
      await passPeopleWords(step(lonely, "my handle is lonely.one"))
    )?.();
    expect(out.said.at(-1)?.body).toBe(
      "You're lonely.one now. People can add you with it."
    );
    // Off in their market: every word goes on as a message.
    out.off.add("in");
    expect(
      await passPeopleWords(step(lonely, "my handle is lonely.two"))
    ).toBeUndefined();
    expect(
      await passPeopleWords(step(lonely, "who am I connected to"))
    ).toBeUndefined();
    expect((await peopleService.atNameOf(database, lonely.userId))?.name).toBe(
      "lonely.one"
    );
  });

  it("takes a link to connect pasted whole where a chat app has no start links, past the length of other words (WD16)", async () => {
    const { ensurePersonalLink } = await import("@db/services/personal-links");
    const owner = await someone("Farah", { handle: "farahwd" });
    const friend = await someone("Ivo", { handle: "ivowd" });
    const now = Date.now();
    const code = await ensurePersonalLink(database, {
      kind: "connect",
      userId: owner.userId,
      now: new Date(now),
      days: 14,
    });
    // The People page's link, as someone on iMessage pastes it: longer than the 60 characters
    // every other fixed word here keeps to.
    const pasted = `https://t.me/a_bot_name_long_enough_to_pass_sixty?start=${code}`;
    expect(pasted.length).toBeGreaterThan(60);
    out.said = [];
    const run = await passPeopleWords(step(friend, pasted));
    expect(run).toBeDefined();
    await run?.();
    // The card itself is the one reply (WD19), and the sweep owes no second one.
    expect(out.said).toHaveLength(1);
    expect(out.said.at(-1)?.body).toBe(
      "Farah (farahwd) wants to connect, so you can message each other here."
    );
    expect(out.said.at(-1)?.buttons?.flat()).toHaveLength(3);
    await people.sweepPeople(now);
    expect(cardTo(friend)).toHaveLength(0);
    // And the code alone, from a third person, finds it spent.
    const late = await someone("Uma", { handle: "umawd" });
    await (
      await passPeopleWords(step(late, code))
    )?.();
    expect(out.said.at(-1)?.body).toBe(placesCopy.people.chatSpent);
  });
});

describe("rights", () => {
  it("exports the name, requests, blocks and lists, and erasure leaves only a held name with no user", async () => {
    const leaving = await someone("Gone", { handle: "gone.soon" });
    const friend = await someone("Stays", { handle: "stays" });
    const now = Date.now();
    await people.requestPerson({ chat: leaving.chat, words: "@stays", now });
    await peopleService.setBlock(database, {
      userId: leaving.userId,
      otherUserId: friend.userId,
      kind: "mute",
      now,
    });
    await people.changeGroup({
      chat: leaving.chat,
      action: "make",
      group: "pals",
      now,
    });
    await people.sweepPeople(now);
    const exported = await peopleService.peopleForExport(
      database,
      leaving.userId
    );
    expect(exported.names.map((each) => each.name)).toEqual(["gone.soon"]);
    expect(exported.requests).toMatchObject([
      { direction: "made", asked: "stays", state: "open" },
    ]);
    expect(exported.blocks.map((each) => each.kind)).toEqual(["mute"]);
    expect(exported.lists.map((each) => each.name)).toEqual(["pals"]);
    // Nothing of anyone else's block of them, and nothing of who they are, goes to the other side.
    const theirs = await peopleService.peopleForExport(database, friend.userId);
    expect(theirs.blocks).toEqual([]);
    expect(theirs.requests).toMatchObject([
      { direction: "received", state: "open" },
    ]);
    expect(JSON.stringify(theirs.requests)).not.toMatch(/stays|gone/u);

    await peopleService.freeAtNameOf(database, leaving.userId, now);
    await database.delete(user).where(eq(user.id, leaving.userId));
    const names = await database
      .select()
      .from(peopleSchema.atNames)
      .where(eq(peopleSchema.atNames.nameKey, "gone.soon"));
    expect(names).toHaveLength(1);
    expect(names[0]?.userId).toBeNull();
    expect(names[0]?.freedAt).not.toBeNull();
    for (const table of [
      peopleSchema.circleRequests,
      peopleSchema.circleBlocks,
      peopleSchema.circleLists,
    ]) {
      const rows = await database.select().from(table);
      expect(JSON.stringify(rows)).not.toContain(leaving.userId);
    }
    // Held: nobody takes it in the hold.
    expect(
      (
        await people.setAtName({
          chat: friend.chat,
          raw: "gone.soon",
          now: now + dayMs,
        })
      ).outcome
    ).toBe("taken");
  });
});

describe("invites keep their circle cap for care (PXL3)", () => {
  it("doesn't count a connection that carries only messages against the 12 a circle holds", async () => {
    const busy = await someone("Busy", { handle: "busy.one" });
    const now = Date.now();
    for (let index = 0; index < 12; index += 1) {
      const friend = await someone(`Pal${String(index)}`);
      await joinCircle(database, {
        inviterUserId: busy.userId,
        joinerUserId: friend.userId,
        inviterCallsJoiner: `Pal${String(index)}`,
        joinerCallsInviter: "Busy",
        relation: "friend",
        grants: [
          {
            scope: "messages",
            subjectUserId: busy.userId,
            viewerUserId: friend.userId,
          },
          {
            scope: "messages",
            subjectUserId: friend.userId,
            viewerUserId: busy.userId,
          },
        ],
        inviterYesAt: now,
        joinerYesAt: now,
        now,
      });
    }
    const made = await makeInvite({
      conversationId: busy.conversationId,
      userId: busy.userId,
      called: "Mum",
      relation: "family",
      asks: [{ scope: "care_reminders", whose: "theirs" }],
      subjectHash: busy.chat.subjectHash,
      now,
    });
    expect(made.made).toBe(true);
  });
});

describe("the web's People page and the link to connect (WD5, WD19, WD20)", () => {
  /** A link of the owner's, as their People page makes it. */
  async function linkOf(owner: Person, now: number) {
    const { ensurePersonalLink } = await import("@db/services/personal-links");
    return ensurePersonalLink(database, {
      kind: "connect",
      userId: owner.userId,
      now: new Date(now),
      days: 14,
    });
  }

  /** Opening it in their own chat, as the door does, under the reply's own key. */
  function open(who: Person, code: string, now: number) {
    count += 1;
    return people.openConnectLink({
      chat: who.chat,
      code,
      key: people.connectLinkReplyKey(`open-${String(count)}`),
      now,
    });
  }

  /** What reached the owner's own chat, by the sweep or the door, from `since` on. */
  const linesTo = (who: Person) => [
    ...out.reached
      .filter((each) => each.conversationId === who.conversationId)
      .map((each) => each.text),
    ...out.said
      .filter((each) => each.conversationId === who.conversationId)
      .map((each) => each.body),
  ];

  async function requestRows(from: Person, to: Person) {
    return database
      .select()
      .from(peopleSchema.circleRequests)
      .where(
        and(
          eq(peopleSchema.circleRequests.fromUserId, from.userId),
          eq(peopleSchema.circleRequests.toUserId, to.userId)
        )
      );
  }

  async function notNowOf(who: Person, other: Person) {
    const [row] = await database
      .select()
      .from(peopleSchema.circleBlocks)
      .where(
        and(
          eq(peopleSchema.circleBlocks.userId, who.userId),
          eq(peopleSchema.circleBlocks.otherUserId, other.userId),
          eq(peopleSchema.circleBlocks.kind, "not_now")
        )
      );
    return row;
  }

  it("asks the one who opens a link, once, with the card itself as the one reply: the page lists it, and Accept from the web links them", async () => {
    const owner = await someone("Ishaan", { handle: "ishaanwd" });
    const friend = await someone("Rhea", { handle: "rheawd" });
    const late = await someone("Kabir", { handle: "kabirwd" });
    const now = Date.now();
    const code = await linkOf(owner, now);
    // Their own link, opened by them, spends nothing.
    expect(await open(owner, code, now)).toBe(placesCopy.people.chatOwn);
    out.said = [];
    // The one reply to their message is the owner's card, with its three answers (WD19).
    expect(await open(friend, code, now)).toBe(
      "Ishaan (ishaanwd) wants to connect, so you can message each other here."
    );
    const toFriend = out.said.filter(
      (each) => each.conversationId === friend.conversationId
    );
    expect(toFriend).toHaveLength(1);
    expect(toFriend[0]?.buttons?.flat().map((button) => button.label)).toEqual([
      "Accept",
      "Not now",
      "Block",
    ]);
    // Spent: the next one to open it hears so, and nothing is asked of them.
    expect(await open(late, code, now)).toBe(placesCopy.people.chatSpent);
    // The sweep owes no second card, to either.
    await people.sweepPeople(now);
    expect(cardTo(friend)).toHaveLength(0);
    expect(cardTo(late)).toHaveLength(0);
    const waiting = await people.requestsFor(friend.userId, now);
    expect(waiting).toHaveLength(1);
    expect(await people.requestsFor(late.userId, now)).toEqual([]);
    const [request] = waiting;
    if (!request) throw new Error("No request.");
    // Someone else's request is never theirs to answer.
    expect(
      await people.answerFromWeb({
        userId: late.userId,
        id: request.id,
        answer: "yes",
        now,
      })
    ).toBe("gone");
    expect(await linksBetween(owner.userId, friend.userId)).toHaveLength(0);
    expect(
      await people.answerFromWeb({
        userId: friend.userId,
        id: request.id,
        answer: "yes",
        now,
      })
    ).toBe("accepted");
    const [link] = await linksBetween(owner.userId, friend.userId);
    // Once they accepted, and only then, the owner sees them by their own first name.
    expect(
      link && (link.aUserId === owner.userId ? link.aCallsB : link.bCallsA)
    ).toBe("Rhea");
    // Answered: a second tap is gone, and the page lists nothing.
    expect(
      await people.answerFromWeb({
        userId: friend.userId,
        id: request.id,
        answer: "no",
        now,
      })
    ).toBe("gone");
    expect(await people.requestsFor(friend.userId, now)).toEqual([]);
  });

  it("says Not now from the web as the card does, and links nobody", async () => {
    const owner = await someone("Neel", { handle: "neelwd" });
    const friend = await someone("Sana", { handle: "sanawd" });
    const now = Date.now();
    await open(friend, await linkOf(owner, now), now);
    const [request] = await people.requestsFor(friend.userId, now);
    if (!request) throw new Error("No request.");
    expect(
      await people.answerFromWeb({
        userId: friend.userId,
        id: request.id,
        answer: "no",
        now,
      })
    ).toBe("not_now");
    expect(await linksBetween(owner.userId, friend.userId)).toHaveLength(0);
  });

  it("asks nothing of whoever opens it while its owner has every connection they may have, as a request by name", async () => {
    const owner = await someone("Tara", { handle: "tarawd" });
    const known = await someone("Omar", { handle: "omarwd" });
    const friend = await someone("Zoya", { handle: "zoyawd" });
    await connected(owner, known);
    out.reached = [];
    // The owner now holds the most a person may (`people.connections`); the one who opens it, none.
    out.connections = 1;
    const now = Date.now();
    const code = await linkOf(owner, now);
    // The same words whatever is behind it (D1), and the link is spent all the same.
    expect(await open(friend, code, now)).toBe(placesCopy.people.chatNoCard);
    await people.sweepPeople(now);
    expect(cardTo(friend)).toHaveLength(0);
    // No request was made at all, so none can lapse and be told (WD20).
    expect(await requestRows(owner, friend)).toEqual([]);
    expect(await linksBetween(owner.userId, friend.userId)).toHaveLength(0);
    expect(await open(known, code, now)).toBe(placesCopy.people.chatSpent);
  });

  it("makes no request of a minor who opens it, so its owner never hears their name, a week on or after (WD20)", async () => {
    const owner = await someone("Farhan", { handle: "farhanwd" });
    const minor = await someone("Anaya", { handle: "anayawd", age: "minor" });
    const now = Date.now();
    expect(await open(minor, await linkOf(owner, now), now)).toBe(
      placesCopy.people.chatNoCard
    );
    expect(await requestRows(owner, minor)).toEqual([]);
    out.reached = [];
    out.said = [];
    await people.sweepPeople(now + 8 * dayMs);
    await people.sweepPeople(now + 30 * dayMs);
    expect(linesTo(owner)).toEqual([]);
  });

  it("tells the link's owner nothing when the one who opened it says Not now, nor when it lapses unanswered (WD20)", async () => {
    const owner = await someone("Farhan", { handle: "farhan2wd" });
    const shy = await someone("Mira", { handle: "mirawd" });
    const silent = await someone("Dia", { handle: "diawd" });
    const now = Date.now();
    await open(shy, await linkOf(owner, now), now);
    const [request] = await people.requestsFor(shy.userId, now);
    if (!request) throw new Error("No request.");
    await tapRequestAs(shy, { kind: "req_no", id: request.id }, now);
    expect(out.said.at(-1)?.body).toBe(
      "Okay. Farhan won't hear that you said no."
    );
    // The request keeps no name of theirs, and the owner's own export names nobody.
    expect((await requestRows(owner, shy)).map((row) => row.shown)).toEqual([
      "",
    ]);
    expect(
      JSON.stringify(
        await peopleService.peopleForExport(database, owner.userId)
      )
    ).not.toMatch(/Mira/u);
    // A second link, which its opener never answers. While it waits, the owner asking after them
    // by their handle learns nothing of it.
    await open(silent, await linkOf(owner, now + 1), now + 1);
    expect(await people.resolveTarget(owner.userId, "@diawd")).toMatchObject({
      kind: "none",
    });
    out.reached = [];
    out.said = [];
    await people.sweepPeople(now + 8 * dayMs);
    await people.sweepPeople(now + 30 * dayMs);
    expect(linesTo(owner)).toEqual([]);
    expect(JSON.stringify([out.said, out.reached])).not.toMatch(/Mira|Dia/u);
  });

  it("keeps the owner's own Not now: their link reaching that person brings no card and lifts nothing (WD20)", async () => {
    const rohan = await someone("Rohan", { handle: "rohanwd" });
    const kiran = await someone("Kiran", { handle: "kiranwd" });
    const t0 = Date.now();
    // Kiran asked Rohan by name, twice, and Rohan said Not now both times: silent for good.
    await requestAndAnswer(kiran, rohan, /^Not now$/u, t0);
    await people.sweepPeople(t0 + 8 * dayMs);
    const t1 = t0 + 40 * dayMs;
    await requestAndAnswer(kiran, rohan, /^Not now$/u, t1);
    await people.sweepPeople(t1 + 8 * dayMs);
    expect((await notNowOf(rohan, kiran))?.count).toBe(2);
    // Rohan's link, forwarded to Kiran, asks nothing of either of them.
    const t2 = t1 + 20 * dayMs;
    out.said = [];
    expect(await open(kiran, await linkOf(rohan, t2), t2)).toBe(
      placesCopy.people.chatNoCard
    );
    expect(await requestRows(rohan, kiran)).toEqual([]);
    expect((await notNowOf(rohan, kiran))?.count).toBe(2);
    await people.sweepPeople(t2);
    expect(cardTo(kiran)).toEqual([]);
    expect(await linksBetween(rohan.userId, kiran.userId)).toHaveLength(0);
  });

  it("lifts the opener's own Not now: opening the owner's link, they are the one asking now (WD20)", async () => {
    const dev = await someone("Dev", { handle: "devwd" });
    const isha = await someone("Isha", { handle: "ishawd" });
    const t0 = Date.now();
    // Dev asked Isha by name, and Isha said Not now.
    await requestAndAnswer(dev, isha, /^Not now$/u, t0);
    await people.sweepPeople(t0 + 8 * dayMs);
    expect(await notNowOf(isha, dev)).toBeDefined();
    const t1 = t0 + 9 * dayMs;
    out.said = [];
    expect(await open(isha, await linkOf(dev, t1), t1)).toBe(
      "Dev (devwd) wants to connect, so you can message each other here."
    );
    expect(await notNowOf(isha, dev)).toBeUndefined();
    const [request] = await people.requestsFor(isha.userId, t1);
    expect(request).toBeDefined();
  });

  it("tells whoever asked by name the same lapsed line after a Not now as after no answer, never that it was a no (D1)", async () => {
    const asker = await someone("Vikram", { handle: "vikramwd" });
    const shy = await someone("Leena", { handle: "leenawd" });
    const quiet = await someone("Gauri", { handle: "gauriwd" });
    const now = Date.now();
    await requestAndAnswer(asker, shy, /^Not now$/u, now);
    await people.requestPerson({ chat: asker.chat, words: "@gauriwd", now });
    await people.sweepPeople(now);
    expect(cardTo(quiet)).toHaveLength(1);
    out.reached = [];
    out.said = [];
    await people.sweepPeople(now + 8 * dayMs);
    expect(linesTo(asker).toSorted()).toEqual([
      "gauriwd didn't accept, so I've let the request go.",
      "leenawd didn't accept, so I've let the request go.",
    ]);
  });

  it("reads no code where people messaging is off for the one who opens it: the link stays unspent (WD20)", async () => {
    const { personalLinkOwner } = await import("@db/services/personal-links");
    const owner = await someone("Sameer", { handle: "sameerwd" });
    const away = await someone("Noor", { handle: "noorwd", market: "au" });
    const now = Date.now();
    const code = await linkOf(owner, now);
    out.off.add("au");
    const step = {
      // SAFETY: the people step reads nothing of the door.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A door nothing reads.
      door: {} as never,
      message: {
        type: "message.in" as const,
        eventId: "people-off-event",
        occurredAt: new Date().toISOString(),
        conversation: {
          channel: "telegram" as const,
          conversationId: away.externalId,
        },
        message: {
          conversation: {
            channel: "telegram" as const,
            conversationId: away.externalId,
          },
          messageId: "people-off-m",
        },
        senderId: away.externalId,
        senderName: away.name,
        text: code,
        attachments: [],
        transport: "telegram" as const,
      },
      identity: { userId: away.userId },
      market: "au",
      subject: away.chat.subjectHash,
      conversationId: away.conversationId,
    };
    expect(await passPeopleWords(step)).toBeUndefined();
    expect(
      await personalLinkOwner(database, {
        kind: "connect",
        code,
        now: new Date(now),
      })
    ).toBe(owner.userId);
    expect(await requestRows(owner, away)).toEqual([]);
  });
});

describe("what the founder saw on 4 December (PX15, PX17, PX18)", () => {
  /** A line as the channel took it, on the turn, as the settlement reads it. */
  async function landed(conversationId: string, turnKey: string, key: string) {
    const id = await reserveOutboundMessage(database, {
      conversationId,
      channel: "telegram",
      idempotencyKey: key,
      turnKey,
      body: "said",
    });
    await finishOutboundMessage(database, id ?? 0n, "sent", ["provider-px37"]);
    return turnDeliveryState(database, turnKey);
  }

  it("keys a people tool's fixed words by its turn, so a turn whose model added nothing is answered (PX15)", async () => {
    const ira = await someone("Ira");
    await sayIn(ira.chat, "people:call-px37", "I've asked dhruv.", {
      turnKey: "turn-px37",
    });
    const key = out.said.at(-1)?.key ?? "";
    expect(key).toBe("turn-px37:people:call-px37");
    expect(await landed(ira.conversationId, "turn-px37", key)).toMatchObject({
      answered: true,
      replied: true,
    });
    // As it was keyed before: the call's key alone named no turn, and the turn read as unanswered,
    // so "I looked into it but came back with nothing useful" followed the tool's own line.
    expect(
      await landed(ira.conversationId, "turn-px37-before", "people:call-before")
    ).toMatchObject({ answered: false, replied: false });
    // A line that answers no turn keeps its key as it was.
    await sayIn(ira.chat, "people-reply:event-px37", "Sent to ira.");
    expect(out.said.at(-1)?.key).toBe("people-reply:event-px37");
  });

  it("sets a nameless request aside once the name is held, and reaches its holder with a fresh one (PX17)", async () => {
    const dhruvb = await someone("Dhruvb", { handle: "dhruvpx39" });
    const now = Date.now();
    const first = await people.requestPerson({
      chat: dhruvb.chat,
      words: "@yashpx39",
      now,
    });
    const rows = () =>
      database
        .select()
        .from(peopleSchema.circleRequests)
        .where(eq(peopleSchema.circleRequests.fromUserId, dhruvb.userId));
    expect(await rows()).toMatchObject([
      { toUserId: null, nameKey: "yashpx39" },
    ]);
    // Still held by nobody: nothing changes for the sender, and nothing new is kept (D1).
    const again = await people.requestPerson({
      chat: dhruvb.chat,
      words: "@yashpx39",
      now: now + 1_000,
    });
    expect(again.text).toBe(first.text);
    expect(await rows()).toHaveLength(1);
    // Someone takes the name, and the sender asks afresh.
    const yashb = await someone("Yashb", { handle: "yashpx39" });
    await people.sweepPeople(now + 1_500);
    expect(cardTo(yashb)).toEqual([]);
    const fresh = await people.requestPerson({
      chat: dhruvb.chat,
      words: "@yashpx39",
      now: now + 2_000,
    });
    // The same words as for anyone (D1): nothing says the name is held now.
    expect(fresh.text).toBe(first.text);
    const after = await rows();
    expect(after).toHaveLength(2);
    const old = after.find((row) => row.toUserId === null);
    expect(old?.state).toBe("void");
    expect(old?.toldAt).not.toBeNull();
    expect(after.find((row) => row.toUserId === yashb.userId)?.state).toBe(
      "open"
    );
    await people.sweepPeople(now + 3_000);
    expect(cardTo(yashb)).toHaveLength(1);
    // A third ask finds the real one and makes nothing more.
    await people.requestPerson({
      chat: dhruvb.chat,
      words: "@yashpx39",
      now: now + 4_000,
    });
    expect(await rows()).toHaveLength(2);
  });

  it("past a cap, a fresh ask for a name held now says what it says for a name nobody holds, and the nameless row stands (PX17)", async () => {
    const tara = await someone("Tara", { handle: "tarapx41" });
    const now = Date.now();
    const rows = () =>
      database
        .select()
        .from(peopleSchema.circleRequests)
        .where(eq(peopleSchema.circleRequests.fromUserId, tara.userId));
    const first = await people.requestPerson({
      chat: tara.chat,
      words: "@heldpx41",
      now,
    });
    await people.requestPerson({
      chat: tara.chat,
      words: "@freepx41",
      now: now + 100,
    });
    // The day's cap is spent on other names.
    for (let at = 2; (await rows()).length < 10; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, as a person asks.
      await people.requestPerson({
        chat: tara.chat,
        words: `@junkpx41n${String(at)}`,
        now: now + at * 100,
      });
    }
    await someone("Heldb", { handle: "heldpx41" });
    const held = await people.requestPerson({
      chat: tara.chat,
      words: "@heldpx41",
      now: now + 5_000,
    });
    const free = await people.requestPerson({
      chat: tara.chat,
      words: "@freepx41",
      now: now + 5_100,
    });
    // Nothing tells the two apart: the name held now and the one nobody holds read the same.
    expect(held.outcome).toBe(free.outcome);
    expect(held.text).toBe(first.text);
    expect(held.text.replaceAll("heldpx41", "X")).toBe(
      free.text.replaceAll("freepx41", "X")
    );
    const kept = await rows();
    expect(
      kept.filter((row) => row.nameKey === "heldpx41").map((row) => row.state)
    ).toEqual(["open"]);
  });

  it("reads a plain name that is nobody in their circle as no handle: no row, the same words whoever holds it, and a new handle of theirs said so they notice it (PX17, PX18)", async () => {
    await someone("Kavi", { handle: "kavipx40" });
    const mira = await someone("Mira");
    const now = Date.now();
    const held = await people.requestPerson({
      chat: mira.chat,
      words: "kavipx40",
      now,
    });
    const nobody = await people.requestPerson({
      chat: mira.chat,
      words: "nobodypx40",
      now: now + 1_000,
    });
    const own = await peopleService.atNameOf(database, mira.userId);
    expect(own).toBeDefined();
    const copy = (await people.peopleCopy()).copy;
    expect(held).toMatchObject({ outcome: "not_found" });
    // Their handle was given just now, and the words say so.
    expect(held.text).toBe(
      copy.requestNotFoundNew
        .replaceAll("{{who}}", "kavipx40")
        .replaceAll("{{handle}}", own?.name ?? "")
    );
    // A name nobody holds gets the same words, the handle no longer new.
    expect(nobody.text).toBe(
      copy.requestNotFound
        .replaceAll("{{who}}", "nobodypx40")
        .replaceAll("{{handle}}", own?.name ?? "")
    );
    const kept = await database
      .select()
      .from(peopleSchema.circleRequests)
      .where(eq(peopleSchema.circleRequests.fromUserId, mira.userId));
    expect(kept).toEqual([]);
  });
});
