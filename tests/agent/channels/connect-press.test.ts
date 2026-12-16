/**
 * A connect link's sign-in, bound to the browser that pressed it (decision OIB6), on real SQL
 * (PGlite with the tree's migrations) and the real routes' handlers. The cold check of 2026-11-24
 * found the Google callback confirming with no code in any browser signed in to the owner's web
 * account (FCO8), with nothing tying the sign-in's state to the browser that pressed: someone
 * holding the owner's link could press it, sign in with their own Google account, and make the
 * owner's signed-in browser load that callback, connecting their account to the owner's chat.
 *
 * - The press gives its browser a short-lived, HttpOnly, Secure, SameSite=Lax cookie, and the
 *   callback finishes only with it: in the owner's signed-in browser, a crafted callback finishes,
 *   exchanges and connects nothing, and holds no code either, and the press is left for its own
 *   browser.
 * - In one browser, the whole path works as before: signed in it connects at once (FCO8), and
 *   otherwise it shows the code for their chat (FX15); after Telegram's own browser, the press
 *   happens in the real browser, so its cookie is there (OIB1).
 * - Two presses in two browsers: only the newest press's browser completes (OIB2).
 *
 * The vendor and the web session are fakes at their ports. Made-up people, links and codes only.
 */
import { randomUUID } from "node:crypto";
import type * as EveChannels from "eve/channels";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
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
import * as Database from "@db";
import { connectorAccounts, connectorAttempts } from "@db/schema/connectors";
import { linkConfirmations } from "@db/schema/confirmations";
import type * as Origin from "@shared/environment/origin";
import { applyTreeSchema } from "../../helpers/living-world";

