/**
 * Another app, from link to deletion (the apps round, CMCMPCONN1 to CMCMPCONN7), on real SQL
 * (PGlite with the tree's migrations) and the real routes' handlers. The connection service is
 * faked at its port, the boundary the composition hands the agent: every call is recorded, and a
 * test can make the service refuse or fail. The adapter's own wire is cmpad's contract test, on
 * the fake HTTP server. Made-up people and apps only; no key below is real (each is built at run
 * time).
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
import controlPlane from "@config/control-plane";
import { storedIndex, storedToolkit } from "@adapters/apps/composio/stored";
import { madeUpSnapshot } from "@tests/helpers/made-up-catalogue";
import { appCatalogue } from "@config/settings";
import type { ControlPlane } from "@core/control-plane/types";
import type {
  AppAccountRef,
  AppAction,
  AppCatalogPort,
  AppEntry,
  AppKeyField,
} from "@core/ports/apps";
import { PortError } from "@core/ports/common";
import { resumeNote } from "@core/turn/resume";
import type { ResumeAfterCode } from "@core/turn/resume";
import type { TelemetryFields } from "@core/ports/telemetry";
import { appConnections } from "@db/schema/app-connections";
import { linkConfirmations } from "@db/schema/confirmations";
import type * as Origin from "@shared/environment/origin";
import { applyTreeSchema, seedPerson } from "../../../helpers/living-world";
import { seedPrompts } from "../../../helpers/prompts";

const pglite = new PGlite();
const testDb = drizzle(pglite);

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));

type Status = ControlPlane["markets"][string]["status"];

/** What a call to the service carried: one of its requests, as the port types them. */
type Detail =
  | AppAccountRef
  | Parameters<AppCatalogPort["startConnect"]>[0]
  | Parameters<AppCatalogPort["connectWithKey"]>[0]
  | Parameters<AppCatalogPort["completeConnect"]>[0]
  | Parameters<AppCatalogPort["forgetOwner"]>[0]
  | Parameters<AppCatalogPort["keyFields"]>[0]
  | Parameters<AppCatalogPort["connectWays"]>[0];

/** What the service holds, and how it answers, set per test. */
interface Service {
  calls: { readonly method: string; readonly detail?: Detail }[];
  catalogue: AppEntry[];
  fields: AppKeyField[];
  /** The service's own accounts, by id: whose and which app. */
  accounts: Map<string, { owner: string; app: string }>;
  next: number;
  /** Every account the service was asked to delete. */
  deleted: AppAccountRef[];
  /** Make `disconnect` throw, as an unanswered delete does. */
  deleteFails: boolean;
  revoke: "revoked" | "unsupported" | "failed";
  /** Make `completeConnect` hand back this account id instead of the one it made. */
  completeAs: string | undefined;
  refuse: boolean;
  /** What our rows said when the service was asked to delete an account. */
  stateAtDelete: string[];
  connectable: Set<string>;
  status: Status;
  /**
   * The ways the service has set up and enabled, by app (SXSF-13); an app not here has every way
   * its entry lists.
   */
  enabled: Map<string, readonly AppEntry["connect"][number][]>;
  /** The service cannot say which ways it has set up: its answer fails (step F's cold check). */
  waysFail: boolean;
  /** A read that names nobody is refused, as the gate at `internal` refuses one (FIXAPPS1). */
  namesSomeone: boolean;
  /** As the real gate at `internal`: a list asked for nobody is refused (OLK8). */
  listNeedsSubject: boolean;
  /** The actions the catalogue offers here, by app (OLK13); none where an app is not named. */
  offered: Map<string, readonly string[]>;
  /** Every count written to telemetry, as the hub took it (OLK23). */
  metrics: {
    readonly name: string;
    readonly value: number;
    readonly labels: TelemetryFields | undefined;
  }[];
}

const service = vi.hoisted(() => {
  const made: Service = {
    calls: [],
    catalogue: [],
    fields: [],
    accounts: new Map(),
    next: 0,
    deleted: [],
    deleteFails: false,
    revoke: "revoked",
    completeAs: undefined,
    refuse: false,
    stateAtDelete: [],
    connectable: new Set(),
    status: "internal",
    enabled: new Map(),
    waysFail: false,
    namesSomeone: false,
    listNeedsSubject: false,
    offered: new Map(),
    metrics: [],
  };
  return made;
});

vi.mock("@shared/environment/origin", async (original) => ({
  ...(await original<typeof Origin>()),
  publicConnectOrigin: () => "https://connect.example.test",
  publicKeyOrigin: () => "https://keys.example.test",
}));

vi.mock("@compose/door", () => ({
  openDoor: () => Promise.reject(new Error("no door in this test")),
}));

