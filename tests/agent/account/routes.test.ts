/**
 * The web account's routes (the UI round, WEB-1 to WEB-4): a connect from the web goes through the
 * Mini App's guarded path (`connectLink`), so a link is minted only where it can open; /account
 * offers a service only with positive proof (the gate says it can be connected here, and the
 * address it needs exists); the welcome offers Google only where Google is offered; and
 * /account/chat sends a signed-in browser on to its own chat. The vendor edges are faked at their
 * owning modules: the composition's gate, the door, the origins and the connect attempt's row.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { accountCopy } from "@config/copy";
import { connectorProviders, credentialKindOf } from "@core/ports/connector";
import { words } from "@agent/lib/account/pages";
import type * as AccountWeb from "@agent/lib/account/web";
import type * as AppActions from "@agent/lib/app/actions";
import type * as AppViews from "@agent/lib/app/views";
import type * as AppServices from "@db/services/app";
import type * as Portal from "@db/services/portal";
import type * as UserProfile from "@db/services/user-profile";
import type * as Connectors from "@db/services/connectors";
import type * as OAuthGrants from "@db/services/oauth-grants";
import type * as WebSignIn from "@db/services/web-sign-in";
import type * as Origin from "@shared/environment/origin";

/** What each test sets: who is signed in, what the gate allows, the addresses, what is held. */
interface State {
  person: object | undefined;
  connectable: Set<string>;
  connectOrigin: string | undefined;
  keyOrigin: string | undefined;
  chatLink: string | undefined;
  accounts: { provider: string; account: string; status: string }[];
  minted: string[];
  /** Where a typed number's country stands (`numberMarketOf`), for the sign-in's not-open screen. */
  numberMarket: { open: true; market: string } | { open: false; list: boolean };
  /** The one account page (ACW1 to ACW9): their chats, my address, their details. */
  channels: { channel: string; name: string; state: string }[];
  mail: { address: string; senders: string[] } | undefined;
  heldName: string | undefined;
  namesSet: Parameters<typeof Portal.setCallName>[1][];
  profileEmail: string | null;
  profilePatches: Parameters<typeof UserProfile.patchUserProfile>[1][];
}

const state = vi.hoisted(() => {
  const made: State = {
    person: undefined,
    connectable: new Set(),
    connectOrigin: undefined,
    keyOrigin: undefined,
    chatLink: undefined,
    accounts: [],
    minted: [],
    numberMarket: { open: false, list: false },
    channels: [],
    mail: undefined,
    heldName: undefined,
    namesSet: [],
    profileEmail: null,
    profilePatches: [],
  };
  return made;
});

/** Codes asked for and checked, what was erased and disconnected, and whose sessions ended. */
interface Codes {
  opened: { userId: string | undefined; purpose: string | undefined }[];
  sent: { purpose: string | undefined }[];
  sendWorks: boolean;
  checked: { purpose: string | undefined }[];
  answer:
    | { outcome: "right"; userId: string | undefined }
    | { outcome: "wrong"; left: number }
    | { outcome: "locked" }
    | { outcome: "gone" };
  erased: string[];
  ended: string[];
  dropped: string[];
  disconnected: string[];
  /** Providers whose disconnect does not finish whole. */
  failing: Set<string>;
}
const codes = vi.hoisted((): Codes => ({
  opened: [],
  sent: [],
  sendWorks: true,
  checked: [],
  answer: { outcome: "right", userId: "u1" },
  erased: [],
  ended: [],
  dropped: [],
  disconnected: [],
  failing: new Set(),
}));

const appOrigin = "https://app.example.test";

vi.mock("@db", () => ({ db: {} }));

vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: () => Promise.resolve(true),
}));

vi.mock("@shared/environment/origin", async (original) => ({
  ...(await original<typeof Origin>()),
  applicationOrigin: () => appOrigin,
  publicWebOrigin: () => undefined,
  publicConnectOrigin: () => state.connectOrigin,
  publicKeyOrigin: () => state.keyOrigin,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    stackFor: () => ({
      connectable: (provider: string) =>
        Promise.resolve(state.connectable.has(provider)),
    }),
  },
}));

vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({ reachLink: () => Promise.resolve(state.chatLink) }),
}));

vi.mock("@db/services/connectors", async (original) => ({
  ...(await original<typeof Connectors>()),
  readConnectorAccount: () => Promise.resolve(undefined),
  createConnectAttempt: (input: { provider: string }) => {
    state.minted.push(input.provider);
    return Promise.resolve({ token: `token-${input.provider}` });
  },
}));

