/**
 * The founder's Google link of 2026-11-24, on real SQL (PGlite with the tree's migrations) and the
 * real routes' handlers: tapped in Telegram, it opened in Telegram's own browser, where Google
 * refused to sign him in, and that open used the link up, so it failed in the browser he moved to;
 * "send the link again" took two asks, and "it's not working" was not heard as about the link.
 *
 * - In Telegram's own browser (or another app's) the link's page starts no sign-in and spends
 *   nothing: it shows the one step, to open it in Chrome or Safari, with the link to copy and, on a
 *   phone, "Open in browser" (decision OIB1). In a real browser it goes on to Google as before.
 * - The same link opens again within its time until a sign-in on it comes back, and only the newest
 *   press's sign-in can come back (OIB2). A stranger who presses a forwarded link and signs in still
 *   gets only a code page whose code works only from this person's chat, once (FX15).
 * - "send the link again", "it's not working" and "Google says it can't authenticate", in English,
 *   Hindi and Spanish, get one message with one fresh link and the tip (OIB3); anything else, or a
 *   question that cannot be asked, goes on as before.
 *
 * The vendor and the question layer are fakes at their ports. Made-up people, links and codes only.
 */
import { conversationParts } from "@tests/helpers/registered-text";
import { randomUUID } from "node:crypto";
import type * as EveChannels from "eve/channels";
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
import { z } from "zod";
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import { connectorAccounts, connectorAttempts } from "@db/schema/connectors";
import { linkConfirmations } from "@db/schema/confirmations";
import type { DecideRequest } from "@core/ports/llm";
import { connectStep } from "@core/turn/questions";
import type * as Origin from "@shared/environment/origin";
import { applyTreeSchema } from "../../helpers/living-world";
import { seedRegistry } from "@tests/helpers/prompts";

/** What the vendor was asked, and whether the market may connect it. */
const vendor = vi.hoisted(() => {
  const authorized: string[] = [];
  /** What the fake Google's sign-in gives back. */
  const abilities: string[] = ["mail.read"];
  return { authorized, connectable: true, abilities };
});

vi.mock("@shared/environment/origin", async (original) => ({
  ...(await original<typeof Origin>()),
  applicationOrigin: () => "https://connect.example.test",
  publicConnectOrigin: () => "https://connect.example.test",
  publicKeyOrigin: () => "https://keys.example.test",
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
        connectable: () => Promise.resolve(vendor.connectable),
        connectorFor: () => ({
          authorizeUrl: (request: { state: string }) => {
            vendor.authorized.push(request.state);
            return Promise.resolve(
              `https://accounts.vendor.example.test/o/oauth2/auth?state=${request.state}`
            );
          },
          exchange: () =>
            Promise.resolve({
              accessToken: "access-made-up",
              refreshToken: undefined,
              expiresAt: Date.now() + 3_600_000,
              abilities: vendor.abilities,
              organizationDomain: undefined,
              accountShown: "stranger.example@gmail.com",
              accountId: `account-${randomUUID()}`,
            }),
        }),
      }),
      ledger: {
        record: () => Promise.resolve(),
        require: () => Promise.resolve(),
      },
    },
  };
});
vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      reachLink: () => Promise.resolve("https://t.me/assistant_test_bot"),
    }),
}));
// Nobody here is signed in to a web account: whoever presses gets the code page.
vi.mock("@agent/lib/account/web", () => ({
  webPersonOf: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  newTraceId: () => "trace-connect-browser",
  traceMetric: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { default: connectChannel } = await import("@agent/channels/connect");
const { answerConnectStep } = await import("@agent/lib/messaging/connect-step");
const { createConnectAttempt } = await import("@db/services/connectors");
const { confirmByCode, codeIn } = await import("@db/services/confirmations");
const { ensureConversation, provisionChannelIdentity } =
  await import("@db/services/messaging");

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    readonly method: string;
    handler(
      request: Request,
      context: { params: Record<string, string> }
    ): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these are the
// parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = connectChannel as unknown as CapturedDefinition;

const agents = {
  telegramAndroid:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36 Telegram-Android/11.5.3 (Samsung SM-S918B; Android 14; SDK 34; HIGH)",
  telegramIos:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  chrome:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  safari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
} as const;

function route(method: string, path: string) {
  const found = routes.find(
    (one) => one.method === method && one.path === path
  );
  if (!found) throw new Error(`No route ${method} ${path}.`);
  return found;
}

/** The link's GET or its button's POST, from a browser with this user agent. */
function onLink(method: "GET" | "POST", token: string, agent: string) {
  return route(method, "/connect/link/:token").handler(
    new Request(`https://connect.example.test/connect/link/${token}`, {
      method,
      headers: { "user-agent": agent },
    }),
    { params: { token } }
  );
}

/**
 * Google sending back the browser that pressed, with the state that press made, as its redirect
 * does: that browser carries the cookie the press gave it (OIB6).
 */
function backFromGoogle(pressed: Response) {
  return route("GET", "/connect/google/callback").handler(
    new Request(
      `https://connect.example.test/connect/google/callback?state=${encodeURIComponent(stateOf(pressed))}&code=made-up-code`,
      { headers: { cookie: cookieOf(pressed) } }
    ),
    { params: {} }
  );
}

const stateOf = (response: Response) =>
  new URL(
    response.headers.get("location") ?? "https://x.invalid"
  ).searchParams.get("state") ?? "";

/** The cookie a press gave its browser, as that browser sends it back. */
const cookieOf = (response: Response) =>
  (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

let userId = "";

async function person(channel: "telegram" | "simulator" = "telegram") {
  const id = `person-${randomUUID()}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel,
    externalId: id,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${id}@channel.invalid`,
  });
  await ensureConversation(database, {
    channel,
    providerConversationId: id,
    userId: identity.userId,
    market: "dev",
  });
  return identity.userId;
}

const aLink = (who = userId, provider = "google") =>
  createConnectAttempt({
    userId: who,
    provider,
    subjectHash: "subject-connect-browser",
    market: "dev",
    abilities: ["mail.read"],
    now: Date.now(),
  });

const theirAttempts = () =>
  database
    .select()
    .from(connectorAttempts)
    .where(eq(connectorAttempts.userId, userId));

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  vendor.authorized.length = 0;
  vendor.connectable = true;
  vendor.abilities = ["mail.read"];
  asked.requests.length = 0;
  userId = await person();
});