/** The fake service at its port: records every call, holds accounts, answers as set above. */
function fakePort(): AppCatalogPort {
  const record = (method: string, detail?: Detail) => {
    service.calls.push({ method, detail });
    if (service.refuse) {
      throw new PortError("apps.policy_refused", "Refused here.");
    }
  };
  return {
    listApps: (ctl) => {
      record("listApps", undefined);
      if (service.namesSomeone && ctl.correlationHash === undefined) {
        return Promise.reject(
          new PortError("apps.policy_refused", "Nobody named.")
        );
      }
      if (service.listNeedsSubject && ctl.correlationHash === undefined) {
        return Promise.reject(
          new PortError("market.internal", "Asked for nobody.")
        );
      }
      return Promise.resolve(service.catalogue);
    },
    actionsOf: ({ app }) =>
      Promise.resolve(
        (service.offered.get(app) ?? []).map((action): AppAction => ({
          app,
          action,
          version: "20261116_01",
          name: action,
          summary: "",
          kind:
            action.includes("SEND") || action.includes("POST")
              ? "write"
              : "read",
          argumentKeys: [],
          identifierArgs: [],
          identifierOutputs: [],
          schemaHash: "h".repeat(64),
          returnsFile: false,
        }))
      ),
    describe: () => Promise.reject(new Error("not in this test")),
    keyFields: (request) => {
      record("keyFields", request);
      return Promise.resolve(service.fields);
    },
    connectWays: (request) => {
      record("connectWays", request);
      if (service.waysFail) {
        return Promise.reject(new PortError("apps.unavailable", "No answer."));
      }
      return Promise.resolve(
        service.catalogue.flatMap((entry) =>
          request.apps.includes(entry.app)
            ? [
                {
                  app: entry.app,
                  ways: service.enabled.get(entry.app) ?? entry.connect,
                },
              ]
            : []
        )
      );
    },
    startConnect: (request) => {
      record("startConnect", request);
      service.next += 1;
      const accountId = `ca_${String(service.next)}`;
      service.accounts.set(accountId, request);
      return Promise.resolve({
        url: `https://vendor.example.test/consent/${accountId}`,
        accountId,
        expiresAt: Date.now() + 600_000,
      });
    },
    connectWithKey: (request) => {
      record("connectWithKey", request);
      service.next += 1;
      const accountId = `ca_${String(service.next)}`;
      service.accounts.set(accountId, request);
      return Promise.resolve({ accountId });
    },
    completeConnect: (request, ctl) => {
      record("completeConnect", request);
      completeCtls.push(ctl);
      const [id, held] =
        [...service.accounts].find(([, one]) => one.owner === request.owner) ??
        [];
      if (!id || !held) throw new PortError("apps.owner_mismatch", "No.");
      return Promise.resolve({
        accountId: service.completeAs ?? id,
        app: held.app,
      });
    },
    shownAs: () => Promise.resolve("Sam at Example"),
    run: () => Promise.reject(new Error("not in this test")),
    disconnect: async (request: AppAccountRef) => {
      record("disconnect", request);
      service.deleted.push(request);
      const rows = await testDb.select().from(appConnections);
      service.stateAtDelete.push(...rows.map((row) => row.state));
      if (service.deleteFails) {
        throw new PortError("apps.unavailable", "No answer.");
      }
      service.accounts.delete(request.accountId);
      return { revoke: service.revoke };
    },
    forgetOwner: (request) => {
      record("forgetOwner", request);
      if (service.deleteFails) {
        return Promise.resolve({ deleted: 0, failed: 1 });
      }
      const theirs = [...service.accounts].filter(
        ([, one]) => one.owner === request.owner
      );
      for (const [id] of theirs) service.accounts.delete(id);
      return Promise.resolve({ deleted: theirs.length, failed: 0 });
    },
    retentionProof: () => Promise.resolve({ proven: true }),
  };
}

/** The gate context each `completeConnect` was asked under: it must name the person (FIXAPPS1). */
const completeCtls: { readonly correlationHash?: string }[] = [];
const port = fakePort();

function planeAt(status: Status): ControlPlane {
  const us = controlPlane.markets.us;
  if (!us) throw new Error("No market us.");
  return {
    ...controlPlane,
    markets: { ...controlPlane.markets, us: { ...us, status } },
  };
}

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => Promise.resolve({ plane: planeAt(service.status) }),
    },
    stackFor: () => ({
      apps: port,
      connectable: (provider: string) =>
        Promise.resolve(service.connectable.has(provider)),
    }),
    ledger: {
      record: () => Promise.resolve(),
      require: () => Promise.resolve(),
    },
    telemetry: {
      metric: (name: string, value: number, labels?: TelemetryFields) => {
        service.metrics.push({ name, value, labels });
      },
    },
  },
}));

const connect = await import("@agent/lib/apps/connection/connect");
const disconnect = await import("@agent/lib/apps/connection/disconnect");
const { appOwnerRefOf } = await import("@agent/lib/apps/connection/owner");
const { answerLinkCode } = await import("@agent/lib/messaging/link-codes");
const rows = await import("@db/services/app-connections");

const airtable: AppEntry = {
  app: "airtable",
  name: "Airtable",
  connect: ["key"],
};
/** An app we have our own adapter for, offered through the catalogue only at internal while ours is unavailable (CMB10). */
const hubspot: AppEntry = {
  app: "hubspot",
  name: "HubSpot",
  connect: ["oauth-managed"],
  ours: "hubspot",
};

let person = { userId: "", market: "us", subjectHash: "" };
let chat = 9000;

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  service.calls = [];
  completeCtls.length = 0;
  service.catalogue = [airtable, hubspot];
  service.fields = [
    {
      name: "api_key",
      label: "Personal access token",
      secret: true,
      required: true,
    },
  ];
  service.accounts.clear();
  service.next = 0;
  service.deleted = [];
  service.deleteFails = false;
  service.revoke = "revoked";
  service.completeAs = undefined;
  service.refuse = false;
  service.stateAtDelete = [];
  service.connectable = new Set();
  service.status = "internal";
  service.enabled = new Map();
  service.waysFail = false;
  service.namesSomeone = false;
  service.listNeedsSubject = false;
  service.offered = new Map();
  service.metrics = [];
  // Each test starts with no account at the service and no row here: the sweep reads every row.
  await testDb.delete(appConnections);
  await testDb.delete(linkConfirmations);
  chat += 1;
  const seeded = await seedPerson(testDb, { chat, disclosedAt: new Date() });
  person = {
    userId: seeded.userId,
    market: "us",
    subjectHash: `subject-${String(chat)}`,
  };
});

const tokenOf = (url: string) => url.split("/").at(-1) ?? "";
const called = (method: string) =>
  service.calls.filter((call) => call.method === method);
