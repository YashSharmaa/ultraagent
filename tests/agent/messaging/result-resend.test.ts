/**
 * A job's result sent again after a try nobody can know the landing of (decision RW2, kept by the
 * founders on 2026-11-30; decisions OWN39 to OWN42), on real SQL (PGlite with the tree's schema),
 * the real delivery path and Telegram adapter, and a fake Bot API over real sockets. Made-up people
 * and words only.
 *
 * Pass: the resend says the first try's bubbles byte for byte, whatever its caller passes the second
 * time (the live case: a whole answer came again as a cut ending "Want the rest?"), under one fixed
 * line of ours that says why it came twice; a try that provably never left goes again with no such
 * line; a card joins nothing that went as words; a forget since the first try reaches the resend; a
 * second ambiguous failure writes on the row that it is over; and the attempt holds no word.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as settings from "@config/settings";
import controlPlane from "@config/control-plane";
import type { ChannelPort, Outcome, SayOptions } from "@core/ports/channel";
import { sayLimitMs } from "@compose/gated-ports/channel";
import { nextResultTry } from "@core/orchestration/result-tries";
import { createTelegramPort } from "@adapters/channel/telegram/port";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { oneReplyOffForThisTest } from "@tests/helpers/one-reply-switch";

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  telegram?: ChannelPort;
}

const state = vi.hoisted((): State => ({}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { deliverWorkResult } = await import("@agent/lib/messaging/proactive");

// Real SQL and real sockets: room for a loaded machine.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);
const token = "777005:result-resend-token-never-to-appear";

let fake: FakeTelegram;
const asked: SayOptions[] = [];
let refusedOrigin = "";
let resetting: Server;
let resetOrigin = "";

type Fault = "refuse" | "land_then_reset";
/** Injected on the next `sendMessage` whose words match, once each. */
const faults: { matches: RegExp; how: Fault }[] = [];

function portOf(server: Server) {
  return z.object({ port: z.number() }).parse(server.address()).port;
}

/** The fake Bot API, with a fault where one is waiting: real sockets, so real undici errors. */
const telegramFetch: typeof fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : input.toString();
  const words = z.string().catch("").parse(init?.body);
  const at = url.endsWith("/sendMessage")
    ? faults.findIndex((fault) => fault.matches.test(words))
    : -1;
  const fault = at === -1 ? undefined : faults.splice(at, 1)[0];
  if (!fault) return fake.fetch(input, init);
  if (fault.how === "refuse") return fetch(`${refusedOrigin}/refused`, init);
  // Telegram took it and the answer never came back: it landed, and nobody here knows.
  await (await fake.fetch(input, init)).text();
  return fetch(`${resetOrigin}/reset`, init);
};

const plane = controlPlane;
/** The line a resend opens with, and the one that offers what a cut left out. */
const again = plane.copy.tasks.sentAgain;
const hint = plane.copy.overflowHint;

/**
 * The test's own clock: noon in Los Angeles, running on with real time. Each person was told an hour
 * before, and on the wall clock, from midnight to 1 am there, that hour fell on the day before, so
 * the daily line came due and two cases failed by the time of day (known issue of 2026-11-30). The
 * database reads this clock too.
 */
const noonInLosAngeles = Date.parse("2026-11-30T20:00:00Z");

beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ["Date"],
    shouldAdvanceTime: true,
    now: noonInLosAngeles,
  });
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  const closed = createServer();
  await new Promise<void>((resolve) => {
    closed.listen(0, "127.0.0.1", resolve);
  });
  refusedOrigin = `http://127.0.0.1:${String(portOf(closed))}`;
  await new Promise<void>((resolve) => {
    closed.close(() => {
      resolve();
    });
  });
  resetting = createServer((request) => {
    request.on("data", () => undefined);
    request.on("end", () => {
      request.socket.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    resetting.listen(0, "127.0.0.1", resolve);
  });
  resetOrigin = `http://127.0.0.1:${String(portOf(resetting))}`;
  const port = createTelegramPort({
    env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET_TOKEN: "s" },
    fetch: telegramFetch,
    now: () => Date.now(),
    routeFor: () => {
      throw new Error("A channel has no model route.");
    },
  });
  // What each say asked of the channel, by its key, for how long its answer is waited for.
  state.telegram = {
    ...port,
    say: (conversation, bubbles, options, ctl) => {
      asked.push(options);
      return port.say(conversation, bubbles, options, ctl);
    },
  };
  state.composition = {
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: () => ({ channel: state.telegram }),
    ledger: {
      require: () => Promise.resolve(),
      record: () => Promise.resolve(),
    },
    meter: { flush: () => Promise.resolve() },
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
}, 120_000);

afterAll(async () => {
  await fake.close();
  resetting.closeAllConnections();
  await new Promise<void>((resolve) => {
    resetting.close(() => {
      resolve();
    });
  });
  await client.close();
  vi.useRealTimers();
});

beforeEach(() => {
  faults.length = 0;
});

let nextChat = 8100;

