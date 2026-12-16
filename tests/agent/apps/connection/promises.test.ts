/**
 * What we promise once an app is connected, set against what it can do here (OLK20): a standing
 * cross-check of every app offered to connect, ours and every stand-in, on a deployment set as a
 * hosted server is (`internal`; the connection service's key and Google's own sign-in, and none
 * of our other apps registered). On 2026-11-27 their Outlook went active, our fixed line said "I'll
 * read it when you ask", the offer promised a summary, and nothing could read it: the catalogue
 * withheld every Outlook mail and calendar action, and our Outlook tools needed a Microsoft sign-in
 * this deployment cannot have. No test set the promise against the catalogue, so this one does.
 *
 * For each app the person may connect here: the link's words and the connected line are the real
 * ones (`mintAppLink`, `appLinkText`, and the code from their chat through `answerLinkCode`), and so
 * are the tools the waiting turn is told to use. A line that says "I'll read it when you ask" must
 * be kept: a tool of ours it names must read for them, on the account the service holds, with no
 * sign-in of ours; otherwise the app's main reads, named below by the service's own slugs, must not
 * all be withheld. A line that says what the connection can't do yet must say it in the link too.
 * And every account of ours that connect-account names either connects here or stands in with an
 * app offered here, never a link of ours to a sign-in this deployment does not have.
 *
 * Main reads are reviewed by hand from the service's own descriptions: a stand-in added to
 * `appCatalogue.ownAppsAtInternal` needs its row here. The repository ships the snapshot empty, so
 * this runs on a made-up one (`tests/helpers/made-up-catalogue.ts`) that withholds the main reads
 * of Outlook, Teams, Slack and Notion as files, so each way a promise is kept is exercised. Made-up
 * people, apps and keys only; no request leaves the process.
 */
import type * as EveTools from "eve/tools";
import type { ToolContext } from "eve/tools";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { appCatalogue } from "@config/settings";
import { toolEntryOf } from "@core/control-plane/decide";
import { resumeNote } from "@core/turn/resume";
import { seedPrompts } from "@tests/helpers/prompts";
import { fillName } from "@core/turn/entry";
import { connectorProviders } from "@core/ports/connector";
import type * as Origin from "@shared/environment/origin";
import type * as Desk from "@agent/lib/rights/desk";
import { subjectHash } from "@shared/identity/subject-hash";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { readEverySignoff } from "@tests/helpers/compliance";
import { withEvaluableDynamic } from "@tests/helpers/dynamic";
import { FakeComposio, fakeComposioHost } from "@tests/helpers/fake-composio";
import { graphCalendar, graphMail } from "@tests/helpers/outlook-calls";
import type { SeenRequest } from "@tests/helpers/outlook-calls";
import { applyTreeSchema, seedPerson } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

// The repository ships the app catalogue empty: this runs on a made-up one, read from the fake
// service's made-up toolkits by the snapshot's own code.
vi.mock("@adapters/apps/composio/catalogue/index.json", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpIndexModule()
);
vi.mock("@adapters/apps/composio/catalogue/files", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpFilesModule()
);

// A whole composition, a database and every app offered here once each: well past 5 s.
vi.setConfig({ testTimeout: 120_000 });

const pglite = new PGlite();
const testDb = drizzle(pglite);

/** The composition the production one stands for here, and every line a turn said in the chat. */
interface Wiring {
  composition?: Composition;
  said: string[];
}