const theirRows = () =>
  testDb
    .select()
    .from(appConnections)
    .where(eq(appConnections.userId, person.userId));

/** The code a code page shows, as "LINK 123 456", read back from the page's words. */
async function codeOn(response: Response) {
  const html = await response.text();
  const found = /LINK (\d{3}) (\d{3})/u.exec(html);
  if (!found) throw new Error("No code on the page.");
  return `LINK ${found[1] ?? ""}${found[2] ?? ""}`;
}

/** A link for an app signed in at its vendor, pressed, and the browser's cookie. */
async function pressOAuth() {
  const minted = await connect.mintAppLink(person, "hubspot");
  if (!minted.ok) throw new Error(`Not minted: ${minted.reason}`);
  const pressed = await connect.openAppLink(tokenOf(minted.url));
  const cookie = (pressed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { pressed, cookie };
}

function returned(cookie: string | undefined, sessionUri = "sess_abc") {
  return new Request(
    `https://connect.example.test/connect/apps/verify?session_uri=${sessionUri}`,
    { headers: cookie === undefined ? {} : { cookie } }
  );
}

/**
 * The words the turn that waited runs again on, as the deployed seeds word its resume
 * (`note/resume.*`, PRG163): the answer carries the resume itself, and its words are made where the
 * turn reads it (the registry release's second merge with v0.33.20, PRG312).
 */
function resumeWords(
  answer: { readonly resume?: ResumeAfterCode | undefined } | undefined
) {
  return answer?.resume === undefined
    ? undefined
    : resumeNote(seedPrompts, answer.resume).text;
}
describe("connecting an app signed in at its vendor", () => {
  it("goes link, press, verify with the cookie, held, code from the chat, then active", async () => {
    const minted = await connect.mintAppLink(person, "hubspot");
    expect(minted.ok).toBe(true);
    if (!minted.ok) return;
    // The link's GET is inert: a preview reads it and nothing is made at the service.
    const shown = await connect.showAppLink(tokenOf(minted.url));
    expect(shown.status).toBe(200);
    expect(called("startConnect")).toHaveLength(0);
    const pressed = await connect.openAppLink(tokenOf(minted.url));
    expect(pressed.status).toBe(303);
    expect(pressed.headers.get("location")).toMatch(
      /^https:\/\/vendor\.example\.test\//u
    );
    const setCookie = pressed.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/HttpOnly/u);
    expect(setCookie).toMatch(/SameSite=Lax/u);
    expect(setCookie).toMatch(/Path=\/connect\/apps/u);
    // The service knows them by the opaque owner id alone.
    expect(called("startConnect")[0]?.detail).toEqual({
      owner: appOwnerRefOf(person.userId),
      app: "hubspot",
    });
    expect((await theirRows())[0]?.state).toBe("held");
    expect(
      await rows.activeAppAccount(person.userId, "hubspot")
    ).toBeUndefined();

    const cookie = setCookie.split(";")[0] ?? "";
    const verified = await connect.verifyAppReturn(returned(cookie));
    expect(verified.status).toBe(200);
    expect(called("completeConnect")[0]?.detail).toEqual({
      owner: appOwnerRefOf(person.userId),
      sessionUri: "sess_abc",
    });
    const code = await codeOn(verified);
    // Still held until the code arrives in the owner's own chat.
    expect(
      await rows.activeAppAccount(person.userId, "hubspot")
    ).toBeUndefined();
    const answer = await answerLinkCode({
      userId: person.userId,
      ownWords: code,
      now: new Date(),
    });
    expect(answer?.said).toContain("HubSpot is connected");
    expect(answer?.said).not.toMatch(/composio/iu);
    const active = await rows.activeAppAccount(person.userId, "hubspot");
    expect(active?.accountId).toBe("ca_1");
    // The code's own row went with it.
    expect(await testDb.select().from(linkConfirmations)).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({ kind: "app", userId: person.userId }),
      ])
    );
  });

  it("finishes nothing for a return with no cookie, someone else's cookie, or a cookie used once already", async () => {
    const { cookie } = await pressOAuth();
    const answers = await Promise.all(
      [undefined, `app_connect=${"A".repeat(43)}`].map((tried) =>
        connect.verifyAppReturn(returned(tried))
      )
    );
    expect(answers.map((answer) => answer.status)).toEqual([410, 410]);
    expect(called("completeConnect")).toHaveLength(0);
    expect((await theirRows())[0]?.state).toBe("held");
    // The right cookie works once; a second return with it finds nothing.
    expect((await connect.verifyAppReturn(returned(cookie))).status).toBe(200);
    expect((await connect.verifyAppReturn(returned(cookie))).status).toBe(410);
    expect(called("completeConnect")).toHaveLength(1);
  });

  it("finishes the sign-in as the person who started it, so a gate that opens only to them lets it through", async () => {
    const { cookie } = await pressOAuth();
    expect((await connect.verifyAppReturn(returned(cookie))).status).toBe(200);
    expect(completeCtls.map((ctl) => ctl.correlationHash)).toEqual([
      person.subjectHash,
    ]);
  });

  it("refuses an account the service finished that is not the one this browser started, and deletes both", async () => {
    const { cookie } = await pressOAuth();
    service.completeAs = "ca_other";
    const answer = await connect.verifyAppReturn(returned(cookie));
    // 424, not 502: the edge replaces a 502 with its own "bad gateway" page, hiding ours (FIXAPPS2).
    expect(answer.status).toBe(424);
    expect(
      await rows.activeAppAccount(person.userId, "hubspot")
    ).toBeUndefined();
    const deleted = service.deleted.map((one) => one.accountId);
    expect(deleted.toSorted()).toEqual(["ca_1", "ca_other"]);
    expect(await theirRows()).toEqual([]);
  });

  it("deletes the held account at the service once its time passes with no code: a forwarded link attaches nothing", async () => {
    const { cookie } = await pressOAuth();
    // Whoever the link was forwarded to finishes the sign-in, and the code never reaches the chat.
    expect((await connect.verifyAppReturn(returned(cookie))).status).toBe(200);
    expect(called("disconnect")).toHaveLength(0);
    // As after a restart: the sweep alone, later.
    const later = new Date(Date.now() + 60 * 60_000);
    const swept = await disconnect.sweepAppConnections(later);
    expect(swept.deleted).toBe(1);
    expect(called("disconnect")[0]?.detail).toEqual({
      owner: appOwnerRefOf(person.userId),
      accountId: "ca_1",
      app: "hubspot",
    });
    // Counted for the operators by app and market alone, never said in a chat (OLK23, AL8).
    expect(
      service.metrics.filter((point) => point.name.startsWith("apps."))
    ).toEqual([
      {
        name: "apps.connect_unfinished",
        value: 1,
        labels: { app: "hubspot", market: "us" },
      },
    ]);
    // A second sweep finds nothing new to count.
    await disconnect.sweepAppConnections(new Date(later.getTime() + 60_000));
    expect(
      service.metrics.filter((point) => point.name.startsWith("apps."))
    ).toHaveLength(1);
    expect(await theirRows()).toEqual([]);
    // A code that comes now confirms nothing.
    expect(
      await rows.activeAppAccount(person.userId, "hubspot")
    ).toBeUndefined();
  });

  it("deletes the old account, and waits for the answer, before a new sign-in starts", async () => {
    const first = await pressOAuth();
    const code = await codeOn(
      await connect.verifyAppReturn(returned(first.cookie))
    );
    await answerLinkCode({
      userId: person.userId,
      ownWords: code,
      now: new Date(),
    });
    service.calls = [];
    await pressOAuth();
    // What the link is made with is read at mint, before any press (SXSF-13).
    expect(
      service.calls
        .map((call) => call.method)
        .filter((m) => m !== "listApps" && m !== "connectWays")
    ).toEqual(["disconnect", "startConnect"]);
    expect(called("connectWays")).toHaveLength(1);
    // An unanswered delete stops the new sign-in from starting at all.
    service.calls = [];
    service.deleteFails = true;
    const minted = await connect.mintAppLink(person, "hubspot");
    if (!minted.ok) throw new Error("Not minted.");
    const pressed = await connect.openAppLink(tokenOf(minted.url));
    expect(pressed.status).toBe(503);
    expect(called("startConnect")).toHaveLength(0);
  });
});

