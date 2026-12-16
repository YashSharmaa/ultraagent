/**
 * A connection finished from Telegram's own signed opening of the bot's app, with nothing sent in the
 * chat as theirs (decision SXSY4-3, the founder's standing instruction for minimal onboarding). The
 * acceptance run 15 (2026-11-26) took a tap on "Send the code in Telegram" that posted "/start"
 * in the chat as the person's message, twice. Here the code page's button opens the bot's own app
 * with the code; the app's page posts the opening; and only an opening Telegram signed for this
 * bot, inside its 10 minutes, by the account whose chat the link was sent to, in a market whose app
 * is on (`features.miniApp`, AP1, SXSY4-6), carries the code on, as a message of theirs that
 * Telegram's chat never shows. On real SQL (PGlite with the tree's migrations), with the real HMAC
 * check under a made-up token, and the code's own steps after it stood in for
 * (`acceptInboundMessage`, which the code path's tests hold). Then the page itself, run in a small
 * stand-in for the browser. Made-up people and codes.
 */
import { runInNewContext } from "node:vm";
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
import controlPlane from "@config/control-plane";
import type { AppOpenProof } from "@core/ports/channel";
import * as Database from "@db";
import { linkConfirmations } from "@db/schema/confirmations";
import { channelOnboarding } from "@db/schema/messaging";
import { holdForConfirmation } from "@db/services/confirmations";
import { provisionChannelIdentity } from "@db/services/messaging";
import {
  initDataHash,
  verifyInitData,
} from "@adapters/channel/telegram/webapp";
import { subjectHash } from "@agent/lib/messaging/subject";
import { applyTreeSchema } from "../../helpers/living-world";

const token = "424242:made-up-token-for-this-test-alone";

/**
 * What the code's own steps were handed (each message, as the chat's would be), and whether the
 * `in` market, where these people are, has the app on.
 */
interface Seen {
  readonly messages: {
    readonly text: string;
    readonly senderId: string;
    readonly conversationId: string;
    readonly eventId: string;
  }[];
  appOn: boolean;
}
const seen = vi.hoisted((): Seen => ({ messages: [], appOn: true }));

vi.mock("@compose/production", async () => {
  const { default: file } = await import("@config/control-plane");
  // The founders' overlay (FD1) has the Mini App on at `internal`; the file alone has it off.
  const plane = () => ({
    ...file,
    markets: {
      ...file.markets,
      in: {
        ...file.markets.in,
        features: { ...file.markets.in?.features, miniApp: seen.appOn },
      },
    },
  });
  return {
    productionComposition: {
      source: {
        effective: () => Promise.resolve({ plane: plane(), signoffs: [] }),
      },
      // The adapter's own check, under this test's token: the HMAC, its 10 minutes, the account.
      stackFor: () => ({
        channel: {
          verifyAppOpen: (proof: AppOpenProof) =>
            Promise.resolve(verifyInitData(proof, token)),
        },
      }),
    },
  };
});
vi.mock("@compose/door", () => ({
  openDoor: () => Promise.resolve({ adapter: "telegram" }),
}));
vi.mock("@agent/lib/messaging/inbound", () => ({
  acceptInboundMessage: (input: {
    readonly message: {
      readonly text: string;
      readonly senderId: string;
      readonly eventId: string;
      readonly conversation: { readonly conversationId: string };
    };
  }) => {
    seen.messages.push({
      text: input.message.text,
      senderId: input.message.senderId,
      conversationId: input.message.conversation.conversationId,
      eventId: input.message.eventId,
    });
    return Promise.resolve(() => Promise.resolve());
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { finishConnectFromApp } = await import("@agent/lib/app/finish-connect");

const sender = () => ({
  send: () => Promise.resolve(),
  restart: () => Promise.resolve(),
});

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
  seen.messages.length = 0;
  seen.appOn = true;
});

let people = 0;

/** Someone on Telegram, through the door unless said otherwise, by their Telegram id. */
async function someone(admitted = true) {
  people += 1;
  const externalId = String(7_000_000 + people);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `finish-${String(people)}@channel.invalid`,
  });
  if (admitted) {
    await database.insert(channelOnboarding).values({
      channel: "telegram",
      handleHash: subjectHash("telegram", externalId),
      stage: "admitted",
    });
  }
  return { externalId, userId: identity.userId };
}