vi.mock("@db/services/app", async (original) => ({
  ...(await original<typeof AppServices>()),
  connectorAccountsOf: () => Promise.resolve(state.accounts),
}));

vi.mock("@db/services/web-sign-in", async (original) => ({
  ...(await original<typeof WebSignIn>()),
  openSignInAttempt: (
    _db: Parameters<typeof WebSignIn.openSignInAttempt>[0],
    input: Parameters<typeof WebSignIn.openSignInAttempt>[1]
  ) => {
    codes.opened.push({ userId: input.userId, purpose: input.purpose });
    return Promise.resolve({
      id: "a1",
      token: "T".repeat(43),
      code: "123456",
      minutes: 10,
    });
  },
  checkSignInCode: (
    _db: Parameters<typeof WebSignIn.checkSignInCode>[0],
    input: Parameters<typeof WebSignIn.checkSignInCode>[1]
  ) => {
    codes.checked.push({ purpose: input.purpose });
    return Promise.resolve(codes.answer);
  },
  signInAttemptWaiting: () => Promise.resolve(true),
  dropSignInAttempt: (
    _db: Parameters<typeof WebSignIn.dropSignInAttempt>[0],
    token: string
  ) => {
    codes.dropped.push(token);
    return Promise.resolve();
  },
  endWebSessionsOf: (
    _db: Parameters<typeof WebSignIn.endWebSessionsOf>[0],
    userId: string
  ) => {
    codes.ended.push(userId);
    return Promise.resolve(1);
  },
}));

vi.mock("@db/services/portal", () => ({
  callNameOf: () => Promise.resolve(state.heldName),
  setCallName: (
    _db: Parameters<typeof Portal.setCallName>[0],
    input: Parameters<typeof Portal.setCallName>[1]
  ) => {
    state.namesSet.push(input);
    return Promise.resolve(true);
  },
}));

vi.mock("@db/services/user-profile", () => ({
  readUserProfile: () => Promise.resolve({ email: state.profileEmail }),
  patchUserProfile: (
    _scope: Parameters<typeof UserProfile.patchUserProfile>[0],
    patch: Parameters<typeof UserProfile.patchUserProfile>[1]
  ) => {
    state.profilePatches.push(patch);
    return Promise.resolve(patch);
  },
}));

/** The erasure and the disconnect are the chat's own, faked at their owner (`actions`). */
vi.mock("@agent/lib/app/actions", async (original) => ({
  ...(await original<typeof AppActions>()),
  eraseFromWeb: (person: Parameters<typeof AppActions.eraseFromWeb>[0]) => {
    codes.erased.push(person.userId);
    return Promise.resolve({ ok: true });
  },
  disconnectFromApp: (
    _person: Parameters<typeof AppActions.disconnectFromApp>[0],
    provider: string
  ) => {
    codes.disconnected.push(provider);
    return Promise.resolve({
      ok: true,
      receipt: {
        provider,
        connected: true,
        deleted: [],
        vendor: codes.failing.has(provider) ? "failed" : "revoked",
        held: false,
        incomplete: [],
      },
    });
  },
}));

/** AI apps connected to our MCP server (P3, AGB-p3-5), and what a disconnect took back. */
interface AgentApps {
  grants: {
    grantId: string;
    clientName: string;
    clientHost: string;
    since: Date;
  }[];
  revoked: string[];
}
const agents = vi.hoisted((): AgentApps => ({ grants: [], revoked: [] }));
vi.mock("@db/services/oauth-grants", () => ({
  grantsOf: () => Promise.resolve(agents.grants),
  revokeGrant: (
    _db: Parameters<typeof OAuthGrants.revokeGrant>[0],
    input: { userId: string; grantId: string }
  ) => {
    agents.revoked.push(`${input.userId}:${input.grantId}`);
    return Promise.resolve(
      agents.grants.some((grant) => grant.grantId === input.grantId)
    );
  },
}));

vi.mock("@db/services/auth", () => ({
  getAuth: () =>
    Promise.resolve({
      api: {
        openWebSignIn: () => Promise.resolve({ headers: new Headers() }),
        signOut: () =>
          Promise.resolve({
            headers: new Headers({
              "set-cookie": "session_token=; Max-Age=0; Path=/",
            }),
          }),
      },
    }),
}));