/** Telegram's own browser on Android, as it names itself (OIB1). */
const telegramBrowser =
  "Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36 Telegram-Android/11.5.3 (Samsung SM-S918B; Android 14; SDK 34; HIGH)";
const chromeBrowser =
  "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

describe("an app's link in a browser inside another app, and opened twice (OIB1, OIB2)", () => {
  it("shows the step to open it in Chrome or Safari, and starts nothing at the service", async () => {
    const minted = await connect.mintAppLink(person, "hubspot");
    if (!minted.ok) throw new Error("Not minted.");
    const token = tokenOf(minted.url);
    const shown = await connect.showAppLink(token, telegramBrowser);
    const html = await shown.text();
    expect(html).toContain(controlPlane.copy.connect.inApp.heading);
    expect(html).toContain(`value="${minted.url}"`);
    expect(html).not.toContain("Continue to HubSpot");
    const pressed = await connect.openAppLink(token, telegramBrowser);
    expect(pressed.status).toBe(200);
    expect(pressed.headers.get("set-cookie")).toBeNull();
    expect(called("startConnect")).toHaveLength(0);
    expect(await theirRows()).toEqual([]);
    // In a real browser it goes on, as before.
    expect(
      await (await connect.showAppLink(token, chromeBrowser)).text()
    ).toContain("Continue to HubSpot");
    expect((await connect.openAppLink(token, chromeBrowser)).status).toBe(303);
  });

  it("opens again in another browser until a sign-in comes back, and only the browser that pressed last can finish", async () => {
    const minted = await connect.mintAppLink(person, "hubspot");
    if (!minted.ok) throw new Error("Not minted.");
    const token = tokenOf(minted.url);
    const first = await connect.openAppLink(token, chromeBrowser);
    const firstCookie = (first.headers.get("set-cookie") ?? "").split(";")[0];
    const second = await connect.openAppLink(token, chromeBrowser);
    expect(second.status).toBe(303);
    const secondCookie = (second.headers.get("set-cookie") ?? "").split(";")[0];
    expect(secondCookie).not.toBe(firstCookie);
    // The first browser's sign-in was cleared before the second started.
    expect((await connect.verifyAppReturn(returned(firstCookie))).status).toBe(
      410
    );
    const code = await codeOn(
      await connect.verifyAppReturn(returned(secondCookie))
    );
    // A sign-in came back: the link is done.
    expect((await connect.showAppLink(token, chromeBrowser)).status).toBe(410);
    expect((await connect.openAppLink(token, chromeBrowser)).status).toBe(410);
    // The code still works only from the owner's chat.
    const answer = await answerLinkCode({
      userId: person.userId,
      ownWords: code,
      now: new Date(),
    });
    expect(answer?.said).toContain("HubSpot is connected");
  });

  it("a fresh link for 'it's not working' is one new link of theirs, with the tip and who runs the page (OIB3)", async () => {
    const minted = await connect.mintAppLink(person, "hubspot");
    if (!minted.ok) throw new Error("Not minted.");
    const fresh = await connect.freshAppLink({
      userId: person.userId,
      app: "hubspot",
      channel: "telegram",
    });
    const sent = [
      ...(fresh ?? "").matchAll(
        /https:\/\/connect\.example\.test\/connect\/apps\/link\/[\w-]{43}/gu
      ),
    ].map((found) => found[0]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toBe(minted.url);
    expect(fresh).toContain(
      "Open it in Chrome or Safari, where you're signed in to HubSpot"
    );
    expect(fresh).toContain(controlPlane.copy.connect.apps.service);
    // Nobody else's link is renewed for them.
    expect(
      await connect.freshAppLink({
        userId: "someone-else",
        app: "hubspot",
        channel: "telegram",
      })
    ).toBeUndefined();
  });

  it("leaves a key app's link, spent by its form, as it was", async () => {
    const minted = await connect.mintAppLink(person, "airtable");
    if (!minted.ok) throw new Error("Not minted.");
    const html = await (
      await connect.showAppLink(tokenOf(minted.url), telegramBrowser)
    ).text();
    expect(html).not.toContain(controlPlane.copy.connect.inApp.heading);
    expect(html).toContain('type="password"');
  });
});

describe("connecting an app with a key", () => {
  it("shows the service's fields escaped, passes the key once, keeps it nowhere, and holds the account for the code", async () => {
    service.fields = [
      {
        name: "api_key",
        label: '<script>alert("x")</script>',
        secret: true,
        required: true,
      },
    ];
    const minted = await connect.mintAppLink(person, "airtable");
    if (!minted.ok) throw new Error("Not minted.");
    expect(minted.url).toMatch(
      /^https:\/\/keys\.example\.test\/connect\/apps\/link\//u
    );
    const form = await (await connect.showAppLink(tokenOf(minted.url))).text();
    expect(form).not.toContain("<script>");
    expect(form).toContain("&lt;script&gt;");
    expect(form).toContain('type="password"');
    expect(form).not.toMatch(/composio/iu);
    // A key built at run time, never a literal.
    const key = ["pat", "x".repeat(40)].join("");
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const page = await connect.acceptAppKey(
      new Request("https://keys.example.test/connect/apps/key/x", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          api_key: key,
          extra: "ignored",
        }).toString(),
      }),
      tokenOf(minted.url)
    );
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(called("connectWithKey")[0]?.detail).toEqual({
      owner: appOwnerRefOf(person.userId),
      app: "airtable",
      fields: { api_key: key },
    });
    expect(html).not.toContain(key);
    for (const call of logged.mock.calls)
      expect(JSON.stringify(call)).not.toContain(key);
    logged.mockRestore();
    const everything = JSON.stringify([
      await testDb.select().from(appConnections),
      await testDb.select().from(linkConfirmations),
    ]);
    expect(everything).not.toContain(key);
    expect((await theirRows())[0]?.state).toBe("held");
    const answer = await answerLinkCode({
      userId: person.userId,
      ownWords: await codeOn(new Response(html)),
      now: new Date(),
    });
    expect(answer?.said).toContain("Airtable is connected");
    expect(
      (await rows.activeAppAccount(person.userId, "airtable"))?.accountId
    ).toBe("ca_1");
  });

  it("refuses a form missing a required field, and makes nothing at the service", async () => {
    const minted = await connect.mintAppLink(person, "airtable");
    if (!minted.ok) throw new Error("Not minted.");
    const page = await connect.acceptAppKey(
      new Request("https://keys.example.test/connect/apps/key/x", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "",
      }),
      tokenOf(minted.url)
    );
    expect(page.status).toBe(400);
    expect(called("connectWithKey")).toHaveLength(0);
  });
});