/** What the vendor was asked, and who the web session in a browser is. */
const fakes = vi.hoisted(() => {
  const authorized: string[] = [];
  const exchanged: string[] = [];
  /** The user a browser carrying `web=signed-in` is signed in as. */
  const signedIn = "";
  return { authorized, exchanged, signedIn };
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
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({
        connectable: () => Promise.resolve(true),
        connectorFor: () => ({
          authorizeUrl: (request: { state: string }) => {
            fakes.authorized.push(request.state);
            return Promise.resolve(
              `https://accounts.vendor.example.test/o/oauth2/auth?state=${request.state}`
            );
          },
          exchange: (request: { code: string }) => {
            fakes.exchanged.push(request.code);
            return Promise.resolve({
              accessToken: "access-made-up",
              refreshToken: undefined,
              expiresAt: Date.now() + 3_600_000,
              abilities: ["mail.read"],
              organizationDomain: undefined,
              accountShown: `${request.code}@example.test`,
              accountId: `account-${randomUUID()}`,
            });
          },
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
// The web session, at its owner: a browser carrying `web=signed-in` is the owner's, signed in.
vi.mock("@agent/lib/account/web", () => ({
  webPersonOf: (headers: Headers) =>
    Promise.resolve(
      (headers.get("cookie") ?? "").split(/;\s*/u).includes("web=signed-in")
        ? { userId: fakes.signedIn }
        : undefined
    ),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  newTraceId: () => "trace-connect-press",
  traceMetric: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { default: connectChannel } = await import("@agent/channels/connect");
const { createConnectAttempt } = await import("@db/services/connectors");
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
  chrome:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  safari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
} as const;

/** The web session's cookie in the owner's own browser. */
const signedInCookie = "web=signed-in";

function route(method: string, path: string) {
  const found = routes.find(
    (one) => one.method === method && one.path === path
  );
  if (!found) throw new Error(`No route ${method} ${path}.`);
  return found;
}

/** The link's GET or its button's POST, from a browser with this user agent and cookies. */
function onLink(
  method: "GET" | "POST",
  token: string,
  agent: string,
  cookie = ""
) {
  return route(method, "/connect/link/:token").handler(
    new Request(`https://connect.example.test/connect/link/${token}`, {
      method,
      headers: { "user-agent": agent, cookie },
    }),
    { params: { token } }
  );
}

/** A browser loading Google's return with this state and code, carrying these cookies. */
function callback(state: string, cookie: string, code = "made-up-code") {
  return route("GET", "/connect/google/callback").handler(
    new Request(
      `https://connect.example.test/connect/google/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`,
      { headers: { cookie } }
    ),
    { params: {} }
  );
}

const stateOf = (response: Response) =>
  new URL(
    response.headers.get("location") ?? "https://x.invalid"
  ).searchParams.get("state") ?? "";

/** The cookie a press gave its browser, as that browser sends it back (`name=value`). */
const pressCookieOf = (response: Response) =>
  (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

let owner = "";

async function person() {
  const id = `person-${randomUUID()}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: id,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${id}@channel.invalid`,
  });
  await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: id,
    userId: identity.userId,
    market: "dev",
  });
  return identity.userId;
}

const aLink = () =>
  createConnectAttempt({
    userId: owner,
    provider: "google",
    subjectHash: "subject-connect-press",
    market: "dev",
    abilities: ["mail.read"],
    now: Date.now(),
  });

const ownersAccounts = () =>
  database
    .select()
    .from(connectorAccounts)
    .where(eq(connectorAccounts.userId, owner));
const ownersCodes = () =>
  database
    .select()
    .from(linkConfirmations)
    .where(eq(linkConfirmations.userId, owner));
const ownersOpenPresses = () =>
  database
    .select()
    .from(connectorAttempts)
    .where(eq(connectorAttempts.userId, owner))
    .then((rows) =>
      rows.filter((row) => row.openedAt !== null && row.finishedAt === null)
    );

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
  fakes.authorized.length = 0;
  fakes.exchanged.length = 0;
  owner = await person();
  fakes.signedIn = owner;
});

describe("a crafted callback in the owner's signed-in browser (OIB6)", () => {
  it("connects nothing without a code: no press cookie, a forged one, or another press's", async () => {
    const { token } = await aLink();
    // Someone holding the owner's link presses it in their own browser and signs in at Google
    // with their own account; Google would send them back with this state and a code.
    const theirs = await onLink("POST", token, agents.chrome);
    expect(theirs.status).toBe(303);
    const state = stateOf(theirs);
    const theirCookie = pressCookieOf(theirs);
    const [cookieName] = theirCookie.split("=");
    // The owner's own browser, signed in, pressed a link of its own earlier.
    const ownPress = await onLink(
      "POST",
      (await aLink()).token,
      agents.safari,
      signedInCookie
    );
    const crafted = [
      signedInCookie,
      `${signedInCookie}; ${pressCookieOf(ownPress)}`,
      `${signedInCookie}; ${cookieName ?? ""}=${"A".repeat(43)}`,
      `${signedInCookie}; ${cookieName ?? ""}=${pressCookieOf(ownPress).split("=")[1] ?? ""}`,
    ];
    for (const cookie of crafted) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One browser load at a time, as a browser does.
      const back = await callback(state, cookie, "stranger");
      // Never the signed-in shortcut back to their account, and never a code page.
      expect(back.status).toBe(410);
      expect(back.headers.get("location")).toBeNull();
      // oxlint-disable-next-line eslint/no-await-in-loop -- That load's own page.
      const html = await back.text();
      expect(html).not.toContain(controlPlane.copy.connect.confirmHeading);
      // The cookie it read is cleared, as on every answer.
      expect(back.headers.get("set-cookie")).toMatch(/Max-Age=0/u);
    }
    // Nothing was exchanged, held or connected, and no code waits.
    expect(fakes.exchanged).toEqual([]);
    expect(await ownersAccounts()).toEqual([]);
    expect(await ownersCodes()).toEqual([]);
    // The presses are left as they were (theirs and the owner's own): only its own browser can
    // bring one back, to a code page.
    expect(await ownersOpenPresses()).toHaveLength(2);
    const inTheirBrowser = await callback(state, theirCookie, "stranger");
    expect(inTheirBrowser.status).toBe(200);
    expect(await inTheirBrowser.text()).toContain(
      controlPlane.copy.connect.confirmHeading
    );
    // Even there nothing is connected until the code arrives from the owner's chat (FX15).
    expect(
      (await ownersAccounts()).filter((row) => row.status === "active")
    ).toEqual([]);
  });

  it("a declined or empty return without the press cookie is refused too, and spends nothing", async () => {
    const { token } = await aLink();
    const theirs = await onLink("POST", token, agents.chrome);
    const back = await route("GET", "/connect/google/callback").handler(
      new Request(
        `https://connect.example.test/connect/google/callback?state=${encodeURIComponent(stateOf(theirs))}&error=access_denied`,
        { headers: { cookie: signedInCookie } }
      ),
      { params: {} }
    );
    expect(back.status).toBe(410);
    expect(back.headers.get("location")).toBeNull();
    expect(await ownersOpenPresses()).toHaveLength(1);
  });
});

describe("the normal flow in one browser (OIB6)", () => {
  it("gives the pressing browser a short-lived, HttpOnly, Secure, SameSite=Lax cookie on /connect", async () => {
    const { token } = await aLink();
    const pressed = await onLink("POST", token, agents.chrome);
    const set = pressed.headers.get("set-cookie") ?? "";
    expect(set).toMatch(/^connect_press_[0-9a-f]{16}=[A-Za-z0-9_-]{43};/u);
    expect(set).toMatch(/; Path=\/connect;/u);
    expect(set).toMatch(/; Max-Age=600;/u);
    expect(set).toMatch(/; HttpOnly;/u);
    expect(set).toMatch(/; SameSite=Lax/u);
    expect(set).toMatch(/; Secure$/u);
    // Its value is never the state Google is sent, nor in the address.
    const value = pressCookieOf(pressed).split("=")[1] ?? "";
    expect(value).not.toBe(stateOf(pressed));
    expect(pressed.headers.get("location")).not.toContain(value);
  });

  it("signed in, it connects at once in the browser that pressed (FCO8)", async () => {
    const { token } = await aLink();
    const pressed = await onLink("POST", token, agents.chrome, signedInCookie);
    const back = await callback(
      stateOf(pressed),
      `${signedInCookie}; ${pressCookieOf(pressed)}`
    );
    expect(back.status).toBe(303);
    expect(back.headers.get("location")).toBe(
      "/account?done=connected&provider=google"
    );
    expect(back.headers.get("set-cookie")).toMatch(/Max-Age=0/u);
    expect(
      (await ownersAccounts()).filter((row) => row.status === "active")
    ).toHaveLength(1);
  });

  it("not signed in, it shows the code for their chat, as before (FX15)", async () => {
    const { token } = await aLink();
    const pressed = await onLink("POST", token, agents.chrome);
    const back = await callback(stateOf(pressed), pressCookieOf(pressed));
    expect(back.status).toBe(200);
    expect(await back.text()).toContain(
      controlPlane.copy.connect.confirmHeading
    );
    expect(await ownersCodes()).toHaveLength(1);
  });

  it("after Telegram's own browser, the press happens in the real browser, so its cookie is there (OIB1)", async () => {
    const { token } = await aLink();
    const shown = await onLink("GET", token, agents.telegramAndroid);
    expect(await shown.text()).toContain(
      controlPlane.copy.connect.inApp.heading
    );
    const inApp = await onLink("POST", token, agents.telegramAndroid);
    expect(inApp.headers.get("set-cookie")).toBeNull();
    expect(inApp.headers.get("location")).toBeNull();
    // In Chrome, where they are signed in: the press, its cookie, and back.
    expect(
      await (await onLink("GET", token, agents.chrome, signedInCookie)).text()
    ).toContain("Continue to Google");
    const pressed = await onLink("POST", token, agents.chrome, signedInCookie);
    const back = await callback(
      stateOf(pressed),
      `${signedInCookie}; ${pressCookieOf(pressed)}`
    );
    expect(back.headers.get("location")).toBe(
      "/account?done=connected&provider=google"
    );
  });
});

describe("two presses in two browsers (OIB2, OIB6)", () => {
  it("only the newest press's browser completes", async () => {
    const { token } = await aLink();
    const first = await onLink("POST", token, agents.safari);
    const second = await onLink("POST", token, agents.chrome);
    const firstCookie = pressCookieOf(first);
    const secondCookie = pressCookieOf(second);
    // The first browser, with its own press: that state can no longer come back.
    expect((await callback(stateOf(first), firstCookie)).status).toBe(410);
    // The first browser carrying the newest state, under its name with the first's value.
    const [secondName] = secondCookie.split("=");
    const firstValue = firstCookie.split("=")[1] ?? "";
    expect(
      (
        await callback(
          stateOf(second),
          `${firstCookie}; ${secondName ?? ""}=${firstValue}`
        )
      ).status
    ).toBe(410);
    expect(fakes.exchanged).toEqual([]);
    // The newest press's browser completes, once.
    const back = await callback(stateOf(second), secondCookie);
    expect(back.status).toBe(200);
    expect(await back.text()).toContain(
      controlPlane.copy.connect.confirmHeading
    );
    expect((await callback(stateOf(second), secondCookie)).status).toBe(410);
    expect(
      await database
        .select()
        .from(connectorAttempts)
        .where(
          and(
            eq(connectorAttempts.userId, owner),
            eq(connectorAttempts.provider, "google")
          )
        )
        .then((rows) => rows.filter((row) => row.finishedAt !== null))
    ).toHaveLength(1);
  });
});