vi.mock("@agent/lib/account/web", async (original) => ({
  ...(await original<typeof AccountWeb>()),
  webPersonOf: () => Promise.resolve(state.person),
  webSessionOf: () => Promise.resolve(undefined),
  numberMarketOf: () => Promise.resolve(state.numberMarket),
  sendSignInCode: (input: { purpose?: string }) => {
    codes.sent.push({ purpose: input.purpose });
    return Promise.resolve(codes.sendWorks);
  },
}));

/** The cards as `connectView` makes them, from the gate and the accounts held. */
vi.mock("@agent/lib/app/views", async (original) => ({
  ...(await original<typeof AppViews>()),
  connectView: () =>
    Promise.resolve({
      connectors: connectorProviders.map((provider) => {
        const theirs = state.accounts.filter(
          (account) => account.provider === provider
        );
        return {
          provider,
          name: controlPlane.copy.connect.providers[provider],
          status: theirs.some((account) => account.status === "active")
            ? "connected"
            : theirs.length > 0
              ? "lapsed"
              : state.connectable.has(provider)
                ? "none"
                : "notHere",
          connectable: state.connectable.has(provider),
          byKey: credentialKindOf[provider] === "key",
          accounts: theirs.map((account) => ({
            account: account.account,
            status: account.status,
            allows: "read your email when you ask",
            since: 0,
            organization: undefined,
          })),
          weekly: false,
        };
      }),
      channels: state.channels,
      mail: state.mail,
      invites: undefined,
    }),
}));

/** A route as a channel hands it to the framework: the account's read only the request. */
interface Route {
  readonly method: string;
  readonly path: string;
  handler(
    request: Request,
    args: Readonly<Record<string, never>>
  ): Promise<Response>;
}

const { default: account } = await import("@agent/channels/account");
// SAFETY: a channel's definition carries its routes as the framework reads them (the link-shape
// test parses the same `routes`), and the account's handlers read the request and nothing else.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const routes = (account as unknown as { readonly routes: readonly Route[] })
  .routes;

function route(method: string, path: string) {
  const found = routes.find(
    (each) => each.method === method && each.path === path
  );
  if (!found) throw new Error(`No ${method} ${path}`);
  return found;
}

async function call(
  method: string,
  path: string,
  body?: string,
  cookie?: string
) {
  const headers = new Headers();
  if (body !== undefined) {
    headers.set("origin", appOrigin);
    headers.set("sec-fetch-site", "same-origin");
    headers.set("content-type", "application/x-www-form-urlencoded");
  }
  if (cookie !== undefined) headers.set("cookie", cookie);
  const request = new Request(`${appOrigin}${path}`, {
    method,
    headers,
    body,
  });
  return route(method, path.split("?")[0] ?? path).handler(request, {});
}

const connect = (provider: string) =>
  call("POST", "/account/connect", `provider=${provider}`);

const where = (response: Response) => response.headers.get("location");

/** A line as the page writes it: escaped, apostrophes included. */
const shown = (text: string) => text.replaceAll("'", "&#39;");

const someone = {
  sessionId: "s1",
  sessionToken: "t1",
  userId: "u1",
  channel: "telegram",
  externalId: "42",
  subjectHash: "h1",
  market: "internal",
  opening: undefined,
  expiresAt: Date.now() + 3_600_000,
  chat: { channel: "telegram", phoneE164: "+15550104567" },
};

const keyProviders = connectorProviders.filter(
  (provider) => credentialKindOf[provider] === "key"
);
const oauthProviders = connectorProviders.filter(
  (provider) => credentialKindOf[provider] === "oauth"
);

/** Every provider the account page offers a Connect for, from its forms: Google among them. */
function offeredOn(page: string) {
  return [
    ...page.matchAll(
      /<form class="inline" method="post" action="\/account\/connect"><input type="hidden" name="provider" value="([a-z]+)"><button class="quiet" type="submit">/gu
    ),
  ].map(([, provider]) => provider);
}

beforeEach(() => {
  state.person = someone;
  state.connectable = new Set(connectorProviders);
  state.connectOrigin = "https://connect.example.test";
  state.keyOrigin = "https://keys.example.test";
  state.chatLink = undefined;
  state.accounts = [];
  state.minted = [];
  state.numberMarket = { open: false, list: false };
  state.channels = [];
  state.mail = undefined;
  state.heldName = undefined;
  state.namesSet = [];
  state.profileEmail = null;
  state.profilePatches = [];
  codes.opened = [];
  codes.sent = [];
  codes.sendWorks = true;
  codes.checked = [];
  codes.answer = { outcome: "right", userId: "u1" };
  codes.erased = [];
  codes.ended = [];
  codes.dropped = [];
  codes.disconnected = [];
  codes.failing = new Set();
});