/** A sign-in held for its code, for a link sent to this chat (or another of theirs). */
async function held(
  who: { readonly userId: string; readonly externalId: string },
  chat = subjectHash("telegram", who.externalId)
) {
  const { code, id } = await holdForConfirmation(database, {
    userId: who.userId,
    kind: "connector",
    provider: "google",
    market: "in",
    subjectHash: chat,
    now: Date.now(),
  });
  return { code, id };
}

/** An opening as Telegram signs one for the bot's own app, opened with this start parameter. */
function opening(input: {
  readonly opener: string;
  readonly start: string;
  readonly at?: number;
  readonly signedWith?: string;
}) {
  const params = new URLSearchParams({
    query_id: "AAF-made-up",
    user: JSON.stringify({ id: Number(input.opener), first_name: "Meera" }),
    auth_date: String(Math.floor((input.at ?? Date.now()) / 1000)),
    start_param: input.start,
  });
  params.set("hash", initDataHash(params, input.signedWith ?? token));
  return params.toString();
}

const finish = (initData: string) =>
  finishConnectFromApp({ initData, now: Date.now(), sender });

describe("a connection finished from Telegram's signed opening (SXSY4-3)", () => {
  it("carries the code on from the chat the link went to, as theirs, with nothing shown in it", async () => {
    const who = await someone();
    const { code } = await held(who);
    const outcome = await finish(
      opening({ opener: who.externalId, start: `LINK-${code}` })
    );
    expect(outcome).toMatchObject({ ok: true });
    expect(seen.messages).toHaveLength(1);
    expect(seen.messages[0]).toMatchObject({
      text: `/start LINK-${code}`,
      senderId: who.externalId,
      conversationId: who.externalId,
    });
    expect(seen.messages[0]?.eventId).toMatch(/^app-start-[0-9a-f]{32}$/u);
    // The code's own step confirms it, once: here nothing is spent yet.
    const [row] = await database
      .select()
      .from(linkConfirmations)
      .where(eq(linkConfirmations.userId, who.userId));
    expect(row?.confirmedAt).toBeNull();
    expect(row?.misses).toBe(0);
  });

  it("refuses an opening Telegram did not sign for this bot, or one past its 10 minutes", async () => {
    const who = await someone();
    const { code } = await held(who);
    const forged = opening({
      opener: who.externalId,
      start: `LINK-${code}`,
      signedWith: "999999:another-bots-token",
    });
    const stale = opening({
      opener: who.externalId,
      start: `LINK-${code}`,
      at: Date.now() - 11 * 60_000,
    });
    // A signed opening with its start parameter changed after signing.
    const altered = opening({
      opener: who.externalId,
      start: "LINK-000000",
    }).replace("start_param=LINK-000000", `start_param=LINK-${code}`);
    for (const initData of [forged, stale, altered]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One opening at a time, each refused alone.
      await expect(finish(initData)).resolves.toEqual({
        ok: false,
        code: "unproven",
      });
    }
    expect(seen.messages).toEqual([]);
  });

  it("finishes nothing of the owner's for someone else who opens it with the owner's code", async () => {
    const owner = await someone();
    const { code } = await held(owner);
    // A link forwarded on: the person who signed in finishes in their own Telegram, not the owner's.
    const presser = await someone();
    await expect(
      finish(opening({ opener: presser.externalId, start: `LINK-${code}` }))
    ).resolves.toEqual({ ok: false, code: "ended" });
    expect(seen.messages).toEqual([]);
    const [row] = await database
      .select()
      .from(linkConfirmations)
      .where(eq(linkConfirmations.userId, owner.userId));
    expect(row?.confirmedAt).toBeNull();
  });

  it("holds a code to the chat its link went to", async () => {
    const who = await someone();
    // The link went to another chat of theirs (their iMessage), so only that chat finishes it.
    const { code } = await held(who, subjectHash("imessage", "+15555550123"));
    await expect(
      finish(opening({ opener: who.externalId, start: `LINK-${code}` }))
    ).resolves.toEqual({ ok: false, code: "other_chat" });
    expect(seen.messages).toEqual([]);
  });

  it("counts a code that is none of theirs against what waits, as one sent in the chat is", async () => {
    const who = await someone();
    const { code, id } = await held(who);
    const wrong = code === "123456" ? "654321" : "123456";
    await expect(
      finish(opening({ opener: who.externalId, start: `LINK-${wrong}` }))
    ).resolves.toEqual({ ok: false, code: "wrong_code" });
    const [row] = await database
      .select()
      .from(linkConfirmations)
      .where(eq(linkConfirmations.id, id));
    expect(row?.misses).toBe(1);
    expect(seen.messages).toEqual([]);
  });

  it("finishes nothing for someone not through the door, and reads only a code's own start parameter", async () => {
    const outside = await someone(false);
    const { code } = await held(outside);
    await expect(
      finish(opening({ opener: outside.externalId, start: `LINK-${code}` }))
    ).resolves.toEqual({ ok: false, code: "not_admitted" });
    const who = await someone();
    await held(who);
    for (const start of ["connect", "LINK 123 456", "LINK-12345", ""]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One opening at a time, each refused alone.
      await expect(
        finish(opening({ opener: who.externalId, start }))
      ).resolves.toEqual({ ok: false, code: "malformed" });
    }
    expect(seen.messages).toEqual([]);
  });

  it("finishes nothing in a market whose app is off, and neither carries nor counts its code (SXSY4-6)", async () => {
    const who = await someone();
    const { code, id } = await held(who);
    seen.appOn = false;
    // Their own opening, signed and fresh, with the code their page showed: the app is off here.
    await expect(
      finish(opening({ opener: who.externalId, start: `LINK-${code}` }))
    ).resolves.toEqual({ ok: false, code: "off" });
    // And a code that is none of theirs reads nothing, so it is no miss either.
    const wrong = code === "123456" ? "654321" : "123456";
    await expect(
      finish(opening({ opener: who.externalId, start: `LINK-${wrong}` }))
    ).resolves.toEqual({ ok: false, code: "off" });
    expect(seen.messages).toEqual([]);
    const [row] = await database
      .select()
      .from(linkConfirmations)
      .where(eq(linkConfirmations.id, id));
    expect(row?.confirmedAt).toBeNull();
    expect(row?.misses).toBe(0);
  });
});