/** An active key app of theirs, the quick way: held, then activated by its code. */
async function activeKeyApp() {
  const minted = await connect.mintAppLink(person, "airtable");
  if (!minted.ok) throw new Error("Not minted.");
  const page = await connect.acceptAppKey(
    new Request("https://keys.example.test/connect/apps/key/x", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ api_key: "k".repeat(24) }).toString(),
    }),
    tokenOf(minted.url)
  );
  await answerLinkCode({
    userId: person.userId,
    ownWords: await codeOn(page),
    now: new Date(),
  });
  service.calls = [];
}

describe("disconnecting", () => {
  it("makes our row unusable first, then deletes at the service, and removes the row only on its answer", async () => {
    await activeKeyApp();
    service.revoke = "unsupported";
    const result = await disconnect.disconnectApp({
      userId: person.userId,
      subjectHash: person.subjectHash,
      app: "airtable",
    });
    expect(service.stateAtDelete).toEqual(["deleting"]);
    expect(result).toEqual({
      outcome: "gone",
      revoke: "unsupported",
      byKey: true,
    });
    expect(await theirRows()).toEqual([]);
    // A key app cannot be revoked from here: the existing key line, with the app's own name.
    const line = disconnect.appDisconnectLine(result, "Airtable");
    expect(line).toBe(
      controlPlane.copy.rights.disconnectKeyOnly.replaceAll(
        "{{provider}}",
        "Airtable"
      )
    );
    expect(line).not.toMatch(/composio/iu);
  });

  // CMX3: whatever the service answers to a key account's revoke, the key itself still works at
  // the app, so a key app is never told its access was taken back.
  it("tells a key app the key line whatever the revoke answered", () => {
    const keyLine = controlPlane.copy.rights.disconnectKeyOnly.replaceAll(
      "{{provider}}",
      "Airtable"
    );
    for (const revoke of ["revoked", "unsupported", "failed"] as const) {
      expect(
        disconnect.appDisconnectLine(
          { outcome: "gone", revoke, byKey: true },
          "Airtable"
        )
      ).toBe(keyLine);
    }
    expect(
      disconnect.appDisconnectLine(
        { outcome: "gone", revoke: "revoked", byKey: false },
        "Airtable"
      )
    ).not.toBe(keyLine);
  });

  it("leaves a row whose delete got no answer deleting and unusable, and the sweep finishes it", async () => {
    await activeKeyApp();
    service.deleteFails = true;
    const result = await disconnect.disconnectApp({
      userId: person.userId,
      subjectHash: person.subjectHash,
      app: "airtable",
    });
    expect(result).toEqual({ outcome: "pending" });
    expect(disconnect.appDisconnectLine(result, "Airtable")).toBe(
      controlPlane.copy.rights.disconnectRevokeFailed.replaceAll(
        "{{provider}}",
        "Airtable"
      )
    );
    const [kept] = await theirRows();
    expect(kept?.state).toBe("deleting");
    expect(kept?.nextTryAt?.getTime()).toBeGreaterThan(Date.now());
    expect(
      await rows.activeAppAccount(person.userId, "airtable")
    ).toBeUndefined();
    // Not yet due: the sweep leaves it.
    expect((await disconnect.sweepAppConnections(new Date())).deleted).toBe(0);
    service.deleteFails = false;
    const swept = await disconnect.sweepAppConnections(
      new Date(Date.now() + 10 * 60_000)
    );
    expect(swept.deleted).toBe(1);
    expect(await theirRows()).toEqual([]);
  });

  it("names a row still at the service 48 hours after it was asked to go", async () => {
    await activeKeyApp();
    service.deleteFails = true;
    await disconnect.disconnectApp({
      userId: person.userId,
      subjectHash: person.subjectHash,
      app: "airtable",
    });
    const swept = await disconnect.sweepAppConnections(
      new Date(Date.now() + 49 * 60 * 60_000)
    );
    expect(swept.failed).toBe(1);
    expect(swept.stale).toBe(1);
  });

  it("says there was nothing to disconnect when nothing was there, and asks the service nothing", async () => {
    const result = await disconnect.disconnectApp({
      userId: person.userId,
      subjectHash: person.subjectHash,
      app: "airtable",
    });
    expect(result).toEqual({ outcome: "none" });
    expect(called("disconnect")).toHaveLength(0);
  });
});