describe("connecting from the web (WEB-1)", () => {
  it("sends a key provider with no keys address to say so, and mints nothing", async () => {
    state.keyOrigin = undefined;
    const response = await connect("linear");
    expect(response.status).toBe(303);
    expect(where(response)).toBe("/account?done=noaddress");
    expect(state.minted).toEqual([]);
  });

  it("does the same for Google on a quick tunnel, with no fixed connect address", async () => {
    state.connectOrigin = undefined;
    const response = await connect("google");
    expect(where(response)).toBe("/account?done=noaddress");
    expect(state.minted).toEqual([]);
  });

  it("goes to the connect link's page on the fixed connect address", async () => {
    const response = await connect("google");
    expect(where(response)).toBe(
      "https://connect.example.test/connect/link/token-google"
    );
    expect(state.minted).toEqual(["google"]);
  });

  it("sends a key provider to the key page on the keys address", async () => {
    const response = await connect("linear");
    expect(where(response)).toBe(
      "https://keys.example.test/connect/link/token-linear"
    );
  });

  it("says plainly that connecting needs a fixed address, in the Mini App's own words", async () => {
    const page = await (
      await call("GET", "/account?done=noaddress&provider=linear")
    ).text();
    expect(page).toContain(shown(controlPlane.copy.app.connectNoAddress));
  });

  it("mints nothing where the gate says the provider cannot be connected, and says so for that one", async () => {
    state.connectable = new Set();
    const response = await connect("google");
    expect(where(response)).toBe("/account?done=nothere&provider=google");
    expect(state.minted).toEqual([]);
  });

  it("never tells someone to try again when the gate refused: trying again changes nothing", async () => {
    const page = await (
      await call("GET", "/account?done=nothere&provider=linear")
    ).text();
    expect(page).toContain(
      shown(words(accountCopy.doneNotHere, { provider: "Linear" }))
    );
    expect(page).not.toContain(shown(accountCopy.doneFailed));
  });

  it("says nothing it cannot tie to a service: an unknown provider gets no line", async () => {
    const page = await (
      await call("GET", "/account?done=nothere&provider=nobody")
    ).text();
    expect(page).not.toContain('role="status"');
  });
});

describe("what /account offers (WEB-2)", () => {
  it("offers every service the gate allows here and has an address for, in the connectors' order, Google first as a row of the one list (ACW2)", async () => {
    const page = await (await call("GET", "/account")).text();
    expect(offeredOn(page)).toEqual([...connectorProviders]);
    expect(offeredOn(page)[0]).toBe("google");
    // No pill: every app has one button of the same kind (the founder, 2026-11-26).
    expect(page.match(/<button type="submit">/gu)).toBeNull();
    expect(page).toContain(`>${accountCopy.connectionsLabel}<`);
  });

  it("never offers a provider the gate refuses here, not even greyed", async () => {
    state.connectable = new Set(["google", "linear"]);
    const page = await (await call("GET", "/account")).text();
    expect(offeredOn(page)).toEqual(["google", "linear"]);
    for (const provider of connectorProviders) {
      if (provider === "google" || provider === "linear") continue;
      expect(page).not.toContain(`value="${provider}"`);
    }
  });

  it("drops the key providers when there is no keys address, and keeps the rest", async () => {
    state.keyOrigin = undefined;
    const page = await (await call("GET", "/account")).text();
    expect(offeredOn(page)).toEqual(oauthProviders);
    for (const provider of keyProviders) {
      expect(page).not.toContain(`value="${provider}"`);
    }
  });

  it("offers nothing at all with no fixed connect address, and says why", async () => {
    state.connectOrigin = undefined;
    state.keyOrigin = undefined;
    const page = await (await call("GET", "/account")).text();
    expect(offeredOn(page)).toEqual([]);
    expect(page).not.toContain('value="google"');
    expect(page).toContain(shown(controlPlane.copy.app.connectNoAddress));
  });

  it("never offers a provider that is connected or lapsed, Google included once it is connected", async () => {
    state.accounts = [
      { provider: "google", account: "primary", status: "active" },
      { provider: "slack", account: "primary", status: "revoked" },
    ];
    const page = await (await call("GET", "/account")).text();
    const offered = offeredOn(page);
    expect(offered).not.toContain("google");
    expect(offered).not.toContain("slack");
    expect(offered).toContain("microsoft");
    expect(page).toContain('data-state="connected"');
    expect(page.match(/<button type="submit">/gu) ?? []).toHaveLength(0);
  });

  it("says a market can connect nothing, and offers nothing, where the gate refuses every service", async () => {
    state.connectable = new Set();
    const page = await (await call("GET", "/account")).text();
    expect(offeredOn(page)).toEqual([]);
    expect(page).toContain(shown(accountCopy.notHere));
  });
});