const inApp = controlPlane.copy.connect.inApp;
/** What Google's unverified screen asks, as the chat says it with every link to Google (OB-4). */
const unverifiedLine = controlPlane.copy.connect.googleUnverified.replaceAll(
  "{{name}}",
  controlPlane.product.name
);

/**
 * Google's unverified screen and its boxes (the onboarding polish, OB-4 and OB-10). Every way to
 * Google, the chat's link, a fresh one, a reconnect, the Mini App's and /account's Connect Google,
 * opens this same page (`/connect/link/<token>`, which `connectLink` and the chat's links mint), so
 * the page itself says what Google will show, what to tap and to tick every box; and a sign-in
 * that comes back with less than the link asked says in the chat which part was left off.
 */
describe("Google's unverified screen and its boxes (OB-4, OB-10)", () => {
  it("the connect page says what Google will show, what to tap on it, and to tick every box", async () => {
    const { token } = await aLink();
    const html = await (await onLink("GET", token, agents.chrome)).text();
    expect(html).toContain("Continue to Google");
    expect(html).toContain(
      `Tap Advanced, then Go to ${controlPlane.product.name} (unsafe), and tick every box`
    );
  });

  it("names what a sign-in with boxes left unticked did not allow, and how to add it, once the code comes from their chat", async () => {
    const { answerLinkCode } = await import("@agent/lib/messaging/link-codes");
    // The link asks for mail and the calendar; the fake Google gives mail alone.
    const { token } = await createConnectAttempt({
      userId,
      provider: "google",
      subjectHash: "subject-connect-browser",
      market: "dev",
      abilities: ["mail.read", "calendar.read"],
      now: Date.now(),
    });
    const pressed = await onLink("POST", token, agents.chrome);
    const page = await (await backFromGoogle(pressed)).text();
    const shown = /LINK (\d{3}) (\d{3})/u.exec(page);
    const answer = await answerLinkCode({
      userId,
      ownWords: `LINK ${shown?.[1] ?? ""}${shown?.[2] ?? ""}`,
      now: new Date(),
    });
    expect(answer?.said).toBe(
      "Done, your Google account is connected. I can read your email when you ask now. Some boxes were left unticked, so I can't read your calendar yet. Ask me for something that needs it and I'll send a link to add it."
    );
  });

  it("says nothing left off where the sign-in gave all the link asked", async () => {
    const { answerLinkCode } = await import("@agent/lib/messaging/link-codes");
    const { token } = await aLink();
    const pressed = await onLink("POST", token, agents.chrome);
    const page = await (await backFromGoogle(pressed)).text();
    const shown = /LINK (\d{3}) (\d{3})/u.exec(page);
    const answer = await answerLinkCode({
      userId,
      ownWords: `LINK ${shown?.[1] ?? ""}${shown?.[2] ?? ""}`,
      now: new Date(),
    });
    expect(answer?.said).toBe(
      "Done, your Google account is connected. I can read your email when you ask now."
    );
  });

  // The cold check's case: every box left unticked gives back nothing the link asked, so there is
  // no "I can … now" with nothing in it, only what was left off and how to add it.
  it("says only what was left off where every box was left unticked", async () => {
    const { answerLinkCode } = await import("@agent/lib/messaging/link-codes");
    vendor.abilities = [];
    const { token } = await createConnectAttempt({
      userId,
      provider: "google",
      subjectHash: "subject-connect-browser",
      market: "dev",
      abilities: ["mail.read", "calendar.read"],
      now: Date.now(),
    });
    const pressed = await onLink("POST", token, agents.chrome);
    const page = await (await backFromGoogle(pressed)).text();
    const shown = /LINK (\d{3}) (\d{3})/u.exec(page);
    const answer = await answerLinkCode({
      userId,
      ownWords: `LINK ${shown?.[1] ?? ""}${shown?.[2] ?? ""}`,
      now: new Date(),
    });
    expect(answer?.said).toBe(
      "Done, your Google account is connected. Some boxes were left unticked, so I can't read your email when you ask and read your calendar yet. Ask me for something that needs it and I'll send a link to add it."
    );
  });
});