describe("forgetting everything", () => {
  it("deletes every account under their owner id at the service, held and abandoned ones included, then their rows", async () => {
    await activeKeyApp();
    await pressOAuth();
    // An account the service made that we never held a row for (a crash in between).
    service.accounts.set("ca_lost", {
      owner: appOwnerRefOf(person.userId),
      app: "hubspot",
    });
    const forgot = await disconnect.forgetApps({
      userId: person.userId,
      subjectHash: person.subjectHash,
      reason: "erased",
    });
    expect(forgot.failed).toBe(0);
    expect(called("forgetOwner").map((call) => call.detail)).toEqual([
      { owner: appOwnerRefOf(person.userId) },
    ]);
    expect([...service.accounts.keys()]).toEqual([]);
    expect(await theirRows()).toEqual([]);
  });

  it("keeps the rows deleting when the service does not answer for them, and names nobody who never connected an app", async () => {
    await activeKeyApp();
    service.deleteFails = true;
    const forgot = await disconnect.forgetApps({
      userId: person.userId,
      subjectHash: person.subjectHash,
      reason: "erased",
    });
    expect(forgot.failed).toBe(1);
    expect((await theirRows()).map((row) => row.state)).toEqual(["deleting"]);
    service.calls = [];
    chat += 1;
    const stranger = await seedPerson(testDb, {
      chat,
      disclosedAt: new Date(),
    });
    expect(
      await disconnect.forgetApps({
        userId: stranger.userId,
        subjectHash: "other",
        reason: "erased",
      })
    ).toEqual({ accounts: 0, failed: 0 });
    expect(service.calls).toEqual([]);
  });
});

describe("the web account's More apps", () => {
  it("shows the offered apps and theirs, and nothing where the gate refuses the port", async () => {
    await activeKeyApp();
    const more = await connect.moreAppsOf(person);
    expect(more).toEqual([
      { app: "airtable", name: "Airtable", byKey: true, state: "active" },
      { app: "hubspot", name: "HubSpot", byKey: false, state: "none" },
    ]);
    service.refuse = true;
    const refused = await connect.moreAppsOf(person);
    expect(refused.filter((row) => row.state === "none")).toEqual([]);
    // Theirs stays listed, so they can always disconnect it.
    expect(refused.map((row) => row.app)).toEqual(["airtable"]);
  });

  it("uses no app whose sign-in stopped working, and offers to connect it again", async () => {
    await activeKeyApp();
    await rows.markAppReconnect(person.userId, "airtable");
    expect(
      await rows.activeAppAccount(person.userId, "airtable")
    ).toBeUndefined();
    const more = await connect.moreAppsOf(person);
    expect(more.find((row) => row.app === "airtable")?.state).toBe("reconnect");
  });

  it("mints no link for an app the rules do not offer here", async () => {
    service.catalogue = [
      { app: "gmail", name: "Gmail", connect: ["oauth-managed"] },
    ];
    expect(await connect.mintAppLink(person, "gmail")).toEqual({
      ok: false,
      reason: "not_offered",
    });
  });
});

/**
 * The round-2 diagnosis's y4 fold-in (decisions SXSF-12 to SXSF-14), the acceptance run's 35: "connect
 * Notion" opened an "API Key" field under "Fill in what notion gave you". An app that signs in at
 * its vendor and takes a key too is linked by its sign-in, only where the service has that sign-in
 * set up and enabled, and is named by its own name wherever its link or row says whose it is.
 */