/** The providers a lapsed row offers Reconnect for, from its forms (they carry the account). */
const reconnectedOn = (page: string) =>
  [
    ...page.matchAll(
      /name="provider" value="([a-z]+)"><input type="hidden" name="account"/gu
    ),
  ].map(([, provider]) => provider);

// A lapsed account's Reconnect posts the same connect, so it is offered on the same proof as a
// new one (the fix stage, UIV2; the cold verifier's hole 2): the gate's own word and the address.
describe("a lapsed account (UIV2)", () => {
  it("offers Reconnect where the gate allows it here and its address exists", async () => {
    state.accounts = [
      { provider: "slack", account: "primary", status: "revoked" },
      { provider: "linear", account: "primary", status: "revoked" },
    ];
    const page = await (await call("GET", "/account")).text();
    expect(reconnectedOn(page)).toEqual(["slack", "linear"]);
  });

  it("never offers Reconnect where the gate refuses it here: it says so, and offers the disconnect", async () => {
    state.connectable = new Set(["google"]);
    state.accounts = [
      { provider: "slack", account: "primary", status: "revoked" },
    ];
    const page = await (await call("GET", "/account")).text();
    expect(reconnectedOn(page)).toEqual([]);
    expect(page).not.toContain(`>${accountCopy.reconnect}<`);
    expect(page).toContain(
      shown(words(accountCopy.lapsedNotHere, { provider: "Slack" }))
    );
    expect(page).not.toContain(
      shown(words(accountCopy.lapsed, { provider: "Slack" }))
    );
    expect(page).toContain(
      'href="/account/disconnect?provider=slack&amp;account=primary"'
    );
  });

  it("never offers Reconnect for a key provider with no keys address", async () => {
    state.keyOrigin = undefined;
    state.accounts = [
      { provider: "linear", account: "primary", status: "revoked" },
      { provider: "slack", account: "primary", status: "revoked" },
    ];
    const page = await (await call("GET", "/account")).text();
    expect(reconnectedOn(page)).toEqual(["slack"]);
    expect(page).toContain(
      shown(words(accountCopy.lapsedNotHere, { provider: "Linear" }))
    );
  });
});

// The sign-in's answer for a number whose country is not open (the fix stage, UIV3; the cold
// verifier's hole 3): a list and its rollout only where the market keeps one, and nothing of the
// kind where it is held, refused, switched off or cannot be placed (ruling R6).
describe("a number whose country is not open (UIV3)", () => {
  const askFor = () =>
    call("POST", "/account/signin", "number=%2B5491123456789");

  it("offers the list, with access opening gradually, only where the market keeps one", async () => {
    state.numberMarket = { open: false, list: true };
    const page = await (await askFor()).text();
    expect(page).toContain(shown(accountCopy.notOpenListHeading));
    expect(page).toContain(shown(words(accountCopy.notOpenListBody)));
    expect(page).toContain(
      `<a class="button" href="/waitlist">${accountCopy.waitlist}`
    );
  });

  it("promises no list and no rollout where it keeps none, and links no list", async () => {
    state.numberMarket = { open: false, list: false };
    const page = await (await askFor()).text();
    expect(page).toContain(shown(accountCopy.notOpenHeading));
    expect(page).toContain(shown(words(accountCopy.notOpenBody)));
    expect(page).not.toContain("/waitlist");
    expect(page).not.toMatch(/opening gradually|the list/iu);
    expect(page).toContain(
      `<a class="button" href="/account/signin">${accountCopy.otherNumber}`
    );
  });
});

describe("the welcome (WEB-3)", () => {
  it("lands a first sign-in on the welcome only where Google can be connected", async () => {
    const response = await call("POST", "/account/code", "code=123456");
    expect(where(response)).toBe("/account/welcome");
  });

  it("lands it on the account where there is no fixed connect address", async () => {
    state.connectOrigin = undefined;
    const response = await call("POST", "/account/code", "code=123456");
    expect(where(response)).toBe("/account");
  });

  it("sends the welcome on to the account where the gate refuses Google here", async () => {
    state.connectable = new Set(["slack"]);
    const response = await call("GET", "/account/welcome");
    expect(response.status).toBe(303);
    expect(where(response)).toBe("/account");
  });

  it("sends the welcome on to the account once Google is connected", async () => {
    state.accounts = [
      { provider: "google", account: "primary", status: "active" },
    ];
    expect(where(await call("GET", "/account/welcome"))).toBe("/account");
  });

  it("shows the welcome with Connect Google where Google is offered", async () => {
    const response = await call("GET", "/account/welcome");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(accountCopy.connectGoogle);
  });
});