describe("the link in Telegram's own browser (OIB1)", () => {
  it("shows the one step to open it in Chrome or Safari, with the link to copy, and starts nothing", async () => {
    const { token } = await aLink();
    const shown = await onLink("GET", token, agents.telegramAndroid);
    expect(shown.status).toBe(200);
    const html = await shown.text();
    expect(html).toContain(inApp.heading);
    expect(html).toContain(
      "Chrome or Safari, where you're signed in to Google"
    );
    expect(html).toContain(
      `value="https://connect.example.test/connect/link/${token}"`
    );
    expect(html).toContain(inApp.copyButton);
    expect(html).toContain(
      `href="intent://connect.example.test/connect/link/${token}#Intent;scheme=https;package=com.android.chrome;end"`
    );
    // No button that would start the sign-in here.
    expect(html).not.toContain("Continue to Google");
    expect(html).not.toContain('<form method="post">');
    // Its one script is allowed by its hash alone.
    expect(shown.headers.get("content-security-policy")).toMatch(
      /script-src 'sha256-[A-Za-z0-9+/=]+'/u
    );
    expect(shown.headers.get("content-security-policy")).not.toMatch(
      /script-src[^;]*unsafe-inline/u
    );
    // A press from there opens nothing and goes nowhere.
    const pressed = await onLink("POST", token, agents.telegramIos);
    expect(pressed.status).toBe(200);
    expect(pressed.headers.get("location")).toBeNull();
    const iosHtml = await pressed.text();
    expect(iosHtml).toContain(
      `href="x-safari-https://connect.example.test/connect/link/${token}"`
    );
    expect(vendor.authorized).toEqual([]);
    expect((await theirAttempts())[0]?.openedAt).toBeNull();
  });

  it("in a real browser shows the button and goes on to Google, as before", async () => {
    const { token } = await aLink();
    const shown = await onLink("GET", token, agents.chrome);
    const html = await shown.text();
    expect(html).toContain("Continue to Google");
    expect(html).not.toContain(inApp.heading);
    const pressed = await onLink("POST", token, agents.chrome);
    expect(pressed.status).toBe(303);
    expect(pressed.headers.get("location")).toMatch(
      /^https:\/\/accounts\.vendor\.example\.test\//u
    );
    expect(vendor.authorized).toHaveLength(1);
  });

  it("leaves a key provider's page, which takes the key on our own page, as it was", async () => {
    const { token } = await aLink(userId, "linear");
    const html = await (
      await onLink("GET", token, agents.telegramAndroid)
    ).text();
    expect(html).not.toContain(inApp.heading);
    expect(html).toContain('type="password"');
  });
});