/** Someone on Telegram who is let in, an adult, and told what this is. */
async function person() {
  nextChat += 1;
  const externalId = String(nextChat);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `person-${externalId}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({
      disclosedAt: new Date(Date.now() - 60 * 60_000),
      ageStatus: "adult",
      ageMethod: "self_declare",
    })
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "us",
  });
  return { conversationId, chat: externalId };
}

type Person = Awaited<ReturnType<typeof person>>;

/**
 * An answer far past the bubbles' cap, in paragraphs, each sentence marked with `tag` so a fault
 * and a read can find it. No model wrote it.
 */
function longAnswer(tag: string) {
  const sentence = (n: number) =>
    `Part ${String(n)} of ${tag} says the lamp on shelf ${String(n)} stays lit through the quiet hours of the night.`;
  return [1, 2, 3, 4]
    .map((paragraph) =>
      [1, 2, 3].map((line) => sentence(paragraph * 10 + line)).join(" ")
    )
    .join("\n\n");
}

const resultKey = (key: string) => `proactive:${key}`;

async function rowOf(key: string) {
  const [row] = await database
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.idempotencyKey, resultKey(key)));
  if (!row) throw new Error("no result row");
  return row;
}

/** Every text Telegram took for this chat, in the order it took them. */
function textsTo(who: Person) {
  return fake
    .callsTo("sendMessage")
    .filter(
      (call) =>
        call.refused !== true &&
        z.string().catch("").parse(call.params.chat_id) === who.chat
    )
    .map((call) => z.string().catch("").parse(call.params.text));
}

/** The first try of a result, as fan-in asks for it. */
function firstTry(
  who: Person,
  key: string,
  more: Partial<Parameters<typeof deliverWorkResult>[0]> & {
    readonly text: string;
  }
) {
  return deliverWorkResult({
    conversationId: who.conversationId,
    key,
    requestedAt: Date.now(),
    retakes: true,
    ...more,
  });
}

/** One more try at the row an earlier one left, as fan-in asks for it. */
async function tryAgain(
  who: Person,
  key: string,
  resend: boolean,
  more: Partial<Parameters<typeof deliverWorkResult>[0]> = {}
) {
  const prior = await rowOf(key);
  return deliverWorkResult({
    conversationId: who.conversationId,
    key,
    text: prior.body,
    requestedAt: Date.now(),
    retakes: true,
    retake: { id: prior.id, resend },
    ...more,
  });
}

describe("a resend of a result that may have landed (RW2, OWN39, OWN40)", () => {
  it("says a whole answer whole again, under the line of ours, though its caller no longer asks for depth", async () => {
    const who = await person();
    const tag = "whole";
    const key = `result:${tag}`;
    faults.push({
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    });
    await firstTry(who, key, { text: longAnswer(tag), depth: true });
    const failed = await rowOf(key);
    expect(failed.status).toBe("failed");
    expect(failed.attempt?.failure).toMatchObject({
      landing: "unknown",
      resendable: false,
      transient: true,
    });
    const [first, ...none] = textsTo(who);
    expect(none).toHaveLength(0);
    expect(first).toContain(`Part 43 of ${tag}`);
    // The live case (2026-11-30): the retake's caller passes no depth for a whole answer.
    const outcome = await tryAgain(who, key, true, { depth: false });
    expect(outcome).toEqual({ outcome: "sent" });
    const said = textsTo(who);
    expect(said).toHaveLength(2);
    expect(said[1]).toBe(`${again}\n\n${first ?? ""}`);
    expect(said[1]).not.toContain(hint);
    const row = await rowOf(key);
    expect(row.status).toBe("sent");
    expect(row.attempt).toMatchObject({ tries: 2, resends: 1 });
  });

  it("says a cut answer in the same cut again, though its caller now asks for depth", async () => {
    const who = await person();
    const tag = "cut";
    const key = `result:${tag}`;
    faults.push({
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    });
    await firstTry(who, key, { text: longAnswer(tag) });
    const [first] = textsTo(who);
    expect(first).toContain(hint);
    expect(first).not.toContain(`Part 43 of ${tag}`);
    await tryAgain(who, key, true, { depth: true });
    const said = textsTo(who);
    expect(said).toHaveLength(2);
    expect(said[1]).toBe(`${again}\n\n${first ?? ""}`);
  });

  it("sends only the bubble still owed, under the line, where an earlier one landed", async () => {
    oneReplyOffForThisTest();
    const who = await person();
    const tag = "owed";
    const key = `result:${tag}`;
    const bubbles = [
      `The first of ${tag} is the lamp on shelf two.`,
      `The second of ${tag} is the kettle by the door.`,
    ];
    faults.push({
      matches: new RegExp(`second of ${tag}`, "u"),
      how: "land_then_reset",
    });
    await firstTry(who, key, { text: bubbles.join("\n"), bubbles });
    expect(textsTo(who)).toEqual(bubbles);
    expect((await rowOf(key)).attempt?.landedAt).toEqual([0]);
    await tryAgain(who, key, true);
    expect(textsTo(who)).toEqual([
      ...bubbles,
      `${again}\n\n${bubbles[1] ?? ""}`,
    ]);
  });

  it("goes again with no such line where the first try provably never left", async () => {
    const who = await person();
    const tag = "unsent";
    const key = `result:${tag}`;
    faults.push({ matches: new RegExp(`of ${tag} says`, "u"), how: "refuse" });
    await firstTry(who, key, { text: longAnswer(tag), depth: true });
    expect((await rowOf(key)).attempt?.failure).toMatchObject({
      landing: "not_sent",
      resendable: true,
    });
    expect(textsTo(who)).toHaveLength(0);
    await tryAgain(who, key, false, { depth: false });
    const said = textsTo(who);
    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain(again);
    expect(said[0]).not.toContain(hint);
    expect(said[0]).toContain(`Part 43 of ${tag}`);
    expect((await rowOf(key)).attempt).toMatchObject({ tries: 2, resends: 0 });
  });
});

/** A card that takes the words as its caption, and says what it was given. */
function card(shows: () => boolean) {
  const given: string[] = [];
  return {
    given,
    carrier: {
      mediaType: "image/png",
      send: (words: string): Promise<Outcome> => {
        given.push(words);
        return Promise.resolve(
          shows()
            ? { mode: "native", id: `card-${String(given.length)}` }
            : { mode: "skipped", reason: "it could not be shown" }
        );
      },
    },
  };
}

describe("what carries a resend (OWN39, OWN40)", () => {
  it("leaves a card out of a resend whose first try went as words alone", async () => {
    const who = await person();
    const tag = "words";
    const key = `result:${tag}`;
    faults.push({
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    });
    await firstTry(who, key, { text: longAnswer(tag), depth: true });
    const [first] = textsTo(who);
    const late = card(() => true);
    await tryAgain(who, key, true, { carrier: late.carrier });
    expect(late.given).toHaveLength(0);
    expect(textsTo(who)).toEqual([first, `${again}\n\n${first ?? ""}`]);
  });

  it("says the line as a message of its own before a card, whose caption is the first try's words", async () => {
    const who = await person();
    const tag = "card";
    const key = `result:${tag}`;
    const text = `The pick of ${tag} is the lamp on shelf two.`;
    let shows = false;
    const one = card(() => shows);
    // The card could not be shown, so the words went alone, and their answer was lost.
    faults.push({
      matches: new RegExp(`pick of ${tag}`, "u"),
      how: "land_then_reset",
    });
    await firstTry(who, key, { text, carrier: one.carrier });
    expect(one.given).toEqual([text]);
    expect(textsTo(who)).toEqual([text]);
    shows = true;
    const outcome = await tryAgain(who, key, true, { carrier: one.carrier });
    expect(outcome).toEqual({ outcome: "sent" });
    expect(one.given).toEqual([text, text]);
    expect(textsTo(who)).toEqual([text, again]);
  });
});

describe("a forget between the tries (RW1, OWN39)", () => {
  it("reaches the resend, which is cut from the body as it now stands, whole as the first try was", async () => {
    const who = await person();
    const tag = "forgotten";
    const key = `result:${tag}`;
    faults.push({
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    });
    await firstTry(who, key, { text: longAnswer(tag), depth: true });
    const failed = await rowOf(key);
    await database
      .update(conversationMessages)
      .set({ body: failed.body.replaceAll("lamp on shelf", "thing on") })
      .where(eq(conversationMessages.id, failed.id));
    await tryAgain(who, key, true, { depth: false });
    const [, second] = textsTo(who);
    expect(second?.startsWith(`${again}\n\n`)).toBe(true);
    expect(second).not.toContain("lamp");
    expect(second).not.toContain(hint);
    expect(second).toContain(`Part 43 of ${tag} says the thing on 43`);
  });

  it("keeps the first try's cut where the body changed and kept its length", async () => {
    const who = await person();
    const tag = "redacted";
    const key = `result:${tag}`;
    faults.push({
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    });
    await firstTry(who, key, { text: longAnswer(tag) });
    const [first] = textsTo(who);
    const failed = await rowOf(key);
    await database
      .update(conversationMessages)
      .set({ body: failed.body.replaceAll("lamp", "[xx]") })
      .where(eq(conversationMessages.id, failed.id));
    await tryAgain(who, key, true);
    const [, second] = textsTo(who);
    expect(second).toBe(
      `${again}\n\n${(first ?? "").replaceAll("lamp", "[xx]")}`
    );
  });
});

describe("a second failure nobody can know the landing of (RW2, OWN41)", () => {
  it("stops, and the row says it is over and why", async () => {
    const who = await person();
    const tag = "twice";
    const key = `result:${tag}`;
    const lost = {
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    } as const;
    faults.push(lost, lost);
    await firstTry(who, key, { text: longAnswer(tag), depth: true });
    expect((await rowOf(key)).attempt?.ended).toBeUndefined();
    const outcome = await tryAgain(who, key, true);
    expect(outcome).toEqual({ outcome: "refused" });
    const row = await rowOf(key);
    expect(row.status).toBe("failed");
    expect(row.attempt).toMatchObject({ tries: 2, resends: 1, ended: "lost" });
    expect(textsTo(who)).toHaveLength(2);
    // The policy every sweep reads says the same of this row: nothing is said a third time.
    const failure = row.attempt?.failure;
    expect(
      nextResultTry(
        {
          status: "failed",
          takenAt: row.createdAt.getTime(),
          tries: row.attempt?.tries ?? 0,
          resends: row.attempt?.resends ?? 0,
          failure:
            failure === undefined
              ? undefined
              : { ...failure, at: Date.parse(failure.at), retryAt: undefined },
        },
        { now: Date.now() + 60 * 60_000, endedAt: Date.now() }
      )
    ).toEqual({ action: "stop", why: "lost" });
  });

  it("says nothing of an end on a try that may still go again", async () => {
    const who = await person();
    const tag = "open";
    const key = `result:${tag}`;
    faults.push({ matches: new RegExp(`of ${tag} says`, "u"), how: "refuse" });
    await firstTry(who, key, { text: longAnswer(tag), depth: true });
    expect((await rowOf(key)).attempt?.ended).toBeUndefined();
  });
});

describe("how long a result's channel answer is waited for (OWN42)", () => {
  it("asks for the result's longer limit on every try, the line of ours included, and a reply keeps its short one", async () => {
    const who = await person();
    const tag = "patient";
    const key = `result:${tag}`;
    faults.push({
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    });
    asked.length = 0;
    await firstTry(who, key, { text: longAnswer(tag), depth: true });
    await tryAgain(who, key, true);
    expect(asked.length).toBeGreaterThanOrEqual(2);
    for (const options of asked) {
      expect(options.idempotencyKey.startsWith(resultKey(key))).toBe(true);
      expect(options.unhurried).toBe(true);
      expect(sayLimitMs(options)).toBe(60_000);
    }
    // A send that is no job's result keeps a reply's limit.
    asked.length = 0;
    await deliverWorkResult({
      conversationId: who.conversationId,
      key: `recipe:${tag}`,
      text: `The recipe of ${tag} ran.`,
      requestedAt: Date.now(),
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.unhurried).toBeUndefined();
    expect(sayLimitMs(asked[0] ?? { idempotencyKey: "" })).toBe(15_000);
  });
});

describe("the attempt's record (RW1)", () => {
  it("keeps no word of theirs or of the answer, only codes, places and lines of ours", async () => {
    const rows = await database
      .select({ attempt: conversationMessages.attempt })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.direction, "out"),
          eq(conversationMessages.channel, "telegram")
        )
      );
    const written = rows.map(({ attempt }) => JSON.stringify(attempt ?? {}));
    expect(written.length).toBeGreaterThan(5);
    for (const one of written) {
      expect(one).not.toMatch(/lamp|shelf|kettle|quiet|Part \d|thing on/iu);
    }
    // Each result's first try wrote how it was cut, as places in the body. A send that is no job's
    // result, tried once, keeps no attempt at all.
    const results = rows.filter(({ attempt }) => attempt !== null);
    expect(results.length).toBeGreaterThan(5);
    expect(
      results.every(({ attempt }) => JSON.stringify(attempt).includes('"cut"'))
    ).toBe(true);
  });
});

describe("a resend's buttons (LQC11, the LQC cold check)", () => {
  /** The taps a message to this chat carried, by its words. */
  const tapsOn = (who: Person) =>
    fake
      .callsTo("sendMessage")
      .filter(
        (call) =>
          call.refused !== true &&
          z.string().catch("").parse(call.params.chat_id) === who.chat
      )
      .map((call) =>
        JSON.stringify(call.params.reply_markup ?? "").includes("callback_data")
      );
  const offer = {
    kind: "checkout" as const,
    label: "Desk lamps",
    pick: 1,
    picks: [
      {
        number: 1,
        title: "Brass desk lamp",
        site: "Lamp Shop",
        link: "https://shop.example/lamp-1",
      },
      {
        number: 2,
        title: "Clip-on lamp",
        site: "Lamp Shop",
        link: "https://shop.example/lamp-2",
      },
    ],
  };

  it("drops its taps where a cut made again from the body ends on 'Want the rest?', not its question", async () => {
    const who = await person();
    const tag = "picked";
    const key = `result:${tag}`;
    faults.push({
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    });
    // Whole the first time, its picks' taps under its own last line.
    await firstTry(who, key, {
      text: `${longAnswer(tag)}\nWant me to get the first?`,
      depth: true,
      offer,
    });
    expect(tapsOn(who)).toEqual([true]);
    // A row from before shapes were written keeps no cut, so the resend cuts again, by its caller's
    // word, held to the shape, and ends on "Want the rest?".
    const failed = await rowOf(key);
    const { cut: _cut, ...withoutCut } = failed.attempt ?? {};
    await database
      .update(conversationMessages)
      .set({ attempt: withoutCut })
      .where(eq(conversationMessages.id, failed.id));
    await tryAgain(who, key, true, { depth: false, offer });
    const [, second] = textsTo(who);
    expect(second).toContain(hint);
    expect(tapsOn(who)).toEqual([true, false]);
  });

  // RLN2's cold check: a document filed in their own store rides on the words as a button, and a
  // resend of those words carries it again, so it never needs a message of its own.
  it("keeps a filed document's link on the resend, as a button beside the words (RLN2)", async () => {
    const who = await person();
    const tag = "filed";
    const key = `result:${tag}`;
    const filed = {
      label: "Desk lamps one-page PDF",
      url: "https://drive.example/file/d/lamps",
    };
    /** The address of each link button on each message to this chat. */
    const linkButtonsOn = () =>
      fake
        .callsTo("sendMessage")
        .filter(
          (call) =>
            call.refused !== true &&
            z.string().catch("").parse(call.params.chat_id) === who.chat
        )
        .map((call) =>
          JSON.stringify(call.params.reply_markup ?? "").includes(filed.url)
        );
    faults.push({
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    });
    await firstTry(who, key, {
      text: longAnswer(tag),
      depth: true,
      fileLinks: [filed],
    });
    expect(linkButtonsOn()).toEqual([true]);
    await tryAgain(who, key, true, { depth: false, fileLinks: [filed] });
    expect(linkButtonsOn()).toEqual([true, true]);
    // Never as a line of the words where its button carries it.
    expect(textsTo(who).some((text) => text.includes(filed.url))).toBe(false);
  });

  // Live on v0.33.41: the page's button and the PDF's both read the job's title. Each says what it
  // opens, on the first try and on the resend alike (PBU12).
  it("labels the page's button and the filed document's apart, and the resend keeps them", async () => {
    const who = await person();
    const tag = "two-labels";
    const key = `result:${tag}`;
    const page = {
      label: "Desk lamps one-page PDF",
      url: "https://files.example/p/lamps",
    };
    const filed = {
      label: "Desk lamps one-page PDF",
      url: "https://drive.example/file/d/lamps-two",
      provider: "google",
    };
    /** The labels of the url buttons on each message to this chat. */
    const labelsOn = () =>
      fake
        .callsTo("sendMessage")
        .filter(
          (call) =>
            call.refused !== true &&
            z.string().catch("").parse(call.params.chat_id) === who.chat
        )
        .map((call) =>
          [
            ...JSON.stringify(call.params.reply_markup ?? "").matchAll(
              /"text":"([^"]+)","url"/gu
            ),
          ].map(([, label]) => label)
        );
    faults.push({
      matches: new RegExp(`of ${tag} says`, "u"),
      how: "land_then_reset",
    });
    await firstTry(who, key, {
      text: longAnswer(tag),
      depth: true,
      link: page,
      fileLinks: [filed],
    });
    expect(labelsOn()).toEqual([
      ["Open the page", "Open in your Google Drive"],
    ]);
    await tryAgain(who, key, true, {
      depth: false,
      link: page,
      fileLinks: [filed],
    });
    expect(labelsOn()).toEqual([
      ["Open the page", "Open in your Google Drive"],
      ["Open the page", "Open in your Google Drive"],
    ]);
  });
});