describe("the chat link (WEB-4)", () => {
  it("sends a signed-out browser to sign in", async () => {
    state.person = undefined;
    expect(where(await call("GET", "/account/chat"))).toBe("/account/signin");
  });

  it("sends a signed-in browser on to its own chat", async () => {
    state.chatLink = "https://t.me/example_bot";
    const response = await call("GET", "/account/chat");
    expect(response.status).toBe(303);
    expect(where(response)).toBe("https://t.me/example_bot");
  });

  it("falls back to the account when no chat link can be made", async () => {
    expect(where(await call("GET", "/account/chat"))).toBe("/account");
  });

  it("never sends a browser on to a link that is not a chat's", async () => {
    state.chatLink = "javascript:alert(1)";
    expect(where(await call("GET", "/account/chat"))).toBe("/account");
  });
});

describe("AI apps connected to our MCP server (P3, AGB-p3-5)", () => {
  const grant = {
    grantId: "0f0e0d0c-0b0a-4908-8706-050403020100",
    clientName: "Desk <Assistant>",
    clientHost: "client.example",
    since: new Date("2026-11-25T12:00:00Z"),
  };

  beforeEach(() => {
    agents.grants = [];
    agents.revoked = [];
  });

  it("shows each by its own name, escaped, beside its host, with a Disconnect", async () => {
    agents.grants = [grant];
    const page = await (await call("GET", "/account")).text();
    expect(page).toContain("Connected AI apps");
    expect(page).toContain("Desk &lt;Assistant&gt; (client.example)");
    expect(page).toContain(`name="grant" value="${grant.grantId}"`);
  });

  it("shows no group where none is connected", async () => {
    const page = await (await call("GET", "/account")).text();
    expect(page).not.toContain("Connected AI apps");
  });

  it("disconnects one of theirs only, from our own page only", async () => {
    agents.grants = [grant];
    const done = await call(
      "POST",
      "/account/agents/disconnect",
      `grant=${grant.grantId}`
    );
    expect(where(done)).toBe("/account?done=agents");
    expect(agents.revoked).toEqual([`u1:${grant.grantId}`]);
    const forged = await route("POST", "/account/agents/disconnect").handler(
      new Request(`${appOrigin}/account/agents/disconnect`, {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: `grant=${grant.grantId}`,
      }),
      {}
    );
    expect(forged.status).toBe(403);
    expect(agents.revoked).toHaveLength(1);
  });
});

describe("a sign-in an app started (P3, AGB-p3-3)", () => {
  it("goes back to the app's consent page once the code is right, and only with its cookie", async () => {
    const enter = (cookie: string) =>
      route("POST", "/account/code").handler(
        new Request(`${appOrigin}/account/code`, {
          method: "POST",
          headers: {
            origin: appOrigin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/x-www-form-urlencoded",
            cookie,
          },
          body: "code=123456",
        }),
        {}
      );
    expect(
      where(
        await enter(
          `sign_in_attempt=${"A".repeat(43)}; oauth_request=${"B".repeat(43)}`
        )
      )
    ).toBe("/oauth/consent");
    expect(where(await enter(`sign_in_attempt=${"A".repeat(43)}`))).not.toBe(
      "/oauth/consent"
    );
  });
});

/** A form posted from somewhere else: refused before anything is read or done. */
const forged = (path: string, body: string) =>
  route("POST", path).handler(
    new Request(`${appOrigin}${path}`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    }),
    {}
  );

const eraseCookie = `erase_attempt=${"T".repeat(43)}`;