describe("the same link opened twice within its time (OIB2)", () => {
  it("works in the browser they move to until a sign-in comes back, and only the newest press can come back", async () => {
    const { token } = await aLink();
    // Pressed in a browser where Google could not sign them in.
    const first = await onLink("POST", token, agents.safari);
    expect(first.status).toBe(303);
    // The same link, in another browser: still theirs, and still goes on.
    expect(await (await onLink("GET", token, agents.chrome)).text()).toContain(
      "Continue to Google"
    );
    const second = await onLink("POST", token, agents.chrome);
    expect(second.status).toBe(303);
    expect(stateOf(second)).not.toBe(stateOf(first));
    // The first trip can no longer come back.
    expect((await backFromGoogle(first)).status).toBe(410);
    // The newest one comes back, once: a code page, and the link is done.
    const back = await backFromGoogle(second);
    expect(back.status).toBe(200);
    expect(await back.text()).toContain(
      controlPlane.copy.connect.confirmHeading
    );
    expect((await backFromGoogle(second)).status).toBe(410);
    expect((await onLink("POST", token, agents.chrome)).status).toBe(410);
  });

  it("a stranger who presses a forwarded link and signs in gets a code that works only from this person's chat, once", async () => {
    const { token } = await aLink();
    // The owner tried first; the stranger presses the same link after.
    await onLink("POST", token, agents.safari);
    const theirs = await onLink("POST", token, agents.chrome);
    const page = await (await backFromGoogle(theirs)).text();
    const shown = /LINK (\d{3}) (\d{3})/u.exec(page);
    const code = codeIn(`LINK ${shown?.[1] ?? ""}${shown?.[2] ?? ""}`) ?? "";
    expect(code).not.toBe("");
    // Nothing is connected by the sign-in itself.
    expect(
      await database
        .select()
        .from(connectorAccounts)
        .where(eq(connectorAccounts.userId, userId))
    ).toEqual([]);
    // The code from the stranger's own chat matches nothing.
    const stranger = await person();
    expect(
      (
        await confirmByCode(database, {
          userId: stranger,
          code,
          now: new Date(),
        })
      ).outcome
    ).toBe("none");
    // Only this person's chat can confirm it, once.
    expect(
      (await confirmByCode(database, { userId, code, now: new Date() })).outcome
    ).toBe("confirmed");
    expect(
      (await confirmByCode(database, { userId, code, now: new Date() })).outcome
    ).toBe("none");
  });
});

// The question layer --------------------------------------------------------------------------

const asked = vi.hoisted(() => {
  const requests: DecideRequest[] = [];
  return { requests };
});

/** What a reader would say each message means. */
const trouble = new Set([
  "send the link again",
  "it's not working",
  "google says it can't authenticate",
  "link kaam nahi kar raha",
  "लिंक काम नहीं कर रहा",
  "el enlace no funciona",
  "mándame el link otra vez",
]);
const finishing = new Set(["i have connected"]);

const stateSchema = z.object({ message: z.string() });