const state = vi.hoisted((): Wiring => ({ said: [] }));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return testDb;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));
vi.mock("@shared/environment/origin", async (original) => ({
  ...(await original<typeof Origin>()),
  applicationOrigin: () => "https://connect.example.test",
  publicConnectOrigin: () => "https://connect.example.test",
  publicKeyOrigin: () => "https://keys.example.test",
}));
// The content screen and decision 25's question each need a model: stood in for.
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (_ctx: Pick<ToolContext, "session">, read: string) =>
    Promise.resolve(z.json().parse(JSON.parse(read))),
}));
vi.mock("@agent/lib/google-workspace/work-inbox", () => ({
  checkWorkInbox: () => Promise.resolve(),
}));
vi.mock("@agent/lib/rights/desk", async (original) => ({
  ...(await original<object>()),
  answerInTurn: (...[, , , text]: Parameters<typeof Desk.answerInTurn>) => {
    state.said.push(text);
    return Promise.resolve(true);
  },
}));
vi.mock("@agent/lib/messaging/trace", async (original) => ({
  ...(await original<object>()),
  auditLater: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("eve/tools", async (original) =>
  withEvaluableDynamic(await original<typeof EveTools>())
);

const { appLinkText, appsOfferedTo, mintAppLink } =
  await import("@agent/lib/apps/connection/connect");
const { appOwnerRefOf } = await import("@agent/lib/apps/connection/owner");
const { classifyAction } = await import("@agent/lib/apps/run/classify");
const { answerLinkCode } = await import("@agent/lib/messaging/link-codes");
const { holdAppAccount } = await import("@db/services/app-connections");
const { holdForConfirmation } = await import("@db/services/confirmations");
const { connectAccount } = await import("@agent/tools/connections");
const outlookTools = await import("@agent/tools/outlook");

/**
 * The reads that stand for what our own connector for each stand-in reads, by the service's own
 * slugs: Outlook's mail and calendar, Teams' and Slack's messages, Notion's pages, the CRMs'
 * records, Linear's issues, GitHub's pull requests and issues, and LinkedIn's own profile.
 */
const mainReads = {
  outlook: [
    "OUTLOOK_SEARCH_MESSAGES",
    "OUTLOOK_LIST_MESSAGES",
    "OUTLOOK_GET_MESSAGE",
    "OUTLOOK_QUERY_EMAILS",
    "OUTLOOK_LIST_EVENTS",
    "OUTLOOK_GET_CALENDAR_VIEW",
  ],
  microsoft_teams: [
    "MICROSOFT_TEAMS_LIST_USER_CHAT_MESSAGES",
    "MICROSOFT_TEAMS_TEAMS_LIST_CHANNEL_MESSAGES",
    "MICROSOFT_TEAMS_GET_CHAT_MESSAGE",
    "MICROSOFT_TEAMS_GET_CHANNEL_MESSAGE",
    "MICROSOFT_TEAMS_SEARCH_MESSAGES",
  ],
  slack: [
    "SLACK_FETCH_CONVERSATION_HISTORY",
    "SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION",
    "SLACK_SEARCH_MESSAGES",
  ],
  notion: [
    "NOTION_SEARCH_NOTION_PAGE",
    "NOTION_QUERY_DATABASE",
    "NOTION_FETCH_BLOCK_CONTENTS",
  ],
  hubspot: [
    "HUBSPOT_LIST_CONTACTS",
    "HUBSPOT_LIST_DEALS",
    "HUBSPOT_GET_DEAL",
    "HUBSPOT_LIST_COMPANIES",
  ],
  salesforce: [
    "SALESFORCE_EXECUTE_SOSL_SEARCH",
    "SALESFORCE_GET_ACCOUNT",
    "SALESFORCE_GET_CONTACT",
    "SALESFORCE_GET_OPPORTUNITY",
  ],
  attio: [
    "ATTIO_LIST_RECORDS",
    "ATTIO_QUERY_RECORDS",
    "ATTIO_SEARCH_RECORDS",
    "ATTIO_FIND_RECORD",
  ],
  linear: ["LINEAR_LIST_LINEAR_ISSUES", "LINEAR_SEARCH_ISSUES"],
  github: [
    "GITHUB_LIST_ISSUES_ASSIGNED_TO_THE_AUTHENTICATED_USER",
    "GITHUB_LIST_PULL_REQUESTS",
    "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS",
  ],
  linkedin: ["LINKEDIN_WHO_AM_I"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** An app's reviewed main reads, or undefined where none are reviewed. */
function mainReadsOf(app: string): readonly string[] | undefined {
  return Object.entries(mainReads).find(([name]) => name === app)?.[1];
}

/**
 * A read of ours a connected line's turn may be told to use, made once for them here with what one
 * call takes. A line naming a read of ours with no probe here fails until one is added.
 */
async function probe(tool: string, on: ToolContext) {
  switch (tool) {
    case "outlook-search":
      return outlookTools.outlookSearch.execute(
        { query: "lunch", maxResults: 5 },
        on
      );
    case "outlook-read-thread":
      return outlookTools.outlookReadThread.execute({ threadId: "conv-1" }, on);
    case "outlook-calendar-list-events":
      return outlookTools.outlookCalendarListEvents.execute(
        {
          calendarId: "primary",
          maxResults: 10,
          timeMin: "2026-11-10T00:00:00Z",
          timeMax: "2026-11-11T00:00:00Z",
        },
        on
      );
    default:
      throw new Error(`no probe for ${tool}`);
  }
}

const serviceKey = ["cmp", "test", "x".repeat(16)].join("_");
const chat = 6303;
const fake = new FakeComposio({ main: serviceKey });
let person = { userId: "", market: "us", subjectHash: "" };
let ctx: ToolContext;

const isCalendar = (url: string) =>
  /\/(?:calendarView|events|calendar|calendars)(?:\/|$|\?)/u.test(
    new URL(url).pathname
  );
async function seen(request: Request): Promise<SeenRequest> {
  const text = await request.text();
  return {
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: text === "" ? undefined : text,
  };
}
const answerFor = (request: SeenRequest) =>
  isCalendar(request.url) ? graphCalendar(request) : graphMail(request);

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  const seeded = await seedPerson(testDb, { chat, disclosedAt: new Date() });
  person = {
    userId: seeded.userId,
    market: "us",
    subjectHash: subjectHash("telegram", String(chat)),
  };
  fake.proxyTarget = async (request) => answerFor(await seen(request));
  // As a hosted server: the connection service and Google's own sign-in, nothing else of ours.
  const env = new Map<string, string>([
    ["COMPOSIO_API_KEY", serviceKey],
    ["GOOGLE_OAUTH_CLIENT_ID", "made-up-google-client"],
    ["GOOGLE_OAUTH_CLIENT_SECRET", "made-up-google-secret"],
    ["INTERNAL_SUBJECTS", `telegram:${String(chat)}`],
  ]);
  state.composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.now(),
    fetch: async (requested, init) => {
      const request = new Request(requested, init);
      const { host } = new URL(request.url);
      if (host === fakeComposioHost) return fake.handle(request);
      return new Response(JSON.stringify({ error: { code: 503 } }), {
        status: 503,
      });
    },
    readEnv: (name) => env.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([{ path: "markets.us.status", value: "internal" }]),
  });
  ctx = toolContextFor({
    auth: {
      current: messagingAuth({
        userId: person.userId,
        channel: "telegram",
        conversationId: seeded.conversationId,
        conversation: { channel: "telegram", conversationId: String(chat) },
        market: "us",
        route: "tools",
        turnKey: "turn-p1",
        inboundId: 1n,
        subjectHash: person.subjectHash,
      }),
      initiator: null,
    },
  });
});

afterAll(async () => {
  await pglite.close();
});

const words = () => controlPlane.copy.connect.apps;

/** The plain connected line for an app of this name: "Done, X is connected. I'll read it when you ask...". */
const plainLine = (name: string) =>
  fillName(controlPlane, words().confirmed).replaceAll("{{app}}", name);

/** The tools of ours a waiting turn's words name, by the tools table's own names. */
function toolsNamedIn(resume: string) {
  return Object.keys(controlPlane.tools)
    .filter((name) => /^[\w-]+$/u.test(name))
    .filter((name) =>
      new RegExp(`(?<![\\w-])${name}(?![\\w-])`, "u").test(resume)
    );
}

/** The app connected for them through the service: held, then the code from their own chat. */
async function connectedThroughService(app: string) {
  const owner = appOwnerRefOf(person.userId);
  const signIn = fake.addAuthConfig({
    toolkit: { slug: app },
    auth_scheme: "OAUTH2",
    is_composio_managed: true,
  });
  const account = fake.addAccount({
    user_id: owner,
    app,
    authConfig: signIn.id,
  });
  const row = await holdAppAccount({
    userId: person.userId,
    ownerRef: owner,
    subjectHash: person.subjectHash,
    market: person.market,
    app,
    connectKind: "oauth-managed",
    accountId: account.id,
    holdUntil: new Date(Date.now() + 600_000),
  });
  const held = await holdForConfirmation(testDb, {
    id: row,
    userId: person.userId,
    kind: "app",
    provider: app,
    market: person.market,
    subjectHash: person.subjectHash,
    now: Date.now(),
  });
  const answered = await answerLinkCode({
    userId: person.userId,
    ownWords: `LINK ${held.code}`,
    now: new Date(),
  });
  if (answered === undefined) throw new Error(`No answer for ${app}.`);
  return answered;
}

/**
 * The ways this app connects, set up at the service as the founders' service has them for every
 * app it offers: a link is made only for a way the service has set up (SXSF-13), so a sign-in for
 * an app that signs in, and a key of our own for one that takes a key.
 */
function setUpAtService(entry: {
  readonly app: string;
  readonly connect: readonly string[];
}) {
  if (entry.connect.includes("oauth-managed")) {
    fake.addAuthConfig({
      toolkit: { slug: entry.app },
      auth_scheme: "OAUTH2",
      is_composio_managed: true,
    });
  }
  if (entry.connect.includes("key")) {
    fake.addAuthConfig({
      toolkit: { slug: entry.app },
      auth_scheme: "API_KEY",
      is_composio_managed: false,
    });
  }
}

/** Whether one of our reads reads for them on the account the service holds, or why not. */
async function readsForThem(tool: string) {
  try {
    await probe(tool, ctx);
    return "read";
  } catch (cause) {
    return cause instanceof Error ? cause.message : "failed";
  }
}

describe("every app offered to connect here keeps what we say once it is connected (OLK20)", () => {
  it("never says it will read an app whose reads are all withheld, or that needs a sign-in this deployment cannot have", async () => {
    const offered = await appsOfferedTo(person);
    // The stand-ins a hosted server offers, Outlook among them, and the catalogue's own apps.
    expect(offered.map(({ app }) => app)).toEqual(
      expect.arrayContaining(["outlook", "slack", "hubspot", "airtable"])
    );
    const broken: string[] = [];
    /** How each app's promise was kept: by a read of ours, the catalogue's reads, or saying so. */
    const keptBy = new Map<string, "ours" | "catalogue" | "said">();
    for (const entry of offered) {
      const name = entry.name;
      setUpAtService(entry);
      // What the link says it lets us do, as it is sent.
      // oxlint-disable-next-line eslint/no-await-in-loop -- One app at a time, each on its own row.
      const minted = await mintAppLink(person, entry.app);
      if (!minted.ok) {
        broken.push(
          `${entry.app}: offered, but no link can be made (${minted.reason})`
        );
        continue;
      }
      const link = appLinkText({ ...minted, channel: "telegram" });
      // oxlint-disable-next-line eslint/no-await-in-loop -- One app at a time, each on its own row.
      const answered = await connectedThroughService(entry.app);
      const said = answered.said;
      // What the turn that waited is told, in the registry's words (PRG163, PRG297).
      const named = toolsNamedIn(
        answered.resume === undefined
          ? ""
          : resumeNote(seedPrompts, answered.resume).text
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- One app at a time.
      const actions = await state.composition
        ?.stackFor(person.market)
        .apps.actionsOf(
          { app: entry.app },
          {
            market: person.market,
            signal: AbortSignal.timeout(5000),
            correlationHash: person.subjectHash,
          }
        );
      const offeredReads = new Set(
        (actions ?? [])
          .filter(
            (action) =>
              classifyAction(action, appCatalogue.writesOff).kind === "read"
          )
          .map((action) => action.action)
      );
      const reviewed = mainReadsOf(entry.app);
      if (entry.ours !== undefined && reviewed === undefined) {
        broken.push(
          `${entry.app}: a stand-in with no reviewed main reads here`
        );
        continue;
      }
      const reads =
        reviewed === undefined
          ? [...offeredReads]
          : reviewed.filter((slug) => offeredReads.has(slug));
      // Our own reads the waiting turn is told to use, each made for them now.
      const ours = named.filter(
        (tool) =>
          !tool.startsWith("app-") &&
          toolEntryOf(controlPlane, tool)?.effectClass === "read"
      );
      const outcomes = new Map<string, string>();
      for (const tool of ours) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each read once, in order.
        outcomes.set(tool, await readsForThem(tool));
      }
      const oursRead =
        ours.length > 0 &&
        [...outcomes.values()].every((one) => one === "read");
      for (const [tool, outcome] of outcomes) {
        if (outcome !== "read") {
          broken.push(
            `${entry.app}: its turn is told to use ${tool}, which does not read here: ${outcome.slice(0, 160)}`
          );
        }
      }
      // The narrower words, where a connection can't do something yet: "Through it I can't X yet."
      const cannot = /Through it I can't (.+?) yet\./u.exec(said)?.[1];
      keptBy.set(
        entry.app,
        oursRead ? "ours" : reads.length > 0 ? "catalogue" : "said"
      );
      // As people know it, never by the service's id for it (OLK8).
      const byId = entry.app !== name && said === plainLine(entry.app);
      if (byId) {
        broken.push(
          `${entry.app}: its connected line names it by its id, not as people know it`
        );
      }
      if (said === plainLine(name) || byId) {
        // "I'll read it when you ask": something must read it.
        if (!oursRead && reads.length === 0) {
          broken.push(
            `${entry.app}: says "I'll read it when you ask", and every main read is withheld with nothing of ours reading it`
          );
        }
        if (/I can't .+ yet/u.test(link)) {
          broken.push(
            `${entry.app}: its connected line promises reads its link said it can't do`
          );
        }
      } else if (cannot === undefined) {
        broken.push(
          `${entry.app}: its connected line is neither the plain one nor says what it can't do: ${said.slice(0, 160)}`
        );
      } else if (!link.includes(cannot)) {
        // What can't be done yet is said in the link as well as once connected.
        broken.push(
          `${entry.app}: its connected line says it can't ${cannot} yet, and its link does not`
        );
      }
    }
    expect(broken).toEqual([]);
    expect(keptBy.size).toBe(offered.length);
    // Outlook by our own reads through the service, Slack by saying what it can't do yet, HubSpot
    // and the catalogue's own apps by the reads the catalogue offers.
    expect(keptBy.get("outlook")).toBe("ours");
    expect(keptBy.get("slack")).toBe("said");
    expect(keptBy.get("hubspot")).toBe("catalogue");
    expect(keptBy.get("airtable")).toBe("catalogue");
  });

  it("never links an account of ours that cannot be signed in to here: it stands in with an app offered here, or says it can't be connected", async () => {
    const offered = new Set(
      (await appsOfferedTo(person)).map(({ app }) => app)
    );
    const broken: string[] = [];
    for (const provider of connectorProviders) {
      if (provider === "google") continue;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One account at a time.
      const ours = await state.composition
        ?.stackFor(person.market)
        .connectable(provider, {
          market: person.market,
          signal: AbortSignal.timeout(5000),
          correlationHash: person.subjectHash,
        })
        .catch(() => false);
      const before = state.said.length;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One account at a time.
      const answer = await connectAccount.execute(
        { provider, abilities: [], account: undefined },
        ctx
      );
      const linked = state.said
        .slice(before)
        .some((text) =>
          text.includes("https://connect.example.test/connect/link/")
        );
      if (ours === true) continue;
      if (linked) {
        broken.push(
          `${provider}: our own link went out, and its sign-in is not set up here`
        );
        continue;
      }
      const note = JSON.stringify(answer);
      const standIns = [...note.matchAll(/the app \\"([a-z0-9_]+)\\"/gu)].map(
        (found) => found[1] ?? ""
      );
      for (const app of standIns) {
        if (!offered.has(app)) {
          broken.push(
            `${provider}: stands in with ${app}, which is not offered here`
          );
        }
      }
    }
    expect(broken).toEqual([]);
  });
});