describe("the one account page (ACW1 to ACW9)", () => {
  it("shows the chats that are theirs and my own address, and no chat that is off for them (ACW1)", async () => {
    state.channels = [
      { channel: "telegram", name: "Telegram", state: "here" },
      { channel: "imessage", name: "iMessage", state: "linked" },
      { channel: "whatsapp", name: "WhatsApp", state: "off" },
    ];
    state.chatLink = "https://t.me/example_bot";
    state.mail = { address: "dhruv.ua@mail.example.test", senders: [] };
    const page = await (await call("GET", "/account")).text();
    expect(page).toContain('href="/account/chat?via=telegram"');
    expect(page).toContain('href="/account/chat?via=imessage"');
    expect(page).not.toContain("via=whatsapp");
    expect(page).toContain("dhruv.ua@mail.example.test");
  });

  it("shows no chat its door cannot open (positive proof), and no address they don't have", async () => {
    state.channels = [{ channel: "telegram", name: "Telegram", state: "here" }];
    const page = await (await call("GET", "/account")).text();
    expect(page).not.toContain("/account/chat?via=");
    expect(page).not.toContain('class="address-line"');
  });

  it("opens a linked chat by its row, and never one that is not theirs (ACW1)", async () => {
    state.chatLink = "sms:+15550100000";
    state.channels = [
      { channel: "telegram", name: "Telegram", state: "here" },
      { channel: "imessage", name: "iMessage", state: "linked" },
    ];
    expect(where(await call("GET", "/account/chat?via=imessage"))).toBe(
      "sms:+15550100000"
    );
    state.channels = [
      { channel: "telegram", name: "Telegram", state: "here" },
      { channel: "imessage", name: "iMessage", state: "open" },
    ];
    expect(where(await call("GET", "/account/chat?via=imessage"))).toBe(
      "/account"
    );
  });

  it("shows the number masked, from their proven chat, and offers no way to change it here (ACW3)", async () => {
    const page = await (await call("GET", "/account")).text();
    expect(page).toContain("+1 5•• ••• 567");
    expect(page).not.toContain("+15550104567");
    expect(routes.some((each) => /phone|number/u.test(each.path))).toBe(false);
  });
});

describe("changing a detail (ACW3)", () => {
  it("keeps a name typed on our page as their own words, and says it back", async () => {
    const saved = await call(
      "POST",
      "/account/name",
      "value=%20Dhruv%20%20O%27Brien"
    );
    expect(where(saved)).toBe("/account?done=name");
    expect(state.namesSet).toEqual([
      {
        channel: "telegram",
        externalId: "42",
        name: "Dhruv O'Brien",
        source: "stated",
      },
    ]);
    state.heldName = "Dhruv O'Brien";
    const page = await (await call("GET", "/account?done=name")).text();
    expect(page).toContain(
      shown(words(accountCopy.doneName, { value: "Dhruv O'Brien" }))
    );
  });

  it("refuses what is not a name, keeps nothing, and gives it back escaped", async () => {
    const response = await call(
      "POST",
      "/account/name",
      `value=${encodeURIComponent("<a href=x>1</a>")}`
    );
    expect(response.status).toBe(400);
    expect(state.namesSet).toEqual([]);
    expect(await response.text()).toContain("&lt;a href=x&gt;");
  });

  it("keeps an email as the one the chat knows as theirs, and refuses one that is not an address", async () => {
    expect(
      where(await call("POST", "/account/email", "value=Me%40Example.com"))
    ).toBe("/account?done=email");
    expect(state.profilePatches).toEqual([{ email: "me@example.com" }]);
    const bad = await call("POST", "/account/email", "value=not-an-address");
    expect(bad.status).toBe(400);
    expect(state.profilePatches).toHaveLength(1);
  });

  it("refuses a detail posted from anywhere else, and signs out nobody's in", async () => {
    expect((await forged("/account/name", "value=Mallory")).status).toBe(403);
    expect(
      (await forged("/account/email", "value=m%40evil.example")).status
    ).toBe(403);
    expect(state.namesSet).toEqual([]);
    expect(state.profilePatches).toEqual([]);
    state.person = undefined;
    expect(where(await call("POST", "/account/name", "value=Mallory"))).toBe(
      "/account/signin"
    );
    expect(state.namesSet).toEqual([]);
  });
});