/** A node of the stand-in page: enough of the DOM for the app's script to draw a screen. */
interface Node {
  readonly tag: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type: string;
  readonly children: Node[];
  appendChild(child: Node): Node;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(): void;
  focus(): void;
}

function node(tag: string): Node {
  const attributes = new Map<string, string>();
  const made: Node = {
    tag,
    className: "",
    hidden: false,
    type: "",
    children: [],
    get textContent() {
      return text + made.children.map((child) => child.textContent).join("");
    },
    set textContent(value: string) {
      text = value;
      made.children.length = 0;
    },
    appendChild(child) {
      made.children.push(child);
      return child;
    },
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    getAttribute: (name) => attributes.get(name) ?? null,
    addEventListener() {
      // The test reads what is drawn and presses nothing.
    },
    focus() {
      // Nothing to focus in the stand-in.
    },
  };
  let text = "";
  return made;
}

/** What the server answers the page's one post with. */
interface Answer {
  readonly ok: boolean;
  readonly code?: string;
}

/**
 * The app's page opened by Telegram with this opening, its one post answered with `answer`: what it
 * posted where, what it drew, and the events it sent Telegram.
 */
async function pageOpened(initData: string, answer: Answer) {
  const { appPage } = await import("@agent/lib/app/shell");
  const { html } = appPage({
    plane: controlPlane,
    link: undefined,
    frames: [],
    frame: undefined,
  });
  const script = /<script nonce="[^"]+">([\s\S]*)<\/script><\/body>/u.exec(
    html
  )?.[1];
  const words = /<script id="words"[^>]*>([\s\S]*?)<\/script>/u.exec(html)?.[1];
  if (script === undefined || words === undefined)
    throw new Error("The app page carries its script and its words.");
  const main = node("main");
  const wordsNode = node("script");
  wordsNode.textContent = words;
  const posted: { readonly path: string; readonly body: string }[] = [];
  const events: string[] = [];
  const fetch = (path: string, init: { readonly body: string }) => {
    posted.push({ path, body: init.body });
    return Promise.resolve({ json: () => Promise.resolve(answer) });
  };
  const window = {
    TelegramWebviewProxy: {
      postEvent: (type: string) => {
        events.push(type);
      },
    },
    addEventListener() {
      // No messages from a parent in the stand-in.
    },
    scrollTo() {
      // Nothing scrolls.
    },
  };
  runInNewContext(script, {
    window,
    document: {
      currentScript: { nonce: "" },
      body: node("body"),
      documentElement: { style: { setProperty: () => undefined } },
      createElement: node,
      getElementById: (id: string) =>
        ({ words: wordsNode, main, back: node("button") })[id] ?? null,
    },
    location: {
      hash: `#tgWebAppData=${encodeURIComponent(initData)}`,
      pathname: "/app",
    },
    history: { replaceState: () => undefined },
    URLSearchParams,
    JSON,
    String,
    Object,
    Date,
    Boolean,
    fetch,
    setInterval,
    clearInterval,
    setTimeout: (run: () => void) => {
      run();
      return 0;
    },
  });
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  return { posted, events, said: main.textContent };
}

