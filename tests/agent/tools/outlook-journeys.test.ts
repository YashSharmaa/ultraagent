/**
 * Connecting Outlook and reading it, the way the founders do, each way it can be connected (OLK22).
 * The cold look of 2026-11-27 found why their Outlook read nothing was missed: each part was tested
 * alone. The stand-in's test stopped at the link, the catalogue's at withholding, our Outlook tools
 * ran only on our own sign-in with a fake Microsoft, and no test connected Outlook as they do and
 * then read mail. Here one person goes the whole way, on real SQL (PGlite with the tree's
 * migrations), the real composition's gates and the real tools and routes:
 *
 * - through the app-connection service, as on a hosted server where our own Microsoft app is
 *   not registered: connect-account sends them to app-connect, its link, the press, the service's
 *   return, the code from their chat, the connected line, the tools the next turn holds, the yes to
 *   the summary that starts the connector job, the first read on the turn and the job's own read,
 *   every request through the service's relay on their account and none by a token of ours;
 * - through our own Microsoft sign-in on a fake Microsoft, where it is registered: the same steps,
 *   each read on Graph with the grant's token and none through the service.
 *
 * Only the content screen and decision 25's question, which need a model, and the outbound chat
 * are stood in for at their own modules. No request leaves the process, and nobody's mail is read:
 * the mailbox and the calendar are made up, and every key is built at run time.
 */
import type * as EveChannels from "eve/channels";
import type * as EveTools from "eve/tools";
import type { ScheduleToFn } from "eve/schedules";
import type { ToolContext } from "eve/tools";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { appConnections } from "@db/schema/app-connections";
import { backgroundTasks } from "@db/schema/tasks";
import type { TelemetryFields } from "@core/ports/telemetry";
import type * as Origin from "@shared/environment/origin";
import type * as Desk from "@agent/lib/rights/desk";
import { subjectHash } from "@shared/identity/subject-hash";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { resumeNote } from "@core/turn/resume";
import { readEverySignoff } from "@tests/helpers/compliance";
import { seedPrompts } from "@tests/helpers/prompts";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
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

// Two whole compositions, a database and every step of a connect: well past the 5 s default.
vi.setConfig({ testTimeout: 60_000 });

const pglite = new PGlite();
const testDb = drizzle(pglite);

interface Wiring {
  composition?: Composition;
  /** Every read the content screen was handed. */
  screened: string[];
  /** What each turn said in the chat, by what it answered. */
  said: { readonly kind: string; readonly text: string }[];
  /** Every count written to telemetry. */
  metrics: {
    readonly name: string;
    readonly labels: TelemetryFields | undefined;
  }[];
}