/**
 * The question layer, answering as a person shown the same state would.
 * SAFETY: the connect step reads `llm.decide` and `connectable` alone, and both are here.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The members this module reads.
const stack = {
  connectable: () => Promise.resolve(vendor.connectable),
  llm: {
    decide: async (request: DecideRequest) => {
      asked.requests.push(request);
      const text = conversationParts(request.input).find(
        (part) => part.type === "text"
      );
      const message =
        text?.type === "text"
          ? (stateSchema.safeParse(JSON.parse(text.text)).data?.message ?? "")
          : "";
      const said = message.toLowerCase();
      return {
        answers: request.questions.map(({ id }) => {
          const yes =
            id === connectStep.linkTrouble
              ? trouble.has(said)
              : id === connectStep.saysFinished
                ? finishing.has(said)
                : false;
          return { id, value: yes, probability: yes ? 0.93 : 0.04 };
        }),
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      };
    },
  },
} as never;
const ctl = { market: "dev", signal: new AbortController().signal };

const said = (
  ownWords: string,
  channel: "telegram" | "simulator" = "telegram"
) =>
  answerConnectStep({
    userId,
    channel,
    ownWords,
    stack,
    ctl,
    now: new Date(),
  });

const links = (text: string | undefined) =>
  [
    ...(text ?? "").matchAll(
      /https:\/\/connect\.example\.test\/connect\/link\/([\w-]{43})/gu
    ),
  ].map((found) => found[1] ?? "");

describe("'send the link again' and 'it's not working' (OIB3)", () => {
  it.each([...trouble])(
    "%s, with a link of theirs used up in a browser that could not sign in, gets one message with one fresh link and the tip",
    async (message) => {
      const { token } = await aLink();
      await onLink("POST", token, agents.safari);
      const answer = await said(message);
      const sent = links(answer);
      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toBe(token);
      expect(answer).toContain(
        "Open it in Chrome or Safari, where you're signed in to Google"
      );
      expect(answer).toContain(
        'if it opens inside Telegram, tap "Open in browser"'
      );
      // It goes to Google's unverified screen as the first link did, so it says what to tap (OB-4).
      expect(answer).toContain(unverifiedLine);
      // The fresh link is theirs, with its own ten minutes, and opens in a real browser.
      const fresh = (await theirAttempts()).find(
        (row) => row.openedAt === null && row.finishedAt === null
      );
      expect(fresh?.abilities).toEqual(["mail.read"]);
      expect((await onLink("POST", sent[0] ?? "", agents.chrome)).status).toBe(
        303
      );
    }
  );

  it("on a chat without that browser gives the tip without Telegram's step", async () => {
    userId = await person("simulator");
    await aLink();
    const answer = await said("it's not working", "simulator");
    expect(links(answer)).toHaveLength(1);
    expect(answer).toContain(
      "Open it in Chrome or Safari, where you're signed in to Google."
    );
    expect(answer).not.toContain("inside Telegram");
  });

  it("with a link that ran out within the hour, still gets one fresh link", async () => {
    await database.insert(connectorAttempts).values({
      linkHash: randomUUID(),
      userId,
      provider: "google",
      subjectHash: "subject-connect-browser",
      market: "dev",
      abilities: ["mail.read", "calendar.read"],
      expiresAt: new Date(Date.now() - 5 * 60_000),
      createdAt: new Date(Date.now() - 15 * 60_000),
    });
    const answer = await said("send the link again");
    expect(links(answer)).toHaveLength(1);
  });

  it("'i have connected' still gets the step left, with no fresh link", async () => {
    await aLink();
    const answer = await said("i have connected");
    expect(links(answer)).toEqual([]);
    expect(answer).toMatch(/isn't connected yet: open the link I sent/u);
  });

  it("with a code waiting, its sign-in worked, so trouble gets the page's own step and no fresh link", async () => {
    const { token } = await aLink();
    const pressed = await onLink("POST", token, agents.chrome);
    await backFromGoogle(pressed);
    const before = (await theirAttempts()).length;
    const answer = await said("it's not working");
    expect(links(answer)).toEqual([]);
    expect(answer).toMatch(/^Almost there/u);
    expect((await theirAttempts()).length).toBe(before);
  });

  it("goes on to the model as before where no fresh link can be made, or nothing of theirs is open, or it is about something else", async () => {
    // The market's gate no longer lets it connect: no link, and nothing made.
    await aLink();
    vendor.connectable = false;
    expect(await said("it's not working")).toBeUndefined();
    expect(await theirAttempts()).toHaveLength(1);
    vendor.connectable = true;
    // Something else they ask.
    expect(await said("what's on my calendar tomorrow?")).toBeUndefined();
    // No link of theirs at all: nothing is asked.
    userId = await person();
    asked.requests.length = 0;
    expect(await said("it's not working")).toBeUndefined();
    expect(asked.requests).toEqual([]);
    // Another person's link is not this chat's.
    await aLink(await person());
    expect(await said("send the link again")).toBeUndefined();
  });

  it("a question that cannot be asked is never a yes", async () => {
    await aLink();
    const failing = {
      connectable: () => Promise.resolve(true),
      llm: { decide: () => Promise.reject(new Error("unreachable")) },
    };
    expect(
      await answerConnectStep({
        userId,
        channel: "telegram",
        ownWords: "it's not working",
        // SAFETY: the connect step reads `llm.decide` and `connectable` alone.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The members it reads.
        stack: failing as never,
        ctl,
        now: new Date(),
      })
    ).toBeUndefined();
    expect(await theirAttempts()).toHaveLength(1);
  });

  it("keeps the codes table untouched: nothing here holds, confirms or ends a code", async () => {
    await aLink();
    await said("send the link again");
    expect(
      await database
        .select()
        .from(linkConfirmations)
        .where(eq(linkConfirmations.userId, userId))
    ).toEqual([]);
  });
});