describe("the app's page, opened from a connect page's button (SXSY4-3)", () => {
  const { app } = controlPlane.copy;
  const name = controlPlane.product.name;

  it("posts the opening to finish the connection, says done, and closes itself", async () => {
    const initData = opening({ opener: "7000999", start: "LINK-062530" });
    const page = await pageOpened(initData, { ok: true });
    expect(page.posted).toEqual([
      {
        path: "/app/finish-connect",
        body: JSON.stringify({ initData }),
      },
    ]);
    expect(page.said).toBe(app.finished.replaceAll("{{name}}", name));
    expect(page.events).toContain("web_app_close");
  });

  it("sends them back to the page they came from where the opening finished nothing, showing no code", async () => {
    const initData = opening({ opener: "7000999", start: "LINK-062530" });
    const page = await pageOpened(initData, { ok: false, code: "other_chat" });
    expect(page.said).toBe(app.finishFailed);
    // The page they came from has the code and its warning; this one repeats neither.
    expect(page.said).not.toMatch(/062/u);
    expect(page.events).not.toContain("web_app_close");
    const ended = await pageOpened(initData, { ok: false, code: "ended" });
    expect(ended.said).toBe(app.finishEnded.replaceAll("{{name}}", name));
    // A market with the app off (SXSY4-6): the page they came from keeps its code for the chat.
    const off = await pageOpened(initData, { ok: false, code: "off" });
    expect(off.said).toBe(app.finishFailed);
    expect(off.events).not.toContain("web_app_close");
  });

  it("opens the app as before for any other start parameter", async () => {
    const initData = opening({ opener: "7000999", start: "connect" });
    const page = await pageOpened(initData, { ok: false, code: "off" });
    expect(page.posted.map(({ path }) => path)).toEqual(["/app/session"]);
  });
});