const state = vi.hoisted((): Wiring => ({
  screened: [],
  said: [],
  metrics: [],
}));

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
// The content screen reads each item with a model, as decision 25's question does: stood in for.
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (_ctx: Pick<ToolContext, "session">, read: string) => {
    state.screened.push(read);
    return Promise.resolve(z.json().parse(JSON.parse(read)));
  },
}));
vi.mock("@agent/lib/google-workspace/work-inbox", () => ({
  checkWorkInbox: () => Promise.resolve(),
}));
// What a turn says in the chat, kept here: the links and the lines are what is checked.
vi.mock("@agent/lib/rights/desk", async (original) => ({
  ...(await original<object>()),
  answerInTurn: (...[, , kind, text]: Parameters<typeof Desk.answerInTurn>) => {
    state.said.push({ kind, text });
    return Promise.resolve(true);
  },
}));
vi.mock("@agent/lib/messaging/delivery", async (original) => ({
  ...(await original<object>()),
  sendOwed: (input: { readonly body: string }) => {
    state.said.push({ kind: "owed", text: input.body });
    return Promise.resolve({ outcome: "sent", parts: [] });
  },
}));
vi.mock("@agent/lib/messaging/trace", async (original) => ({
  ...(await original<object>()),
  auditLater: () => undefined,
  traceMetric: (name: string, _value: number, labels?: TelemetryFields) => {
    state.metrics.push({ name, labels });
  },
}));
// The channel value hides its parts, and a test needs to call its routes.
vi.mock("eve/channels", async (original) => ({
  ...(await original<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("eve/tools", async (original) =>
  withEvaluableDynamic(await original<typeof EveTools>())
);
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
// A started job's worker is not run here; its read is, below, as that worker.
vi.mock("@agent/lib/orchestration/control", () => ({
  startWorker: () => Promise.resolve(),
  sendToWorker: () => Promise.resolve(),
  retireWorkers: () => Promise.resolve(),
  tickSoon: () => undefined,
}));
vi.mock("@agent/lib/orchestration/status", async (original) => ({
  ...(await original<object>()),
  silenceLaterFor: () => undefined,
  settleJobCardSoon: () => undefined,
}));
vi.mock("@agent/lib/orchestration/fan-in", () => ({
  deliverIfFinished: () => Promise.resolve(),
}));
vi.mock("@agent/lib/topics/open", () => ({ openTopicSoon: () => undefined }));
vi.mock("@agent/lib/messaging/incident-line", () => ({
  tellOfIncident: () => Promise.resolve(),
}));
vi.mock("@agent/lib/errands/siblings", () => ({
  tellSiblingsOf: () => Promise.resolve(),
}));

const { connectAccount } = await import("@agent/tools/connections");
const { appConnect } = await import("@agent/tools/apps");
const { outlookSearch, default: outlookFile } =
  await import("@agent/tools/outlook");
const { default: gmailFile } = await import("@agent/tools/gmail");
const { prepBriefTool } = await import("@agent/tools/monitors");
const { openAppLink, verifyAppReturn } =
  await import("@agent/lib/apps/connection/connect");
const { answerLinkCode } = await import("@agent/lib/messaging/link-codes");
const { appOwnerRefOf } = await import("@agent/lib/apps/connection/owner");
const { activateAppAccount, holdAppAccount } =
  await import("@db/services/app-connections");
const { startTaskFromTurn } = await import("@agent/lib/orchestration/start");
const { taskWorkerAuth } = await import("@agent/lib/orchestration/identity");
const { default: connectChannel } = await import("@agent/channels/connect");
const { claimBurst, openConversationTurn, storeInboundMessage } =
  await import("@db/services/messaging");

// Keys built at run time, never literals.
const serviceKey = ["cmp", "test", "x".repeat(16)].join("_");
const microsoftSecret = ["made", "up", "secret", "y".repeat(12)].join("-");

const browser =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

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

/** One part of a JWT: its claims as base64url JSON. */
const jwtPart = (claims: Readonly<Record<string, string>>) =>
  Buffer.from(JSON.stringify(claims)).toString("base64url");

/** A JWT's three parts with these claims and no signature to check, as an id token carries them. */
function idTokenOf(claims: Readonly<Record<string, string>>) {
  return `${jwtPart({ alg: "none", typ: "JWT" })}.${jwtPart(claims)}.`;
}

/** Microsoft's token endpoint, as its answer to a code reads: an Outlook grant, read and write. */
function microsoftToken() {
  return new Response(
    JSON.stringify({
      token_type: "Bearer",
      access_token: "graph-made-up-access",
      refresh_token: "graph-made-up-refresh",
      expires_in: 3600,
      scope:
        "openid email offline_access https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Calendars.ReadWrite",
      id_token: idTokenOf({
        preferred_username: "ana.made-up@example.com",
        tid: "9188040d-6c67-4c5b-b112-36a304b66dad",
      }),
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

interface World {
  readonly fake: FakeComposio;
  /** Anything that reached Graph with a token of ours, never through the service. */
  readonly byToken: SeenRequest[];
  /** Microsoft's own sign-in endpoints, as they were asked. */
  readonly microsoft: string[];
}

/** One deployment: the service's fake, a fake Graph and Microsoft, and our own Microsoft app or not. */
function deployment(input: {
  readonly chat: number;
  readonly ownMicrosoftApp: boolean;
}): World {
  const fake = new FakeComposio({ main: serviceKey });
  fake.addAuthConfig({
    toolkit: { slug: "outlook" },
    auth_scheme: "OAUTH2",
    is_composio_managed: true,
  });
  fake.proxyTarget = async (request) => answerFor(await seen(request));
  const byToken: SeenRequest[] = [];
  const microsoft: string[] = [];
  const env = new Map<string, string>([
    ["COMPOSIO_API_KEY", serviceKey],
    ["GOOGLE_OAUTH_CLIENT_ID", "made-up-google-client"],
    ["GOOGLE_OAUTH_CLIENT_SECRET", "made-up-google-secret"],
    ["INTERNAL_SUBJECTS", `telegram:${String(input.chat)}`],
    ...(input.ownMicrosoftApp
      ? ([
          ["MICROSOFT_OAUTH_CLIENT_ID", "made-up-microsoft-client"],
          ["MICROSOFT_OAUTH_CLIENT_SECRET", microsoftSecret],
        ] as const)
      : []),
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
      if (host === "graph.microsoft.com") {
        const entry = await seen(request);
        byToken.push(entry);
        return answerFor(entry);
      }
      if (host === "login.microsoftonline.com") {
        microsoft.push(new URL(request.url).pathname);
        return microsoftToken();
      }
      return new Response(JSON.stringify({ error: { code: 503 } }), {
        status: 503,
      });
    },
    readEnv: (name) => env.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([{ path: "markets.us.status", value: "internal" }]),
  });
  return { fake, byToken, microsoft };
}

/** A person's turn on one message of theirs, as the messaging channel opens one. */
async function turnOf(
  person: { readonly userId: string; readonly conversationId: string },
  chat: number,
  body: string,
  turnKey: string
) {
  const stored = await storeInboundMessage(testDb, {
    conversationId: person.conversationId,
    channel: "telegram",
    providerEventId: `event-${turnKey}`,
    providerMessageId: `message-${turnKey}`,
    body,
  });
  await claimBurst(testDb, {
    conversationId: person.conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(testDb, {
    turnKey,
    conversationId: person.conversationId,
    market: "us",
    stages: {},
    tags: {},
  });
  const auth = {
    current: messagingAuth({
      userId: person.userId,
      channel: "telegram",
      conversationId: person.conversationId,
      conversation: { channel: "telegram", conversationId: String(chat) },
      market: "us",
      route: "tools",
      turnKey,
      inboundId: stored.id,
      subjectHash: subjectHash("telegram", String(chat)),
    }),
    initiator: null,
  };
  const turn = turnAttributes(auth);
  if (!turn) throw new Error("No turn.");
  return { auth, turn, ctx: toolContextFor({ auth }) };
}

const loadedTools = z.record(z.string(), z.unknown()).nullable();

/** A tool file's tools on one call of this session, as the framework would hand them over. */
async function toolsOf(
  file: typeof outlookFile,
  auth: ToolContext["session"]["auth"],
  turn: string
) {
  const resolved: unknown = await evaluateDynamic(
    // SAFETY: `eve/tools` is mocked above so a dynamic definition is its own resolver.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
    file as never,
    {
      ...dynamicContextFor({ auth }),
      turn: { id: turn, input: [], status: "running" },
    }
  );
  return Object.keys(loadedTools.parse(resolved) ?? {}).toSorted();
}

/** The code a code page shows, as the person types it back: "LINK 123456". */
async function codeOn(page: Response) {
  const found = /LINK (\d{3}) (\d{3})/u.exec(await page.text());
  if (!found) throw new Error("No code on the page.");
  return `LINK ${found[1] ?? ""}${found[2] ?? ""}`;
}

/** The newest link a turn said, by its address's path. */
function linkSaid(path: RegExp) {
  for (const { text } of state.said.toReversed()) {
    const found = new RegExp(
      `https://connect\\.example\\.test(${path.source})`,
      "u"
    ).exec(text);
    if (found?.[1] !== undefined) return found[1];
  }
  throw new Error("No link was said.");
}

/** The yes to "Want me to summarise your recent Outlook emails?": the connector job starts. */
async function yesToTheSummary(
  person: { readonly userId: string; readonly conversationId: string },
  chat: number,
  turnKey: string
) {
  const yes = await turnOf(person, chat, "Yes", turnKey);
  const started = await startTaskFromTurn(
    { ...yes.ctx, to: vi.fn<ScheduleToFn>() },
    yes.turn,
    {
      kind: "connector",
      label: "Recent Outlook mail",
      assignment: "Summarise their recent Outlook emails.",
      firstLine: "Working on your recent Outlook mail.",
    }
  );
  const [root] = await testDb
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.originTurnKey, turnKey));
  return { started, root };
}

// A job's Outlook reads, free times on the calendar among them since OWN65.
const outlookReads = [
  "outlook-calendar-find-times",
  "outlook-calendar-list-events",
  "outlook-read-thread",
  "outlook-search",
];

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
});

afterAll(async () => {
  await pglite.close();
});

describe("Outlook connected through the app-connection service, as on a hosted server (OLK22)", () => {
  const chat = 5101;
  let world: World;
  let person: { userId: string; conversationId: string };

  beforeAll(async () => {
    person = await seedPerson(testDb, { chat, disclosedAt: new Date() });
    world = deployment({ chat, ownMicrosoftApp: false });
  });

  it("connects through app-connect, says it in Outlook's name, and the next turn holds Outlook's tools", async () => {
    const ask = await turnOf(person, chat, "Connect my Outlook", "turn-olk-1");
    // Our own Microsoft app is not registered here: connect-account points at the stand-in.
    const pointed = await connectAccount.execute(
      { provider: "microsoft", abilities: [], account: undefined },
      ask.ctx
    );
    expect(pointed).toMatchObject({ said: false });
    expect(JSON.stringify(pointed)).toContain('the app \\"outlook\\"');
    const linked = await appConnect.execute({ app: "outlook" }, ask.ctx);
    expect(linked).toMatchObject({ said: true });
    const path = linkSaid(/\/connect\/apps\/link\/[A-Za-z0-9_-]+/u);
    expect(state.said.at(-1)?.text).toContain("Outlook");
    // The press: the service makes the account and holds it for this browser.
    const token = path.split("/").at(-1) ?? "";
    const pressed = await openAppLink(token, browser);
    expect(pressed.status).toBe(303);
    const accountId =
      new URL(pressed.headers.get("location") ?? "https://x.invalid").pathname
        .split("/")
        .at(-1) ?? "";
    const cookie =
      (pressed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    // The service sends the browser back, and the page shows the code for their chat.
    const page = await verifyAppReturn(
      new Request(
        `https://connect.example.test/connect/apps/return?session_uri=${encodeURIComponent(`session:${accountId}`)}`,
        { headers: { cookie } }
      )
    );
    expect(page.status).toBe(200);
    const code = await codeOn(page);
    // The code from their own chat: active, and the fixed line in Outlook's name.
    const answered = await answerLinkCode({
      userId: person.userId,
      ownWords: code,
      now: new Date(),
    });
    expect(answered?.said).toContain("Done, Outlook is connected.");
    expect(answered?.said).not.toContain("outlook is connected");
    // The waiting turn is told the very tools to read with, in `note/resume.outlook`'s words,
    // which the turn reads off the answer's kind (PRG163).
    const resume = answered?.resume;
    expect(resume).toMatchObject({ kind: "app", outlook: true });
    const told =
      resume === undefined ? "" : resumeNote(seedPrompts, resume).text;
    expect(told).toContain("outlook-search");
    expect(told).toContain("outlook-calendar-list-events");
    const [row] = await testDb
      .select()
      .from(appConnections)
      .where(eq(appConnections.userId, person.userId));
    expect(row?.state).toBe("active");
    // The next turn holds Outlook's tools, and no Gmail tool for an account they do not have.
    const next = await turnOf(person, chat, "What's new?", "turn-olk-2");
    expect(await toolsOf(outlookFile, next.auth, "turn-olk-2")).toEqual(
      expect.arrayContaining(outlookReads)
    );
    expect(await toolsOf(gmailFile, next.auth, "turn-olk-2")).toEqual([]);
  });

  it("starts the summary on their yes, and reads their mail on the turn and as the job, all through the service", async () => {
    const { started, root } = await yesToTheSummary(person, chat, "turn-olk-3");
    expect(started.started).toBe(true);
    expect(root?.grantedTools).toEqual(expect.arrayContaining(outlookReads));
    // The first read on a turn of theirs.
    const asked = await turnOf(person, chat, "Any lunch mail?", "turn-olk-4");
    const found = z
      .object({ messages: z.array(z.object({ subject: z.string() })) })
      .parse(
        await outlookSearch.execute(
          { query: "lunch", maxResults: 5 },
          asked.ctx
        )
      );
    expect(found.messages.map((message) => message.subject)).toEqual(["lunch"]);
    // Its first read is taken, and nothing was counted for the operators (OLK23).
    const [row] = await testDb
      .select()
      .from(appConnections)
      .where(eq(appConnections.userId, person.userId));
    expect(row?.firstReadAt).toBeInstanceOf(Date);
    expect(
      state.metrics.filter((point) => point.name === "apps.first_read_failed")
    ).toEqual([]);
    // The job's own read, as its worker: Outlook's reads, no Gmail, and the same mail.
    if (!root) throw new Error("No job was made.");
    const worker = { current: taskWorkerAuth(root), initiator: null };
    expect(await toolsOf(outlookFile, worker, "job-1")).toEqual(outlookReads);
    expect(await toolsOf(gmailFile, worker, "job-1")).toEqual([]);
    const read = z
      .object({ messages: z.array(z.object({ subject: z.string() })) })
      .parse(
        await outlookSearch.execute(
          { query: "lunch", maxResults: 5 },
          toolContextFor({ auth: worker })
        )
      );
    expect(read.messages.map((message) => message.subject)).toEqual(["lunch"]);
    // Every request went through the service on their account, none by a token of ours.
    expect(world.byToken).toEqual([]);
    expect(world.fake.proxied.length).toBeGreaterThanOrEqual(2);
    for (const request of world.fake.proxied) {
      expect(Object.keys(request.headers)).not.toContain("authorization");
    }
  });

  // Meeting prep read Google's calendar alone, so "prep me for my 11am" told someone whose
  // calendar is Outlook to connect Google (OLK24, beside acceptance run 58).
  it("preps them for a meeting from their Outlook calendar and mail, and never asks for Google", async () => {
    const asked = await turnOf(
      person,
      chat,
      "Prep me for the dentist",
      "turn-olk-5"
    );
    const before = world.fake.proxied.length;
    const said = state.said.length;
    expect(
      await prepBriefTool.execute({ eventId: "EV1" }, asked.ctx)
    ).toMatchObject({ sent: true });
    const paths = world.fake.proxied
      .slice(before)
      .map((request) => new URL(request.url).pathname);
    expect(paths).toContain("/v1.0/me/calendarView");
    expect(paths.some((path) => path.endsWith("/messages"))).toBe(true);
    const brief = state.said
      .slice(said)
      .map(({ text }) => text)
      .join("\n");
    expect(brief).toContain("Dentist");
    expect(brief).not.toMatch(/Google/u);
    expect(world.byToken).toEqual([]);
  });
});

describe("Outlook connected through our own Microsoft sign-in, where it is registered (OLK22)", () => {
  const chat = 5202;
  let world: World;
  let person: { userId: string; conversationId: string };

  interface Route {
    readonly path: string;
    readonly method: string;
    handler(
      request: Request,
      context: { params: Record<string, string> }
    ): Promise<Response>;
  }
  // SAFETY: `defineChannel` is mocked above to hand back its definition, whose routes these are.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
  const { routes } = connectChannel as unknown as {
    readonly routes: readonly Route[];
  };
  const route = (method: string, path: string) => {
    const found = routes.find(
      (one) => one.method === method && one.path === path
    );
    if (!found) throw new Error(`No route ${method} ${path}.`);
    return found;
  };

  beforeAll(async () => {
    person = await seedPerson(testDb, { chat, disclosedAt: new Date() });
    world = deployment({ chat, ownMicrosoftApp: true });
  });

  it("connects through our own link and Microsoft's sign-in, and the next turn holds Outlook's tools", async () => {
    const ask = await turnOf(person, chat, "Connect my Outlook", "turn-own-1");
    const sent = await connectAccount.execute(
      { provider: "microsoft", abilities: [], account: undefined },
      ask.ctx
    );
    expect(sent).toMatchObject({ said: true });
    const path = linkSaid(/\/connect\/link\/[A-Za-z0-9_-]+/u);
    const token = path.split("/").at(-1) ?? "";
    // The press goes on to Microsoft's own sign-in, with a state for this browser alone.
    const pressed = await route("POST", "/connect/link/:token").handler(
      new Request(`https://connect.example.test${path}`, {
        method: "POST",
        headers: { "user-agent": browser },
      }),
      { params: { token } }
    );
    expect(pressed.status).toBe(303);
    const location = new URL(
      pressed.headers.get("location") ?? "https://x.invalid"
    );
    expect(location.host).toBe("login.microsoftonline.com");
    const stateParam = location.searchParams.get("state") ?? "";
    const cookie =
      (pressed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    // Microsoft sends the browser back with a code, which our adapter exchanges.
    const page = await route("GET", "/connect/microsoft/callback").handler(
      new Request(
        `https://connect.example.test/connect/microsoft/callback?state=${encodeURIComponent(stateParam)}&code=made-up-code`,
        { headers: { cookie } }
      ),
      { params: {} }
    );
    expect(page.status).toBe(200);
    expect(world.microsoft).toContain("/common/oauth2/v2.0/token");
    const answered = await answerLinkCode({
      userId: person.userId,
      ownWords: await codeOn(page),
      now: new Date(),
    });
    expect(answered?.said).toMatch(/Microsoft|Outlook/u);
    const next = await turnOf(person, chat, "What's new?", "turn-own-2");
    expect(await toolsOf(outlookFile, next.auth, "turn-own-2")).toEqual(
      expect.arrayContaining(outlookReads)
    );
    expect(await toolsOf(gmailFile, next.auth, "turn-own-2")).toEqual([]);
  });

  it("starts the summary on their yes, and reads their mail on the turn and as the job, on Graph with the grant's token", async () => {
    const { started, root } = await yesToTheSummary(person, chat, "turn-own-3");
    expect(started.started).toBe(true);
    expect(root?.grantedTools).toEqual(expect.arrayContaining(outlookReads));
    const asked = await turnOf(person, chat, "Any lunch mail?", "turn-own-4");
    const found = z
      .object({ messages: z.array(z.object({ subject: z.string() })) })
      .parse(
        await outlookSearch.execute(
          { query: "lunch", maxResults: 5 },
          asked.ctx
        )
      );
    expect(found.messages.map((message) => message.subject)).toEqual(["lunch"]);
    if (!root) throw new Error("No job was made.");
    const worker = { current: taskWorkerAuth(root), initiator: null };
    expect(await toolsOf(outlookFile, worker, "job-2")).toEqual(outlookReads);
    expect(await toolsOf(gmailFile, worker, "job-2")).toEqual([]);
    await outlookSearch.execute(
      { query: "lunch", maxResults: 5 },
      toolContextFor({ auth: worker })
    );
    // On Graph with the grant's token, and nothing through the service.
    expect(world.byToken.length).toBeGreaterThanOrEqual(2);
    for (const request of world.byToken) {
      expect(request.headers.authorization).toBe("Bearer graph-made-up-access");
    }
    expect(world.fake.proxied).toEqual([]);
  });
});

describe("an Outlook whose first read is refused, told the operators and never the chat (OLK23)", () => {
  const chat = 5404;
  let world: World;
  let person: { userId: string; conversationId: string };

  beforeAll(async () => {
    person = await seedPerson(testDb, { chat, disclosedAt: new Date() });
    world = deployment({ chat, ownMicrosoftApp: false });
  });

  /** Their Outlook, connected through the service `ago` milliseconds back. */
  async function connectedAgo(ago: number, turnKey: string) {
    const owner = appOwnerRefOf(person.userId);
    const [signIn] = [...world.fake.authConfigs.values()];
    if (!signIn) throw new Error("No sign-in at the service.");
    const account = world.fake.addAccount({
      user_id: owner,
      app: "outlook",
      authConfig: signIn.id,
    });
    await testDb
      .delete(appConnections)
      .where(eq(appConnections.userId, person.userId));
    const id = await holdAppAccount({
      userId: person.userId,
      ownerRef: owner,
      subjectHash: subjectHash("telegram", String(chat)),
      market: "us",
      app: "outlook",
      connectKind: "oauth-managed",
      accountId: account.id,
      holdUntil: new Date(Date.now() + 600_000),
    });
    await activateAppAccount({
      id,
      userId: person.userId,
      now: new Date(Date.now() - ago),
    });
    return turnOf(person, chat, "Any lunch mail?", turnKey);
  }

  const failedReads = () =>
    state.metrics.filter((point) => point.name === "apps.first_read_failed");

  it("counts a first read the service refuses, by app and market alone and once, and never a later one", async () => {
    const asked = await connectedAgo(60_000, "turn-ref-1");
    world.fake.proxyRefusal = { status: 403, slug: "Forbidden" };
    await expect(
      outlookSearch.execute({ query: "lunch", maxResults: 5 }, asked.ctx)
    ).rejects.toThrow("Outlook can't be reached right now");
    expect(failedReads()).toEqual([
      {
        name: "apps.first_read_failed",
        labels: { app: "outlook", market: "us", outcome: "refused" },
      },
    ]);
    // Refused again, and then read: neither is a first read any more.
    await expect(
      outlookSearch.execute({ query: "lunch", maxResults: 5 }, asked.ctx)
    ).rejects.toThrow("Outlook can't be reached right now");
    world.fake.proxyRefusal = undefined;
    await outlookSearch.execute({ query: "lunch", maxResults: 5 }, asked.ctx);
    expect(failedReads()).toHaveLength(1);
    // Nothing of it was said in their chat.
    expect(state.said.map(({ text }) => text).join("\n")).not.toMatch(
      /operator|AL8/u
    );
  });

  it("counts nothing for an Outlook connected more than a day before its first read", async () => {
    const before = failedReads().length;
    const asked = await connectedAgo(2 * 86_400_000, "turn-ref-2");
    world.fake.proxyRefusal = { status: 403, slug: "Forbidden" };
    await expect(
      outlookSearch.execute({ query: "lunch", maxResults: 5 }, asked.ctx)
    ).rejects.toThrow("Outlook can't be reached right now");
    world.fake.proxyRefusal = undefined;
    expect(failedReads()).toHaveLength(before);
  });
});