describe("an app that signs in and takes a key too (SXSF-12 to SXSF-14)", () => {
  const both: AppEntry = {
    app: "airtable",
    name: "Airtable",
    connect: ["key", "oauth-managed"],
  };

  it("links by its sign-in at the vendor, where the key had come first", async () => {
    service.catalogue = [both];
    const minted = await connect.mintAppLink(person, "airtable");
    if (!minted.ok) throw new Error(`Not minted: ${minted.reason}`);
    expect(minted.url).toMatch(
      /^https:\/\/connect\.example\.test\/connect\/apps\/link\//u
    );
    expect(minted.entry.connect[0]).toBe("oauth-managed");
    // Asked as the person it is for, under the market's own policy at the gate.
    expect(called("connectWays")[0]?.detail).toEqual({ apps: ["airtable"] });
  });

  it("takes the key where the service has no sign-in enabled for it, and mints nothing with neither", async () => {
    service.catalogue = [both];
    service.enabled.set("airtable", ["key"]);
    const minted = await connect.mintAppLink(person, "airtable");
    if (!minted.ok) throw new Error(`Not minted: ${minted.reason}`);
    expect(minted.url).toMatch(
      /^https:\/\/keys\.example\.test\/connect\/apps\/link\//u
    );
    expect(minted.entry.connect).toEqual(["key"]);
    service.enabled.set("airtable", []);
    expect(await connect.mintAppLink(person, "airtable")).toEqual({
      ok: false,
      reason: "not_offered",
    });
  });

  it("names the app by its own name on its page and in its connected line, where a read naming nobody is refused", async () => {
    service.namesSomeone = true;
    const minted = await connect.mintAppLink(person, "airtable");
    if (!minted.ok) throw new Error(`Not minted: ${minted.reason}`);
    const form = await (await connect.showAppLink(tokenOf(minted.url))).text();
    expect(form).toContain("Airtable");
    expect(form).not.toMatch(/\bairtable\b(?!\.)/u);
    const key = ["pat", "x".repeat(40)].join("");
    const page = await connect.acceptAppKey(
      new Request("https://keys.example.test/connect/apps/key/x", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ api_key: key }).toString(),
      }),
      tokenOf(minted.url)
    );
    const answer = await answerLinkCode({
      userId: person.userId,
      ownWords: await codeOn(page),
      now: new Date(),
    });
    expect(answer?.said).toContain("Airtable is connected");
  });

  // An app that connects by key alone says where its key is made, from its own help pages
  // (SXSF-15); one with no line of its own says none.
  it("says where a key-only app makes its key, on its key page", async () => {
    service.catalogue = [
      airtable,
      { app: "pipedrive", name: "Pipedrive", connect: ["key"] },
    ];
    const pipedrive = await connect.mintAppLink(person, "pipedrive");
    if (!pipedrive.ok) throw new Error(`Not minted: ${pipedrive.reason}`);
    const form = await (
      await connect.showAppLink(tokenOf(pipedrive.url))
    ).text();
    expect(form).toContain(
      "Where to find it in Pipedrive: Settings, then Personal preferences, then API."
    );
    const other = await connect.mintAppLink(person, "airtable");
    if (!other.ok) throw new Error(`Not minted: ${other.reason}`);
    expect(
      await (await connect.showAppLink(tokenOf(other.url))).text()
    ).not.toContain("Where to find it");
  });
});

/**
 * Step F's cold check (SXSF-19): the ways the service has set up were read only at mint, so the
 * account page's More apps said "Connect" for an app whose link was then its key page, and listed
 * an app the service had no way set up for, until a press said it was not offered.
 */
describe("More apps says how each connects as its link would be made now", () => {
  it("says Add a key where the service has no sign-in enabled, and offers no app with no way at all", async () => {
    service.catalogue = [
      { app: "airtable", name: "Airtable", connect: ["key", "oauth-managed"] },
      hubspot,
    ];
    // As offered, the sign-in first.
    expect(await connect.moreAppsOf(person)).toEqual([
      { app: "airtable", name: "Airtable", byKey: false, state: "none" },
      { app: "hubspot", name: "HubSpot", byKey: false, state: "none" },
    ]);
    service.enabled.set("airtable", ["key"]);
    service.enabled.set("hubspot", []);
    expect(await connect.moreAppsOf(person)).toEqual([
      { app: "airtable", name: "Airtable", byKey: true, state: "none" },
    ]);
    // One answer from the service for every app the page lists.
    expect(called("connectWays").at(-1)?.detail).toEqual({
      apps: ["airtable", "hubspot"],
    });
  });

  it("keeps theirs whatever the service says, and the offer's own ways where its answer cannot be read", async () => {
    await activeKeyApp();
    service.enabled.set("airtable", []);
    service.enabled.set("hubspot", []);
    // Theirs stays listed, so they can always disconnect it; nothing offered has a way.
    expect(await connect.moreAppsOf(person)).toEqual([
      { app: "airtable", name: "Airtable", byKey: true, state: "active" },
    ]);
    // An answer that could not be read keeps the offer as it was before the check.
    service.waysFail = true;
    expect(await connect.moreAppsOf(person)).toEqual([
      { app: "airtable", name: "Airtable", byKey: true, state: "active" },
      { app: "hubspot", name: "HubSpot", byKey: false, state: "none" },
    ]);
  });
});

