/**
 * The web's People and Invites (WD5 to WD7): each page needs a signed-in person and carries the dock
 * with its own place marked; every form is refused from another origin; Accept and Not now go
 * through the chat card's own taps, an agent's request is only declined here, a new link replaces
 * the old, Pause takes the agent address off and Turn on makes a new one, each only where its switch
 * is on; and Invites shows a founder's link and count, and anyone else why there is none. The
 * owning boundaries are faked: the session, the switches, the stores and the chat's taps.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { placesCopy } from "@config/copy";
import { webPlaces } from "@config/settings";
import type * as Decide from "@core/control-plane/decide";
import type * as Ladder from "@core/compliance/ladder";
import type * as Origin from "@shared/environment/origin";
import type * as AgentPeers from "@db/services/agent-peers";
import type * as PersonalLinks from "@db/services/personal-links";

interface State {
  person: object | undefined;
  features: Set<string>;
  standing: string;
  founder: boolean;
  used: number;
  web: string | undefined;
  calls: string[];
}

const state = vi.hoisted((): State => ({
  person: undefined,
  features: new Set(),
  standing: "internal",
  founder: false,
  used: 0,
  web: undefined,
  calls: [],
}));

const appOrigin = "https://app.example.test";
const webOrigin = "https://web.example.test";

vi.mock("@db", () => ({ db: {} }));

vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: () => Promise.resolve(true),
}));

vi.mock("@shared/environment/origin", async (original) => ({
  ...(await original<typeof Origin>()),
  applicationOrigin: () => appOrigin,
  publicWebOrigin: () => state.web,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => Promise.resolve({ plane: controlPlane, signoffs: [] }),
    },
  },
  ledgerKeyring: () => undefined,
}));

vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      reachLink: () => Promise.resolve("https://t.me/example_bot"),
    }),
}));

vi.mock("@core/control-plane/decide", async (original) => ({
  ...(await original<typeof Decide>()),
  featureOnIn: (
    _plane: Parameters<typeof Decide.featureOnIn>[0],
    _market: string,
    feature: string
  ) => state.features.has(feature),
  ownEntry: () => ({ channels: { telegram: { enabled: true } } }),
}));

vi.mock("@core/compliance/ladder", async (original) => ({
  ...(await original<typeof Ladder>()),
  marketStanding: () => ({ status: state.standing }),
}));

vi.mock("@agent/lib/account/web", () => ({
  webPersonOf: () => Promise.resolve(state.person),
}));

vi.mock("@agent/lib/founders", () => ({
  isFounderAccount: () => Promise.resolve(state.founder),
}));

vi.mock("@agent/lib/circles/people", () => ({
  requestsFor: () =>
    Promise.resolve([{ id: "0123456789ab", from: "Dhruv <b>" }]),
  answerFromWeb: (input: { id: string; answer: string }) => {
    state.calls.push(`tap:${input.id}:${input.answer}`);
    return Promise.resolve(input.answer === "yes" ? "accepted" : "not_now");
  },
}));

vi.mock("@db/services/agent-peers", () => ({
  requestsOf: () =>
    Promise.resolve([
      {
        taskId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
        peerOrigin: "https://agents.peer.example",
      },
    ]),
  handleOf: () => Promise.resolve({ handle: "h" }),
  answerRequest: (
    _db: Parameters<typeof AgentPeers.answerRequest>[0],
    input: { taskId: string; reply?: string }
  ) => {
    state.calls.push(`decline:${input.taskId}:${String(input.reply)}`);
    return Promise.resolve({ via: undefined });
  },
  turnHandleOff: () => {
    state.calls.push("handle:off");
    return Promise.resolve(true);
  },
  turnHandleOn: () => {
    state.calls.push("handle:on");
    return Promise.resolve("h");
  },
}));

vi.mock("@db/services/circles", () => ({
  linksOf: () => Promise.resolve([{ called: "Mum" }]),
}));

// Their own people handle, which a first request may have given them in passing (PX18).
vi.mock("@db/services/people", () => ({
  atNameOf: () => Promise.resolve({ name: "yash.a" }),
}));

vi.mock("@db/services/personal-links", () => ({
  ensurePersonalLink: (
    _db: Parameters<typeof PersonalLinks.ensurePersonalLink>[0],
    input: { kind: string }
  ) =>
    Promise.resolve(
      input.kind === "invite" ? "inv-abcdefghjkmn" : "pc-abcdefghjkmn"
    ),
  renewPersonalLink: (
    _db: Parameters<typeof PersonalLinks.renewPersonalLink>[0],
    input: { kind: string }
  ) => {
    state.calls.push(`renew:${input.kind}`);
    return Promise.resolve("pc-nmkjhgfedcba");
  },
}));

vi.mock("@db/services/beta", () => ({
  invitesUsedBy: () => Promise.resolve(state.used),
  grantFromInviteLink: () => Promise.resolve({ refused: "beta.none_left" }),
}));

interface Route {
  readonly method: string;
  readonly path: string;
  handler(
    request: Request,
    args: Readonly<Record<string, never>>
  ): Promise<Response>;
}

const { default: places } = await import("@agent/channels/places");
// SAFETY: a channel's definition carries its routes as the framework reads them, and these
// handlers read the request and nothing else.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const routes = (places as unknown as { readonly routes: readonly Route[] })
  .routes;

async function call(
  method: string,
  path: string,
  body?: string,
  from = appOrigin
) {
  const found = routes.find(
    (each) => each.method === method && each.path === path.split("?")[0]
  );
  if (!found) throw new Error(`No ${method} ${path}`);
  const request = new Request(`${appOrigin}${path}`, {
    method,
    headers:
      body === undefined
        ? {}
        : {
            origin: from,
            "sec-fetch-site": from === appOrigin ? "same-origin" : "cross-site",
            "content-type": "application/x-www-form-urlencoded",
          },
    body,
  });
  return found.handler(request, {});
}

const someone = {
  sessionId: "s1",
  sessionToken: "t1",
  userId: "u1",
  channel: "telegram",
  externalId: "42",
  subjectHash: "a".repeat(32),
  market: "au",
  opening: undefined,
  expiresAt: Date.now() + 3_600_000,
  chat: { channel: "telegram", phoneE164: "+61491570006" },
};

const marked = (page: string) =>
  /<a href="(?<href>[^"]+)" title="[^"]+" aria-current="page">/u.exec(page)
    ?.groups?.href;

beforeEach(() => {
  state.person = someone;
  state.features = new Set(["peopleMessaging", "a2aInbound"]);
  state.standing = "internal";
  state.founder = false;
  state.used = 0;
  state.web = webOrigin;
  state.calls = [];
});

describe("every place needs someone signed in", () => {
  it("sends a browser with no confirmed session to sign in, and does nothing", async () => {
    state.person = undefined;
    for (const [method, path, body] of [
      ["GET", "/account/people", undefined],
      ["GET", "/account/invites", undefined],
      [
        "POST",
        "/account/people/answer",
        "kind=person&id=0123456789ab&answer=yes",
      ],
      ["POST", "/account/people/agents", "to=off"],
      ["POST", "/account/people/link", ""],
      ["POST", "/account/invites/link", ""],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each route in turn.
      const response = await call(method, path, body);
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/account/signin");
    }
    expect(state.calls).toEqual([]);
  });

  it("refuses every form posted from another origin, before anything moves", async () => {
    for (const path of [
      "/account/people/answer",
      "/account/people/agents",
      "/account/people/link",
      "/account/invites/link",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each route in turn.
      const response = await call(
        "POST",
        path,
        "kind=person&id=0123456789ab&answer=yes&to=off",
        "https://evil.example"
      );
      expect(response.status).toBe(403);
    }
    expect(state.calls).toEqual([]);
  });
});

describe("People", () => {
  it("lists requests, trusted people, the link to connect and agent to agent, with People marked in the dock", async () => {
    const response = await call("GET", "/account/people");
    const page = await response.text();
    expect(response.status).toBe(200);
    expect(marked(page)).toBe("/account/people");
    // What a person is called is written as text, never as markup.
    expect(page).toContain("Dhruv &lt;b&gt;");
    expect(page).not.toContain("Dhruv <b>");
    expect(page).toContain(
      '<input type="hidden" name="kind" value="person"><input type="hidden" name="id" value="0123456789ab"><input type="hidden" name="answer" value="yes">'
    );
    // An agent's request is named by its address alone, and only declined here.
    expect(page).toContain("agents.peer.example");
    expect(page).toContain("Mum");
    expect(page).toContain(
      'value="https://t.me/example_bot?start=pc-abcdefghjkmn"'
    );
    expect(page).toContain(placesCopy.people.pause);
    // Their own handle, so one given with their first request is found again (PX18).
    expect(page).toContain('<p class="name" id="own-handle">@yash.a</p>');
    expect(page).toContain(
      placesCopy.people.handleLine
        .replaceAll("{{handle}}", "@yash.a")
        .replaceAll('"', "&quot;")
    );
    // The one script is allowed by its hash and nothing else.
    expect(response.headers.get("content-security-policy")).toMatch(
      /script-src 'sha256-[A-Za-z0-9+/=]+';/u
    );
  });

  it("accepts and says not now through the chat card's own taps", async () => {
    const yes = await call(
      "POST",
      "/account/people/answer",
      "kind=person&id=0123456789ab&answer=yes"
    );
    expect(yes.headers.get("location")).toBe("/account/people?done=accepted");
    const no = await call(
      "POST",
      "/account/people/answer",
      "kind=person&id=0123456789ab&answer=no"
    );
    expect(no.headers.get("location")).toBe("/account/people?done=not_now");
    expect(state.calls).toEqual([
      "tap:0123456789ab:yes",
      "tap:0123456789ab:no",
    ]);
  });

  it("declines an agent's request with no words, and never answers one here", async () => {
    const task = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    await call(
      "POST",
      "/account/people/answer",
      `kind=agent&id=${task}&answer=yes`
    );
    const declined = await call(
      "POST",
      "/account/people/answer",
      `kind=agent&id=${task}&answer=no`
    );
    expect(declined.headers.get("location")).toBe(
      "/account/people?done=declined"
    );
    expect(state.calls).toEqual([`decline:${task}:undefined`]);
  });

  it("moves nothing where people messaging or agent to agent is off for them", async () => {
    state.features = new Set();
    await call(
      "POST",
      "/account/people/answer",
      "kind=person&id=0123456789ab&answer=yes"
    );
    await call("POST", "/account/people/agents", "to=off");
    await call("POST", "/account/people/link", "");
    expect(state.calls).toEqual([]);
    const page = await (await call("GET", "/account/people")).text();
    expect(page).toContain(
      placesCopy.people.peopleOff.replaceAll("'", "&#39;")
    );
    expect(page).toContain(
      placesCopy.people.agentsNotHere.replaceAll("'", "&#39;")
    );
    expect(page).not.toContain("pc-");
    expect(page).not.toContain("own-handle");
  });

  it("pauses agent to agent by taking the address off, and turns it on again with a new one", async () => {
    const paused = await call("POST", "/account/people/agents", "to=off");
    expect(paused.headers.get("location")).toBe("/account/people?done=paused");
    const on = await call("POST", "/account/people/agents", "to=on");
    expect(on.headers.get("location")).toBe("/account/people?done=on");
    await call("POST", "/account/people/agents", "to=maybe");
    expect(state.calls).toEqual(["handle:off", "handle:on"]);
  });

  it("shows the code beside the Telegram link, for a person who chats on another app (WD16)", async () => {
    const page = await (await call("GET", "/account/people")).text();
    // The link says it opens in Telegram; the code is there in full, with its own line, for a
    // chat app that has no start links, where it is sent as a message.
    expect(page).toContain(
      placesCopy.people.linkLine
        .replaceAll("{{name}}", controlPlane.product.name)
        .replaceAll("'", "&#39;")
    );
    expect(page).toContain(
      placesCopy.people.codeAlso
        .replaceAll("{{name}}", controlPlane.product.name)
        .replaceAll("'", "&#39;")
    );
    expect(page).toMatch(
      /<input id="connect-code" type="text" readonly value="pc-abcdefghjkmn"/u
    );
    expect(page).toContain('data-copy="connect-code"');
  });

  it("makes a new link to connect on asking", async () => {
    const response = await call("POST", "/account/people/link", "");
    expect(response.headers.get("location")).toBe("/account/people?done=link");
    expect(state.calls).toEqual(["renew:connect"]);
  });
});

describe("Invites", () => {
  it("gives a founder their link and its count, with Invites marked in the dock", async () => {
    state.founder = true;
    state.used = 3;
    const page = await (await call("GET", "/account/invites")).text();
    expect(marked(page)).toBe("/account/invites");
    // On the sign-up page's public address, never the app's own (LK6).
    expect(page).toContain(`value="${webOrigin}/i/inv-abcdefghjkmn"`);
    // The count is one quiet line of the places left, never a big number over a bar (WD14).
    expect(page).toContain(
      placesCopy.invites.count
        .replace("{{left}}", String(webPlaces.invitesEach - 3))
        .replace("{{each}}", String(webPlaces.invitesEach))
    );
    expect(page).not.toContain('class="meter"');
    expect(page).not.toContain("<strong>3/");
    expect(page).toContain(placesCopy.invites.share);
  });

  it("makes a founder a new link on asking, the old one stopping, and nobody else (WD18)", async () => {
    state.founder = true;
    const page = await (await call("GET", "/account/invites")).text();
    expect(page).toContain('action="/account/invites/link"');
    expect(page).toContain(placesCopy.invites.newLink);
    const made = await call("POST", "/account/invites/link", "");
    expect(made.status).toBe(303);
    expect(made.headers.get("location")).toBe("/account/invites?done=link");
    expect(state.calls).toEqual(["renew:invite"]);
    const told = await (await call("GET", "/account/invites?done=link")).text();
    expect(told).toContain(placesCopy.invites.linkNew.replaceAll("'", "&#39;"));
    // A tester has no link to make new: nothing moves.
    state.founder = false;
    state.calls = [];
    const refusedTester = await call("POST", "/account/invites/link", "");
    expect(refusedTester.headers.get("location")).toBe("/account/invites");
    expect(state.calls).toEqual([]);
  });

  it("shows no link once every invite is used", async () => {
    state.founder = true;
    state.used = webPlaces.invitesEach;
    const page = await (await call("GET", "/account/invites")).text();
    expect(page).not.toContain("/i/inv-");
  });

  it("gives a tester no link, and says why: the founders pick every tester (FD2)", async () => {
    const page = await (await call("GET", "/account/invites")).text();
    expect(page).not.toContain("/i/");
    expect(page).toContain(placesCopy.invites.closed.replaceAll("'", "&#39;"));
    expect(marked(page)).toBe("/account/invites");
  });

  it("gives a founder no link while the sign-up page has no public address", async () => {
    state.founder = true;
    state.web = undefined;
    const page = await (await call("GET", "/account/invites")).text();
    expect(page).not.toContain("/i/");
    expect(page).toContain(
      placesCopy.invites.noAddress.replaceAll("'", "&#39;")
    );
  });

  it("gives a founder no link where their own market takes no testers", async () => {
    state.founder = true;
    state.standing = "waitlist";
    const page = await (await call("GET", "/account/invites")).text();
    expect(page).not.toContain("/i/");
    expect(page).toContain(placesCopy.invites.notHere.replaceAll("'", "&#39;"));
  });
});

describe("our own words and look (WD14)", () => {
  it("show Invites' count as one line, and keep orange to the dock's dot (the One Orange Rule)", async () => {
    state.founder = true;
    state.used = 1;
    const response = await call("GET", "/account/invites");
    const page = (await response.text()).toLowerCase();
    // No bar filling in orange under a big number, and no orange dot in a heading's state.
    expect(page).not.toMatch(/class="(?:meter|count)"|\.meter\b/u);
    expect(page).not.toMatch(/\.state\.on::before\{[^}]*var\(--orange\)/u);
  });
});