describe("disconnecting every app (ACW4)", () => {
  it("asks first, naming each app of theirs", async () => {
    state.accounts = [
      { provider: "google", account: "primary", status: "active" },
      { provider: "slack", account: "primary", status: "active" },
    ];
    const page = await (await call("GET", "/account/disconnect-all")).text();
    expect(page).toContain("Google and Slack");
    expect(page).toContain('action="/account/disconnect-all"');
    expect(codes.disconnected).toEqual([]);
  });

  it("disconnects and deletes each by the chat's own path, and says so whole", async () => {
    state.accounts = [
      { provider: "google", account: "primary", status: "active" },
      { provider: "slack", account: "primary", status: "revoked" },
    ];
    const done = await call("POST", "/account/disconnect-all", "");
    expect(where(done)).toBe("/account?done=all");
    expect(codes.disconnected).toEqual(["google", "slack"]);
    const page = await (await call("GET", "/account?done=all")).text();
    expect(page).toContain(shown(accountCopy.doneAll));
  });

  it("never says deleted for one that did not finish: it names it", async () => {
    state.accounts = [
      { provider: "google", account: "primary", status: "active" },
      { provider: "slack", account: "primary", status: "active" },
    ];
    codes.failing = new Set(["slack"]);
    const done = await call("POST", "/account/disconnect-all", "");
    const location = where(done) ?? "";
    expect(location).toContain("done=partly-disconnected");
    const page = await (await call("GET", location)).text();
    expect(page).toContain(
      shown(words(accountCopy.doneAllPartial, { names: "Slack" }))
    );
    expect(page).not.toContain(shown(accountCopy.doneAll));
  });

  it("does nothing from anywhere else", async () => {
    state.accounts = [
      { provider: "google", account: "primary", status: "active" },
    ];
    expect((await forged("/account/disconnect-all", "")).status).toBe(403);
    expect(codes.disconnected).toEqual([]);
  });
});

describe("deleting the account (ACW5)", () => {
  it("asks, naming what goes, and deletes nothing on the way", async () => {
    const page = await (await call("GET", "/account/delete")).text();
    expect(page).toContain(shown(accountCopy.deleteBody));
    expect(codes.opened).toEqual([]);
    expect(codes.erased).toEqual([]);
  });

  it("sends a code for deleting, not for signing in, to their own chat, held in this browser alone", async () => {
    const response = await call("POST", "/account/delete", "");
    expect(where(response)).toBe("/account/delete/code");
    expect(codes.opened).toEqual([{ userId: "u1", purpose: "erase" }]);
    expect(codes.sent).toEqual([{ purpose: "erase" }]);
    expect(response.headers.get("set-cookie")).toMatch(
      /^erase_attempt=T{43}; Path=\/account\/delete; Max-Age=600; HttpOnly; SameSite=Strict/u
    );
    expect(codes.erased).toEqual([]);
  });

  it("keeps nothing and says to ask in chat where the code cannot reach their chat", async () => {
    codes.sendWorks = false;
    const response = await call("POST", "/account/delete", "");
    expect(response.status).toBe(409);
    expect(codes.dropped).toEqual(["T".repeat(43)]);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("with the right code for deleting, starts the chat's erasure, ends every web session, and says it began", async () => {
    const response = await call(
      "POST",
      "/account/delete/code",
      "code=123%20456",
      eraseCookie
    );
    expect(codes.checked).toEqual([{ purpose: "erase" }]);
    expect(codes.erased).toEqual(["u1"]);
    expect(codes.ended).toEqual(["u1"]);
    const page = await response.text();
    expect(page).toContain(shown(accountCopy.deletedHeading));
    const cookies = response.headers.getSetCookie().join("\n");
    expect(cookies).toContain(
      "erase_attempt=; Path=/account/delete; Max-Age=0"
    );
    expect(cookies).toContain("session_token=; Max-Age=0");
  });

  it("deletes nothing on a wrong code, a used one, or one that opens someone else's account", async () => {
    codes.answer = { outcome: "wrong", left: 3 };
    const wrong = await call(
      "POST",
      "/account/delete/code",
      "code=000000",
      eraseCookie
    );
    expect(wrong.status).toBe(400);
    codes.answer = { outcome: "gone" };
    expect(
      (await call("POST", "/account/delete/code", "code=000000", eraseCookie))
        .status
    ).toBe(410);
    codes.answer = { outcome: "locked" };
    expect(
      (await call("POST", "/account/delete/code", "code=000000", eraseCookie))
        .status
    ).toBe(429);
    codes.answer = { outcome: "right", userId: "someone-else" };
    expect(
      (await call("POST", "/account/delete/code", "code=123456", eraseCookie))
        .status
    ).toBe(410);
    expect(codes.erased).toEqual([]);
    expect(codes.ended).toEqual([]);
  });

  it("deletes nothing from anywhere else, nor for a browser signed in as nobody", async () => {
    expect((await forged("/account/delete", "")).status).toBe(403);
    expect((await forged("/account/delete/code", "code=123456")).status).toBe(
      403
    );
    state.person = undefined;
    expect(
      where(
        await call("POST", "/account/delete/code", "code=123456", eraseCookie)
      )
    ).toBe("/account/signin");
    expect(codes.opened).toEqual([]);
    expect(codes.erased).toEqual([]);
  });
});