// OLK8: Outlook through the catalogue while our own Microsoft app is not registered here.
describe("connecting Outlook through the catalogue", () => {
  const outlook: AppEntry = {
    app: "outlook",
    name: "Outlook",
    connect: ["oauth-managed"],
    ours: "microsoft",
  };

  async function connectOutlook() {
    service.catalogue = [outlook];
    const minted = await connect.mintAppLink(person, "outlook");
    if (!minted.ok) throw new Error(`Not minted: ${minted.reason}`);
    const pressed = await connect.openAppLink(tokenOf(minted.url));
    const cookie =
      (pressed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const verified = await connect.verifyAppReturn(returned(cookie));
    return answerLinkCode({
      userId: person.userId,
      ownWords: await codeOn(verified),
      now: new Date(),
    });
  }

  it("names it Outlook, asked as the person at internal, and goes back to their ask with the Outlook tools", async () => {
    service.listNeedsSubject = true;
    const answer = await connectOutlook();
    expect(answer?.said).toContain("Done, Outlook is connected.");
    expect(answer?.said).not.toMatch(/\boutlook is connected/u);
    for (const tool of [
      "outlook-search",
      "outlook-read-thread",
      "outlook-calendar-list-events",
    ]) {
      expect(resumeWords(answer)).toContain(tool);
    }
    expect(resumeWords(answer)).not.toMatch(/app tools/u);
  });

  it("goes when they disconnect Microsoft, deleted at the service, with the receipt", async () => {
    await connectOutlook();
    expect(await rows.activeAppAccount(person.userId, "outlook")).toBeDefined();
    const { disconnectWithReceipt } =
      await import("@agent/lib/google-workspace/connect");
    const done = await disconnectWithReceipt({
      userId: person.userId,
      subjectHash: person.subjectHash,
      market: "us",
      provider: "microsoft",
    });
    expect(done.receipt.connected).toBe(true);
    expect(done.receipt.vendor).toBe("revoked");
    expect(called("disconnect").map((call) => call.detail)).toEqual([
      expect.objectContaining({ app: "outlook" }),
    ]);
    expect(await theirRows()).toEqual([]);
  });

  it("asks decision 25's question once per Outlook connection, on its own row", async () => {
    await connectOutlook();
    expect(await rows.claimAppWorkInboxCheck(person.userId, "outlook")).toBe(
      true
    );
    expect(await rows.claimAppWorkInboxCheck(person.userId, "outlook")).toBe(
      false
    );
    await rows.releaseAppWorkInboxCheck(person.userId, "outlook");
    expect(await rows.claimAppWorkInboxCheck(person.userId, "outlook")).toBe(
      true
    );
  });
});

// OLK13, the cold check of 2026-11-27: "connect Teams" went to the catalogue's stand-in and heard
// "I'll read it when you ask", while the catalogue withholds Teams' chat and channel messages as
// files; the founders' Outlook failure, one app over.
describe("connecting a stand-in whose main use the catalogue withholds (OLK13)", () => {
  const teams: AppEntry = {
    app: "microsoft_teams",
    name: "Microsoft Teams",
    connect: ["oauth-managed"],
    ours: "microsoft",
  };
  const cannot = "read or post its chat and channel messages";
  const plain = controlPlane.copy.connect.apps.confirmed.replaceAll(
    "{{app}}",
    "Microsoft Teams"
  );

  async function connectTeams() {
    service.catalogue = [teams];
    const minted = await connect.mintAppLink(person, "microsoft_teams");
    if (!minted.ok) throw new Error(`Not minted: ${minted.reason}`);
    const pressed = await connect.openAppLink(tokenOf(minted.url));
    const cookie =
      (pressed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const verified = await connect.verifyAppReturn(returned(cookie));
    const answer = await answerLinkCode({
      userId: person.userId,
      ownWords: await codeOn(verified),
      now: new Date(),
    });
    return {
      text: connect.appLinkText({ ...minted, channel: "telegram" }),
      answer,
    };
  }

  it("says in the link and once connected what it can't do through that connection yet, and tells the waiting turn", async () => {
    const { text, answer } = await connectTeams();
    expect(text).toContain(cannot);
    expect(text).not.toContain("I'll read Microsoft Teams when you ask");
    expect(answer?.said).toContain("Done, Microsoft Teams is connected.");
    expect(answer?.said).toContain(cannot);
    expect(answer?.said).not.toBe(plain);
    expect(resumeWords(answer)).toContain(cannot);
  });

  it("promises reading it once the catalogue offers every one of those here", async () => {
    service.offered = new Map([
      ["microsoft_teams", appCatalogue.notYetThrough.microsoft_teams],
    ]);
    const { text, answer } = await connectTeams();
    expect(answer?.said).toBe(plain);
    expect(text).toContain("I'll read Microsoft Teams when you ask");
    expect(resumeWords(answer)).not.toContain(cannot);
  });
});

describe("the reviewed list of what a stand-in can't do yet (OLK13)", () => {
  // The repository ships the snapshot empty: the list is held to a made-up snapshot that carries
  // every slug it names, and to the shipped one wherever an operator has read an app into it.
  it("names only actions the reviewed snapshot withholds, for stand-ins alone, each with its words", async () => {
    const lists: Readonly<Record<string, readonly string[]>> =
      appCatalogue.notYetThrough;
    expect(Object.keys(lists).toSorted()).toEqual(
      Object.keys(controlPlane.copy.connect.apps.notYet).toSorted()
    );
    const madeUp = (await madeUpSnapshot()).apps;
    const shipped = storedIndex();
    for (const [app, actions] of Object.entries(lists)) {
      expect(Object.keys(appCatalogue.ownAppsAtInternal)).toContain(app);
      const entry = shipped.toolkits.find((one) => one.app === app);
      const snapshots = [
        madeUp.get(app),
        // oxlint-disable-next-line eslint/no-await-in-loop -- One app at a time.
        ...(entry === undefined ? [] : [await storedToolkit(entry)]),
      ];
      expect(madeUp.has(app)).toBe(true);
      expect(actions.length).toBeGreaterThan(0);
      for (const snapshot of snapshots) {
        const withheld = (snapshot?.withheld ?? []).map((held) => held.action);
        for (const action of actions) {
          expect(withheld, `${app}: ${action}`).toContain(action);
        }
      }
    }
  });
});
